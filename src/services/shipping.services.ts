import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { printfulConfigured } from '../utils/checkoutConfig';

const prisma = new PrismaClient();

const EVENT = 'package_shipped';

const request = async (method: 'get' | 'post', path: string, data?: unknown) => {
  if (!printfulConfigured()) throw new Error('Printful is not configured');
  const response = await axios.request({
    method,
    url: path,
    data,
    baseURL: process.env.PRINTFUL_BASE_URL,
    timeout: 20000,
    headers: { Authorization: `Bearer ${process.env.PRINTFUL_API_KEY}` },
  });
  return response.data.result;
};

const text = (value: unknown) => (value ? String(value) : null);
// Shown to customers as a link.
const webLink = (value: unknown) => (/^https?:\/\//i.test(String(value ?? '')) ? String(value) : null);
const fromUnix = (value: unknown) => (Number(value) > 0 ? new Date(Number(value) * 1000) : null);

// Printful's order status can lag behind the shipment, so count the items too.
function isFullyShipped(order: any) {
  if (order.status === 'fulfilled') return true;
  const sent = new Map<number, number>();
  for (const shipment of order.shipments) {
    if (shipment.reshipment) continue;
    for (const item of shipment.items ?? []) {
      sent.set(item.item_id, (sent.get(item.item_id) ?? 0) + item.quantity);
    }
  }
  return order.items?.length > 0 && order.items.every((item) => (sent.get(item.id) ?? 0) >= item.quantity);
}

/**
 * Copies an order's shipments from Printful and updates its status.
 * Returns the ids of the shipments Printful listed, or null if the order isn't from this store.
 */
export async function syncShipments(printfulOrderId: string): Promise<string[] | null> {
  const snapshot = await prisma.checkoutSnapshot.findFirst({ where: { printfulId: printfulOrderId } });
  const order = snapshot?.sessionId
    && await prisma.order.findUnique({ where: { stripeSessionId: snapshot.sessionId } });
  if (!order) return null;

  const remote = await request('get', `/orders/${printfulOrderId}`);
  if (String(remote?.id) !== printfulOrderId || !Array.isArray(remote.shipments)) {
    throw new Error('Unexpected order response');
  }

  for (const shipment of remote.shipments) {
    const details = {
      carrier: text(shipment.carrier),
      service: text(shipment.service),
      trackingNumber: text(shipment.tracking_number),
      trackingUrl: webLink(shipment.tracking_url),
      shippedAt: fromUnix(shipment.shipped_at) ?? fromUnix(shipment.created),
      reshipment: Boolean(shipment.reshipment),
    };
    await prisma.shipment.upsert({
      where: { printfulId: String(shipment.id) },
      update: details,
      create: { ...details, printfulId: String(shipment.id), orderId: order.id },
    });
  }

  if (remote.shipments.length) {
    // Never overwrite a status that is further along or was set by hand, such as DELIVERED.
    const shipped = isFullyShipped(remote);
    await prisma.order.updateMany({
      where: { id: order.id, status: { in: shipped ? ['PAID', 'PARTIALLY_SHIPPED'] : ['PAID'] } },
      data: { status: shipped ? 'SHIPPED' : 'PARTIALLY_SHIPPED' },
    });
  }
  return remote.shipments.map((shipment) => String(shipment.id));
}

export const webhookUrl = () => {
  const site = process.env.RENDER_EXTERNAL_URL?.replace(/\/$/, '');
  return site ? `${site}/printful-webhook` : null;
};

export type ShippingUpdates = {
  on: boolean;
  /** Another address that Printful calls now, which turning this on would replace. */
  otherUrl: string | null;
};

const describeWebhook = (config: any): ShippingUpdates => {
  const url = config?.url || null;
  const ours = url !== null && url === webhookUrl();
  return { on: ours && (config.types ?? []).includes(EVENT), otherUrl: ours ? null : url };
};

export const getShippingUpdates = async () => describeWebhook(await request('get', '/webhooks'));

/** Printful keeps one webhook address per store, so this replaces any other. */
export async function enableShippingUpdates(): Promise<ShippingUpdates> {
  const url = webhookUrl();
  if (!url) throw new Error('RENDER_EXTERNAL_URL is not set');
  const current = await request('get', '/webhooks');
  // Keep other events that already come to this server.
  const { types, params } = current?.url === url ? current : { types: [], params: undefined };
  await request('post', '/webhooks', { url, types: [...new Set([...(types ?? []), EVENT])], ...(params ? { params } : {}) });
  return getShippingUpdates();
}
