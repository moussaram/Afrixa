-- Un avis n'est accepte que de l'acheteur, pour le vendeur de SA commande,
-- une fois celle-ci livree.
DROP POLICY IF EXISTS "Buyers can create reviews" ON public.reviews;
CREATE POLICY "Buyers can create reviews"
  ON public.reviews FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = buyer_id
    AND EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = reviews.order_id
        AND o.buyer_id = auth.uid()
        AND o.seller_id = reviews.seller_id
        AND o.status IN ('livree', 'terminee')
    )
  );

-- Un seul avis par commande. Des doublons deja presents ne sont pas supprimes
-- automatiquement : l'index est alors ignore avec un avertissement.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.reviews GROUP BY order_id HAVING count(*) > 1) THEN
    RAISE WARNING 'Avis en double : nettoyer public.reviews puis creer reviews_one_per_order';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS reviews_one_per_order ON public.reviews (order_id);
  END IF;
END;
$$;
