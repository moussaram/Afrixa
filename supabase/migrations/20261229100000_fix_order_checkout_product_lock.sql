-- Les commandes echouaient avec "Product is unavailable" : le trigger lit le
-- produit avec FOR SHARE, verrou que les RLS de products reservent au vendeur.
-- SECURITY DEFINER laisse le trigger verrouiller la ligne ; auth.uid() et
-- auth.role() continuent de designer l'appelant.
ALTER FUNCTION public.enforce_order_checkout_integrity() SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.enforce_order_checkout_integrity() FROM PUBLIC, anon, authenticated;
