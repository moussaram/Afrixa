/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/useAuth';

const client = supabase as any;

export type CreatorWalletData = {
  available: number;
  pending: number;
  total_earned: number;
  views: number;
  gifts: number;
  tips: number;
  coins: number;
  earnings: { id: string; type: string; amount: number; status: string; created_at: string }[];
  withdrawals: { id: string; amount: number; operator: string | null; phone: string; status: string; created_at: string; paid_at: string | null }[];
  purchases: { id: string; coins_amount: number; fcfa_paid: number; status: string; created_at: string }[];
};

export type MonetizationSettings = {
  tip_min_coins: number;
  tip_fcfa_per_coin: number;
  view_bonus_fcfa_per_1000: number;
  min_withdrawal_fcfa: number;
  withdrawal_daily_limit: number;
};

const WITHDRAWAL_MESSAGES: Record<string, string> = {
  insufficient_balance: 'Solde disponible insuffisant.',
  withdrawal_pending: 'Un retrait est déjà en cours de traitement.',
  withdrawal_daily_limit: 'Limite quotidienne de retraits atteinte.',
  complete_payout_profile: 'Complète ton prénom et ton nom avant de retirer.',
  payout_unavailable: 'Les retraits sont momentanément indisponibles.',
  payout_processing_failed: 'Le versement a échoué, le montant a été restitué.',
};

const readFunctionError = async (error: unknown): Promise<string> => {
  if (error && typeof error === 'object' && 'context' in error) {
    const context = (error as Record<string, unknown>).context;
    if (context instanceof Response) {
      try {
        const body: unknown = await context.clone().json();
        if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
          return body.error;
        }
      } catch {
        // Keep the generic message when the response is not JSON.
      }
    }
  }
  return error instanceof Error ? error.message : 'withdrawal_failed';
};

export const useCreatorEarnings = () => {
  const { user } = useAuth();
  const [wallet, setWallet] = useState<CreatorWalletData | null>(null);
  const [settings, setSettings] = useState<MonetizationSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user?.id) return;
    try {
      setLoading(true);
      setError(null);
      const [walletResult, settingsResult] = await Promise.all([
        client.rpc('get_creator_wallet'),
        client.rpc('get_monetization_settings'),
      ]);
      if (walletResult.error) throw walletResult.error;
      if (settingsResult.error) throw settingsResult.error;
      setWallet(walletResult.data);
      setSettings((settingsResult.data || [])[0] ?? null);
    } catch (loadError) {
      console.error('Unable to load creator earnings', loadError);
      setError('Impossible de charger le portefeuille.');
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const requestWithdrawal = useCallback(async (amount: number, operator: string, phone: string) => {
    const idempotencyKey = typeof crypto !== 'undefined' && crypto.randomUUID
      ? `withdrawal:${crypto.randomUUID()}`
      : `withdrawal:${Date.now()}`;
    const { data, error: functionError } = await supabase.functions.invoke('request-creator-withdrawal', {
      body: { amount, operator, phone, idempotency_key: idempotencyKey },
    });
    if (functionError) {
      const code = await readFunctionError(functionError);
      throw new Error(WITHDRAWAL_MESSAGES[code] ?? 'Le retrait n’a pas pu être enregistré.');
    }
    await load();
    return data as { success: boolean; pending: boolean; status: string; amount: number; message?: string };
  }, [load]);

  return { wallet, settings, loading, error, retry: load, requestWithdrawal };
};
