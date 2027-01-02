-- Aucune action ne passait une video en 'approved' : le fil restait vide.
-- Ajout d'une file de validation reservee aux moderateurs (platform_admins).

-- Le trigger d'integrite accepte la decision prise par moderate_video().
CREATE OR REPLACE FUNCTION public.enforce_video_publish_integrity()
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
    NEW.moderation_status := 'pending';
    NEW.is_published := false;
    NEW.cloudflare_status := 'uploading';
    RETURN NEW;
  END IF;

  IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status THEN
    RAISE EXCEPTION 'La moderation des videos est geree par Afrixa';
  END IF;

  IF NEW.cloudflare_status IS DISTINCT FROM OLD.cloudflare_status
    OR NEW.cloudflare_uid IS DISTINCT FROM OLD.cloudflare_uid
    OR NEW.hls_url IS DISTINCT FROM OLD.hls_url
    OR NEW.thumbnail_url IS DISTINCT FROM OLD.thumbnail_url THEN
    RAISE EXCEPTION 'Le traitement video est gere par Afrixa';
  END IF;

  IF NEW.is_published = true AND OLD.is_published = false THEN
    IF OLD.cloudflare_status <> 'ready' THEN
      RAISE EXCEPTION 'Une video doit etre prete avant publication';
    END IF;
    IF coalesce(OLD.moderation_status, 'pending') = 'rejected' THEN
      RAISE EXCEPTION 'Une video refusee ne peut pas etre publiee';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_video_publish_integrity() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_pending_videos(p_limit integer DEFAULT 20)
RETURNS TABLE (
  id uuid, title text, description text, username text, hls_url text,
  thumbnail_url text, cloudflare_status text, created_at timestamptz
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
         v.thumbnail_url::text, v.cloudflare_status::text, v.created_at
  FROM public.videos AS v
  LEFT JOIN public.profiles AS p ON p.user_id = v.user_id
  WHERE v.moderation_status = 'pending' AND v.cloudflare_status <> 'error'
  -- les videos pretes d'abord, pour que les envois bloques ne masquent pas la file
  ORDER BY (v.cloudflare_status = 'ready') DESC, v.created_at
  LIMIT least(greatest(coalesce(p_limit, 20), 1), 100);
END;
$$;

CREATE OR REPLACE FUNCTION public.moderate_video(p_video_id uuid, p_decision text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision invalide';
  END IF;

  SELECT cloudflare_status INTO v_status
  FROM public.videos
  WHERE id = p_video_id AND moderation_status = 'pending'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Video introuvable ou deja traitee';
  END IF;
  IF p_decision = 'approved' AND v_status IS DISTINCT FROM 'ready' THEN
    RAISE EXCEPTION 'La video n''est pas encore prete';
  END IF;

  PERFORM set_config('afrixa.video_review_writer', 'on', true);
  UPDATE public.videos
  SET moderation_status = p_decision,
      is_published = (p_decision = 'approved')
  WHERE id = p_video_id;
  PERFORM set_config('afrixa.video_review_writer', 'off', true);
END;
$$;

REVOKE ALL ON FUNCTION public.list_pending_videos(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.moderate_video(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_pending_videos(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.moderate_video(uuid, text) TO authenticated;
