import { db } from '@/lib/orders';

export interface Campaign {
  id: string;
  seller_id: string;
  product_id: string | null;
  product_name: string;
  product_image: string | null;
  solo_price: number;
  group_price: number;
  min_participants: number;
  max_participants: number;
  ends_at: string;
  status: 'open' | 'succeeded' | 'failed' | 'cancelled';
  paid_count: number;
  reserved_count: number;
  my_order_id: string | null;
  my_order_status: string | null;
  my_refund_status: string | null;
}

export const campaignStatus: Record<Campaign['status'], string> = {
  open: 'En cours', succeeded: 'Objectif atteint', failed: 'Objectif non atteint', cancelled: 'Annulée',
};

const call = async <T>(name: string, params: Record<string, unknown>): Promise<T> => {
  const { data, error } = await db.rpc(name, params);
  if (error) throw new Error(error.message);
  return data as T;
};

export const listCampaigns = (mine: boolean) => call<Campaign[]>('get_group_campaigns', { p_mine: mine });
export const createCampaign = (productId: string, price: number, min: number, max: number, hours: number) =>
  call<string>('create_group_campaign', { p_product_id: productId, p_group_price: price, p_min: min, p_max: max, p_hours: hours });
export const joinCampaign = (campaignId: string, variantId: string | null, address: string, operator: string, phone: string) =>
  call<string>('join_group_campaign', { p_campaign_id: campaignId, p_variant_id: variantId, p_address: address, p_operator: operator, p_phone: phone });
export const cancelCampaign = (campaignId: string, reason: string) =>
  call<void>('cancel_group_campaign', { p_campaign_id: campaignId, p_reason: reason });
