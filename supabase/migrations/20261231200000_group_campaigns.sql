-- Achat groupe : campagnes, participations, cloture automatique et remboursements.

CREATE TABLE public.group_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  product_image text,
  solo_price integer NOT NULL CHECK (solo_price > 0),
  group_price integer NOT NULL CHECK (group_price >= 100),
  min_participants integer NOT NULL CHECK (min_participants >= 2),
  max_participants integer NOT NULL CHECK (max_participants <= 1000),
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'succeeded', 'failed', 'cancelled')),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (max_participants >= min_participants),
  CHECK (group_price < solo_price)
);
CREATE UNIQUE INDEX group_campaigns_one_open ON public.group_campaigns(product_id) WHERE status = 'open';
ALTER TABLE public.group_campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY group_campaigns_read ON public.group_campaigns FOR SELECT USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.group_campaigns FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.group_campaigns TO anon, authenticated;
GRANT ALL ON public.group_campaigns TO service_role;

ALTER TABLE public.orders ADD COLUMN campaign_id uuid REFERENCES public.group_campaigns(id);
CREATE UNIQUE INDEX orders_one_participation ON public.orders(campaign_id, buyer_id)
  WHERE campaign_id IS NOT NULL AND status <> 'annulee';

-- Remboursements des participants. Numero choisi par l'acheteur a la participation.
CREATE TABLE public.order_refunds (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id),
  buyer_id uuid NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  operator text NOT NULL,
  phone text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  payout_reference text NOT NULL UNIQUE,
  fedapay_transfer_id text,
  fedapay_response jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.group_refund_contacts (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  operator text NOT NULL,
  phone text NOT NULL
);
ALTER TABLE public.order_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_refund_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_refunds_owner ON public.order_refunds FOR SELECT USING (auth.uid() = buyer_id);
REVOKE ALL ON public.order_refunds, public.group_refund_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_refunds TO authenticated;
GRANT ALL ON public.order_refunds, public.group_refund_contacts TO service_role;

-- Une commande de campagne ne se cree que par join_group_campaign, au prix de la campagne.
-- (S'execute apres a_order_checkout_integrity et avant le calcul de commission.)
CREATE OR REPLACE FUNCTION public.apply_campaign_price()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.campaign_id IS NULL THEN RETURN NEW; END IF;
  IF coalesce(current_setting('afrixa.campaign_join', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Utilisez la participation a la campagne';
  END IF;
  SELECT group_price INTO NEW.unit_price FROM public.group_campaigns
  WHERE id = NEW.campaign_id AND product_id = NEW.product_id AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'Campagne fermee'; END IF;
  NEW.quantity := 1;
  NEW.commission_rate := 0.03;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_z_campaign_price BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.apply_campaign_price();

-- Le vendeur ne traite rien tant que l'objectif n'est pas atteint ; le lien campagne est fige.
CREATE OR REPLACE FUNCTION public.guard_campaign_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.campaign_id IS DISTINCT FROM OLD.campaign_id THEN
    RAISE EXCEPTION 'La campagne d''une commande est figee';
  END IF;
  IF NEW.campaign_id IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('en_preparation', 'expediee', 'livree', 'terminee', 'litige')
     AND NOT EXISTS (SELECT 1 FROM public.group_campaigns WHERE id = NEW.campaign_id AND status = 'succeeded') THEN
    RAISE EXCEPTION 'La campagne n''a pas encore atteint son objectif';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER a_guard_campaign_order BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_campaign_order();

CREATE OR REPLACE FUNCTION public.create_group_campaign(
  p_product_id uuid, p_group_price integer, p_min integer, p_max integer, p_hours integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.products%ROWTYPE; v_id uuid; v_cheapest integer; v_stock integer;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id AND seller_id = auth.uid() AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produit introuvable'; END IF;
  SELECT min(coalesce(price, p.price)), sum(stock) INTO v_cheapest, v_stock
  FROM public.product_variants WHERE product_id = p.id AND is_active;
  IF p_group_price IS NULL OR p_group_price < 100 OR p_group_price >= coalesce(v_cheapest, p.price) THEN
    RAISE EXCEPTION 'Le prix de groupe doit etre entre 100 FCFA et le prix normal';
  END IF;
  IF p_min IS NULL OR p_max IS NULL OR p_min < 2 OR p_max < p_min OR p_max > 1000 THEN
    RAISE EXCEPTION 'Nombre de participants invalide';
  END IF;
  IF p_hours IS NULL OR p_hours < 1 OR p_hours > 168 THEN
    RAISE EXCEPTION 'Duree entre 1 heure et 7 jours';
  END IF;
  IF (v_cheapest IS NOT NULL AND v_stock < p_max)
     OR (v_cheapest IS NULL AND NOT coalesce(p.unlimited_stock, false) AND coalesce(p.stock, 0) < p_max) THEN
    RAISE EXCEPTION 'Stock insuffisant pour le nombre maximum de participants';
  END IF;
  INSERT INTO public.group_campaigns (seller_id, product_id, product_name, product_image, solo_price,
    group_price, min_participants, max_participants, ends_at)
  VALUES (p.seller_id, p.id, p.name, p.images[1], coalesce(v_cheapest, p.price), p_group_price, p_min, p_max,
    now() + make_interval(hours => p_hours))
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Une campagne est deja ouverte sur ce produit';
END;
$$;

CREATE OR REPLACE FUNCTION public.join_group_campaign(
  p_campaign_id uuid, p_variant_id uuid, p_address text, p_operator text, p_phone text, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.group_campaigns%ROWTYPE; me uuid := auth.uid(); v_order uuid;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_ref text := 'AFR-GB-' || replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Connexion requise'; END IF;
  IF char_length(btrim(coalesce(p_address, ''))) < 5 THEN RAISE EXCEPTION 'Adresse de livraison obligatoire'; END IF;
  IF p_operator NOT IN ('mtn_open','moov','sbin','mtn_ci','moov_ci','wave_ci','orange_ci','moov_tg','togocel',
                        'orange-bf','moov_bf','mtn_open_gn','wave_sn','orange_sn')
     OR length(v_phone) < 8 OR length(v_phone) > 15 THEN
    RAISE EXCEPTION 'Numero Mobile Money invalide';
  END IF;
  SELECT * INTO c FROM public.group_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'open' OR c.ends_at <= now() OR c.product_id IS NULL THEN
    RAISE EXCEPTION 'Campagne fermee';
  END IF;
  PERFORM public.expire_unpaid_orders(c.product_id);
  IF EXISTS (SELECT 1 FROM public.orders WHERE campaign_id = c.id AND buyer_id = me AND status <> 'annulee') THEN
    RAISE EXCEPTION 'Vous participez deja a cette campagne';
  END IF;
  IF (SELECT count(*) FROM public.orders WHERE campaign_id = c.id AND status <> 'annulee') >= c.max_participants THEN
    RAISE EXCEPTION 'Campagne complete';
  END IF;

  PERFORM set_config('afrixa.campaign_join', 'on', true);
  INSERT INTO public.orders (buyer_id, seller_id, product_id, variant_id, product_name, quantity, unit_price,
    total_price, payment_operator, buyer_phone, delivery_address, buyer_note, status, payment_reference, campaign_id)
  VALUES (me, c.seller_id, c.product_id, p_variant_id, c.product_name, 1, c.group_price,
    c.group_price, p_operator, v_phone, btrim(p_address), nullif(left(btrim(coalesce(p_note, '')), 500), ''),
    'en_attente', v_ref, c.id)
  RETURNING id INTO v_order;
  PERFORM set_config('afrixa.campaign_join', 'off', true);

  INSERT INTO public.group_refund_contacts (order_id, operator, phone) VALUES (v_order, p_operator, v_phone);
  INSERT INTO public.payment_transactions (order_id, fedapay_ref, amount, operator, buyer_phone)
  VALUES (v_order, v_ref, c.group_price, p_operator, v_phone);
  RETURN v_order;
END;
$$;

-- Cloture : reussite si complete ou objectif atteint a l'echeance, sinon echec et remboursements.
CREATE OR REPLACE FUNCTION public.close_group_campaign(p_campaign_id uuid, p_cancel_reason text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.group_campaigns%ROWTYPE; v_paid integer; v_status text;
BEGIN
  SELECT * INTO c FROM public.group_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'open' THEN RETURN c.status; END IF;
  SELECT count(*) INTO v_paid FROM public.orders WHERE campaign_id = c.id AND status NOT IN ('en_attente', 'annulee');

  IF p_cancel_reason IS NOT NULL THEN v_status := 'cancelled';
  ELSIF v_paid >= c.max_participants THEN v_status := 'succeeded';
  -- 15 minutes de marge pour les paiements lances avant l'echeance
  ELSIF now() < c.ends_at + interval '15 minutes' THEN RETURN 'open';
  ELSIF v_paid >= c.min_participants THEN v_status := 'succeeded';
  ELSE v_status := 'failed';
  END IF;

  UPDATE public.group_campaigns SET status = v_status, closed_at = now() WHERE id = c.id;
  PERFORM set_config('afrixa.order_writer', 'on', true);
  UPDATE public.orders SET status = 'annulee',
    cancel_reason = CASE v_status
      WHEN 'succeeded' THEN 'Paiement non effectué avant la clôture'
      WHEN 'failed' THEN 'Objectif de l''achat groupé non atteint'
      ELSE 'Campagne annulée : ' || p_cancel_reason END
  WHERE campaign_id = c.id AND status <> 'annulee' AND (v_status <> 'succeeded' OR status = 'en_attente');
  PERFORM set_config('afrixa.order_writer', 'off', true);

  INSERT INTO public.notifications (user_id, title, message, type)
  SELECT target,
    CASE v_status WHEN 'succeeded' THEN 'Achat groupé réussi' WHEN 'failed' THEN 'Achat groupé non abouti' ELSE 'Achat groupé annulé' END,
    c.product_name || ' : ' || v_paid || '/' || c.min_participants || ' participants payés'
      || CASE WHEN v_status = 'succeeded' THEN '. Les commandes vont être préparées.' ELSE '. Les paiements sont remboursés.' END,
    'order'
  FROM (SELECT c.seller_id AS target
        UNION SELECT o.buyer_id FROM public.orders o JOIN public.payment_transactions t ON t.order_id = o.id
              WHERE o.campaign_id = c.id AND t.status = 'successful') x;
  RETURN v_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_group_campaigns()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT id FROM public.group_campaigns WHERE status = 'open'
           AND ends_at + interval '15 minutes' <= now() ORDER BY ends_at LIMIT 100 LOOP
    PERFORM public.close_group_campaign(r.id);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_group_campaign(p_campaign_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.group_campaigns WHERE id = p_campaign_id AND status = 'open'
                 AND (seller_id = auth.uid() OR coalesce(public.is_moderator(), false))) THEN
    RAISE EXCEPTION 'Campagne introuvable ou deja cloturee';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'Un motif est obligatoire'; END IF;
  PERFORM public.close_group_campaign(p_campaign_id, left(btrim(p_reason), 300));
END;
$$;

-- Une campagne pleine se cloture des le dernier paiement.
CREATE OR REPLACE FUNCTION public.campaign_payment_progress()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.close_group_campaign(NEW.campaign_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER campaign_payment_progress AFTER UPDATE ON public.orders FOR EACH ROW
  WHEN (NEW.campaign_id IS NOT NULL AND OLD.status = 'en_attente' AND NEW.status = 'payee')
  EXECUTE FUNCTION public.campaign_payment_progress();

CREATE OR REPLACE FUNCTION public.queue_campaign_refund()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.order_refunds%ROWTYPE;
BEGIN
  IF NEW.refund_status = 'a_rembourser' THEN
    INSERT INTO public.order_refunds (order_id, buyer_id, amount, operator, phone, payout_reference)
    SELECT NEW.id, NEW.buyer_id, NEW.total_price, k.operator, k.phone, 'AFR-REFUND-' || replace(NEW.id::text, '-', '')
    FROM public.group_refund_contacts k WHERE k.order_id = NEW.id
    ON CONFLICT (order_id) DO NOTHING;
  ELSIF NEW.refund_status = 'rembourse' THEN
    SELECT * INTO r FROM public.order_refunds WHERE order_id = NEW.id FOR UPDATE;
    -- evite le double remboursement pendant un virement automatique
    IF r.status = 'processing' AND coalesce(auth.role(), '') <> 'service_role'
       AND r.updated_at > now() - interval '24 hours' THEN
      RAISE EXCEPTION 'Un remboursement automatique est en cours';
    END IF;
    UPDATE public.order_refunds SET status = 'sent', updated_at = now() WHERE order_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER queue_campaign_refund AFTER UPDATE ON public.orders FOR EACH ROW
  WHEN (NEW.campaign_id IS NOT NULL AND OLD.refund_status IS DISTINCT FROM NEW.refund_status)
  EXECUTE FUNCTION public.queue_campaign_refund();

CREATE OR REPLACE FUNCTION public.claim_group_refunds(p_limit integer DEFAULT 20)
RETURNS SETOF public.order_refunds LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.order_refunds SET status = 'processing', updated_at = now()
  WHERE order_id IN (SELECT order_id FROM public.order_refunds WHERE status = 'pending'
                     ORDER BY updated_at LIMIT least(greatest(p_limit, 1), 50) FOR UPDATE SKIP LOCKED)
  RETURNING *;
$$;

CREATE OR REPLACE FUNCTION public.complete_group_refund(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o public.orders%ROWTYPE; v_ref text;
BEGIN
  SELECT payout_reference INTO v_ref FROM public.order_refunds WHERE order_id = p_order_id;
  PERFORM set_config('afrixa.order_writer', 'on', true);
  UPDATE public.orders SET refund_status = 'rembourse', refund_reference = v_ref
  WHERE id = p_order_id AND refund_status = 'a_rembourser' RETURNING * INTO o;
  PERFORM set_config('afrixa.order_writer', 'off', true);
  IF o.id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, title, message, type, order_id, reference_id)
    VALUES (o.buyer_id, 'Remboursement effectué', o.product_name || ' : ' || o.total_price || ' FCFA remboursés', 'order', o.id, o.id);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_group_campaigns(p_mine boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.status <> 'open', x.ends_at), '[]'::jsonb) FROM (
    SELECT c.*,
      (SELECT count(*) FROM public.orders o WHERE o.campaign_id = c.id
         AND EXISTS (SELECT 1 FROM public.payment_transactions t WHERE t.order_id = o.id AND t.status = 'successful')
         AND o.status <> 'annulee') AS paid_count,
      (SELECT count(*) FROM public.orders o WHERE o.campaign_id = c.id AND o.status <> 'annulee') AS reserved_count,
      m.id AS my_order_id, m.status AS my_order_status, m.refund_status AS my_refund_status
    FROM public.group_campaigns c
    LEFT JOIN LATERAL (SELECT id, status, refund_status FROM public.orders o
      WHERE o.campaign_id = c.id AND o.buyer_id = auth.uid() ORDER BY o.created_at DESC LIMIT 1) m ON true
    WHERE CASE WHEN p_mine THEN c.seller_id = auth.uid() OR m.id IS NOT NULL
          ELSE c.status = 'open' AND c.ends_at > now() END
    ORDER BY c.created_at DESC LIMIT 100
  ) x;
$$;

REVOKE ALL ON FUNCTION public.apply_campaign_price(), public.guard_campaign_order(), public.campaign_payment_progress(),
  public.queue_campaign_refund(), public.close_group_campaign(uuid, text), public.close_group_campaigns(),
  public.claim_group_refunds(integer), public.complete_group_refund(uuid),
  public.create_group_campaign(uuid, integer, integer, integer, integer),
  public.join_group_campaign(uuid, uuid, text, text, text, text), public.cancel_group_campaign(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_group_campaigns(), public.claim_group_refunds(integer),
  public.complete_group_refund(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_group_campaign(uuid, integer, integer, integer, integer),
  public.join_group_campaign(uuid, uuid, text, text, text, text), public.cancel_group_campaign(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_group_campaigns(boolean) TO anon, authenticated;

-- Cloture automatique chaque minute lorsque pg_cron est actif.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('close-group-campaigns', '* * * * *', 'select public.close_group_campaigns()');
  END IF;
END
$$;
