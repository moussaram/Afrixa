import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { db } from '@/lib/orders';

interface Variant { id: string; label: string; price: number | null; stock: number }

const input = 'min-w-0 px-2 py-2 rounded-lg bg-background border border-border/20 text-xs text-foreground';

export const VariantManager = ({ productId }: { productId: string }) => {
  const [variants, setVariants] = useState<Variant[]>([]);
  const [label, setLabel] = useState('');
  const [price, setPrice] = useState('');
  const [stock, setStock] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await db.from('product_variants').select('id, label, price, stock')
      .eq('product_id', productId).eq('is_active', true).order('created_at');
    if (error) toast.error('Variantes indisponibles');
    else setVariants(data ?? []);
  }, [productId]);

  useEffect(() => { void load(); }, [load]);

  const save = async (request: PromiseLike<{ error: unknown }>) => {
    const { error } = await request;
    if (error) toast.error('Enregistrement impossible (vérifie le prix et le stock)');
    await load();
  };

  const add = async () => {
    if (!label.trim()) { toast.error('Nom de la variante requis'); return; }
    await save(db.from('product_variants').insert({
      product_id: productId, label: label.trim(), price: price ? Number(price) : null, stock: Number(stock || 0),
    }));
    setLabel(''); setPrice(''); setStock('');
  };

  return (
    <div className="w-full space-y-2 pt-2 border-t border-border/20">
      {variants.map(v => (
        <div key={v.id} className="flex items-center gap-2 text-xs">
          <span className="flex-1 text-foreground">{v.label}{v.price ? ` · ${v.price.toLocaleString()} FCFA` : ''}</span>
          <span className="text-muted-foreground">Stock</span>
          <input type="number" min={0} defaultValue={v.stock} key={`${v.id}-${v.stock}`} className={`${input} w-16`}
            onBlur={e => { const next = Number(e.target.value); if (next !== v.stock) void save(db.from('product_variants').update({ stock: next }).eq('id', v.id)); }} />
          <button onClick={() => save(db.from('product_variants').update({ is_active: false }).eq('id', v.id))} className="text-destructive">Retirer</button>
        </div>
      ))}
      <div className="grid grid-cols-4 gap-1">
        <input value={label} onChange={e => setLabel(e.target.value)} placeholder="Taille M" className={input} />
        <input type="number" value={price} onChange={e => setPrice(e.target.value)} placeholder="Prix" className={input} />
        <input type="number" value={stock} onChange={e => setStock(e.target.value)} placeholder="Stock" className={input} />
        <button onClick={add} className="rounded-lg bg-primary/10 text-primary text-xs font-semibold">Ajouter</button>
      </div>
    </div>
  );
};
