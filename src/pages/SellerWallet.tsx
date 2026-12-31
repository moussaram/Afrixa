import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Save } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { db, fcfa, orderNumber } from '@/lib/orders';
import { payoutOperators } from '@/lib/payoutOperators';
import { SkeletonCard } from '@/components/common/SkeletonLoader';

interface Sale {
  id: string; product_name: string; quantity: number; total_price: number; commission_amount: number;
  seller_amount: number; money: string; created_at: string;
}
interface Payment { id: string; order_id: string; amount: number; status: string; payout_reference: string | null; created_at: string; paid_at: string | null }
interface Dispute { id: string; order_id: string; product_name: string; total_price: number; status: string; refund_status: string | null; created_at: string }
interface Wallet {
  available: number; pending: number; disputed: number; in_transfer: number; paid: number;
  sales: Sale[]; payments: Payment[]; disputes: Dispute[];
}

const MONEY: Record<string, string> = {
  pending: 'En attente de réception', available: 'Disponible', transfer: 'Versement en cours',
  transfer_failed: 'Versement à relancer', paid: 'Versé', disputed: 'Bloqué (litige)',
  refunding: 'Remboursement en cours', refunded: 'Remboursé à l’acheteur',
};
const PAYMENT: Record<string, string> = { processing: 'En cours', envoye: 'Envoyé', echec: 'Échoué', demande: 'En validation' };
const TABS = [['sales', 'Ventes'], ['payments', 'Paiements'], ['disputes', 'Litiges']] as const;
const day = (value: string) => new Date(value).toLocaleDateString('fr-FR');
const input = 'w-full p-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground placeholder:text-muted-foreground text-sm';

const Row = ({ title, detail, right }: { title: string; detail: string; right: string }) => (
  <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#1A1A2E] border border-border/20">
    <div className="min-w-0">
      <p className="text-sm font-medium text-foreground truncate">{title}</p>
      <p className="text-xs text-muted-foreground">{detail}</p>
    </div>
    <p className="shrink-0 text-sm font-bold text-emerald-400">{right}</p>
  </div>
);

const SellerWallet = () => {
  const navigate = useNavigate();
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('sales');
  const [failed, setFailed] = useState(false);
  const [method, setMethod] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return setFailed(true);
    const [walletResult, profile] = await Promise.all([
      db.rpc('get_seller_wallet'),
      supabase.from('profiles').select('numero_mobile, numero_mobile_operateur').eq('user_id', user.id).maybeSingle(),
    ]);
    setMethod(profile.data?.numero_mobile_operateur ?? '');
    setPhone(profile.data?.numero_mobile ?? '');
    if (walletResult.error) return setFailed(true);
    setWallet(walletResult.data);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!method) return toast.error('Choisissez votre opérateur de versement');
    if (phone.replace(/\D/g, '').length < 8) return toast.error('Numéro de versement invalide');
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = user
      ? await supabase.from('profiles').update({ numero_mobile: phone.trim(), numero_mobile_operateur: method }).eq('user_id', user.id)
      : { error: new Error() };
    setSaving(false);
    if (error) return toast.error('Impossible d’enregistrer les coordonnées');
    toast.success('Coordonnées de versement enregistrées');
  };

  return (
    <div className="min-h-screen bg-[#0A0A0F] pb-20">
      <header className="sticky top-0 z-40 glass border-b border-border/30">
        <div className="flex items-center gap-3 px-4 py-4">
          <button onClick={() => navigate(-1)} className="p-1" aria-label="Retour">
            <ArrowLeft className="w-6 h-6 text-foreground" />
          </button>
          <h1 className="flex-1 text-lg font-bold text-foreground">💰 Portefeuille vendeur</h1>
        </div>
      </header>

      <div className="px-4 py-6 space-y-4">
        {failed && <button onClick={() => void load()} className="w-full text-sm text-destructive">Erreur de chargement. Réessayer</button>}
        {!wallet && !failed && <><SkeletonCard /><SkeletonCard /></>}
        {wallet && <>
          <div className="p-6 rounded-2xl bg-[#7C3AED]/10 border border-[#7C3AED]/30 text-center">
            <p className="text-sm text-muted-foreground mb-1">Solde disponible (réception confirmée)</p>
            <p className="text-3xl font-bold text-foreground">{fcfa(wallet.available)}</p>
            <p className="text-xs text-muted-foreground mt-2">Versé automatiquement sur votre Mobile Money.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {([['En attente', wallet.pending], ['Bloqué (litiges)', wallet.disputed], ['Versement en cours', wallet.in_transfer], ['Total versé', wallet.paid]] as const).map(([label, value]) => (
              <div key={label} className="p-3 rounded-2xl bg-[#1A1A2E] border border-border/20">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-base font-bold text-foreground">{fcfa(value)}</p>
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            {TABS.map(([id, label]) => (
              <button key={id} onClick={() => setTab(id)} className={`flex-1 py-2 rounded-xl text-sm font-semibold ${tab === id ? 'gradient-primary text-primary-foreground' : 'bg-[#1A1A2E] text-muted-foreground'}`}>
                {label} ({wallet[id].length})
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {wallet[tab].length === 0 && <p className="text-sm text-muted-foreground text-center py-6">Rien pour le moment</p>}
            {tab === 'sales' && wallet.sales.map((s) => (
              <Row key={s.id} title={`${s.product_name} × ${s.quantity}`}
                detail={`${orderNumber(s.id)} · ${day(s.created_at)} · commission ${fcfa(s.commission_amount)} · ${MONEY[s.money] ?? s.money}`}
                right={fcfa(s.seller_amount)} />
            ))}
            {tab === 'payments' && wallet.payments.map((p) => (
              <Row key={p.id} title={p.payout_reference ?? orderNumber(p.order_id)}
                detail={`${orderNumber(p.order_id)} · ${day(p.paid_at ?? p.created_at)} · ${PAYMENT[p.status] ?? p.status}`}
                right={fcfa(p.amount)} />
            ))}
            {tab === 'disputes' && wallet.disputes.map((d) => (
              <Row key={d.id} title={d.product_name}
                detail={`${orderNumber(d.order_id)} · ${day(d.created_at)} · ${d.refund_status === 'rembourse' ? 'Remboursé' : d.refund_status === 'a_rembourser' ? 'À rembourser' : d.status}`}
                right={fcfa(d.total_price)} />
            ))}
            {tab === 'disputes' && <Link to="/orders" className="block text-center text-sm text-primary">Répondre depuis mes commandes</Link>}
          </div>
        </>}

        <section className="rounded-2xl bg-[#1A1A2E] border border-border/20 p-4 space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Coordonnées pour recevoir vos versements</h2>
          <select value={method} onChange={(e) => setMethod(e.target.value)} className={input}>
            <option value="">Choisir un opérateur</option>
            {payoutOperators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Numéro Mobile Money" className={input} />
          <button onClick={() => void save()} disabled={saving} className="w-full py-3 rounded-xl gradient-primary text-primary-foreground font-semibold text-sm disabled:opacity-50">
            <Save className="w-4 h-4 inline mr-2" />{saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </section>
      </div>
    </div>
  );
};

export default SellerWallet;
