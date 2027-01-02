import { useCallback, useEffect, useState } from 'react';
import { TrendingUp, Package } from 'lucide-react';
import { ProductCard } from './ProductCard';
import { ProductBottomSheet } from './ProductBottomSheet';
import { marketplaceCategories } from '@/data/mockMarketplace';
import { db } from '@/lib/orders';
import { SkeletonList } from '@/components/common/SkeletonLoader';
import { ErrorWithRetry } from '@/components/common/ErrorWithRetry';
import type { Product } from '@/types/marketplace';
import { cn } from '@/lib/utils';

export const MarketplaceContent = () => {
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [selected, setSelected] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const { data, error } = await db.from('products').select('*').eq('is_active', true)
      .order('created_at', { ascending: false }).limit(100);
    if (error) { setFailed(true); setLoading(false); return; }
    const rows = data ?? [];
    const { data: sellers } = await db.from('public_profiles').select('user_id, username, avatar_url')
      .in('user_id', [...new Set(rows.map((p: { seller_id: string }) => p.seller_id))]);
    const byId = new Map((sellers ?? []).map((s: { user_id: string }) => [s.user_id, s]));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setProducts(rows.map((p: any) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const seller = byId.get(p.seller_id) as any;
      return {
        id: p.id, name: p.name, description: p.description ?? '', price: p.price, currency: 'FCFA',
        imageUrl: p.images?.[0] ?? '/placeholder.svg', category: p.category, sellerId: p.seller_id,
        sellerName: seller?.username ? `@${seller.username}` : 'Vendeur', sellerAvatar: seller?.avatar_url ?? '',
        sellerVerified: false, stock: p.stock ?? 0, city: p.city ?? '', country: p.country ?? '',
        views: 0, sales: p.sales_count ?? 0, rating: 0, createdAt: p.created_at,
      };
    }));
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const filteredProducts = activeCategory
    ? products.filter(p => p.category.toLowerCase() === activeCategory)
    : products;

  return (
    <div className="animate-fade-in">
      {/* Categories chips */}
      <section className="px-4 py-4 border-b border-border/20">
        <div className="flex items-center gap-2 mb-3">
          <Package className="w-5 h-5 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Catégories</h2>
        </div>
        <div className="flex gap-2 overflow-x-auto hide-scrollbar pb-1">
          <button
            onClick={() => setActiveCategory(null)}
            className={cn(
              'px-4 py-2 rounded-full whitespace-nowrap text-sm font-medium transition-all',
              !activeCategory
                ? 'gradient-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground hover:text-foreground'
            )}
          >
            Tout
          </button>
          {marketplaceCategories.map(cat => (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id === activeCategory ? null : cat.id)}
              className={cn(
                'px-4 py-2 rounded-full whitespace-nowrap text-sm font-medium transition-all flex items-center gap-1.5',
                activeCategory === cat.id
                  ? 'gradient-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              )}
            >
              <span>{cat.icon}</span>
              {cat.label}
            </button>
          ))}
        </div>
      </section>

      <section className="px-4 py-4">
        <div className="flex items-center gap-2 mb-3">
          <TrendingUp className="w-5 h-5 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Produits</h2>
        </div>
        {loading ? <SkeletonList rows={4} />
          : failed ? <ErrorWithRetry onRetry={load} />
          : filteredProducts.length === 0 ? <p className="py-10 text-center text-sm text-muted-foreground">Aucun produit pour le moment.</p>
          : (
            <div className="grid grid-cols-2 gap-3">
              {filteredProducts.map(product => <ProductCard key={product.id} product={product} onView={setSelected} />)}
            </div>
          )}
      </section>
      {selected && <ProductBottomSheet product={selected} onClose={() => { setSelected(null); void load(); }} />}
    </div>
  );
};
