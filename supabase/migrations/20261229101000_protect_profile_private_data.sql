-- profiles etait lisible par tous (numero de telephone, date de naissance...).
-- La table n'est plus lisible que par son proprietaire ; les autres comptes
-- passent par la vue public_profiles, limitee aux champs publics.
DROP POLICY IF EXISTS "Profils publics accessibles a tous" ON public.profiles;
DROP POLICY IF EXISTS "profiles_owner_select" ON public.profiles;
CREATE POLICY "profiles_owner_select" ON public.profiles
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- security_invoker = false est volontaire : la vue contourne la RLS pour les
-- seules colonnes listees ici. Ne jamais y ajouter de donnee privee.
CREATE OR REPLACE VIEW public.public_profiles
WITH (security_invoker = false, security_barrier = true) AS
SELECT id, user_id, username, prenom, deuxieme_prenom, nom, avatar_url, bio,
       nationalite, nationalite_flag, profession, is_private, who_can_comment,
       who_can_message, allow_duet, allow_stitch, is_premium,
       followers_count, following_count, created_at
FROM public.profiles;

-- Les droits par defaut de Supabase rendraient la vue modifiable : on retire tout.
REVOKE ALL ON public.public_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.public_profiles TO authenticated;
