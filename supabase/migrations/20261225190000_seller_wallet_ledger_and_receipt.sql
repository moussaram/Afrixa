-- Seller wallet: durable ledger, buyer receipt confirmation and dispute hold.
-- This migration deliberately keeps creator earnings in their own tables.

CREATE TABLE IF NOT EXISTS public.seller_wallet_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  order_id uuid REFERENCES public.orders(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('sale_credit', 'withdrawal_debit', 'refund_debit', 'dispute_hold', 'dispute_release')),
  amount integer NOT NULL CHECK (amount > 0),
  idempotency_key text NOT NULL UNIQUE,
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS seller_wallet_ledger_seller_created_idx
  ON public.seller_wallet_ledger(seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS seller_wallet_ledger_order_idx
  ON public.seller_wallet_ledger(order_id);

ALTER TABLE public.seller_wallet_ledger ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Sellers can read their wallet ledger" ON public.seller_wallet_ledger;
CREATE POLICY "Sellers can read their wallet ledger"
  ON public.seller_wallet_ledger FOR SELECT
  USING (auth.uid() = seller_id);
REVOKE INSERT, UPDATE, DELETE ON public.seller_wallet_ledger FROM anon, authenticated;
GRANT SELECT ON public.seller_wallet_ledger TO authenticated;

-- A buyer may confirm only their own shipped order, and the credit is idempotent.
CREATE OR REPLACE FUNCTION public.confirm_seller_order_receipt(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  order_row public.orders%ROWTYPE;
  tx_row public.payment_transactions%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  PERFORM set_config('app.seller_wallet_flow', 'confirm_receipt', true);

  SELECT * INTO order_row FROM public.orders
  WHERE id = p_order_id AND buyer_id = auth.uid()
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF order_row.status = 'terminee' AND order_row.escrow_released THEN
    RETURN jsonb_build_object('success', true, 'already_confirmed', true);
  END IF;
  IF order_row.status <> 'expediee' OR order_row.escrow_released THEN
    RAISE EXCEPTION 'Order is not eligible for receipt confirmation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.disputes d WHERE d.order_id = p_order_id AND d.status IN ('ouvert','en_examen')) THEN
    RAISE EXCEPTION 'Order has an active dispute';
  END IF;

  SELECT * INTO tx_row FROM public.payment_transactions
  WHERE order_id = p_order_id AND status = 'successful'
  FOR UPDATE;
  IF NOT FOUND OR tx_row.escrow_status <> 'held'
     OR tx_row.currency <> 'XOF'
     OR tx_row.seller_amount IS DISTINCT FROM order_row.seller_amount THEN
    RAISE EXCEPTION 'Verified payment in escrow is unavailable';
  END IF;

  -- Update only status here: checkout integrity forbids client-controlled escrow flag.
  UPDATE public.orders SET status = 'livree' WHERE id = p_order_id AND status = 'expediee';
  UPDATE public.orders SET status = 'terminee' WHERE id = p_order_id AND status = 'livree';

  INSERT INTO public.seller_wallet_ledger
    (seller_id, order_id, entry_type, amount, idempotency_key, description)
  VALUES
    (order_row.seller_id, p_order_id, 'sale_credit', order_row.seller_amount,
     'sale-credit:' || p_order_id::text, 'Vente libérée après confirmation de réception')
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.payment_transactions SET escrow_status = 'released'
  WHERE id = tx_row.id AND escrow_status = 'held';

  UPDATE public.orders SET escrow_released = true
  WHERE id = p_order_id AND status = 'terminee' AND escrow_released = false;

  RETURN jsonb_build_object('success', true, 'amount', order_row.seller_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_seller_order_receipt(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_seller_order_receipt(uuid) TO authenticated;

-- Disputes remain a hold: no credit/release is created when buyer reports non-receipt.
CREATE OR REPLACE FUNCTION public.open_seller_order_dispute(
  p_order_id uuid, p_reason text, p_evidence text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  order_row public.orders%ROWTYPE;
  dispute_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF length(trim(coalesce(p_reason,''))) < 3 THEN RAISE EXCEPTION 'A dispute reason is required'; END IF;
  IF length(coalesce(p_evidence,'')) > 10000 THEN RAISE EXCEPTION 'Evidence is too long'; END IF;

  SELECT * INTO order_row FROM public.orders
  WHERE id = p_order_id AND buyer_id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF order_row.status NOT IN ('payee','en_preparation','expediee','livree')
     OR order_row.escrow_released THEN
    RAISE EXCEPTION 'Order is not eligible for a dispute';
  END IF;
  IF EXISTS (SELECT 1 FROM public.disputes WHERE order_id = p_order_id AND status IN ('ouvert','en_examen')) THEN
    RAISE EXCEPTION 'An active dispute already exists';
  END IF;

  INSERT INTO public.disputes(order_id,buyer_id,seller_id,reason,buyer_evidence,status)
  VALUES (p_order_id,order_row.buyer_id,order_row.seller_id,trim(p_reason),nullif(trim(p_evidence),''),'ouvert')
  RETURNING id INTO dispute_id;

  UPDATE public.orders SET status = 'litige' WHERE id = p_order_id;
  RETURN dispute_id;
END;
$$;

REVOKE ALL ON FUNCTION public.open_seller_order_dispute(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_seller_order_dispute(uuid,text,text) TO authenticated;

-- Existing integrity triggers are intentionally bypassed only inside the trusted,
-- SECURITY DEFINER receipt RPC above. All ordinary client updates remain blocked.
CREATE OR REPLACE FUNCTION public.enforce_order_checkout_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $
BEGIN
  IF auth.role() = 'service_role'
     OR current_setting('app.seller_wallet_flow', true) = 'confirm_receipt' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Order creation must use the validated checkout flow';
  END IF;
  IF NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
    OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
    OR NEW.product_id IS DISTINCT FROM OLD.product_id
    OR NEW.product_name IS DISTINCT FROM OLD.product_name
    OR NEW.product_image IS DISTINCT FROM OLD.product_image
    OR NEW.quantity IS DISTINCT FROM OLD.quantity
    OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
    OR NEW.total_price IS DISTINCT FROM OLD.total_price
    OR NEW.commission_rate IS DISTINCT FROM OLD.commission_rate
    OR NEW.commission_amount IS DISTINCT FROM OLD.commission_amount
    OR NEW.seller_amount IS DISTINCT FROM OLD.seller_amount
    OR NEW.payment_operator IS DISTINCT FROM OLD.payment_operator
    OR NEW.buyer_phone IS DISTINCT FROM OLD.buyer_phone
    OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
    OR NEW.escrow_released IS DISTINCT FROM OLD.escrow_released THEN
    RAISE EXCEPTION 'Checkout and escrow fields cannot be changed by a client';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF auth.uid() = OLD.buyer_id AND NEW.status = 'livree' AND OLD.status = 'expediee' THEN RETURN NEW; END IF;
    IF auth.uid() = OLD.seller_id
      AND ((OLD.status = 'payee' AND NEW.status = 'en_preparation')
        OR (OLD.status = 'en_preparation' AND NEW.status = 'expediee')) THEN RETURN NEW; END IF;
    IF auth.uid() = OLD.buyer_id AND NEW.status = 'litige'
      AND OLD.status IN ('payee', 'en_preparation', 'expediee', 'livree') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'This order status transition must be performed through the authorized flow';
  END IF;
  RETURN NEW;
END;
$;

CREATE OR REPLACE FUNCTION public.enforce_payment_transaction_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $
DECLARE
  order_row public.orders%ROWTYPE;
BEGIN
  IF auth.role() = 'service_role'
     OR current_setting('app.seller_wallet_flow', true) = 'confirm_receipt' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'Payment transaction updates are server-only'; END IF;
  SELECT * INTO order_row FROM public.orders WHERE id = NEW.order_id AND buyer_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found for this buyer'; END IF;
  IF order_row.status <> 'en_attente'
    OR NEW.fedapay_ref IS DISTINCT FROM order_row.payment_reference THEN
    RAISE EXCEPTION 'Payment reference is not valid for this order';
  END IF;
  NEW.amount := order_row.total_price;
  NEW.commission_amount := order_row.commission_amount;
  NEW.seller_amount := order_row.seller_amount;
  NEW.currency := 'XOF';
  NEW.status := 'initiated';
  NEW.fedapay_transaction_id := NULL;
  NEW.fedapay_response := NULL;
  NEW.escrow_status := 'held';
  RETURN NEW;
END;
$;

COMMENT ON TABLE public.seller_wallet_ledger IS
  'Append-only ledger for marketplace seller proceeds. Separate from creator wallet.';
