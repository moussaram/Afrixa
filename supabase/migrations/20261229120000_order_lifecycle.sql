-- Cycle de vie complet des commandes : stock, variantes, annulation,
-- litiges, remboursements, notifications.

-- 1. Variantes
CREATE TABLE IF NOT EXISTS public.product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  price integer CHECK (price > 0),
  stock integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_variants_product_idx ON public.product_variants(product_id);
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;
CREATE POLICY "variants_select" ON public.product_variants FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id
    AND (p.seller_id = auth.uid() OR (p.is_active AND product_variants.is_active)))
);
CREATE POLICY "variants_owner_write" ON public.product_variants FOR ALL
  USING (EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND p.seller_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND p.seller_id = auth.uid()));
GRANT SELECT ON public.product_variants TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.product_variants TO authenticated;
GRANT ALL ON public.product_variants TO service_role;

-- 2. Colonnes des commandes
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_label text,
  ADD COLUMN IF NOT EXISTS stock_reserved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_note text,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS refund_status text CHECK (refund_status IN ('a_rembourser', 'rembourse')),
  ADD COLUMN IF NOT EXISTS refund_reference text;

-- 3. Les clients ne modifient plus les commandes directement : uniquement les fonctions ci-dessous.
REVOKE UPDATE, DELETE, TRUNCATE ON public.orders FROM PUBLIC, anon, authenticated;

-- 4. Liberation des commandes jamais payees (60 minutes)
CREATE OR REPLACE FUNCTION public.expire_unpaid_orders(p_product_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM set_config('afrixa.order_writer', 'on', true);
  UPDATE public.orders o
  SET status = 'annulee', cancel_reason = 'Paiement non effectué dans le délai'
  WHERE o.status = 'en_attente'
    AND o.created_at < now() - interval '60 minutes'
    AND (p_product_id IS NULL OR o.product_id = p_product_id)
    AND NOT EXISTS (SELECT 1 FROM public.payment_transactions t
                    WHERE t.order_id = o.id AND t.status = 'successful');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('afrixa.order_writer', 'off', true);
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_unpaid_orders(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_unpaid_orders(uuid) TO service_role;

-- 5. Creation : prix, variante et reservation du stock cote serveur
CREATE OR REPLACE FUNCTION public.enforce_order_checkout_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  product_row public.products%ROWTYPE;
  variant_row public.product_variants%ROWTYPE;
BEGIN
  IF auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF coalesce(current_setting('afrixa.order_writer', true), '') = 'on' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Orders can only be changed through the order functions';
  END IF;

  IF auth.uid() IS NULL OR NEW.buyer_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'A buyer may only create their own order';
  END IF;
  IF NEW.product_id IS NULL OR NEW.quantity IS NULL OR NEW.quantity < 1 THEN
    RAISE EXCEPTION 'A valid product and quantity are required';
  END IF;

  PERFORM public.expire_unpaid_orders(NEW.product_id);
  IF (SELECT count(*) FROM public.orders WHERE buyer_id = NEW.buyer_id AND status = 'en_attente') >= 5 THEN
    RAISE EXCEPTION 'Too many unpaid orders';
  END IF;

  SELECT * INTO product_row FROM public.products
  WHERE id = NEW.product_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product is unavailable';
  END IF;
  IF product_row.seller_id = NEW.buyer_id THEN
    RAISE EXCEPTION 'A seller cannot buy their own product';
  END IF;

  NEW.variant_label := NULL;
  NEW.stock_reserved := false;
  IF NEW.variant_id IS NOT NULL THEN
    UPDATE public.product_variants SET stock = stock - NEW.quantity
    WHERE id = NEW.variant_id AND product_id = NEW.product_id AND is_active AND stock >= NEW.quantity
    RETURNING * INTO variant_row;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Insufficient product stock';
    END IF;
    NEW.variant_label := variant_row.label;
    NEW.stock_reserved := true;
  ELSIF EXISTS (SELECT 1 FROM public.product_variants WHERE product_id = NEW.product_id AND is_active) THEN
    RAISE EXCEPTION 'A product variant is required';
  ELSIF NOT coalesce(product_row.unlimited_stock, false) THEN
    IF coalesce(product_row.stock, 0) < NEW.quantity THEN
      RAISE EXCEPTION 'Insufficient product stock';
    END IF;
    UPDATE public.products SET stock = stock - NEW.quantity WHERE id = product_row.id;
    NEW.stock_reserved := true;
  END IF;

  NEW.seller_id := product_row.seller_id;
  NEW.product_name := product_row.name;
  NEW.product_image := product_row.images[1];
  NEW.unit_price := coalesce(variant_row.price, product_row.price);
  NEW.commission_rate := CASE WHEN product_row.is_group_buy THEN 0.03 ELSE 0.05 END;
  NEW.status := 'en_attente';
  NEW.escrow_released := false;
  NEW.delivery_note := NULL;
  NEW.cancel_reason := NULL;
  NEW.cancelled_by := NULL;
  NEW.cancelled_at := NULL;
  NEW.refund_status := NULL;
  NEW.refund_reference := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_order_checkout_integrity() FROM PUBLIC, anon, authenticated;

-- 6. Effets d'un changement de statut : stock, ventes, remboursement du
CREATE OR REPLACE FUNCTION public.apply_order_status_effects()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'payee' AND OLD.status = 'en_attente' THEN
    UPDATE public.products SET sales_count = coalesce(sales_count, 0) + NEW.quantity
    WHERE id = NEW.product_id;
  END IF;

  IF NEW.status = 'annulee' THEN
    NEW.cancelled_at := now();
    -- Colis deja parti (litige) : le vendeur ajuste lui-meme son stock.
    IF NEW.stock_reserved AND OLD.status IN ('en_attente', 'payee', 'en_preparation') THEN
      IF NEW.variant_id IS NOT NULL THEN
        UPDATE public.product_variants SET stock = stock + NEW.quantity WHERE id = NEW.variant_id;
      ELSE
        UPDATE public.products SET stock = stock + NEW.quantity WHERE id = NEW.product_id;
      END IF;
      NEW.stock_reserved := false;
    END IF;
    IF EXISTS (SELECT 1 FROM public.payment_transactions
               WHERE order_id = NEW.id AND status = 'successful') THEN
      NEW.refund_status := 'a_rembourser';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_order_status_effects() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER b_order_status_effects BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.apply_order_status_effects();

-- Paiement recu apres annulation : a rembourser.
CREATE OR REPLACE FUNCTION public.flag_late_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'successful' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM set_config('afrixa.order_writer', 'on', true);
    UPDATE public.orders SET refund_status = 'a_rembourser'
    WHERE id = NEW.order_id AND status = 'annulee' AND refund_status IS NULL;
    PERFORM set_config('afrixa.order_writer', 'off', true);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.flag_late_payment() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER flag_late_payment AFTER UPDATE OF status ON public.payment_transactions
  FOR EACH ROW EXECUTE FUNCTION public.flag_late_payment();

-- 7. Historique avec le motif ou les infos de livraison
CREATE OR REPLACE FUNCTION public.record_order_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO public.order_timeline (order_id, status, message)
    VALUES (NEW.id, NEW.status, CASE NEW.status
      WHEN 'payee' THEN 'Paiement confirmé'
      WHEN 'en_preparation' THEN 'Le vendeur prépare la commande'
      WHEN 'expediee' THEN 'Commande expédiée' || coalesce(' : ' || NEW.delivery_note, '')
      WHEN 'livree' THEN 'Livraison confirmée'
      WHEN 'terminee' THEN 'Commande terminée'
      WHEN 'litige' THEN 'Litige ouvert'
      WHEN 'annulee' THEN 'Commande annulée' || coalesce(' : ' || NEW.cancel_reason, '')
      ELSE 'Statut mis à jour'
    END);
  END IF;
  RETURN NEW;
END;
$$;

-- 8. Notifications aux deux parties a chaque statut
CREATE OR REPLACE FUNCTION public.notify_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  label text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;
  label := CASE NEW.status
    WHEN 'en_attente' THEN 'en attente de paiement'
    WHEN 'payee' THEN 'payée'
    WHEN 'en_preparation' THEN 'en préparation'
    WHEN 'expediee' THEN 'expédiée'
    WHEN 'livree' THEN 'livrée'
    WHEN 'terminee' THEN 'terminée'
    WHEN 'litige' THEN 'en litige'
    WHEN 'annulee' THEN 'annulée'
    ELSE NEW.status
  END;
  INSERT INTO public.notifications (user_id, title, message, type, order_id, reference_id)
  SELECT target, 'Commande ' || label,
    NEW.product_name || ' : commande ' || label
      || CASE WHEN NEW.status = 'annulee' THEN coalesce('. Motif : ' || NEW.cancel_reason, '') ELSE '' END,
    'order', NEW.id, NEW.id
  FROM unnest(ARRAY[NEW.buyer_id, NEW.seller_id]) AS target;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_order_status() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER notify_order_status AFTER INSERT OR UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.notify_order_status();

-- 9. Actions des utilisateurs
CREATE OR REPLACE FUNCTION public.order_action(p_order_id uuid, p_action text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.orders%ROWTYPE;
  me uuid := auth.uid();
  note text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR me IS NULL OR me NOT IN (o.buyer_id, o.seller_id) THEN
    RAISE EXCEPTION 'Commande introuvable';
  END IF;
  PERFORM set_config('afrixa.order_writer', 'on', true);

  IF p_action = 'prepare' AND me = o.seller_id AND o.status = 'payee' THEN
    UPDATE public.orders SET status = 'en_preparation' WHERE id = o.id;
  ELSIF p_action = 'ship' AND me = o.seller_id AND o.status = 'en_preparation' THEN
    UPDATE public.orders SET status = 'expediee', delivery_note = note WHERE id = o.id;
  ELSIF p_action = 'receive' AND me = o.buyer_id AND o.status = 'expediee' THEN
    UPDATE public.orders SET status = 'livree' WHERE id = o.id;
  ELSIF p_action = 'cancel' AND (
      (me = o.buyer_id AND o.status IN ('en_attente', 'payee'))
      OR (me = o.seller_id AND o.status IN ('en_attente', 'payee', 'en_preparation'))) THEN
    IF char_length(coalesce(note, '')) < 5 THEN
      RAISE EXCEPTION 'Un motif d''annulation est obligatoire';
    END IF;
    UPDATE public.orders SET status = 'annulee', cancel_reason = note, cancelled_by = me WHERE id = o.id;
  ELSIF p_action = 'dispute' AND me = o.buyer_id
      AND o.status IN ('payee', 'en_preparation', 'expediee', 'livree') AND NOT o.escrow_released
      AND NOT EXISTS (SELECT 1 FROM public.seller_payouts WHERE order_id = o.id) THEN
    IF char_length(coalesce(note, '')) < 5 THEN
      RAISE EXCEPTION 'Explique le problème';
    END IF;
    INSERT INTO public.disputes (order_id, buyer_id, seller_id, reason)
    VALUES (o.id, o.buyer_id, o.seller_id, note);
    UPDATE public.orders SET status = 'litige', dispute_reason = note WHERE id = o.id;
  ELSE
    RAISE EXCEPTION 'Action impossible pour cette commande';
  END IF;
  PERFORM set_config('afrixa.order_writer', 'off', true);
END;
$$;
REVOKE ALL ON FUNCTION public.order_action(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.order_action(uuid, text, text) TO authenticated;

-- Un litige ne s'ouvre que par order_action (le statut suit).
DROP POLICY IF EXISTS "Buyers can open their own eligible order disputes" ON public.disputes;
REVOKE INSERT, DELETE, TRUNCATE ON public.disputes FROM PUBLIC, anon, authenticated;

-- 10. Arbitrage (moderateurs)
DROP TRIGGER IF EXISTS dispute_integrity ON public.disputes;
CREATE TRIGGER dispute_integrity BEFORE INSERT OR UPDATE ON public.disputes
  FOR EACH ROW
  WHEN (coalesce(current_setting('afrixa.dispute_resolver', true), '') <> 'on')
  EXECUTE FUNCTION public.enforce_dispute_integrity();

CREATE OR REPLACE FUNCTION public.resolve_dispute(p_order_id uuid, p_outcome text, p_decision text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  IF p_outcome NOT IN ('rembourser', 'payer_vendeur') OR char_length(btrim(coalesce(p_decision, ''))) < 5 THEN
    RAISE EXCEPTION 'Decision et justification obligatoires';
  END IF;
  PERFORM 1 FROM public.orders WHERE id = p_order_id AND status = 'litige' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Aucun litige ouvert sur cette commande';
  END IF;

  PERFORM set_config('afrixa.dispute_resolver', 'on', true);
  UPDATE public.disputes SET status = 'resolu', admin_decision = btrim(p_decision)
  WHERE order_id = p_order_id AND status = 'ouvert';
  PERFORM set_config('afrixa.dispute_resolver', 'off', true);

  PERFORM set_config('afrixa.order_writer', 'on', true);
  IF p_outcome = 'rembourser' THEN
    UPDATE public.orders SET status = 'annulee', cancel_reason = 'Litige : ' || btrim(p_decision),
      cancelled_by = auth.uid() WHERE id = p_order_id;
  ELSE
    UPDATE public.orders SET status = 'livree' WHERE id = p_order_id;
  END IF;
  PERFORM set_config('afrixa.order_writer', 'off', true);
END;
$$;

-- A appeler apres avoir rembourse l'acheteur depuis FedaPay.
CREATE OR REPLACE FUNCTION public.mark_order_refunded(p_order_id uuid, p_reference text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  o public.orders%ROWTYPE;
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  IF char_length(btrim(coalesce(p_reference, ''))) < 3 THEN
    RAISE EXCEPTION 'Reference de remboursement obligatoire';
  END IF;
  PERFORM set_config('afrixa.order_writer', 'on', true);
  UPDATE public.orders SET refund_status = 'rembourse', refund_reference = btrim(p_reference)
  WHERE id = p_order_id AND refund_status = 'a_rembourser'
  RETURNING * INTO o;
  PERFORM set_config('afrixa.order_writer', 'off', true);
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'Aucun remboursement en attente';
  END IF;
  INSERT INTO public.notifications (user_id, title, message, type, order_id, reference_id)
  VALUES (o.buyer_id, 'Remboursement effectué', o.product_name || ' : ' || o.total_price || ' FCFA remboursés', 'order', o.id, o.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_orders_to_arbitrate()
RETURNS SETOF public.orders
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  -- litiges ouverts, remboursements dus, litiges gagnes par le vendeur et non verses
  RETURN QUERY SELECT o.* FROM public.orders o
  WHERE o.status = 'litige' OR o.refund_status = 'a_rembourser'
    OR (o.status = 'livree' AND NOT o.escrow_released
        AND EXISTS (SELECT 1 FROM public.disputes d WHERE d.order_id = o.id AND d.status = 'resolu')
        AND NOT EXISTS (SELECT 1 FROM public.seller_payouts s WHERE s.order_id = o.id))
  ORDER BY o.updated_at LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_dispute(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_order_refunded(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_orders_to_arbitrate() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_dispute(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_order_refunded(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_orders_to_arbitrate() TO authenticated;

CREATE OR REPLACE FUNCTION public.list_disputes(p_order_ids uuid[])
RETURNS SETOF public.disputes
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  RETURN QUERY SELECT * FROM public.disputes WHERE order_id = ANY (p_order_ids) ORDER BY created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.list_disputes(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_disputes(uuid[]) TO authenticated;
