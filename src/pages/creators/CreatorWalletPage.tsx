import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { toast } from '@/hooks/use-toast';
import { CreatorWallet } from '@/components/creators/CreatorWallet';
import { formatFCFA } from '@/lib/creatorFormatters';
import { useCreatorEarnings } from '@/hooks/useCreatorEarnings';
import { CreatorPageShell } from './CreatorPageShell';

const WITHDRAWAL_STATUS: Record<string, string> = {
  demande: 'En cours de validation',
  processing: 'Versement en cours',
  envoye: 'Versé',
  echec: 'Échec du versement',
};

const EARNING_TYPE: Record<string, string> = {
  views_bonus: 'Rémunération des vues',
  gift_received: 'Cadeau virtuel reçu',
  tip_received: 'Pourboire reçu',
  subscription_revenue: 'Revenus d’abonnement',
};

const EARNING_STATUS: Record<string, string> = {
  pending: 'En cours de validation',
  confirmed: 'Confirmé',
  paid: 'Versé',
};

const CreatorWalletPage = () => {
  const { wallet, earnings, withdrawals, settings, loading, error, loadingMoreEarnings, hasMoreEarnings, loadMoreEarnings, requestWithdrawal } = useCreatorEarnings();
  const [open, setOpen] = useState(false);
  const [operator, setOperator] = useState('');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const minimum = settings?.min_withdrawal_fcfa ?? 5000;
  const fcfaPerCoin = settings?.tip_fcfa_per_coin ?? 5;
  const totalEarned = Number(wallet?.total_earned ?? 0);
  const coinEquivalent = fcfaPerCoin > 0 ? Math.floor(totalEarned / fcfaPerCoin) : 0;

  const openWithdrawal = () => {
    setAmount(String(minimum));
    setOpen(true);
  };

  const submitWithdrawal = async () => {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < minimum || !Number.isInteger(value)) {
      toast({ title: 'Retrait impossible', description: `Le minimum de retrait est de ${formatFCFA(minimum)}.`, variant: 'destructive' });
      return;
    }
    if (value > Number(wallet?.balance ?? 0)) {
      toast({ title: 'Retrait impossible', description: 'Le montant demandé dépasse les gains actuellement retirables.', variant: 'destructive' });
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
        description: result.message ?? 'Ta demande de versement est en cours de traitement.',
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
    <CreatorPageShell title="Portefeuille Créateur" subtitle="Tes gains de création, leur équivalent en Coins et tes retraits">
      {loading ? (
        <Skeleton className="h-32 rounded-2xl bg-[#2D2D4E]" />
      ) : (
        <>
          <CreatorWallet totalEarned={totalEarned} coinEquivalent={coinEquivalent} />
          {error && <p className="text-sm text-destructive">{error}</p>}

          <div className="space-y-2">
            <Button className="w-full bg-[#7C3AED] hover:bg-[#6D28D9] sm:w-auto" onClick={openWithdrawal}>
              Retirer mes gains
            </Button>
            <p className="text-xs text-[#9CA3AF]">
              Retrait minimum : {formatFCFA(minimum)} · maximum {settings?.withdrawal_daily_limit ?? 3} demandes par jour.
            </p>
          </div>

          <section className="rounded-2xl border border-white/10 bg-[#1A1A2E] p-4">
            <h2 className="mb-4 font-bold text-white">Historique des retraits</h2>
            <div className="space-y-3">
              {withdrawals.length === 0 ? (
                <p className="text-sm text-[#9CA3AF]">Aucun retrait enregistré pour le moment.</p>
              ) : (
                withdrawals.map((withdrawal) => (
                  <div key={withdrawal.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/5 p-3">
                    <div>
                      <p className="text-sm font-semibold text-white">{formatFCFA(withdrawal.amount)}</p>
                      <p className="text-xs text-[#9CA3AF]">
                        {new Date(withdrawal.created_at).toLocaleString('fr-FR')} · {withdrawal.operator ?? 'Mobile Money'} · {withdrawal.phone_masked}
                      </p>
                      {withdrawal.payout_reference && <p className="mt-1 text-xs text-[#9CA3AF]">Référence : {withdrawal.payout_reference}</p>}
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-[#10B981]">
                      {WITHDRAWAL_STATUS[withdrawal.status] ?? withdrawal.status}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-white/10 bg-[#1A1A2E] p-4">
            <h2 className="mb-4 font-bold text-white">Historique des gains</h2>
            <div className="space-y-3">
              {earnings.length === 0 ? (
                <p className="text-sm text-[#9CA3AF]">Aucun gain enregistré pour le moment.</p>
              ) : (
                earnings.map((earning) => (
                  <div key={earning.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/5 p-3">
                    <div>
                      <p className="text-sm font-semibold text-white">{EARNING_TYPE[earning.type] ?? earning.type}</p>
                      <p className="text-xs text-[#9CA3AF]">
                        {new Date(earning.created_at).toLocaleString('fr-FR')} · {EARNING_STATUS[earning.status] ?? earning.status}
                      </p>
                    </div>
                    <p className="shrink-0 font-bold text-[#10B981]">{formatFCFA(earning.amount)}</p>
                  </div>
                ))
              )}
            </div>
            {hasMoreEarnings && (
              <Button variant="outline" className="mt-4 w-full" onClick={() => void loadMoreEarnings()} disabled={loadingMoreEarnings}>
                {loadingMoreEarnings ? 'Chargement…' : 'Afficher plus de gains'}
              </Button>
            )}
          </section>
        </>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border-white/10 bg-[#1A1A2E] text-white">
          <DialogHeader>
            <DialogTitle>Retirer mes gains</DialogTitle>
            <DialogDescription>
              Retrait minimum : {formatFCFA(minimum)}. Le montant sera vérifié par le système avant enregistrement.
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
              <SelectItem value="mtn_open">MTN Mobile Money</SelectItem>
              <SelectItem value="moov">Moov Money</SelectItem>
              <SelectItem value="wave_ci">Wave Côte d’Ivoire</SelectItem>
              <SelectItem value="orange_ci">Orange Money Côte d’Ivoire</SelectItem>
              <SelectItem value="wave_sn">Wave Sénégal</SelectItem>
              <SelectItem value="orange_sn">Orange Money Sénégal</SelectItem>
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
