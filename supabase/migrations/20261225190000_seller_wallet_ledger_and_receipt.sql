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

-- Adapt the already-deployed ledger schema (migration 20261118) without
-- discarding historical order_release_credit entries.
ALTER TABLE public.seller_wallet_ledger
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE public.seller_wallet_ledger
  ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE public.seller_wallet_ledger
  DROP CONSTRAINT IF EXISTS seller_wallet_ledger_entry_type_check;
ALTER TABLE public.seller_wallet_ledger
  ADD CONSTRAINT seller_wallet_ledger_entry_type_check
  CHECK (entry_type IN (
    'order_release_credit','sale_credit','withdrawal_debit',
    'refund_debit','dispute_hold','dispute_release','withdrawal_restore'
  ));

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
  UPDATE public.orders SET status = 'livree', buyer_confirmed_at = now()
    WHERE id = p_order_id AND status = 'expediee';
  UPDATE public.orders SET status = 'terminee', escrow_released = true, released_at = now()
    WHERE id = p_order_id AND status = 'livree';

  INSERT INTO public.seller_wallet_ledger
    (seller_id, order_id, entry_type, amount, idempotency_key, description)
  VALUES
    (order_row.seller_id, p_order_id, 'sale_credit', order_row.seller_amount,
     'sale-credit:' || p_order_id::text, 'Vente libérée après confirmation de réception')
  ON CONFLICT (idempotency_key) DO NOTHING;

  UPDATE public.payment_transactions SET escrow_status = 'released'
  WHERE id = tx_row.id AND escrow_status = 'held';

  INSERT INTO public.notifications(user_id,title,message,type,order_id)
  VALUES (order_row.seller_id,'Vente créditée au portefeuille',
    'La réception de votre commande a été confirmée. ' || order_row.seller_amount::text || ' FCFA ont été crédités.',
    'commerce',p_order_id);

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
  INSERT INTO public.notifications(user_id,title,message,type,order_id)
  VALUES (order_row.seller_id,'Litige ouvert sur une commande',
    'L’acheteur a ouvert un litige. Les fonds restent bloqués jusqu’à examen.',
    'commerce',p_order_id);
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
AS $$
DECLARE
  product_row public.products%ROWTYPE;
BEGIN
  IF auth.role() = 'service_role'
     OR current_setting('app.seller_wallet_flow', true) = 'confirm_receipt' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF auth.uid() IS NULL OR NEW.buyer_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'A buyer may only create their own order';
    END IF;
    IF NEW.product_id IS NULL OR NEW.quantity IS NULL OR NEW.quantity < 1 THEN
      RAISE EXCEPTION 'A valid product and quantity are required';
    END IF;
    SELECT * INTO product_row FROM public.products
      WHERE id = NEW.product_id AND is_active = true FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product is unavailable'; END IF;
    IF product_row.seller_id = NEW.buyer_id THEN RAISE EXCEPTION 'A seller cannot buy their own product'; END IF;
    IF NOT product_row.unlimited_stock AND COALESCE(product_row.stock, 0) < NEW.quantity THEN
      RAISE EXCEPTION 'Insufficient product stock';
    END IF;
    NEW.seller_id := product_row.seller_id;
    NEW.product_name := product_row.name;
    NEW.product_image := product_row.images[1];
    NEW.unit_price := product_row.price;
    NEW.commission_rate := CASE WHEN product_row.is_group_buy THEN 0.03 ELSE 0.05 END;
    NEW.status := 'en_attente';
    NEW.escrow_released := false;
    RETURN NEW;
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
    OR NEW.escrow_released IS DISTINCT FROM OLD.escrow_released
    OR NEW.delivery_lat IS DISTINCT FROM OLD.delivery_lat
    OR NEW.delivery_lng IS DISTINCT FROM OLD.delivery_lng
    OR NEW.auto_confirm_date IS DISTINCT FROM OLD.auto_confirm_date
    OR NEW.dispute_reason IS DISTINCT FROM OLD.dispute_reason
    OR NEW.buyer_confirmed_at IS DISTINCT FROM OLD.buyer_confirmed_at
    OR NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'Checkout and escrow fields cannot be changed by a client';
  END IF;

  IF auth.uid() = OLD.buyer_id AND (
    NEW.tracking_number IS DISTINCT FROM OLD.tracking_number
    OR NEW.shipped_at IS DISTINCT FROM OLD.shipped_at
  ) THEN
    RAISE EXCEPTION 'Only the seller may update shipment details';
  END IF;
  IF auth.uid() = OLD.seller_id AND (
    NEW.tracking_number IS DISTINCT FROM OLD.tracking_number
    OR NEW.shipped_at IS DISTINCT FROM OLD.shipped_at
  ) AND NOT (OLD.status = 'en_preparation' AND NEW.status = 'expediee') THEN
    RAISE EXCEPTION 'Shipment details may only be set while marking an order as shipped';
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
$$;

CREATE OR REPLACE FUNCTION public.enforce_payment_transaction_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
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
$fn$;

CREATE TABLE IF NOT EXISTS public.seller_wallet_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  amount integer NOT NULL CHECK (amount > 0),
  payout_method text NOT NULL CHECK (payout_method IN ('mobile_money','bank')),
  mobile_operator text,
  mobile_phone text,
  bank_name text,
  bank_account_name text,
  bank_account_number text,
  status text NOT NULL DEFAULT 'demande' CHECK (status IN ('demande','processing','envoye','echec','refuse')),
  payout_reference text UNIQUE,
  admin_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (payout_method = 'mobile_money' AND mobile_operator IS NOT NULL AND mobile_phone IS NOT NULL)
    OR (payout_method = 'bank' AND bank_name IS NOT NULL AND bank_account_name IS NOT NULL AND bank_account_number IS NOT NULL)
  )
);
ALTER TABLE public.seller_wallet_withdrawals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Sellers can view own wallet withdrawals" ON public.seller_wallet_withdrawals;
CREATE POLICY "Sellers can view own wallet withdrawals"
  ON public.seller_wallet_withdrawals FOR SELECT USING (auth.uid() = seller_id);
REVOKE INSERT, UPDATE, DELETE ON public.seller_wallet_withdrawals FROM anon, authenticated;
GRANT SELECT ON public.seller_wallet_withdrawals TO authenticated;

CREATE OR REPLACE FUNCTION public.request_seller_wallet_withdrawal(
  p_amount integer,
  p_method text,
  p_mobile_operator text DEFAULT NULL,
  p_mobile_phone text DEFAULT NULL,
  p_bank_name text DEFAULT NULL,
  p_bank_account_name text DEFAULT NULL,
  p_bank_account_number text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  seller uuid := auth.uid();
  available integer;
  withdrawal_id uuid;
BEGIN
  IF seller IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_amount IS NULL OR p_amount < 1000 THEN RAISE EXCEPTION 'Minimum withdrawal is 1 000 FCFA'; END IF;
  IF p_method NOT IN ('mobile_money','bank') THEN RAISE EXCEPTION 'Invalid payout method'; END IF;
  IF p_method = 'mobile_money' AND (length(trim(coalesce(p_mobile_operator,''))) < 2 OR length(regexp_replace(coalesce(p_mobile_phone,''),'\\D','','g')) < 8) THEN
    RAISE EXCEPTION 'Mobile Money details are invalid';
  END IF;
  IF p_method = 'bank' AND (length(trim(coalesce(p_bank_name,''))) < 2 OR length(trim(coalesce(p_bank_account_name,''))) < 2 OR length(regexp_replace(coalesce(p_bank_account_number,''),'\\s','','g')) < 6) THEN
    RAISE EXCEPTION 'Bank account details are invalid';
  END IF;

  -- Serialize concurrent withdrawals for this account.
  PERFORM 1 FROM auth.users WHERE id = seller FOR UPDATE;
  SELECT COALESCE(SUM(CASE
    WHEN entry_type IN ('sale_credit','order_release_credit','dispute_release','withdrawal_restore') THEN amount
    WHEN entry_type IN ('withdrawal_debit','refund_debit','dispute_hold') THEN -amount
    ELSE 0 END),0)::integer
  INTO available
  FROM public.seller_wallet_ledger WHERE seller_id = seller;
  IF available < p_amount THEN RAISE EXCEPTION 'Insufficient available balance'; END IF;

  INSERT INTO public.seller_wallet_withdrawals
    (seller_id,amount,payout_method,mobile_operator,mobile_phone,bank_name,bank_account_name,bank_account_number,status)
  VALUES
    (seller,p_amount,p_method,nullif(trim(p_mobile_operator),''),nullif(trim(p_mobile_phone),''),
     nullif(trim(p_bank_name),''),nullif(trim(p_bank_account_name),''),nullif(trim(p_bank_account_number),''),'demande')
  RETURNING id INTO withdrawal_id;

  INSERT INTO public.seller_wallet_ledger
    (seller_id,order_id,entry_type,amount,idempotency_key,description)
  VALUES
    (seller,NULL,'withdrawal_debit',p_amount,'seller-withdrawal:'||withdrawal_id::text,
     'Montant réservé pour une demande de retrait')
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN withdrawal_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.request_seller_wallet_withdrawal(integer,text,text,text,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_seller_wallet_withdrawal(integer,text,text,text,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.settle_seller_wallet_withdrawal(
  p_withdrawal_id uuid,
  p_status text,
  p_payout_reference text DEFAULT NULL,
  p_admin_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  withdrawal_row public.seller_wallet_withdrawals%ROWTYPE;
BEGIN
  IF p_status NOT IN ('processing','envoye','echec','refuse') THEN
    RAISE EXCEPTION 'Invalid withdrawal settlement status';
  END IF;
  SELECT * INTO withdrawal_row FROM public.seller_wallet_withdrawals
    WHERE id = p_withdrawal_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Withdrawal request not found'; END IF;

  IF withdrawal_row.status IN ('envoye','echec','refuse') THEN
    IF withdrawal_row.status = p_status THEN
      RETURN jsonb_build_object('success',true,'already_settled',true);
    END IF;
    RAISE EXCEPTION 'Withdrawal has already been settled';
  END IF;

  UPDATE public.seller_wallet_withdrawals
  SET status = p_status,
      payout_reference = nullif(trim(p_payout_reference),''),
      admin_note = nullif(trim(p_admin_note),''),
      updated_at = now()
  WHERE id = p_withdrawal_id;

  IF p_status IN ('echec','refuse') THEN
    INSERT INTO public.seller_wallet_ledger
      (seller_id,order_id,entry_type,amount,idempotency_key,description)
    VALUES
      (withdrawal_row.seller_id,NULL,'withdrawal_restore',withdrawal_row.amount,
       'seller-withdrawal-restore:'||withdrawal_row.id::text,
       'Montant restitué après échec ou refus du retrait')
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('success',true,'status',p_status);
END;
$fn$;
REVOKE ALL ON FUNCTION public.settle_seller_wallet_withdrawal(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_seller_wallet_withdrawal(uuid,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.get_my_seller_wallet_summary()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT jsonb_build_object(
    'total_gains', COALESCE((SELECT SUM(amount) FROM public.seller_wallet_ledger
      WHERE seller_id = auth.uid() AND entry_type IN ('sale_credit','order_release_credit')), 0),
    'available_balance', COALESCE((SELECT SUM(CASE
      WHEN entry_type IN ('sale_credit','order_release_credit','dispute_release','withdrawal_restore') THEN amount
      WHEN entry_type IN ('withdrawal_debit','refund_debit','dispute_hold') THEN -amount
      ELSE 0 END)
      FROM public.seller_wallet_ledger WHERE seller_id = auth.uid()), 0),
    'pending_balance', COALESCE((SELECT SUM(seller_amount) FROM public.orders
      WHERE seller_id = auth.uid() AND escrow_released = false
        AND status IN ('payee','en_preparation','expediee','livree','litige')), 0)
  );
$fn$;
REVOKE ALL ON FUNCTION public.get_my_seller_wallet_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_seller_wallet_summary() TO authenticated;

COMMENT ON TABLE public.seller_wallet_ledger IS
  'Append-only ledger for marketplace seller proceeds. Separate from creator wallet.';
