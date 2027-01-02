import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { orderColumns, payOrder } from '../_shared/payout.ts';
import { payGroupRefunds } from '../_shared/refunds.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// Tache planifiee : confirme les commandes expirees, puis paie les vendeurs.
const runScheduled = async (admin: ReturnType<typeof createClient>) => {
  // Secours si pg_cron n'est pas planifie pour la cloture des achats groupes.
  const { error: closeError } = await admin.rpc('close_group_campaigns');
  if (closeError) console.error('Campaign closing failed', closeError);
  const { data: summary, error } = await admin.rpc('auto_confirm_orders');
  if (error) throw error;
  // Bonus de vues de la semaine passee (sans effet si deja calcule).
  const { data: views, error: viewsError } = await admin.rpc('run_view_earnings');
  if (viewsError) console.error('View earnings run failed', viewsError);
  if (Deno.env.get('FEDAPAY_PAYOUTS_ENABLED') !== 'true') return json({ summary, views, payouts: 'disabled' });
  const refunds = await payGroupRefunds(admin).catch((refundError) => {
    console.error('Group refunds run failed', refundError);
    return null;
  });
  const { data: orders, error: claimError } = await admin.rpc('claim_orders_awaiting_payout', { p_limit: 10 });
  if (claimError) throw claimError;
  const results: unknown[] = [];
  // deno-lint-ignore no-explicit-any
  for (const order of (orders ?? []) as any[]) {
    try {
      const { body } = await payOrder(admin, order);
      results.push({ order_id: order.id, ...body });
    } catch (payError) {
      console.error('Scheduled payout failed', { orderId: order.id, error: String(payError) });
      results.push({ order_id: order.id, error: 'payout_processing_failed' });
    }
  }
  return json({ summary, refunds, results });
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRole) {
    console.error('FedaPay payout is missing server configuration');
    return json({ error: 'payout_unavailable' }, 503);
  }
  const cronSecret = req.headers.get('x-afrixa-cron-secret');
  if (cronSecret !== null) {
    const expected = Deno.env.get('ESCROW_CRON_SECRET');
    if (!expected || cronSecret !== expected) return json({ error: 'unauthorized' }, 401);
    try {
      return await runScheduled(createClient(supabaseUrl, serviceRole, {
        auth: { persistSession: false, autoRefreshToken: false },
      }));
    } catch (error) {
      console.error('Scheduled escrow run failed', error);
      return json({ error: 'scheduled_run_failed' }, 500);
    }
  }
  if (Deno.env.get('FEDAPAY_PAYOUTS_ENABLED') !== 'true') {
    return json({ error: 'seller_payouts_not_enabled_for_account' }, 503);
  }
  const authorization = req.headers.get('Authorization');
  if (!authorization) return json({ error: 'unauthorized' }, 401);

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    const buyerId = authData.user?.id;
    if (authError || !buyerId) return json({ error: 'unauthorized' }, 401);
    const body = await req.json();
    const orderId = typeof body?.order_id === 'string' ? body.order_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
      return json({ error: 'invalid_order_id' }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: order, error: orderError } = await admin.from('orders')
      .select(orderColumns)
      .eq('id', orderId).maybeSingle();
    if (orderError) throw orderError;
    // L'acheteur, ou un moderateur apres arbitrage d'un litige.
    const { data: moderator, error: moderatorError } = await admin.from('platform_admins')
      .select('user_id').eq('user_id', buyerId).maybeSingle();
    if (moderatorError) throw moderatorError;
    if (!order || (order.buyer_id !== buyerId && !moderator)) return json({ error: 'order_not_found' }, 404);
    const { body: payload, status } = await payOrder(admin, order);
    return json(payload, status);
  } catch (error) {
    console.error('FedaPay escrow payout failed', error);
    return json({ error: 'payout_processing_failed' }, 502);
  }
});
