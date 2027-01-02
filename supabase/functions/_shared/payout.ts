// Versement FedaPay au vendeur d'une commande livree (fonds gardes en attente).
import { fedapayRequest, getFedaPayEntity } from './fedapay.ts';

const result = (body: Record<string, unknown>, status = 200) => ({ body, status });

const payoutCountries: Record<string, { iso: string; dial: string }> = {
  mtn_open: { iso: 'BJ', dial: '229' }, moov: { iso: 'BJ', dial: '229' }, sbin: { iso: 'BJ', dial: '229' },
  mtn_ci: { iso: 'CI', dial: '225' }, moov_ci: { iso: 'CI', dial: '225' }, wave_ci: { iso: 'CI', dial: '225' }, orange_ci: { iso: 'CI', dial: '225' },
  moov_tg: { iso: 'TG', dial: '228' }, togocel: { iso: 'TG', dial: '228' },
  'orange-bf': { iso: 'BF', dial: '226' }, moov_bf: { iso: 'BF', dial: '226' },
  mtn_open_gn: { iso: 'GN', dial: '224' },
  wave_sn: { iso: 'SN', dial: '221' }, orange_sn: { iso: 'SN', dial: '221' },
};

const normalizePhone = (phone: string, dialCode: string) => {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith(dialCode)) return `+${digits}`;
  return `+${dialCode}${digits.replace(/^0+/, '')}`;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const payOrder = async (admin: any, order: any) => {
  if (order.status !== 'livree') return result({ error: 'order_not_delivered' }, 409);
  if (order.escrow_released) return result({ error: 'escrow_already_released' }, 409);

  const { data: tx, error: txError } = await admin.from('payment_transactions')
    .select('id, amount, seller_amount, currency, status, escrow_status')
    .eq('order_id', order.id).eq('status', 'successful').maybeSingle();
  if (txError) throw txError;
  if (!tx || tx.escrow_status !== 'held' || tx.currency !== 'XOF'
    || Number(tx.seller_amount) !== Number(order.seller_amount)) {
    return result({ error: 'verified_payment_not_available' }, 409);
  }

  const { data: sellerProfile, error: sellerProfileError } = await admin.from('profiles')
    .select('prenom, nom, numero_mobile, numero_mobile_operateur')
    .eq('user_id', order.seller_id).maybeSingle();
  if (sellerProfileError) throw sellerProfileError;
  const mode = sellerProfile?.numero_mobile_operateur ?? '';
  const payoutCountry = payoutCountries[mode];
  if (!sellerProfile?.numero_mobile || !payoutCountry) {
    return result({ error: 'seller_payout_details_unavailable' }, 422);
  }
  const { data: sellerAuth, error: sellerAuthError } = await admin.auth.admin.getUserById(order.seller_id);
  if (sellerAuthError) throw sellerAuthError;
  const seller = sellerAuth.user;
  const email = seller?.email;
  const firstname = sellerProfile.prenom?.trim();
  const lastname = sellerProfile.nom?.trim();
  if (!email || !firstname || !lastname) return result({ error: 'seller_profile_incomplete' }, 422);

  const payoutReference = `AFR-PAYOUT-${order.id.replaceAll('-', '')}`;
  const { data: existing, error: existingError } = await admin.from('seller_payouts')
    .select('id, status, payout_reference, fedapay_transfer_id')
    .eq('payout_reference', payoutReference).maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    if (existing.status === 'envoye') return result({ success: true, pending: false, reference: payoutReference, duplicate: true });
    return result({ success: false, pending: true, error: 'payout_requires_review' }, 409);
  }

  const { data: payout, error: claimError } = await admin.from('seller_payouts').insert({
    seller_id: order.seller_id,
    order_id: order.id,
    amount: Number(order.seller_amount),
    operator: mode,
    phone: sellerProfile.numero_mobile,
    status: 'processing',
    payout_reference: payoutReference,
  }).select('id').single();
  if (claimError) {
    if (claimError.code === '23505') return result({ error: 'payout_already_processing' }, 409);
    throw claimError;
  }

  const providerResponse = await fedapayRequest('/payouts', {
    method: 'POST',
    body: JSON.stringify({
      description: `Afrixa ${payoutReference}`,
      amount: Number(order.seller_amount),
      currency: { iso: 'XOF' },
      mode,
      customer: {
        firstname,
        lastname,
        email,
        phone_number: {
          number: normalizePhone(sellerProfile.numero_mobile, payoutCountry.dial),
          country: payoutCountry.iso,
        },
      },
      custom_metadata: { order_id: order.id, payout_reference: payoutReference },
    }),
  });
  const providerPayout = getFedaPayEntity(providerResponse);
  const payoutId = String(providerPayout?.id ?? '');
  if (!/^\d{1,32}$/.test(payoutId) || Number(providerPayout?.amount) !== Number(order.seller_amount)) {
    console.error('FedaPay returned an invalid payout object', { localPayoutId: payout.id });
    return result({ success: false, pending: true, error: 'payout_status_unknown' }, 202);
  }
  const { error: savePayoutError } = await admin.from('seller_payouts').update({
    fedapay_transfer_id: payoutId,
    fedapay_transfer_ref: payoutReference,
    fedapay_response: providerResponse,
  }).eq('id', payout.id).eq('status', 'processing');
  if (savePayoutError) throw savePayoutError;

  try {
    await fedapayRequest('/payouts/start', {
      method: 'PUT',
      body: JSON.stringify({ payouts: [{ id: Number(payoutId) }] }),
    });
  } catch (error) {
    console.error('FedaPay payout start result requires reconciliation', { payoutId, error });
    return result({ success: false, pending: true, reference: payoutReference, error: 'payout_status_unknown' }, 202);
  }
  return result({ success: true, pending: true, reference: payoutReference });
};

export const orderColumns = 'id, buyer_id, seller_id, seller_amount, commission_amount, payment_operator, status, escrow_released';
