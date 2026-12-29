-- Confirmation automatique 5 jours apres l'expedition, puis paiement du vendeur.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS auto_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payout_attempted_at timestamptz;

-- Colis deja expedies : le delai de 5 jours commence maintenant.
UPDATE public.orders SET auto_confirm_date = now() + interval '5 days' WHERE status = 'expediee';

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

  -- L'acheteur a 5 jours apres l'expedition pour confirmer ou signaler un probleme.
  IF NEW.status = 'expediee' THEN
    NEW.auto_confirm_date := now() + interval '5 days';
    NEW.reminder_sent_at := NULL;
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
      || CASE WHEN NEW.status = 'expediee' THEN '. Confirmation automatique le '
           || to_char(NEW.auto_confirm_date AT TIME ZONE 'Africa/Porto-Novo', 'DD/MM à HH24:MI') ELSE '' END
      || CASE WHEN NEW.status = 'annulee' THEN coalesce('. Motif : ' || NEW.cancel_reason, '') ELSE '' END,
    'order', NEW.id, NEW.id
  FROM unnest(ARRAY[NEW.buyer_id, NEW.seller_id]) AS target;
  RETURN NEW;
END;
$$;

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
      WHEN 'livree' THEN CASE WHEN NEW.auto_confirmed THEN 'Livraison confirmée automatiquement' ELSE 'Livraison confirmée' END
      WHEN 'terminee' THEN 'Commande terminée'
      WHEN 'litige' THEN 'Litige ouvert'
      WHEN 'annulee' THEN 'Commande annulée' || coalesce(' : ' || NEW.cancel_reason, '')
      ELSE 'Statut mis à jour'
    END);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.auto_confirm_orders()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reminded integer;
  v_confirmed integer;
BEGIN
  PERFORM set_config('afrixa.order_writer', 'on', true);

  WITH due AS (
    UPDATE public.orders SET reminder_sent_at = now()
    WHERE status = 'expediee' AND reminder_sent_at IS NULL
      AND auto_confirm_date > now() AND auto_confirm_date <= now() + interval '1 day'
    RETURNING id, buyer_id, product_name
  )
  INSERT INTO public.notifications (user_id, title, message, type, order_id, reference_id)
  SELECT buyer_id, 'Confirme ta commande',
    product_name || ' : confirmation automatique demain. Signale un problème si tu n''as rien reçu.',
    'order', id, id
  FROM due;
  GET DIAGNOSTICS v_reminded = ROW_COUNT;

  -- Jamais sans rappel ni sans paiement verifie. Un litige change le statut : il n'est pas concerne.
  UPDATE public.orders o SET status = 'livree', auto_confirmed = true
  WHERE o.status = 'expediee' AND o.auto_confirm_date <= now()
    AND o.reminder_sent_at <= now() - interval '12 hours'
    AND EXISTS (SELECT 1 FROM public.payment_transactions t
                WHERE t.order_id = o.id AND t.status = 'successful');
  GET DIAGNOSTICS v_confirmed = ROW_COUNT;

  -- Tache en retard : envoyer d'abord le rappel manque, confirmer 12 h plus tard.
  WITH late AS (
    UPDATE public.orders SET reminder_sent_at = now()
    WHERE status = 'expediee' AND reminder_sent_at IS NULL AND auto_confirm_date <= now()
    RETURNING id, buyer_id, product_name
  )
  INSERT INTO public.notifications (user_id, title, message, type, order_id, reference_id)
  SELECT buyer_id, 'Confirme ta commande',
    product_name || ' : confirmation automatique dans 12 heures. Signale un problème si tu n''as rien reçu.',
    'order', id, id
  FROM late;

  PERFORM set_config('afrixa.order_writer', 'off', true);
  RETURN jsonb_build_object('reminded', v_reminded, 'confirmed', v_confirmed);
END;
$$;

-- Commandes livrees dont le vendeur n'a pas encore ete paye (reessai toutes les 6 h).
CREATE OR REPLACE FUNCTION public.claim_orders_awaiting_payout(p_limit integer DEFAULT 10)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM set_config('afrixa.order_writer', 'on', true);
  RETURN QUERY
  UPDATE public.orders SET payout_attempted_at = now()
  WHERE id IN (
    SELECT o.id FROM public.orders o
    WHERE o.status = 'livree' AND NOT o.escrow_released AND o.refund_status IS NULL
      AND (o.payout_attempted_at IS NULL OR o.payout_attempted_at < now() - interval '6 hours')
      AND NOT EXISTS (SELECT 1 FROM public.seller_payouts s WHERE s.order_id = o.id)
      AND EXISTS (SELECT 1 FROM public.payment_transactions t
                  WHERE t.order_id = o.id AND t.status = 'successful' AND t.escrow_status = 'held')
    ORDER BY o.payout_attempted_at NULLS FIRST
    LIMIT least(greatest(coalesce(p_limit, 10), 1), 50)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
  PERFORM set_config('afrixa.order_writer', 'off', true);
END;
$$;

-- Aucun versement si un litige vient d'etre ouvert (verrou sur la commande).
CREATE OR REPLACE FUNCTION public.guard_order_payout()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.order_id IS NOT NULL THEN
    PERFORM 1 FROM public.orders
    WHERE id = NEW.order_id AND status = 'livree' AND refund_status IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Order is not payable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_order_payout BEFORE INSERT ON public.seller_payouts
  FOR EACH ROW EXECUTE FUNCTION public.guard_order_payout();

REVOKE ALL ON FUNCTION public.auto_confirm_orders() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_orders_awaiting_payout(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_order_payout() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_confirm_orders() TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_orders_awaiting_payout(integer) TO service_role;
