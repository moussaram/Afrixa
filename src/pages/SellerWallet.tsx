import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Clock, Check, Phone, X, Wallet, Landmark, Smartphone, History } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { SkeletonCard } from '@/components/common/SkeletonLoader';

type LedgerEntry = { id: string; order_id: string | null; entry_type: string; amount: number; description: string; created_at: string };
type Withdrawal = { id: string; amount: number; payout_method: string; mobile_operator: string | null; mobile_phone: string | null; bank_name: string | null; bank_account_name: string | null; status: string; payout_reference: string | null; created_at: string };
const mobileOperators = [
  { id: 'mtn_open', name: 'MTN MoMo Bénin', emoji: '🟡' },
  { id: 'moov', name: 'Moov Money Bénin', emoji: '🔵' },
  { id: 'sbin', name: 'Celtis Bénin', emoji: '🟣' },
];
const formatFCFA = (n: number) => Math.round(n).toLocaleString('fr-FR').replace(/,/g, ' ');
const statusLabel: Record<string, string> = { demande: 'Demande enregistrée', processing: 'En traitement', envoye: 'Envoyé', echec: 'Échec', refuse: 'Refusé' };

const SellerWallet = () => {
  const navigate = useNavigate();
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [method, setMethod] = useState<'mobile_money' | 'bank'>('mobile_money');
  const [operator, setOperator] = useState('mtn_open');
  const [phone, setPhone] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [availableBalance, setAvailableBalance] = useState(0);
  const [pendingBalance, setPendingBalance] = useState(0);
  const [totalGains, setTotalGains] = useState(0);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [withdrawals, setWithdrawals] = useState<Withdrawal[]>([]);

  const loadWallet = useCallback(async () => {
    setLoading(true);
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error('Connectez-vous pour consulter votre portefeuille.');
      const db = supabase as any;
      const [ledgerRes, withdrawalsRes, ordersRes] = await Promise.all([
        db.from('seller_wallet_ledger').select('id, order_id, entry_type, amount, description, created_at').eq('seller_id', user.id).order('created_at', { ascending: false }).limit(100),
        db.from('seller_wallet_withdrawals').select('id, amount, payout_method, mobile_operator, mobile_phone, bank_name, bank_account_name, status, payout_reference, created_at').eq('seller_id', user.id).order('created_at', { ascending: false }).limit(100),
        supabase.from('orders').select('seller_amount, status, escrow_released').eq('seller_id', user.id),
      ]);
      if (ledgerRes.error) throw ledgerRes.error;
      if (withdrawalsRes.error) throw withdrawalsRes.error;
      if (ordersRes.error) throw ordersRes.error;
      const entries = (ledgerRes.data ?? []) as LedgerEntry[];
      setLedger(entries);
      setWithdrawals((withdrawalsRes.data ?? []) as Withdrawal[]);
      const credits = entries.filter(e => ['sale_credit', 'dispute_release'].includes(e.entry_type)).reduce((sum, e) => sum + Number(e.amount || 0), 0);
      const debits = entries.filter(e => ['withdrawal_debit', 'refund_debit', 'dispute_hold'].includes(e.entry_type)).reduce((sum, e) => sum + Number(e.amount || 0), 0);
      setTotalGains(entries.filter(e => e.entry_type === 'sale_credit').reduce((sum, e) => sum + Number(e.amount || 0), 0));
      setAvailableBalance(Math.max(0, credits - debits));
      setPendingBalance((ordersRes.data ?? []).filter(o => !o.escrow_released && ['payee', 'en_preparation', 'expediee', 'livree', 'litige'].includes(o.status)).reduce((sum, o) => sum + Number(o.seller_amount || 0), 0));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Erreur de chargement du portefeuille');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadWallet(); }, [loadWallet]);

  const handleWithdraw = async () => {
    const amount = Number(withdrawAmount);
    if (!Number.isInteger(amount) || amount < 1000) return toast.error('Le retrait minimum est de 1 000 FCFA.');
    if (amount > availableBalance) return toast.error('Solde disponible insuffisant.');
    if (method === 'mobile_money' && (phone.replace(/\D/g, '').length < 8 || !operator)) return toast.error('Renseignez un opérateur et un numéro Mobile Money valides.');
    if (method === 'bank' && (!bankName.trim() || !accountName.trim() || accountNumber.replace(/\s/g, '').length < 6)) return toast.error('Renseignez les coordonnées bancaires complètes.');
    setSubmitting(true);
    try {
      const db = supabase as any;
      const { error } = await db.rpc('request_seller_wallet_withdrawal', {
        p_amount: amount, p_method: method,
        p_mobile_operator: method === 'mobile_money' ? operator : null,
        p_mobile_phone: method === 'mobile_money' ? phone.trim() : null,
        p_bank_name: method === 'bank' ? bankName.trim() : null,
        p_bank_account_name: method === 'bank' ? accountName.trim() : null,
        p_bank_account_number: method === 'bank' ? accountNumber.trim() : null,
      });
      if (error) throw error;
      toast.success('Demande de retrait enregistrée. Le versement sera traité selon le moyen choisi.');
      setShowWithdraw(false); setWithdrawAmount('');
      await loadWallet();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Impossible de créer la demande de retrait.');
    } finally { setSubmitting(false); }
  };

  return <div className="min-h-screen bg-[#0A0A0F] pb-20">
    <header className="sticky top-0 z-40 glass border-b border-border/30"><div className="flex items-center gap-3 px-4 py-4">
      <button onClick={() => navigate(-1)} className="p-1"><ArrowLeft className="w-6 h-6 text-foreground" /></button>
      <h1 className="flex-1 text-lg font-bold text-foreground">💰 Portefeuille vendeur</h1>
    </div></header>
    <div className="px-4 py-6 space-y-4">
      <div className="p-6 rounded-2xl bg-gradient-to-br from-[#7C3AED]/20 to-[#7C3AED]/5 border border-[#7C3AED]/30 text-center">
        <p className="text-sm text-muted-foreground mb-1">Solde disponible</p>
        <p className="text-3xl font-bold text-foreground">{loading ? '…' : formatFCFA(availableBalance)} <span className="text-lg">FCFA</span></p>
        <button onClick={() => setShowWithdraw(true)} disabled={loading || availableBalance < 1000} className="mt-4 px-6 py-2.5 rounded-xl gradient-primary text-primary-foreground font-semibold text-sm disabled:opacity-50">Retirer mes gains</button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="p-4 rounded-2xl bg-[#1A1A2E] border border-border/20"><Wallet className="w-4 h-4 text-emerald-400 mb-2" /><p className="text-xs text-muted-foreground">Gains cumulés</p><p className="text-lg font-bold text-foreground">{loading ? '…' : formatFCFA(totalGains)} FCFA</p></div>
        <div className="p-4 rounded-2xl bg-[#0c1a2e] border border-[#3B82F6]/30"><Clock className="w-4 h-4 text-[#3B82F6] mb-2" /><p className="text-xs text-muted-foreground">Solde en attente</p><p className="text-lg font-bold text-[#3B82F6]">{loading ? '…' : formatFCFA(pendingBalance)} FCFA</p></div>
      </div>
      <p className="text-xs text-muted-foreground px-1">Les ventes restent en attente pendant la livraison. Le crédit intervient après la confirmation de réception par l’acheteur.</p>
      <section><h3 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2"><History className="w-4 h-4" /> Historique des gains</h3>
        {loading ? <div className="space-y-2"><SkeletonCard /><SkeletonCard /></div> : ledger.length === 0 ? <p className="text-sm text-muted-foreground text-center py-6">Aucun mouvement enregistré.</p> :
        <div className="space-y-2">{ledger.map(entry => <div key={entry.id} className="flex items-center justify-between p-3 rounded-xl bg-[#1A1A2E] border border-border/20">
          <div className="min-w-0"><p className="text-sm font-medium text-foreground truncate">{entry.description}</p><p className="text-xs text-muted-foreground">{new Date(entry.created_at).toLocaleDateString('fr-FR')} · {entry.order_id ? 'Vente' : 'Portefeuille'}</p></div>
          <p className={`text-sm font-bold ${['withdrawal_debit','refund_debit','dispute_hold'].includes(entry.entry_type) ? 'text-red-400' : 'text-emerald-400'}`}>{['withdrawal_debit','refund_debit','dispute_hold'].includes(entry.entry_type) ? '−' : '+'}{formatFCFA(entry.amount)} FCFA</p>
        </div>)}</div>}
      </section>
      <section><h3 className="text-sm font-semibold text-foreground mb-3">Historique des retraits</h3>
        {loading ? <SkeletonCard /> : withdrawals.length === 0 ? <p className="text-sm text-muted-foreground text-center py-6">Aucune demande de retrait.</p> :
        <div className="space-y-2">{withdrawals.map(w => <div key={w.id} className="flex items-center justify-between p-3 rounded-xl bg-[#1A1A2E] border border-border/20">
          <div className="min-w-0"><p className="text-sm font-medium text-foreground">{w.payout_reference || `#${w.id.slice(0,8)}`}</p><p className="text-xs text-muted-foreground">{w.payout_method === 'mobile_money' ? `${w.mobile_operator || 'Mobile Money'} · ${w.mobile_phone || ''}` : `Banque · ${w.bank_name || ''}`} · {new Date(w.created_at).toLocaleDateString('fr-FR')}</p></div>
          <div className="text-right"><p className="text-sm font-bold text-foreground">−{formatFCFA(w.amount)} FCFA</p><p className="text-[10px] text-muted-foreground flex items-center gap-1 justify-end"><Check className="w-3 h-3" />{statusLabel[w.status] || w.status}</p></div>
        </div>)}</div>}
      </section>
    </div>
    {showWithdraw && <>
      <div className="fixed inset-0 z-50 bg-black/60" onClick={() => !submitting && setShowWithdraw(false)} />
      <div className="fixed inset-x-0 bottom-0 z-50 bg-[#1A1A2E] rounded-t-[20px] animate-slide-up max-h-[90vh] overflow-y-auto">
        <div className="w-12 h-1.5 bg-muted rounded-full mx-auto mt-3" /><div className="flex items-center justify-between px-4 py-3"><h3 className="font-bold text-foreground">Demander un retrait</h3><button onClick={() => setShowWithdraw(false)} disabled={submitting} className="p-1"><X className="w-5 h-5 text-muted-foreground" /></button></div>
        <div className="px-4 pb-8 space-y-4"><div className="text-center p-3 rounded-xl bg-[#0A0A0F]"><p className="text-xs text-muted-foreground">Disponible</p><p className="text-xl font-bold text-foreground">{formatFCFA(availableBalance)} FCFA</p></div>
          <input type="number" min="1000" step="1" placeholder="Montant à retirer (minimum 1 000 FCFA)" value={withdrawAmount} onChange={e => setWithdrawAmount(e.target.value)} className="w-full p-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground placeholder:text-muted-foreground text-sm" />
          <div className="grid grid-cols-2 gap-2"><button onClick={() => setMethod('mobile_money')} className={`p-3 rounded-xl border text-sm ${method === 'mobile_money' ? 'border-primary bg-primary/5' : 'border-border/20 bg-[#0A0A0F]'}`}><Smartphone className="w-5 h-5 mx-auto mb-1" />Mobile Money</button><button onClick={() => setMethod('bank')} className={`p-3 rounded-xl border text-sm ${method === 'bank' ? 'border-primary bg-primary/5' : 'border-border/20 bg-[#0A0A0F]'}`}><Landmark className="w-5 h-5 mx-auto mb-1" />Compte bancaire</button></div>
          {method === 'mobile_money' ? <><select value={operator} onChange={e => setOperator(e.target.value)} className="w-full p-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground text-sm">{mobileOperators.map(o => <option key={o.id} value={o.id}>{o.emoji} {o.name}</option>)}</select><div className="relative"><Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" /><input type="tel" placeholder="Numéro Mobile Money" value={phone} onChange={e => setPhone(e.target.value)} className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground placeholder:text-muted-foreground text-sm" /></div></> :
          <><input type="text" placeholder="Nom de la banque" value={bankName} onChange={e => setBankName(e.target.value)} className="w-full p-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground text-sm" /><input type="text" placeholder="Nom du titulaire" value={accountName} onChange={e => setAccountName(e.target.value)} className="w-full p-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground text-sm" /><input type="text" placeholder="Numéro de compte / IBAN" value={accountNumber} onChange={e => setAccountNumber(e.target.value)} className="w-full p-3 rounded-xl bg-[#0A0A0F] border border-border/20 text-foreground text-sm" /></>}
          <p className="text-xs text-muted-foreground">La demande réserve immédiatement le montant. La référence et le statut seront actualisés pendant le traitement du versement.</p>
          <button onClick={() => void handleWithdraw()} disabled={submitting} className="w-full py-3.5 rounded-xl bg-emerald-500 text-white font-semibold text-sm disabled:opacity-50">{submitting ? 'Enregistrement…' : 'Confirmer la demande'}</button>
        </div>
      </div>
    </>}
  </div>;
};
export default SellerWallet;
