import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { db, fcfa } from '@/lib/orders';
import { createFedaPayCheckout } from '@/lib/fedapay';
import { payoutOperators } from '@/lib/payoutOperators';
import { campaignStatus, cancelCampaign, joinCampaign, type Campaign } from '@/lib/groupBuy';
import { useAuth } from '@/contexts/useAuth';

const input = 'w-full px-3 py-2.5 rounded-xl bg-background border border-border/20 text-foreground placeholder:text-muted-foreground text-sm';
const button = 'w-full py-2.5 rounded-xl gradient-primary text-primary-foreground font-semibold text-sm disabled:opacity-50';

const remaining = (endsAt: string, now: number) => {
  const minutes = Math.floor((new Date(endsAt).getTime() - now) / 60000);
  if (minutes <= 0) return 'Clôture en cours';
  const days = Math.floor(minutes / 1440);
  return `${days ? `${days} j ` : ''}${Math.floor((minutes % 1440) / 60)} h ${minutes % 60} min`;
};

export const GroupBuyCard = ({ campaign: c, onChange }: { campaign: Campaign; onChange: () => void }) => {
  const { user } = useAuth();
  const [now, setNow] = useState(Date.now());
  const [joining, setJoining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState('');
  const [operator, setOperator] = useState('');
  const [phone, setPhone] = useState('');
  const [variants, setVariants] = useState<{ id: string; label: string; stock: number }[]>([]);
  const [variantId, setVariantId] = useState('');

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!joining || !c.product_id) return;
    db.from('product_variants').select('id, label, stock').eq('product_id', c.product_id).eq('is_active', true)
      .then(({ data }: { data: typeof variants | null }) => setVariants(data ?? []));
  }, [joining, c.product_id]);

  const isSeller = user?.id === c.seller_id;
  const participating = !!c.my_order_id && c.my_order_status !== 'annulee';
  const open = c.status === 'open' && new Date(c.ends_at).getTime() > now;
  const full = c.reserved_count >= c.max_participants;
  const progress = Math.min(100, (c.paid_count / c.min_participants) * 100);

  const pay = async (orderId: string) => {
    const checkout = await createFedaPayCheckout(orderId);
    window.location.assign(checkout.checkoutUrl);
  };

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action impossible');
    } finally {
      setBusy(false);
      onChange();
    }
  };

  const join = () => run(async () => {
    if (variants.length && !variantId) throw new Error('Choisissez une variante');
    const orderId = await joinCampaign(c.id, variantId || null, address, operator, phone);
    setJoining(false);
    await pay(orderId);
  });

  const cancel = () => {
    const reason = window.prompt('Motif d’annulation (les participants seront remboursés)');
    if (reason) void run(() => cancelCampaign(c.id, reason));
  };

  return (
    <div className="rounded-2xl bg-card/30 border border-border/20 p-3 space-y-3">
      <div className="flex gap-3">
        <img loading="lazy" src={c.product_image || '/placeholder.svg'} alt={c.product_name} className="w-20 h-20 rounded-xl object-cover" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-foreground truncate">{c.product_name}</h3>
          <p>
            <span className="text-lg font-bold text-primary">{fcfa(c.group_price)}</span>{' '}
            <span className="text-xs text-muted-foreground line-through">{fcfa(c.solo_price)}</span>
          </p>
          <p className="text-xs text-muted-foreground">{c.status === 'open' ? remaining(c.ends_at, now) : campaignStatus[c.status]}</p>
        </div>
      </div>

      <div className="space-y-1">
        <div className="h-2 rounded-full bg-muted overflow-hidden">
          <div className="h-full bg-gradient-to-r from-primary to-emerald-500" style={{ width: `${progress}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          {c.paid_count} payé(s) sur {c.min_participants} minimum · {c.max_participants - c.reserved_count} place(s) restante(s)
        </p>
      </div>

      {participating && (
        <p className="text-xs text-foreground">
          {c.my_order_status === 'en_attente' ? 'Place réservée 60 min : paiement non confirmé.' : 'Vous participez, paiement confirmé.'}{' '}
          <Link to={`/orders/${c.my_order_id}`} className="text-primary">Voir ma commande</Link>
        </p>
      )}
      {c.my_refund_status && (
        <p className="text-xs text-amber-400">{c.my_refund_status === 'rembourse' ? 'Remboursement effectué' : 'Remboursement en attente'}</p>
      )}

      {open && !isSeller && c.my_order_status === 'en_attente' && (
        <button disabled={busy} className={button} onClick={() => void run(() => pay(c.my_order_id!))}>Terminer le paiement</button>
      )}
      {open && !isSeller && !participating && !joining && (
        user
          ? <button disabled={full} className={button} onClick={() => setJoining(true)}>{full ? 'Complet' : 'Participer'}</button>
          : <Link to="/auth/login" className="block text-center text-sm text-primary">Se connecter pour participer</Link>
      )}
      {joining && !participating && (
        <div className="space-y-2">
          {variants.length > 0 && (
            <select value={variantId} onChange={(e) => setVariantId(e.target.value)} className={input}>
              <option value="">Choisir une variante</option>
              {variants.map((v) => <option key={v.id} value={v.id} disabled={v.stock < 1}>{v.label}</option>)}
            </select>
          )}
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Adresse de livraison" className={input} />
          <select value={operator} onChange={(e) => setOperator(e.target.value)} className={input}>
            <option value="">Opérateur Mobile Money</option>
            {payoutOperators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Numéro (paiement et remboursement)" className={input} />
          <p className="text-[11px] text-muted-foreground">
            Vous payez maintenant. Si le minimum n’est pas atteint à la fin, vous êtes remboursé sur ce numéro.
          </p>
          <button disabled={busy} className={button} onClick={() => void join()}>Payer {fcfa(c.group_price)}</button>
        </div>
      )}
      {open && isSeller && (
        <button disabled={busy} className="w-full py-2 rounded-xl bg-red-500/10 text-red-400 text-sm font-semibold" onClick={cancel}>
          Annuler la campagne
        </button>
      )}
    </div>
  );
};
