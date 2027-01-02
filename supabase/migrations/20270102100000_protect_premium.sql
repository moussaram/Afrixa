-- Un compte pouvait s'attribuer Premium en modifiant sa propre ligne profiles.
-- Premium et les compteurs ne sont plus ecrits que par le serveur.
CREATE OR REPLACE FUNCTION public.enforce_profile_counters_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Serveur (service_role), SQL Editor et taches planifiees : aucun role client.
  IF coalesce(auth.role(), '') NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_premium := false;
    NEW.premium_expires_at := NULL;
    NEW.followers_count := 0;
    NEW.following_count := 0;
    RETURN NEW;
  END IF;

  IF NEW.is_premium IS DISTINCT FROM OLD.is_premium
    OR NEW.premium_expires_at IS DISTINCT FROM OLD.premium_expires_at THEN
    RAISE EXCEPTION 'Premium est gere par Afrixa';
  END IF;

  IF coalesce(current_setting('afrixa.counter_writer', true), '') <> 'on'
    AND (NEW.followers_count IS DISTINCT FROM OLD.followers_count
      OR NEW.following_count IS DISTINCT FROM OLD.following_count) THEN
    RAISE EXCEPTION 'Les compteurs de profil sont geres par Afrixa';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_profile_counters_integrity ON public.profiles;
CREATE TRIGGER enforce_profile_counters_integrity
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_profile_counters_integrity();

-- A controler une fois : les comptes Premium existants n'ont pas ete payes
-- (aucun paiement Premium n'existe encore). Pour les lister puis les retirer :
--   select user_id, premium_expires_at from public.profiles where is_premium;
--   update public.profiles set is_premium = false, premium_expires_at = null where is_premium;
