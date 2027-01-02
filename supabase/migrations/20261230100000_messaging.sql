-- Messagerie : statuts, medias, suppression, blocage, signalement, appels, notifications.

-- 1. Messages
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS read_at timestamptz,
  ADD COLUMN IF NOT EXISTS duration double precision,
  ADD COLUMN IF NOT EXISTS client_id uuid;

CREATE TABLE IF NOT EXISTS public.message_hidden (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, message_id)
);
ALTER TABLE public.message_hidden ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Voir ses messages masques" ON public.message_hidden
  FOR SELECT USING (auth.uid() = user_id);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.message_hidden FROM anon, authenticated;

-- Blocage dans un sens ou dans l'autre.
CREATE OR REPLACE FUNCTION public.users_blocked(a uuid, b uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = a AND blocked_id = b) OR (blocker_id = b AND blocked_id = a));
$$;
REVOKE ALL ON FUNCTION public.users_blocked(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.users_blocked(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.block_status(p_other uuid)
RETURNS TABLE (i_blocked boolean, blocked_me boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_blocks WHERE blocker_id = auth.uid() AND blocked_id = p_other),
         EXISTS (SELECT 1 FROM public.user_blocks WHERE blocker_id = p_other AND blocked_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION public.block_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.block_status(uuid) TO authenticated;

-- Autre participant d'une conversation (NULL si l'utilisateur n'en fait pas partie).
CREATE OR REPLACE FUNCTION public.conversation_peer(p_conversation uuid, p_user uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN participant_1 = p_user THEN participant_2
              WHEN participant_2 = p_user THEN participant_1 END
  FROM public.conversations WHERE id = p_conversation;
$$;
REVOKE ALL ON FUNCTION public.conversation_peer(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Raison pour laquelle p_sender ne peut pas contacter l'autre (NULL si autorise).
CREATE OR REPLACE FUNCTION public.contact_refusal(p_conversation uuid, p_sender uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  peer uuid := public.conversation_peer(p_conversation, p_sender);
  pref text;
BEGIN
  IF peer IS NULL THEN RETURN 'Conversation introuvable'; END IF;
  IF public.users_blocked(p_sender, peer) THEN RETURN 'Impossible de contacter cette personne'; END IF;
  IF EXISTS (SELECT 1 FROM public.moderation_actions WHERE user_id = p_sender AND is_active
      AND action_type IN ('restrict_24h', 'ban_7days', 'ban_permanent')
      AND (expires_at IS NULL OR expires_at > now())) THEN
    RETURN 'Ton compte est restreint';
  END IF;
  -- Une personne qui t'a deja ecrit peut recevoir ta reponse.
  IF EXISTS (SELECT 1 FROM public.messages WHERE conversation_id = p_conversation
      AND sender_id = peer AND type <> 'call') THEN
    RETURN NULL;
  END IF;
  SELECT who_can_message INTO pref FROM public.profiles WHERE user_id = peer;
  IF pref = 'nobody' THEN RETURN 'Cette personne n''accepte pas les messages'; END IF;
  IF pref = 'followers' AND NOT EXISTS (SELECT 1 FROM public.follows
      WHERE follower_id = p_sender AND following_id = peer) THEN
    RETURN 'Abonne-toi pour écrire à cette personne';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.contact_refusal(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_message_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE refusal text;
BEGIN
  IF coalesce(current_setting('afrixa.system_message', true), '') = 'on'
    OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  refusal := public.contact_refusal(NEW.conversation_id, NEW.sender_id);
  IF refusal IS NOT NULL THEN RAISE EXCEPTION '%', refusal; END IF;
  IF NEW.type NOT IN ('text', 'image', 'video', 'audio') THEN
    RAISE EXCEPTION 'Type de message invalide';
  END IF;
  IF char_length(coalesce(NEW.content, '')) > 4000 THEN RAISE EXCEPTION 'Message trop long'; END IF;
  IF NEW.type = 'text' THEN
    IF btrim(coalesce(NEW.content, '')) = '' THEN RAISE EXCEPTION 'Message vide'; END IF;
    NEW.media_url := NULL;
  ELSIF NEW.media_url IS NULL
    OR NEW.media_url !~ ('^' || NEW.conversation_id || '/' || NEW.sender_id || '/[A-Za-z0-9_-]+\.[a-z0-9]+$') THEN
    RAISE EXCEPTION 'Fichier invalide';
  END IF;
  NEW.is_read := false;
  NEW.is_deleted := false;
  NEW.delivered_at := NULL;
  NEW.read_at := NULL;
  NEW.created_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_message_insert() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER enforce_message_insert BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.enforce_message_insert();

CREATE OR REPLACE FUNCTION public.message_preview(p_type text, p_content text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'image' THEN '📷 Photo' WHEN 'video' THEN '🎥 Vidéo'
    WHEN 'audio' THEN '🎤 Message vocal' ELSE left(coalesce(p_content, ''), 120) END;
$$;

CREATE OR REPLACE FUNCTION public.update_conversation_on_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  peer uuid := public.conversation_peer(NEW.conversation_id, NEW.sender_id);
  sender_name text;
BEGIN
  UPDATE public.conversations SET
    last_message = public.message_preview(NEW.type, NEW.content),
    last_message_at = NEW.created_at,
    last_sender_id = NEW.sender_id,
    unread_count_1 = unread_count_1 + (participant_1 <> NEW.sender_id)::int,
    unread_count_2 = unread_count_2 + (participant_2 <> NEW.sender_id)::int
  WHERE id = NEW.conversation_id;

  -- Les appels ont leur propre notification.
  IF NEW.type = 'call' OR peer IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.notification_settings WHERE user_id = peer AND NOT messages_enabled) THEN
    RETURN NEW;
  END IF;
  SELECT username INTO sender_name FROM public.profiles WHERE user_id = NEW.sender_id;
  DELETE FROM public.notifications
    WHERE user_id = peer AND type = 'message' AND reference_id = NEW.conversation_id AND NOT is_read;
  INSERT INTO public.notifications (user_id, title, message, type, reference_id, actor_id)
  VALUES (peer, coalesce('@' || sender_name, 'Nouveau message'),
    public.message_preview(NEW.type, NEW.content), 'message', NEW.conversation_id, NEW.sender_id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.update_conversation_on_message() FROM PUBLIC, anon, authenticated;

-- 2. Plus d'ecriture directe : tout passe par les fonctions ci-dessous.
DROP POLICY IF EXISTS "Modifier son message" ON public.messages;
DROP POLICY IF EXISTS "Voir messages de sa conversation" ON public.messages;
CREATE POLICY "Voir messages de sa conversation" ON public.messages
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id
      AND auth.uid() IN (c.participant_1, c.participant_2))
    AND NOT EXISTS (SELECT 1 FROM public.message_hidden h
      WHERE h.message_id = messages.id AND h.user_id = auth.uid())
  );
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.messages FROM anon, authenticated;
GRANT INSERT (conversation_id, sender_id, type, content, media_url, duration, client_id)
  ON public.messages TO authenticated;

DROP POLICY IF EXISTS "Modifier sa conversation" ON public.conversations;
DROP POLICY IF EXISTS "Créer une conversation" ON public.conversations;
CREATE POLICY "Créer une conversation" ON public.conversations
  FOR INSERT WITH CHECK (auth.uid() IN (participant_1, participant_2)
    AND participant_1 <> participant_2
    AND NOT public.users_blocked(participant_1, participant_2));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.conversations FROM anon, authenticated;
GRANT INSERT (participant_1, participant_2) ON public.conversations TO authenticated;

-- 3. Accuses de reception et de lecture
CREATE OR REPLACE FUNCTION public.mark_delivered()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.messages m SET delivered_at = now()
  FROM public.conversations c
  WHERE c.id = m.conversation_id AND auth.uid() IN (c.participant_1, c.participant_2)
    AND m.sender_id <> auth.uid() AND m.delivered_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION public.mark_read(p_conversation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.conversation_peer(p_conversation, auth.uid()) IS NULL THEN RETURN; END IF;
  UPDATE public.messages SET is_read = true, read_at = now(), delivered_at = coalesce(delivered_at, now())
  WHERE conversation_id = p_conversation AND sender_id <> auth.uid() AND read_at IS NULL;
  UPDATE public.conversations SET
    unread_count_1 = CASE WHEN participant_1 = auth.uid() THEN 0 ELSE unread_count_1 END,
    unread_count_2 = CASE WHEN participant_2 = auth.uid() THEN 0 ELSE unread_count_2 END
  WHERE id = p_conversation AND (unread_count_1 > 0 OR unread_count_2 > 0);
  UPDATE public.notifications SET is_read = true
  WHERE user_id = auth.uid() AND type IN ('message', 'call') AND reference_id = p_conversation AND NOT is_read;
END;
$$;

-- 4. Suppression : pour moi, ou pour tout le monde (auteur seulement).
CREATE OR REPLACE FUNCTION public.delete_message(p_message_id uuid, p_for_everyone boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m public.messages%ROWTYPE;
  peer uuid;
BEGIN
  SELECT * INTO m FROM public.messages WHERE id = p_message_id FOR UPDATE;
  peer := public.conversation_peer(m.conversation_id, auth.uid());
  IF m.id IS NULL OR peer IS NULL THEN RAISE EXCEPTION 'Message introuvable'; END IF;
  IF NOT p_for_everyone THEN
    INSERT INTO public.message_hidden VALUES (auth.uid(), m.id) ON CONFLICT DO NOTHING;
    RETURN NULL;
  END IF;
  IF m.sender_id <> auth.uid() OR m.type = 'call' THEN
    RAISE EXCEPTION 'Tu ne peux supprimer pour tous que tes messages';
  END IF;
  UPDATE public.messages SET is_deleted = true, content = NULL, media_url = NULL, duration = NULL
  WHERE id = m.id;
  UPDATE public.conversations SET last_message = 'Message supprimé'
  WHERE id = m.conversation_id AND last_message_at = m.created_at;
  UPDATE public.notifications SET message = 'Message supprimé'
  WHERE user_id = peer AND type = 'message' AND reference_id = m.conversation_id AND NOT is_read
    AND message = public.message_preview(m.type, m.content);
  -- Chemin du fichier a effacer du stockage, sauf s'il sert de preuve a un signalement.
  IF EXISTS (SELECT 1 FROM public.conversation_report_evidence e, jsonb_array_elements(e.messages) x
             WHERE x->>'media_url' = m.media_url) THEN
    RETURN NULL;
  END IF;
  RETURN m.media_url;
END;
$$;

-- 5. Signalement d'une conversation, avec copie des derniers messages.
ALTER TABLE public.content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_content_type_check CHECK (
  content_type IN ('video', 'comment', 'product', 'message', 'profile', 'user', 'live', 'story', 'ad', 'conversation'));

CREATE TABLE IF NOT EXISTS public.conversation_report_evidence (
  report_id uuid PRIMARY KEY REFERENCES public.content_reports(id) ON DELETE CASCADE,
  messages jsonb NOT NULL
);
ALTER TABLE public.conversation_report_evidence ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Preuves reservees a la moderation" ON public.conversation_report_evidence
  FOR SELECT TO authenticated USING (public.is_moderator());
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.conversation_report_evidence FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.report_conversation(p_conversation uuid, p_reason text, p_description text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  peer uuid := public.conversation_peer(p_conversation, auth.uid());
  v_report uuid;
BEGIN
  IF peer IS NULL THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 200
    OR char_length(coalesce(p_description, '')) > 500 THEN
    RAISE EXCEPTION 'Signalement invalide';
  END IF;
  IF EXISTS (SELECT 1 FROM public.content_reports WHERE reporter_id = auth.uid()
      AND content_type = 'conversation' AND content_id = p_conversation AND status = 'pending') THEN
    RAISE EXCEPTION 'Cette conversation a déjà été signalée';
  END IF;
  IF (SELECT count(*) FROM public.content_reports WHERE reporter_id = auth.uid()
      AND created_at >= date_trunc('day', now())) >= 20 THEN
    RAISE EXCEPTION 'Limite quotidienne de signalements atteinte';
  END IF;
  INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, description, status, target_user_id)
  VALUES (auth.uid(), 'conversation', p_conversation, btrim(p_reason),
    nullif(btrim(coalesce(p_description, '')), ''), 'pending', peer)
  RETURNING id INTO v_report;
  INSERT INTO public.conversation_report_evidence
  SELECT v_report, coalesce(jsonb_agg(x ORDER BY x.created_at), '[]'::jsonb)
  FROM (SELECT sender_id, type, content, media_url, created_at FROM public.messages
        WHERE conversation_id = p_conversation AND NOT is_deleted
        ORDER BY created_at DESC LIMIT 50) x;
  RETURN v_report;
END;
$$;

-- 6. Appels audio et video
CREATE TABLE IF NOT EXISTS public.calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  caller_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  callee_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('audio', 'video')),
  status text NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'accepted', 'declined', 'missed', 'cancelled', 'ended')),
  channel text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS calls_callee_idx ON public.calls(callee_id, status);
CREATE INDEX IF NOT EXISTS calls_caller_idx ON public.calls(caller_id, status);
ALTER TABLE public.calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calls REPLICA IDENTITY FULL;
CREATE POLICY "Voir ses appels" ON public.calls
  FOR SELECT USING (auth.uid() IN (caller_id, callee_id));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.calls FROM anon, authenticated;
ALTER PUBLICATION supabase_realtime ADD TABLE public.calls;

-- Termine un appel et l'inscrit dans la conversation.
CREATE OR REPLACE FUNCTION public.close_call(p_call_id uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.calls%ROWTYPE;
  seconds integer;
  label text;
BEGIN
  UPDATE public.calls SET status = p_status, ended_at = now()
  WHERE id = p_call_id AND status IN ('ringing', 'accepted')
  RETURNING * INTO c;
  IF NOT FOUND THEN RETURN; END IF;
  label := CASE c.kind WHEN 'video' THEN 'Appel vidéo' ELSE 'Appel audio' END;
  seconds := greatest(0, extract(epoch FROM (least(c.ended_at, c.last_seen_at + interval '15 seconds') - c.answered_at)))::int;
  label := label || CASE p_status
    WHEN 'ended' THEN ' · ' || (seconds / 60) || ':' || lpad((seconds % 60)::text, 2, '0')
    WHEN 'declined' THEN ' refusé'
    ELSE ' manqué' END;
  PERFORM set_config('afrixa.system_message', 'on', true);
  INSERT INTO public.messages (conversation_id, sender_id, type, content)
  VALUES (c.conversation_id, c.caller_id, 'call', label);
  PERFORM set_config('afrixa.system_message', 'off', true);
  UPDATE public.notifications SET message = label, is_read = (p_status IN ('ended', 'declined'))
  WHERE user_id = c.callee_id AND type = 'call' AND reference_id = c.conversation_id AND NOT is_read;
END;
$$;
REVOKE ALL ON FUNCTION public.close_call(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.expire_calls(p_users uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record;
BEGIN
  FOR c IN SELECT id, status FROM public.calls
    WHERE (caller_id = ANY(p_users) OR callee_id = ANY(p_users))
      AND ((status = 'ringing' AND created_at < now() - interval '45 seconds')
        OR (status = 'accepted' AND last_seen_at < now() - interval '60 seconds'))
  LOOP
    PERFORM public.close_call(c.id, CASE c.status WHEN 'ringing' THEN 'missed' ELSE 'ended' END);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_calls(uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.start_call(p_conversation uuid, p_kind text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  me uuid := auth.uid();
  peer uuid := public.conversation_peer(p_conversation, auth.uid());
  refusal text;
  v_id uuid := gen_random_uuid();
  caller_name text;
BEGIN
  IF peer IS NULL THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
  IF p_kind NOT IN ('audio', 'video') THEN RAISE EXCEPTION 'Type d''appel invalide'; END IF;
  refusal := public.contact_refusal(p_conversation, me);
  IF refusal IS NOT NULL THEN RAISE EXCEPTION '%', refusal; END IF;
  -- On ne fait pas sonner une personne avec qui on n'a jamais echange.
  IF NOT EXISTS (SELECT 1 FROM public.messages WHERE conversation_id = p_conversation
      AND sender_id = peer AND type <> 'call') THEN
    RAISE EXCEPTION 'Les appels s''ouvrent après une réponse de cette personne';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(least(me, peer)::text || greatest(me, peer)::text));
  PERFORM public.expire_calls(ARRAY[me, peer]);
  IF EXISTS (SELECT 1 FROM public.calls WHERE status IN ('ringing', 'accepted')
      AND (caller_id IN (me, peer) OR callee_id IN (me, peer))) THEN
    RAISE EXCEPTION 'Ligne occupée';
  END IF;
  INSERT INTO public.calls (id, conversation_id, caller_id, callee_id, kind, channel)
  VALUES (v_id, p_conversation, me, peer, p_kind, 'call-' || replace(v_id::text, '-', ''));
  SELECT username INTO caller_name FROM public.profiles WHERE user_id = me;
  INSERT INTO public.notifications (user_id, title, message, type, reference_id, actor_id)
  VALUES (peer, coalesce('@' || caller_name, 'Appel entrant'),
    CASE p_kind WHEN 'video' THEN 'Appel vidéo entrant' ELSE 'Appel audio entrant' END,
    'call', p_conversation, me);
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.answer_call(p_call_id uuid, p_accept boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.calls%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.calls WHERE id = p_call_id FOR UPDATE;
  IF NOT FOUND OR c.callee_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Appel introuvable'; END IF;
  IF c.status <> 'ringing' OR c.created_at < now() - interval '45 seconds'
    OR public.users_blocked(c.caller_id, c.callee_id) THEN
    RAISE EXCEPTION 'Cet appel est terminé';
  END IF;
  IF p_accept THEN
    UPDATE public.calls SET status = 'accepted', answered_at = now(), last_seen_at = now() WHERE id = c.id;
  ELSE
    PERFORM public.close_call(c.id, 'declined');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.end_call(p_call_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.calls%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.calls WHERE id = p_call_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR auth.uid() NOT IN (c.caller_id, c.callee_id) THEN
    RAISE EXCEPTION 'Appel introuvable';
  END IF;
  PERFORM public.close_call(c.id, CASE
    WHEN c.status = 'accepted' THEN 'ended'
    WHEN auth.uid() = c.callee_id THEN 'declined'
    WHEN c.created_at < now() - interval '40 seconds' THEN 'missed'
    ELSE 'cancelled' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.call_heartbeat(p_call_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.calls SET last_seen_at = now()
  WHERE id = p_call_id AND status = 'accepted' AND auth.uid() IN (caller_id, callee_id);
$$;

-- Un blocage coupe aussitot l'appel en cours.
CREATE OR REPLACE FUNCTION public.close_calls_on_block()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record;
BEGIN
  FOR c IN SELECT id, status FROM public.calls WHERE status IN ('ringing', 'accepted')
    AND ((caller_id = NEW.blocker_id AND callee_id = NEW.blocked_id)
      OR (caller_id = NEW.blocked_id AND callee_id = NEW.blocker_id))
  LOOP
    PERFORM public.close_call(c.id, CASE c.status WHEN 'accepted' THEN 'ended' ELSE 'cancelled' END);
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.close_calls_on_block() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER close_calls_on_block AFTER INSERT ON public.user_blocks
  FOR EACH ROW EXECUTE FUNCTION public.close_calls_on_block();

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['mark_delivered()', 'mark_read(uuid)', 'delete_message(uuid, boolean)',
    'report_conversation(uuid, text, text)', 'start_call(uuid, text)', 'answer_call(uuid, boolean)',
    'end_call(uuid)', 'call_heartbeat(uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END;
$$;

-- 7. Presence et frappe : invisibles entre personnes bloquees.
DROP POLICY IF EXISTS "Présence visible par tous" ON public.user_presence;
CREATE POLICY "Présence visible par tous" ON public.user_presence
  FOR SELECT TO authenticated USING (NOT public.users_blocked(auth.uid(), user_id));

DROP POLICY IF EXISTS "Voir indicateur frappe" ON public.typing_indicators;
CREATE POLICY "Voir indicateur frappe" ON public.typing_indicators
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id
      AND auth.uid() IN (c.participant_1, c.participant_2))
    AND NOT public.users_blocked(auth.uid(), user_id));
CREATE POLICY "Ecrire son indicateur de frappe" ON public.typing_indicators
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.conversations c
    WHERE c.id = conversation_id AND auth.uid() IN (c.participant_1, c.participant_2)));

-- 8. Fichiers prives : lisibles par les deux participants et la moderation.
CREATE OR REPLACE FUNCTION public.can_access_chat_file(p_name text, p_write boolean)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  conversation uuid;
BEGIN
  IF split_part(p_name, '/', 1) !~ '^[0-9a-f-]{36}$' THEN RETURN false; END IF;
  conversation := split_part(p_name, '/', 1)::uuid;
  IF p_write THEN
    RETURN split_part(p_name, '/', 2) = auth.uid()::text
      AND public.contact_refusal(conversation, auth.uid()) IS NULL;
  END IF;
  RETURN public.conversation_peer(conversation, auth.uid()) IS NOT NULL OR coalesce(public.is_moderator(), false);
END;
$$;
REVOKE ALL ON FUNCTION public.can_access_chat_file(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_chat_file(text, boolean) TO authenticated;

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('chat-media', 'chat-media', false, 26214400,
      ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime',
            'audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/aac', 'audio/wav'])
    ON CONFLICT (id) DO NOTHING;
    EXECUTE $p$CREATE POLICY "Envoyer un fichier de discussion" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'chat-media' AND public.can_access_chat_file(name, true))$p$;
    EXECUTE $p$CREATE POLICY "Lire un fichier de discussion" ON storage.objects FOR SELECT TO authenticated
      USING (bucket_id = 'chat-media' AND public.can_access_chat_file(name, false))$p$;
    EXECUTE $p$CREATE POLICY "Effacer son fichier de discussion" ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'chat-media' AND split_part(name, '/', 2) = auth.uid()::text)$p$;
  END IF;
END;
$$;
