-- Systeme de sons : droits, favoris, signalements, association aux videos,
-- usages reels et classement.

ALTER TABLE public.sounds
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'blocked')),
  ADD COLUMN IF NOT EXISTS license_type text NOT NULL DEFAULT 'own_creation'
    CHECK (license_type IN ('original', 'own_creation', 'royalty_free', 'licensed')),
  ADD COLUMN IF NOT EXISTS license_proof text,
  ADD COLUMN IF NOT EXISTS rights_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS allow_reuse boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS moderation_reason text,
  ADD COLUMN IF NOT EXISTS moderation_report jsonb,
  ADD COLUMN IF NOT EXISTS moderation_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS moderation_locked_until timestamptz;

ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS sound_volume integer NOT NULL DEFAULT 100 CHECK (sound_volume BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS allow_sound_reuse boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS videos_sound_idx ON public.videos(sound_id);
CREATE UNIQUE INDEX IF NOT EXISTS sounds_one_original_per_video ON public.sounds(source_video_id) WHERE type = 'original';

CREATE TABLE IF NOT EXISTS public.sound_favorites (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sound_id uuid NOT NULL REFERENCES public.sounds(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, sound_id)
);
ALTER TABLE public.sound_favorites ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sound_favorites_owner" ON public.sound_favorites FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
GRANT SELECT, INSERT, DELETE ON public.sound_favorites TO authenticated;
GRANT ALL ON public.sound_favorites TO service_role;

CREATE TABLE IF NOT EXISTS public.sound_reports (
  sound_id uuid NOT NULL REFERENCES public.sounds(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 5 AND 500),
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sound_id, reporter_id)
);
ALTER TABLE public.sound_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sound_reports_insert" ON public.sound_reports FOR INSERT
  WITH CHECK (auth.uid() = reporter_id AND resolved = false);
GRANT INSERT ON public.sound_reports TO authenticated;
GRANT ALL ON public.sound_reports TO service_role;

-- Droits d'acces
DROP POLICY IF EXISTS "sounds_public_select" ON public.sounds;
CREATE POLICY "sounds_select" ON public.sounds FOR SELECT USING (status = 'approved' OR creator_id = auth.uid());
CREATE POLICY "sounds_owner_insert" ON public.sounds FOR INSERT WITH CHECK (creator_id = auth.uid());
CREATE POLICY "sounds_owner_update" ON public.sounds FOR UPDATE USING (creator_id = auth.uid()) WITH CHECK (creator_id = auth.uid());
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sounds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sounds TO anon, authenticated;
GRANT INSERT (title, artist, category, type, audio_url, duration, creator_id, license_type, license_proof, rights_accepted_at, allow_reuse)
  ON public.sounds TO authenticated;
GRANT UPDATE (allow_reuse) ON public.sounds TO authenticated;

-- Un son envoye par un utilisateur : droits declares, puis analyse.
CREATE OR REPLACE FUNCTION public.enforce_sound_upload()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('afrixa.sound_writer', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.type NOT IN ('music', 'effect') OR NEW.license_type NOT IN ('own_creation', 'royalty_free') THEN
    RAISE EXCEPTION 'Type de son ou de licence non autorise';
  END IF;
  IF NEW.rights_accepted_at IS NULL THEN
    RAISE EXCEPTION 'Tu dois certifier avoir les droits sur ce son';
  END IF;
  IF NEW.license_type = 'royalty_free' AND char_length(btrim(coalesce(NEW.license_proof, ''))) < 10 THEN
    RAISE EXCEPTION 'Indique la source et la licence du son libre de droits';
  END IF;
  IF char_length(btrim(coalesce(NEW.title, ''))) NOT BETWEEN 2 AND 80 THEN
    RAISE EXCEPTION 'Titre du son invalide';
  END IF;
  IF NEW.audio_url !~ ('/storage/v1/object/public/sounds/' || auth.uid()::text || '/[A-Za-z0-9._-]+$') THEN
    RAISE EXCEPTION 'Fichier audio invalide';
  END IF;
  IF NEW.duration IS NULL OR NEW.duration < 1 OR NEW.duration > 600 THEN
    RAISE EXCEPTION 'Duree du son invalide';
  END IF;
  NEW.rights_accepted_at := now();
  NEW.status := 'pending';
  NEW.source_video_id := NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER enforce_sound_upload BEFORE INSERT ON public.sounds
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sound_upload();

-- Un son original n'est disponible que tant que sa video reste publique.
CREATE OR REPLACE FUNCTION public.sound_is_available(s public.sounds)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.status = 'approved' AND (s.type <> 'original' OR EXISTS (
    SELECT 1 FROM public.videos v WHERE v.id = s.source_video_id AND v.is_published
      AND v.moderation_status = 'approved' AND v.privacy = 'public' AND NOT v.hidden_by_reports));
$$;
REVOKE ALL ON FUNCTION public.sound_is_available(public.sounds) FROM PUBLIC, anon, authenticated;

-- Association video <-> son
CREATE OR REPLACE FUNCTION public.enforce_video_sound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.sounds%ROWTYPE;
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('afrixa.video_review_writer', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.sound_id IS NOT DISTINCT FROM OLD.sound_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.moderation_status = 'approved' THEN
    RAISE EXCEPTION 'Le son d''une video publiee ne peut plus changer';
  END IF;
  IF NEW.sound_id IS NOT NULL THEN
    SELECT * INTO s FROM public.sounds WHERE id = NEW.sound_id;
    IF NOT FOUND OR NOT public.sound_is_available(s) OR NOT (s.allow_reuse OR s.creator_id = auth.uid()) THEN
      RAISE EXCEPTION 'Ce son n''est pas disponible';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_video_sound() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER enforce_video_sound BEFORE INSERT OR UPDATE ON public.videos
  FOR EACH ROW EXECUTE FUNCTION public.enforce_video_sound();

-- Chaque video publique publiee a un son identifie : sinon son propre "son original".
CREATE OR REPLACE FUNCTION public.create_original_sound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text;
  v_sound uuid;
BEGIN
  IF NEW.sound_id IS NULL AND NEW.moderation_status = 'approved' AND NEW.is_published
    AND NEW.privacy = 'public' AND coalesce(NEW.hls_url, '') <> '' THEN
    SELECT username INTO v_name FROM public.profiles WHERE user_id = NEW.user_id;
    PERFORM set_config('afrixa.sound_writer', 'on', true);
    INSERT INTO public.sounds (title, artist, audio_url, duration, type, creator_id, source_video_id,
      status, license_type, allow_reuse)
    VALUES ('Son original', '@' || coalesce(v_name, 'utilisateur'), NEW.hls_url, NEW.duration, 'original',
      NEW.user_id, NEW.id, 'approved', 'original', NEW.allow_sound_reuse)
    ON CONFLICT (source_video_id) WHERE type = 'original' DO UPDATE SET audio_url = excluded.audio_url
    RETURNING id INTO v_sound;
    PERFORM set_config('afrixa.sound_writer', 'off', true);
    NEW.sound_id := v_sound;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.create_original_sound() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER zz_create_original_sound BEFORE INSERT OR UPDATE ON public.videos
  FOR EACH ROW EXECUTE FUNCTION public.create_original_sound();

-- Bibliotheque, recherche, classement et identification.
-- p_filter : popular | recent | favorites | mine | review
CREATE OR REPLACE FUNCTION public.list_sounds(
  p_filter text DEFAULT 'popular', p_search text DEFAULT NULL,
  p_sound_id uuid DEFAULT NULL, p_limit integer DEFAULT 50
)
RETURNS TABLE (
  id uuid, title text, artist text, type text, category text, audio_url text, duration double precision,
  status text, license_type text, license_proof text, allow_reuse boolean, creator_id uuid,
  moderation_reason text, reports text, uses_total bigint, uses_week bigint, is_favorite boolean, available boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  me uuid := auth.uid();
  moderator boolean := coalesce(public.is_moderator(), false);
  pattern text := '%' || replace(replace(replace(btrim(coalesce(p_search, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%';
BEGIN
  IF p_filter = 'review' AND NOT moderator THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  RETURN QUERY
  SELECT s.id, s.title, s.artist, s.type, s.category,
    CASE WHEN public.sound_is_available(s) OR s.creator_id = me OR moderator THEN s.audio_url END,
    s.duration, s.status, s.license_type,
    CASE WHEN s.creator_id = me OR moderator THEN s.license_proof END,
    s.allow_reuse, s.creator_id,
    CASE WHEN s.creator_id = me OR moderator THEN s.moderation_reason END,
    CASE WHEN moderator THEN (SELECT string_agg(r.reason, ' | ') FROM public.sound_reports r
                              WHERE r.sound_id = s.id AND NOT r.resolved) END,
    u.total, u.week,
    EXISTS (SELECT 1 FROM public.sound_favorites f WHERE f.sound_id = s.id AND f.user_id = me),
    public.sound_is_available(s)
  FROM public.sounds s
  CROSS JOIN LATERAL (
    SELECT count(*) AS total, count(*) FILTER (WHERE v.created_at > now() - interval '7 days') AS week
    FROM public.videos v
    WHERE v.sound_id = s.id AND v.is_published AND v.moderation_status = 'approved'
      AND v.privacy = 'public' AND NOT v.hidden_by_reports
  ) u
  WHERE (p_sound_id IS NULL OR s.id = p_sound_id)
    AND (btrim(coalesce(p_search, '')) = '' OR s.title ILIKE pattern OR s.artist ILIKE pattern OR s.category ILIKE pattern)
    AND CASE
      WHEN p_sound_id IS NOT NULL THEN public.sound_is_available(s) OR s.creator_id = me OR moderator
      WHEN p_filter = 'mine' THEN s.creator_id = me
      WHEN p_filter = 'favorites' THEN public.sound_is_available(s)
        AND EXISTS (SELECT 1 FROM public.sound_favorites f WHERE f.sound_id = s.id AND f.user_id = me)
      WHEN p_filter = 'review' THEN
        (s.status = 'pending' AND (s.moderation_report IS NOT NULL OR s.moderation_attempts >= 5))
        OR EXISTS (SELECT 1 FROM public.sound_reports r WHERE r.sound_id = s.id AND NOT r.resolved)
      ELSE public.sound_is_available(s) AND (s.allow_reuse OR s.creator_id = me)
    END
  ORDER BY
    CASE WHEN p_filter = 'popular' THEN u.week END DESC NULLS LAST,
    CASE WHEN p_filter = 'popular' THEN u.total END DESC NULLS LAST,
    s.created_at DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_sounds(text, text, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_sounds(text, text, uuid, integer) TO anon, authenticated;

-- Son d'une video (pour le lecteur). blocked = l'audio doit etre coupe.
CREATE OR REPLACE FUNCTION public.video_sound(p_video_id uuid)
RETURNS TABLE (id uuid, title text, artist text, audio_url text, is_original boolean, volume integer, blocked boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.title, s.artist,
    CASE WHEN public.sound_is_available(s) THEN s.audio_url END,
    s.source_video_id IS NOT DISTINCT FROM v.id,
    v.sound_volume,
    s.status = 'blocked'
  FROM public.videos v JOIN public.sounds s ON s.id = v.sound_id
  WHERE v.id = p_video_id
    AND (v.user_id = auth.uid() OR (v.is_published AND v.moderation_status = 'approved'
         AND public.can_view_creator_content(v.user_id, v.privacy)));
$$;
REVOKE ALL ON FUNCTION public.video_sound(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.video_sound(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.moderate_sound(p_sound_id uuid, p_decision text, p_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT coalesce(public.is_moderator(), false) THEN
    RAISE EXCEPTION 'Acces reserve aux moderateurs';
  END IF;
  IF p_decision NOT IN ('approved', 'blocked') THEN
    RAISE EXCEPTION 'Decision invalide';
  END IF;
  UPDATE public.sounds SET status = p_decision, moderation_reason = p_reason WHERE id = p_sound_id;
  UPDATE public.sound_reports SET resolved = true WHERE sound_id = p_sound_id;
END;
$$;
REVOKE ALL ON FUNCTION public.moderate_sound(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.moderate_sound(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_sound_for_moderation()
RETURNS SETOF public.sounds
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.sounds SET moderation_locked_until = now() + interval '10 minutes'
  WHERE id = (
    SELECT id FROM public.sounds
    WHERE status = 'pending' AND moderation_report IS NULL AND moderation_attempts < 5
      AND (moderation_locked_until IS NULL OR moderation_locked_until < now())
    ORDER BY moderation_locked_until NULLS FIRST, created_at
    FOR UPDATE SKIP LOCKED LIMIT 1
  )
  RETURNING *;
$$;
REVOKE ALL ON FUNCTION public.claim_sound_for_moderation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sound_for_moderation() TO service_role;

-- Videos deja publiees : leur attribuer un son original.
UPDATE public.videos SET updated_at = updated_at
WHERE sound_id IS NULL AND is_published AND moderation_status = 'approved';

-- Stockage des fichiers audio (10 Mo), chacun dans son dossier.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('sounds', 'sounds', true, 10485760, ARRAY['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/ogg'])
    ON CONFLICT (id) DO NOTHING;
    EXECUTE $p$CREATE POLICY "sounds_upload_own_folder" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'sounds' AND (storage.foldername(name))[1] = auth.uid()::text)$p$;
  END IF;
END;
$$;
