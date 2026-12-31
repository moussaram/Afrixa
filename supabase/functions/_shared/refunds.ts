// Remboursement automatique des participants d'un achat groupe (virement Mobile Money).
import { fedapayRequest, getFedaPayEntity } from './fedapay.ts';

const countries: Record<string, { iso: string; dial: string }> = {
  mtn_open: { iso: 'BJ', dial: '229' }, moov: { iso: 'BJ', dial: '229' }, sbin: { iso: 'BJ', dial: '229' },
  mtn_ci: { iso: 'CI', dial: '225' }, moov_ci: { iso: 'CI', dial: '225' }, wave_ci: { iso: 'CI', dial: '225' }, orange_ci: { iso: 'CI', dial: '225' },
  moov_tg: { iso: 'TG', dial: '228' }, togocel: { iso: 'TG', dial: '228' },
  'orange-bf': { iso: 'BF', dial: '226' }, moov_bf: { iso: 'BF', dial: '226' },
  mtn_open_gn: { iso: 'GN', dial: '224' },
  wave_sn: { iso: 'SN', dial: '221' }, orange_sn: { iso: 'SN', dial: '221' },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const payGroupRefunds = async (admin: any) => {
  const { data: refunds, error } = await admin.rpc('claim_group_refunds', { p_limit: 20 });
  if (error) throw error;
  let sent = 0;
  for (const refund of refunds ?? []) {
    // Avant le demarrage du virement, un echec est definitif : un moderateur rembourse a la main.
    let started = false;
    try {
      const { data: profile } = await admin.from('profiles').select('prenom, nom').eq('user_id', refund.buyer_id).maybeSingle();
      const { data: auth } = await admin.auth.admin.getUserById(refund.buyer_id);
      const country = countries[refund.operator];
      if (!country || !auth?.user?.email) throw new Error('refund_details_unavailable');
      const digits = String(refund.phone).replace(/\D/g, '');
      const number = digits.startsWith(country.dial) ? `+${digits}` : `+${country.dial}${digits}`;
      const response = await fedapayRequest('/payouts', {
        method: 'POST',
        body: JSON.stringify({
          description: `Afrixa ${refund.payout_reference}`,
          amount: Number(refund.amount),
          currency: { iso: 'XOF' },
          mode: refund.operator,
          customer: {
            firstname: profile?.prenom?.trim() || 'Client',
            lastname: profile?.nom?.trim() || 'Afrixa',
            email: auth.user.email,
            phone_number: { number, country: country.iso },
          },
          custom_metadata: { order_id: refund.order_id, payout_reference: refund.payout_reference },
        }),
      });
      const payout = getFedaPayEntity(response);
      const payoutId = String(payout?.id ?? '');
      if (!/^\d{1,32}$/.test(payoutId) || Number(payout?.amount) !== Number(refund.amount)) throw new Error('invalid_payout');
      const { error: saveError } = await admin.from('order_refunds')
        .update({ fedapay_transfer_id: payoutId, fedapay_response: response }).eq('order_id', refund.order_id);
      if (saveError) throw saveError;
      started = true;
      await fedapayRequest('/payouts/start', { method: 'PUT', body: JSON.stringify({ payouts: [{ id: Number(payoutId) }] }) });
      sent += 1;
    } catch (refundError) {
      console.error('Group refund failed', { orderId: refund.order_id, started, error: String(refundError) });
      // Apres le demarrage, l'issue est inconnue : on reste en cours jusqu'au webhook.
      if (!started) await admin.from('order_refunds').update({ status: 'failed' }).eq('order_id', refund.order_id);
    }
  }
  return { claimed: refunds?.length ?? 0, sent };
};
