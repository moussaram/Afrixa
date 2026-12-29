-- L'historique d'une commande est ecrit uniquement par les triggers
-- (SECURITY DEFINER) : un acheteur ou vendeur ne peut plus l'inventer.
DROP POLICY IF EXISTS "System can insert timeline entries" ON public.order_timeline;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.order_timeline FROM PUBLIC, anon, authenticated;
