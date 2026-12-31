import { useState } from 'react';
import { Link } from 'react-router-dom';
import { payoutOperators } from '@/lib/payoutOperators';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { toast } from '@/hooks/use-toast';
import { VirtualGifts } from '@/components/creators/VirtualGifts';
import { formatFCFA } from '@/lib/creatorFormatters';
import { useCreatorEarnings } from '@/hooks/useCreatorEarnings';
import { CreatorPageShell } from './CreatorPageShell';

const WITHDRAWAL_STATUS: Record<string, string> = {
  demande: 'En cours de validation',
  processing: 'Versement en cours',
  envoye: 'Versé',
  echec: 'Échoué, montant restitué',
};
const EARNING_TYPE: Record<string, string> = {
  views_bonus: 'Revenus des vues',
  gift_received: 'Cadeau virtuel reçu',
  tip_received: 'Pourboire reçu',
  subscription_revenue: 'Abonnement',
};
const EARNING_STATUS: Record<string, string> = { pending: 'En attente de validation', confirmed: 'Confirmé' };
const PURCHASE_STATUS: Record<string, string> = {
  pending: 'En attente', processing: 'En cours', completed: 'Crédité', failed: 'Échoué', cancelled: 'Annulé', refunded: 'Remboursé',
};
const day = (value: string) => new Date(value).toLocaleDateString('fr-FR');

const Card = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-2xl border border-white/10 bg-[#1A1A2E] p-4">
    <p className="text-xs text-[#9CA3AF]">{label}</p>
    <p className="mt-1 text-lg font-bold text-white">{value}</p>
  </div>
);

const History = ({ title, empty, rows }: {
  title: string;
  empty: string;
  rows: { id: string; title: string; detail: string; right: string }[];
}) => (
  <section className="rounded-2xl border border-white/10 bg-[#1A1A2E] p-4">
    <h2 className="mb-4 font-bold text-white">{title}</h2>
    <div className="space-y-3">
      {rows.length === 0 ? <p className="text-sm text-[#9CA3AF]">{empty}</p> : rows.map((row) => (
        <div key={row.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/5 p-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">{row.title}</p>
            <p className="text-xs text-[#9CA3AF]">{row.detail}</p>
          </div>
          <span className="shrink-0 text-sm font-bold text-[#10B981]">{row.right}</span>
        </div>
      ))}
    </div>
  </section>
);

const CreatorWalletPage = () => {
  const { wallet, settings, loading, error, requestWithdrawal } = useCreatorEarnings();
  const [open, setOpen] = useState(false);
  const [operator, setOperator] = useState('');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const minimum = settings?.min_withdrawal_fcfa ?? 5000;

  const openWithdrawal = () => {
    setAmount(String(minimum));
    setOpen(true);
  };

  const submitWithdrawal = async () => {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < minimum) {
      toast({ title: 'Retrait impossible', description: `Le minimum de retrait est de ${formatFCFA(minimum)}.`, variant: 'destructive' });
      return;
    }
    if (value > (wallet?.available ?? 0)) {
      toast({ title: 'Retrait impossible', description: 'Le montant dépasse ton solde disponible.', variant: 'destructive' });
      return;
    }
    if (!operator || phone.replace(/\D/g, '').length < 8) {
      toast({ title: 'Information manquante', description: 'Choisis un opérateur et renseigne un numéro valide.', variant: 'destructive' });
      return;
    }
    setSubmitting(true);
    try {
      const result = await requestWithdrawal(value, operator, phone);
      setOpen(false);
      toast({
        title: result.pending ? 'Retrait enregistré' : 'Retrait envoyé',
        description: result.message ?? 'Ton versement est en cours de traitement.',
      });
    } catch (withdrawalError) {
      toast({
        title: 'Retrait impossible',
        description: withdrawalError instanceof Error ? withdrawalError.message : 'Réessaie plus tard.',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <CreatorPageShell title="Portefeuille Créateur" subtitle="Gains, retraits et historique">
      {loading ? (
        <Skeleton className="h-32 rounded-2xl bg-[#2D2D4E]" />
      ) : (
        <>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="grid grid-cols-2 gap-3">
            <Card label="Disponible au retrait" value={formatFCFA(wallet?.available ?? 0)} />
            <Card label="En attente" value={formatFCFA(wallet?.pending ?? 0)} />
            <Card label="Revenus des vues" value={formatFCFA(wallet?.views ?? 0)} />
            <Card label="Cadeaux virtuels reçus" value={formatFCFA(wallet?.gifts ?? 0)} />
            <Card label="Pourboires" value={formatFCFA(wallet?.tips ?? 0)} />
            <Card label="Total des gains" value={formatFCFA(wallet?.total_earned ?? 0)} />
          </div>
          <Button className="w-full bg-[#7C3AED] hover:bg-[#6D28D9] sm:w-auto" onClick={openWithdrawal}>
            Retirer mes gains
          </Button>
          <p className="text-xs text-[#9CA3AF]">
            Minimum {formatFCFA(minimum)} · {settings?.withdrawal_daily_limit ?? 3} retraits par jour maximum.
          </p>

          <section className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#1A1A2E] p-4">
            <div>
              <p className="text-xs text-[#9CA3AF]">Mes coins pour offrir des cadeaux</p>
              <p className="text-lg font-bold text-white">{wallet?.coins ?? 0} coins</p>
            </div>
            <Button asChild className="bg-[#7C3AED]"><Link to="/coins">Acheter des coins</Link></Button>
          </section>

          <VirtualGifts />

          <History title="Historique des gains" empty="Aucun gain pour le moment." rows={(wallet?.earnings ?? []).map((e) => ({
            id: e.id,
            title: EARNING_TYPE[e.type] ?? e.type,
            detail: `${day(e.created_at)} · ${EARNING_STATUS[e.status] ?? e.status}`,
            right: formatFCFA(e.amount),
          }))} />
          <History title="Historique des retraits" empty="Aucun retrait demandé." rows={(wallet?.withdrawals ?? []).map((w) => ({
            id: w.id,
            title: WITHDRAWAL_STATUS[w.status] ?? w.status,
            detail: `${day(w.created_at)} · ${w.operator ?? 'Mobile Money'} · ${w.phone}`,
            right: formatFCFA(w.amount),
          }))} />
          <History title="Achats de coins" empty="Aucun achat." rows={(wallet?.purchases ?? []).map((p) => ({
            id: p.id,
            title: `${p.coins_amount} coins`,
            detail: `${day(p.created_at)} · ${PURCHASE_STATUS[p.status] ?? p.status}`,
            right: formatFCFA(p.fcfa_paid),
          }))} />
        </>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border-white/10 bg-[#1A1A2E] text-white">
          <DialogHeader>
            <DialogTitle>Retirer mes gains</DialogTitle>
            <DialogDescription>
              Minimum {formatFCFA(minimum)} · disponible {formatFCFA(wallet?.available ?? 0)}.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={amount}
            onChange={(event) => setAmount(event.target.value.replace(/[^\d]/g, ''))}
            placeholder="Montant en FCFA"
            inputMode="numeric"
          />
          <Select value={operator} onValueChange={setOperator}>
            <SelectTrigger><SelectValue placeholder="Opérateur Mobile Money" /></SelectTrigger>
            <SelectContent>
              {payoutOperators.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Numéro de retrait" inputMode="tel" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Annuler</Button>
            <Button className="bg-[#7C3AED]" onClick={() => void submitWithdrawal()} disabled={submitting}>
              {submitting ? 'Envoi…' : 'Confirmer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CreatorPageShell>
  );
};

export default CreatorWalletPage;
