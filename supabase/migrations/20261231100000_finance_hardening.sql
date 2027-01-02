-- Durcissement de la chaine financiere.

-- 1. Aucune ecriture directe du client sur les tables d'argent.
-- (payment_transactions garde INSERT : le trigger d'integrite impose montants et statut.)
REVOKE UPDATE, DELETE, TRUNCATE ON public.payment_transactions FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.commissions, public.commission_splits FROM PUBLIC, anon, authenticated;
REVOKE TRUNCATE ON public.payment_transactions, public.orders, public.disputes, public.seller_payouts,
  public.creator_wallet, public.creator_earnings, public.coin_balances, public.afrixa_coins,
  public.financial_ledger, public.coin_purchases, public.coin_transactions, public.gift_transactions,
  public.video_watch_history FROM PUBLIC, anon, authenticated;

-- 2. Un coin ne doit jamais rapporter au createur plus que ce qu'il a coute.
-- Le pack le moins cher vaut 1,33 FCFA/coin ; le createur recoit 1 FCFA/coin (ajustable).
SELECT set_config('afrixa.financial_writer', 'on', false);
UPDATE public.virtual_gifts SET fcfa_value = price_coins;
UPDATE public.monetization_settings SET tip_fcfa_per_coin = 1, updated_at = now();
SELECT set_config('afrixa.financial_writer', 'off', false);

CREATE OR REPLACE FUNCTION public.guard_coin_economy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_floor numeric; v_max numeric;
BEGIN
  SELECT min(price_fcfa::numeric / coins) INTO v_floor FROM public.coin_packs WHERE is_active;
  SELECT greatest(
    coalesce((SELECT max(fcfa_value::numeric / price_coins) FROM public.virtual_gifts WHERE price_coins > 0), 0),
    coalesce((SELECT max(tip_fcfa_per_coin) FROM public.monetization_settings), 0)) INTO v_max;
  IF v_floor IS NOT NULL AND v_max > v_floor * 0.8 THEN
    RAISE EXCEPTION 'Economie des coins incoherente : % FCFA reverses pour % FCFA payes par coin', round(v_max, 2), round(v_floor, 2);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER guard_coin_economy AFTER INSERT OR UPDATE ON public.coin_packs
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_coin_economy();
CREATE TRIGGER guard_coin_economy AFTER INSERT OR UPDATE ON public.virtual_gifts
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_coin_economy();
CREATE TRIGGER guard_coin_economy AFTER INSERT OR UPDATE ON public.monetization_settings
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_coin_economy();

-- 3. Les cadeaux ne depensent plus l'ancien solde afrixa_coins (modifiable par le client avant le verrou).
DO $do$
DECLARE d text; n text;
BEGIN
  d := pg_get_functiondef('public.send_virtual_gift(uuid,uuid,uuid,uuid,text)'::regprocedure);
  n := regexp_replace(d, 'IF NOT FOUND THEN\s+SELECT balance INTO v_balance\s+FROM public\.afrixa_coins\s+WHERE user_id = p_sender_id\s+FOR UPDATE;\s+END IF;', '');
  IF n = d THEN RAISE EXCEPTION 'send_virtual_gift : repli afrixa_coins introuvable'; END IF;
  EXECUTE n;
END
$do$;

-- 4. Retirable = minimum entre le solde affiche et ce que le journal comptable justifie.
CREATE OR REPLACE FUNCTION public.creator_withdrawable(p_user uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(least(
    coalesce((SELECT balance FROM public.creator_wallet WHERE user_id = p_user), 0),
    coalesce((SELECT sum(fcfa_delta) FROM public.financial_ledger
              WHERE user_id = p_user
                -- un gain en attente est compte seulement a sa validation
                AND NOT (operation = 'creator_earning' AND idempotency_key NOT LIKE 'earning-confirm:%'
                         AND coalesce(metadata ->> 'type', '') IN ('views_bonus', 'subscription_revenue'))), 0)
  ), 0)::integer;
$$;
REVOKE ALL ON FUNCTION public.creator_withdrawable(uuid) FROM PUBLIC, anon, authenticated;

-- Controle place dans la reservation elle-meme : un seul retrait a la fois par utilisateur.
CREATE OR REPLACE FUNCTION public.guard_creator_withdrawal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_limit integer;
BEGIN
  IF NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('withdraw:' || NEW.seller_id::text));
  IF EXISTS (SELECT 1 FROM public.seller_payouts WHERE seller_id = NEW.seller_id AND order_id IS NULL
             AND status IN ('demande', 'processing')) THEN
    RAISE EXCEPTION 'Un retrait est deja en cours de traitement';
  END IF;
  SELECT withdrawal_daily_limit INTO v_limit FROM public.monetization_settings WHERE id = 1;
  IF (SELECT count(*) FROM public.seller_payouts WHERE seller_id = NEW.seller_id AND order_id IS NULL
      AND created_at >= date_trunc('day', now())) >= coalesce(v_limit, 3) THEN
    RAISE EXCEPTION 'Limite quotidienne de retraits atteinte';
  END IF;
  -- Le solde du portefeuille a deja ete debite : on le reconstitue pour la comparaison.
  IF NEW.amount > coalesce((SELECT sum(fcfa_delta) FROM public.financial_ledger
       WHERE user_id = NEW.seller_id
         AND NOT (operation = 'creator_earning' AND idempotency_key NOT LIKE 'earning-confirm:%'
                  AND coalesce(metadata ->> 'type', '') IN ('views_bonus', 'subscription_revenue'))), 0) THEN
    RAISE EXCEPTION 'Solde disponible insuffisant';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_creator_withdrawal BEFORE INSERT ON public.seller_payouts
  FOR EACH ROW EXECUTE FUNCTION public.guard_creator_withdrawal();
REVOKE ALL ON FUNCTION public.guard_creator_withdrawal() FROM PUBLIC, anon, authenticated;

-- 5. Etats des versements : un versement envoye ou echoue ne change plus.
ALTER TABLE public.seller_payouts
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS needs_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS released_for_retry boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.guard_payout_transition()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.status IN ('envoye', 'echec') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Versement deja finalise (%)', OLD.status;
  END IF;
  IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
    RAISE EXCEPTION 'Le montant et le beneficiaire d''un versement sont figes';
  END IF;
  IF NEW.status = 'envoye' AND OLD.status <> 'envoye' THEN NEW.paid_at := now(); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_payout_transition BEFORE UPDATE ON public.seller_payouts
  FOR EACH ROW EXECUTE FUNCTION public.guard_payout_transition();

-- Un versement bloque n'est relance que par un moderateur, apres verification chez FedaPay.
CREATE OR REPLACE FUNCTION public.list_blocked_payouts()
RETURNS TABLE (payout_id uuid, order_id uuid, product_name text, amount integer, status text,
               needs_review boolean, fedapay_transfer_id text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Reserve aux moderateurs';
  END IF;
  RETURN QUERY
  SELECT s.id, s.order_id, o.product_name, s.amount, s.status, s.needs_review, s.fedapay_transfer_id, s.created_at
  FROM public.seller_payouts s LEFT JOIN public.orders o ON o.id = s.order_id
  WHERE NOT s.released_for_retry AND (s.needs_review
     OR (s.order_id IS NOT NULL AND s.status = 'echec')
     OR (s.status = 'processing' AND s.created_at < now() - interval '1 hour'))
  ORDER BY s.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.moderator_retry_order_payout(p_payout_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.seller_payouts%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Reserve aux moderateurs';
  END IF;
  SELECT * INTO v FROM public.seller_payouts WHERE id = p_payout_id FOR UPDATE;
  IF NOT FOUND OR v.order_id IS NULL OR v.released_for_retry THEN RAISE EXCEPTION 'Versement introuvable'; END IF;
  -- Un versement deja cree chez FedaPay doit etre annonce en echec par FedaPay avant d'etre relance.
  IF NOT (v.status = 'echec' OR (v.status = 'processing' AND v.fedapay_transfer_id IS NULL
                                 AND v.created_at < now() - interval '1 hour')) THEN
    RAISE EXCEPTION 'Ce versement ne peut pas etre relance';
  END IF;
  PERFORM set_config('afrixa.financial_writer', 'on', true);
  UPDATE public.seller_payouts
  SET status = 'echec', released_for_retry = true,
      payout_reference = payout_reference || '-R-' || left(replace(id::text, '-', ''), 8)
  WHERE id = v.id;
  PERFORM set_config('afrixa.order_writer', 'on', true);
  UPDATE public.orders SET payout_attempted_at = NULL WHERE id = v.order_id;
  PERFORM set_config('afrixa.order_writer', 'off', true);
END;
$$;
REVOKE ALL ON FUNCTION public.list_blocked_payouts(), public.moderator_retry_order_payout(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_blocked_payouts(), public.moderator_retry_order_payout(uuid) TO authenticated;

DO $do$
DECLARE d text; n text;
BEGIN
  d := pg_get_functiondef('public.claim_orders_awaiting_payout(integer)'::regprocedure);
  n := replace(d, 's.order_id = o.id)', 's.order_id = o.id AND NOT s.released_for_retry)');
  IF n = d THEN RAISE EXCEPTION 'claim_orders_awaiting_payout non modifiee'; END IF;
  EXECUTE n;
END
$do$;

-- 6. Revenus des vues : chaque couple (spectateur, video) n'est paye qu'une fois.
CREATE TABLE public.view_bonus_counted (
  viewer_id uuid NOT NULL,
  video_id uuid NOT NULL,
  creator_id uuid NOT NULL,
  week_start date NOT NULL,
  PRIMARY KEY (viewer_id, video_id)
);
ALTER TABLE public.view_bonus_counted ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.view_bonus_counted FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.accrue_view_earnings(date, date);

CREATE OR REPLACE FUNCTION public.run_view_earnings()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_week date := date_trunc('week', now())::date - 7;
  v_rate integer; r record; v_amount integer; v_paid integer := 0; v_confirmed integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('run_view_earnings'));
  SELECT view_bonus_fcfa_per_1000 INTO v_rate FROM public.monetization_settings WHERE id = 1;
  IF coalesce(v_rate, 0) > 0 THEN
    DROP TABLE IF EXISTS _eligible;
    CREATE TEMP TABLE _eligible ON COMMIT DROP AS
    SELECT viewer_id, video_id, creator_id FROM (
      SELECT h.user_id AS viewer_id, h.video_id, v.user_id AS creator_id,
             -- anti-fraude : 5 videos par spectateur et par createur chaque semaine
             row_number() OVER (PARTITION BY h.user_id, v.user_id ORDER BY h.video_id) AS rn
      FROM public.video_watch_history h
      JOIN public.videos v ON v.id = h.video_id
      JOIN auth.users u ON u.id = h.user_id
      WHERE h.last_watched_at >= v_week AND h.last_watched_at < v_week + 7
        AND h.watch_duration >= 3 AND h.user_id <> v.user_id
        AND u.created_at < v_week
        AND v.is_published AND v.moderation_status = 'approved' AND v.cloudflare_status = 'ready'
        AND NOT EXISTS (SELECT 1 FROM public.view_bonus_counted c WHERE c.viewer_id = h.user_id AND c.video_id = h.video_id)
    ) s WHERE rn <= 5;

    FOR r IN SELECT creator_id, least(count(*), 100000)::int AS views FROM _eligible GROUP BY creator_id LOOP
      v_amount := floor(r.views * v_rate / 1000.0);
      CONTINUE WHEN v_amount <= 0;
      INSERT INTO public.creator_earning_periods (user_id, period_start, period_end, eligible_views, amount)
      VALUES (r.creator_id, v_week, v_week + 6, r.views, v_amount)
      ON CONFLICT (user_id, period_start, period_end) DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO public.view_bonus_counted (viewer_id, video_id, creator_id, week_start)
      SELECT viewer_id, video_id, creator_id, v_week FROM _eligible WHERE creator_id = r.creator_id
      ON CONFLICT DO NOTHING;
      PERFORM public.credit_creator_earning(r.creator_id, NULL, 'views_bonus', v_amount, NULL,
        'views:' || r.creator_id::text || ':' || v_week::text);
      v_paid := v_paid + 1;
    END LOOP;
  END IF;

  -- Les bonus de vues deviennent disponibles apres 7 jours de controle.
  FOR r IN SELECT id FROM public.creator_earnings
           WHERE type = 'views_bonus' AND status = 'pending' AND created_at < now() - interval '7 days' LOOP
    PERFORM public.approve_creator_earning(r.id);
    v_confirmed := v_confirmed + 1;
  END LOOP;
  RETURN jsonb_build_object('week', v_week, 'creators_credited', v_paid, 'earnings_confirmed', v_confirmed);
END;
$$;
REVOKE ALL ON FUNCTION public.run_view_earnings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_view_earnings() TO service_role;

-- 7. Portefeuilles calcules par le serveur.
CREATE OR REPLACE FUNCTION public.get_creator_wallet()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE u uuid := auth.uid();
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Connexion requise'; END IF;
  RETURN jsonb_build_object(
    'available', public.creator_withdrawable(u),
    'pending', coalesce((SELECT sum(amount) FROM public.creator_earnings WHERE user_id = u AND status = 'pending'), 0),
    'total_earned', coalesce((SELECT sum(amount) FROM public.creator_earnings WHERE user_id = u AND status IN ('pending', 'confirmed')), 0),
    'views', coalesce((SELECT sum(amount) FROM public.creator_earnings WHERE user_id = u AND type = 'views_bonus' AND status IN ('pending', 'confirmed')), 0),
    'gifts', coalesce((SELECT sum(amount) FROM public.creator_earnings WHERE user_id = u AND type = 'gift_received' AND status = 'confirmed'), 0),
    'tips', coalesce((SELECT sum(amount) FROM public.creator_earnings WHERE user_id = u AND type = 'tip_received' AND status = 'confirmed'), 0),
    'coins', coalesce((SELECT balance FROM public.coin_balances WHERE user_id = u), 0),
    'earnings', coalesce((SELECT jsonb_agg(to_jsonb(e)) FROM (
        SELECT id, type, amount, status, created_at FROM public.creator_earnings
        WHERE user_id = u ORDER BY created_at DESC LIMIT 50) e), '[]'::jsonb),
    'withdrawals', coalesce((SELECT jsonb_agg(to_jsonb(w)) FROM (
        SELECT id, amount, operator, '***' || right(coalesce(phone, ''), 3) AS phone, status, created_at, paid_at
        FROM public.seller_payouts WHERE seller_id = u AND order_id IS NULL ORDER BY created_at DESC LIMIT 50) w), '[]'::jsonb),
    'purchases', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM (
        SELECT id, coins_amount, fcfa_paid, status, created_at FROM public.coin_purchases
        WHERE user_id = u ORDER BY created_at DESC LIMIT 30) p), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.get_seller_wallet()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE u uuid := auth.uid(); result jsonb;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Connexion requise'; END IF;
  WITH sales AS (
    SELECT o.id, o.product_name, o.quantity, o.total_price, o.commission_amount, o.seller_amount,
           o.status, o.refund_status, o.created_at,
           CASE
             WHEN o.refund_status = 'rembourse' THEN 'refunded'
             WHEN o.refund_status = 'a_rembourser' THEN 'refunding'
             WHEN p.status = 'envoye' OR o.escrow_released THEN 'paid'
             WHEN o.status = 'litige' THEN 'disputed'
             WHEN p.status = 'processing' THEN 'transfer'
             WHEN p.status = 'echec' THEN 'transfer_failed'
             WHEN o.status = 'livree' THEN 'available'
             ELSE 'pending'
           END AS money
    FROM public.orders o
    LEFT JOIN public.seller_payouts p ON p.order_id = o.id AND NOT p.released_for_retry
    WHERE o.seller_id = u
      -- seules les ventes reellement encaissees comptent
      AND EXISTS (SELECT 1 FROM public.payment_transactions t WHERE t.order_id = o.id AND t.status = 'successful')
  )
  SELECT jsonb_build_object(
    'available', coalesce(sum(seller_amount) FILTER (WHERE money IN ('available', 'transfer_failed')), 0),
    'pending', coalesce(sum(seller_amount) FILTER (WHERE money = 'pending'), 0),
    'disputed', coalesce(sum(seller_amount) FILTER (WHERE money = 'disputed'), 0),
    'in_transfer', coalesce(sum(seller_amount) FILTER (WHERE money = 'transfer'), 0),
    'paid', coalesce(sum(seller_amount) FILTER (WHERE money = 'paid'), 0),
    'sales', coalesce(jsonb_agg(to_jsonb(sales) ORDER BY created_at DESC), '[]'::jsonb)
  ) INTO result FROM sales;

  RETURN result || jsonb_build_object(
    'payments', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT id, order_id, amount, status, payout_reference, created_at, paid_at
        FROM public.seller_payouts WHERE seller_id = u AND order_id IS NOT NULL
        ORDER BY created_at DESC LIMIT 100) x), '[]'::jsonb),
    'disputes', coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT d.id, d.order_id, o.product_name, o.total_price, d.status, d.created_at, o.refund_status
        FROM public.disputes d JOIN public.orders o ON o.id = d.order_id
        WHERE o.seller_id = u ORDER BY d.created_at DESC LIMIT 100) x), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.get_creator_wallet(), public.get_seller_wallet() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_creator_wallet(), public.get_seller_wallet() TO authenticated;
