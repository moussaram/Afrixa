import { useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { fcfa } from '@/lib/orders';
import { createCampaign } from '@/lib/groupBuy';

interface Props {
  productId: string;
  productName: string;
  productPrice: number;
  onClose: () => void;
}

const input = 'w-full px-3 py-2.5 rounded-xl bg-card/30 border border-border/20 text-foreground text-sm';

export const CreateGroupBuyForm = ({ productId, productName, productPrice, onClose }: Props) => {
  const [price, setPrice] = useState('');
  const [min, setMin] = useState('5');
  const [max, setMax] = useState('10');
  const [hours, setHours] = useState('24');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      await createCampaign(productId, Number(price), Number(min), Number(max), Number(hours));
      toast.success('Campagne lancée');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Création impossible');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/60" onClick={onClose} />
      <div className="fixed inset-x-0 bottom-0 z-50 bg-background rounded-t-3xl max-h-[85vh] overflow-y-auto p-4 pb-8 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-foreground">Créer un achat groupé</h3>
          <button onClick={onClose} aria-label="Fermer"><X className="w-5 h-5 text-muted-foreground" /></button>
        </div>
        <p className="text-sm text-foreground">{productName} · prix normal {fcfa(productPrice)}</p>
        <label className="block text-xs text-muted-foreground">Prix de groupe (FCFA)
          <input type="number" value={price} onChange={(e) => setPrice(e.target.value)} className={input} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-muted-foreground">Participants minimum
            <input type="number" value={min} onChange={(e) => setMin(e.target.value)} className={input} />
          </label>
          <label className="text-xs text-muted-foreground">Participants maximum
            <input type="number" value={max} onChange={(e) => setMax(e.target.value)} className={input} />
          </label>
        </div>
        <label className="block text-xs text-muted-foreground">Durée
          <select value={hours} onChange={(e) => setHours(e.target.value)} className={input}>
            <option value="12">12 heures</option>
            <option value="24">24 heures</option>
            <option value="48">48 heures</option>
            <option value="168">7 jours</option>
          </select>
        </label>
        <button onClick={() => void submit()} disabled={busy} className="w-full py-3 rounded-xl gradient-primary text-primary-foreground font-semibold text-sm disabled:opacity-50">
          Lancer la campagne
        </button>
      </div>
    </>
  );
};
