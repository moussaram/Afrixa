-- Moderation automatique des videos (fonction moderate-video).
-- Accepte -> publie ; viole les regles -> refuse ; doute -> file des moderateurs.
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS moderation_reason text,
  ADD COLUMN IF NOT EXISTS moderation_report jsonb,
  ADD COLUMN IF NOT EXISTS moderation_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS moderation_locked_until timestamptz;

-- Reserve une video a analyser. moderation_report non nul = deja analysee
-- (cas douteux en attente d'un humain).
CREATE OR REPLACE FUNCTION public.claim_video_for_moderation()
RETURNS SETOF public.videos
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.videos SET moderation_locked_until = now() + interval '10 minutes'
  WHERE id = (
    SELECT id FROM public.videos
    WHERE moderation_status = 'pending'
      AND moderation_report IS NULL
      AND moderation_attempts < 5
      AND cloudflare_uid IS NOT NULL
      AND (cloudflare_status = 'ready'
        OR (cloudflare_status IN ('uploading', 'processing') AND created_at > now() - interval '24 hours'))
      AND (moderation_locked_until IS NULL OR moderation_locked_until < now())
    ORDER BY moderation_locked_until NULLS FIRST, created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING *;
$$;

-- Applique la decision, sauf si le texte a change pendant l'analyse.
CREATE OR REPLACE FUNCTION public.apply_video_moderation(
  p_video_id uuid, p_decision text, p_reason text, p_report jsonb,
  p_title text, p_description text, p_location text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner uuid;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected', 'review') THEN
    RAISE EXCEPTION 'Decision invalide';
  END IF;

  PERFORM set_config('afrixa.video_review_writer', 'on', true);
  UPDATE public.videos
  SET moderation_status = CASE WHEN p_decision = 'review' THEN 'pending' ELSE p_decision END,
      is_published = (p_decision = 'approved'),
      moderation_reason = p_reason,
      moderation_report = p_report,
      moderation_locked_until = NULL
  WHERE id = p_video_id
    AND moderation_status = 'pending'
    AND title IS NOT DISTINCT FROM p_title
    AND description IS NOT DISTINCT FROM p_description
    AND location_name IS NOT DISTINCT FROM p_location
    AND (p_decision <> 'approved' OR cloudflare_status = 'ready')
  RETURNING user_id INTO v_owner;
  PERFORM set_config('afrixa.video_review_writer', 'off', true);

  IF v_owner IS NULL THEN
    UPDATE public.videos SET moderation_locked_until = NULL WHERE id = p_video_id;
    RETURN false;
  END IF;

  IF p_decision <> 'review' THEN
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (
      v_owner,
      CASE WHEN p_decision = 'approved' THEN 'Vidéo publiée' ELSE 'Vidéo refusée' END,
      CASE WHEN p_decision = 'approved' THEN 'Ta vidéo est en ligne.'
           ELSE 'Ta vidéo ne respecte pas les règles : ' || coalesce(p_reason, 'contenu interdit') END,
      'info'
    );
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_video_for_moderation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_video_moderation(uuid, text, text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_video_for_moderation() TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_video_moderation(uuid, text, text, jsonb, text, text, text) TO service_role;

-- Un titre ou une description modifie apres validation repart en analyse ;
-- les champs de moderation restent inaccessibles aux clients.
CREATE OR REPLACE FUNCTION public.reset_moderation_on_text_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('afrixa.video_review_writer', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.moderation_reason := NULL;
    NEW.moderation_report := NULL;
    NEW.moderation_attempts := 0;
    NEW.moderation_locked_until := NULL;
    RETURN NEW;
  END IF;
  IF NEW.moderation_reason IS DISTINCT FROM OLD.moderation_reason
    OR NEW.moderation_report IS DISTINCT FROM OLD.moderation_report
    OR NEW.moderation_attempts IS DISTINCT FROM OLD.moderation_attempts
    OR NEW.moderation_locked_until IS DISTINCT FROM OLD.moderation_locked_until THEN
    RAISE EXCEPTION 'La moderation des videos est geree par Afrixa';
  END IF;
  IF OLD.moderation_status = 'approved'
    AND (NEW.title IS DISTINCT FROM OLD.title
      OR NEW.description IS DISTINCT FROM OLD.description
      OR NEW.location_name IS DISTINCT FROM OLD.location_name) THEN
    NEW.moderation_status := 'pending';
    NEW.is_published := false;
    NEW.moderation_report := NULL;
    NEW.moderation_reason := NULL;
    NEW.moderation_attempts := 0;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.reset_moderation_on_text_change() FROM PUBLIC, anon, authenticated;

-- Prefixe "z_" : s'execute apres enforce_video_publish_integrity.
DROP TRIGGER IF EXISTS z_reset_moderation_on_text_change ON public.videos;
CREATE TRIGGER z_reset_moderation_on_text_change
  BEFORE INSERT OR UPDATE ON public.videos
  FOR EACH ROW EXECUTE FUNCTION public.reset_moderation_on_text_change();

-- La file des moderateurs affiche le motif du doute.
DROP FUNCTION IF EXISTS public.list_pending_videos(integer);
CREATE FUNCTION public.list_pending_videos(p_limit integer DEFAULT 20)
RETURNS TABLE (
  id uuid, title text, description text, username text, hls_url text,
  thumbnail_url text, cloudflare_status text, created_at timestamptz, moderation_reason text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  RETURN QUERY
  SELECT v.id, v.title::text, v.description::text, p.username::text, v.hls_url::text,
         v.thumbnail_url::text, v.cloudflare_status::text, v.created_at, v.moderation_reason
  FROM public.videos AS v
  LEFT JOIN public.profiles AS p ON p.user_id = v.user_id
  WHERE v.moderation_status = 'pending' AND v.cloudflare_status <> 'error'
    -- seulement ce qui demande un humain : doute, ou analyse en echec repete
    AND (v.moderation_report IS NOT NULL OR v.moderation_attempts >= 5)
  ORDER BY v.created_at
  LIMIT least(greatest(coalesce(p_limit, 20), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_pending_videos(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_pending_videos(integer) TO authenticated;
