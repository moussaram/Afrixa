/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabase } from '@/integrations/supabase/client';

// Colonnes et fonctions recentes, pas encore dans les types generes.
export const db = supabase as any;

export interface Order {
  id: string;
  buyer_id: string;
  seller_id: string;
  product_name: string;
  product_image: string | null;
  variant_label: string | null;
  quantity: number;
  total_price: number;
  seller_amount: number;
  status: string;
  delivery_address: string | null;
  delivery_note: string | null;
  buyer_phone: string | null;
  buyer_note: string | null;
  cancel_reason: string | null;
  refund_status: 'a_rembourser' | 'rembourse' | null;
  escrow_released: boolean;
  auto_confirm_date: string | null;
  created_at: string;
}

export const statusLabels: Record<string, { label: string; color: string }> = {
  en_attente: { label: 'En attente de paiement', color: 'text-amber-400' },
  payee: { label: 'Payée', color: 'text-blue-400' },
  en_preparation: { label: 'En préparation', color: 'text-blue-400' },
  expediee: { label: 'Expédiée', color: 'text-violet-400' },
  livree: { label: 'Livrée', color: 'text-emerald-400' },
  terminee: { label: 'Terminée', color: 'text-emerald-500' },
  litige: { label: 'En litige', color: 'text-red-400' },
  annulee: { label: 'Annulée', color: 'text-gray-400' },
};

export const orderNumber = (id: string) => `#AFR-${id.slice(0, 8).toUpperCase()}`;

export const fcfa = (amount: number) => `${amount.toLocaleString()} FCFA`;

export const listOrders = async (column: 'buyer_id' | 'seller_id', userId: string): Promise<Order[]> => {
  const { data, error } = await db.from('orders').select('*').eq(column, userId)
    .order('created_at', { ascending: false }).limit(200);
  if (error) throw error;
  return data ?? [];
};

export const orderAction = async (orderId: string, action: 'prepare' | 'ship' | 'receive' | 'cancel' | 'dispute', note?: string) => {
  const { error } = await db.rpc('order_action', { p_order_id: orderId, p_action: action, p_note: note ?? null });
  if (error) throw new Error(error.message);
};

// Versement au vendeur (acheteur apres reception, ou moderateur apres litige).
export const releaseEscrow = async (orderId: string) => {
  const { data, error } = await supabase.functions.invoke('release-escrow', { body: { order_id: orderId } });
  if (error || data?.success === false) throw new Error('release_failed');
};
