import axios from 'axios';
import { Prisma, PrismaClient } from '@prisma/client';
import { DeliveryAddress } from '../utils/deliveryAddress';

const prisma = new PrismaClient();

const RETRY_EVERY_MS = 15 * 60 * 1000;
// Older orders are left alone, so turning emails on doesn't write to past customers.
const GIVE_UP_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

export const emailsEnabled = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

const details = {
  user: true,
  guest: true,
  shipping: true,
  orderItems: { include: { product: true, variant: true } },
} satisfies Prisma.OrderInclude;
type OrderDetails = Prisma.OrderGetPayload<{ include: typeof details }>;
type ShipmentDetails = Prisma.ShipmentGetPayload<{ include: { order: { include: typeof details } } }>;
type Email = { subject: string; html: string; text: string };

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const money = (value: number) => `$${value.toFixed(2)}`;
const isTest = (order: OrderDetails) => Boolean(order.stripeSessionId?.startsWith('cs_test_'));

function orderLink(order: OrderDetails) {
  const site = (process.env.FRONTEND_URL || 'https://www.kingdup.com').replace(/\/$/, '');
  // Guests have no account page. The receipt page only needs the checkout id.
  return order.userId
    ? `${site}/account/orders/${order.id}`
    : `${site}/order-success?session_id=${order.stripeSessionId}`;
}

type Block = string | { label: string; href: string };

// The plain text version comes from the same blocks, so the two can't differ.
function render(heading: string, blocks: Block[]): Pick<Email, 'html' | 'text'> {
  const html = blocks.map((block) => typeof block === 'string'
    ? `<p style="margin:0 0 16px">${escapeHtml(block).replace(/\n/g, '<br>')}</p>`
    : `<p style="margin:0 0 24px"><a href="${escapeHtml(block.href)}" style="display:inline-block;padding:12px 20px;`
      + `background:#000;color:#fff;text-decoration:none;font-weight:bold">${escapeHtml(block.label)}</a></p>`);
  return {
    html: `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f4;color:#111;`
      + `font:16px/1.5 Arial,sans-serif"><div style="max-width:560px;margin:0 auto;padding:32px;background:#fff">`
      + `<p style="margin:0 0 24px;font-weight:bold;letter-spacing:1px">KING’D UP</p>`
      + `<h1 style="margin:0 0 16px;font-size:24px;line-height:1.25">${escapeHtml(heading)}</h1>${html.join('')}</div></body></html>`,
    text: [heading, ...blocks.map((block) => (typeof block === 'string' ? block : `${block.label}: ${block.href}`))].join('\n\n'),
  };
}

const testNote = 'This is a test order. No real payment was taken and nothing will ship.';

export function confirmationEmail(order: OrderDetails): Email {
  const items = order.orderItems.map((item) => {
    const options = [item.variant?.color, item.variant?.size].filter(Boolean).join(' / ');
    return `${item.quantity} × ${item.product.name}${options ? ` (${options})` : ''}  ${money(item.price * item.quantity)}`;
  });
  const totals = [
    order.shippingCost !== null && `Shipping  ${money(order.shippingCost)}`,
    order.tax ? `Tax  ${money(order.tax)}` : false,
    `Total  ${money(order.total)}`,
  ].filter(Boolean);
  const to = order.shipping;
  return {
    subject: `${isTest(order) ? '[Test] ' : ''}Your King’d Up order KDFU-${order.id}`,
    ...render('Thank you for your order', [
      ...(isTest(order) ? [testNote] : []),
      `We’ve received your payment for order KDFU-${order.id}. Each item is printed to order, and we’ll email you a tracking link when it ships.`,
      items.join('\n'),
      totals.join('\n'),
      ...(to ? [`Shipping to\n${[to.line1, to.line2, `${to.city}, ${to.state} ${to.zip}`, to.country].filter(Boolean).join('\n')}`] : []),
      { label: 'View your order', href: orderLink(order) },
    ]),
  };
}

export function shippedEmail(shipment: ShipmentDetails): Email {
  const { order } = shipment;
  const carrier = [shipment.carrier, shipment.trackingNumber].filter(Boolean).join(' ');
  return {
    subject: `${isTest(order) ? '[Test] ' : ''}Your King’d Up order KDFU-${order.id} has shipped`,
    ...render(shipment.reshipment ? 'A replacement is on its way' : 'Your order is on its way', [
      order.status === 'PARTIALLY_SHIPPED'
        ? `Part of order KDFU-${order.id} has shipped. We’ll email you again when the rest does.`
        : `A package from order KDFU-${order.id} has shipped.`,
      ...(carrier ? [`Tracking: ${carrier}`] : []),
      ...(shipment.trackingUrl ? [{ label: 'Track your package', href: shipment.trackingUrl }] : []),
      { label: 'View your order', href: orderLink(order) },
    ]),
  };
}

async function recipient(order: OrderDetails) {
  // Anyone can place a test order with any address, so those only go out for admins.
  if (isTest(order) && !order.user?.isAdmin) return null;
  const snapshot = order.stripeSessionId
    && await prisma.checkoutSnapshot.findUnique({ where: { sessionId: order.stripeSessionId } });
  const address = snapshot ? (snapshot.address as DeliveryAddress | null) : null;
  return address?.email ?? order.guest?.email ?? order.user?.email ?? null;
}

async function send(to: string, email: Email, key: string) {
  await axios.post('https://api.resend.com/emails', {
    from: process.env.EMAIL_FROM,
    to: [to],
    ...(process.env.EMAIL_REPLY_TO ? { reply_to: process.env.EMAIL_REPLY_TO } : {}),
    ...email,
  }, {
    timeout: 20000,
    // Resend ignores a repeat of the same key, in case the server stops before saving that it was sent.
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Idempotency-Key': key },
  });
}

async function attempt(label: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    // Never log the whole error. It holds the key and the customer's address.
    const reason = axios.isAxiosError(error) ? error.response?.status ?? error.code : 'internal';
    console.error('Order email failed', label, reason);
  }
}

async function sendAll() {
  const since = new Date(Date.now() - GIVE_UP_AFTER_MS);
  const orders = await prisma.order.findMany({
    where: {
      confirmationSentAt: null,
      createdAt: { gte: since },
      stripeSessionId: { not: null },
      status: { in: ['PAID', 'TEST_PAID', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED'] },
    },
    include: details,
    orderBy: { id: 'asc' },
  });
  for (const order of orders) {
    await attempt(`confirmation ${order.id}`, async () => {
      const to = await recipient(order);
      if (!to) return;
      await send(to, confirmationEmail(order), `kingdup-order-${order.id}`);
      await prisma.order.update({ where: { id: order.id }, data: { confirmationSentAt: new Date() } });
    });
  }

  const shipments = await prisma.shipment.findMany({
    where: { emailSentAt: null, createdAt: { gte: since } },
    include: { order: { include: details } },
    orderBy: { id: 'asc' },
  });
  for (const shipment of shipments) {
    await attempt(`shipment ${shipment.id}`, async () => {
      const to = await recipient(shipment.order);
      if (!to) return;
      await send(to, shippedEmail(shipment), `kingdup-shipment-${shipment.id}`);
      await prisma.shipment.update({ where: { id: shipment.id }, data: { emailSentAt: new Date() } });
    });
  }
}

let running: Promise<void> | null = null;
let again = false;

/** Sends every email that is due. Never throws, and only one run is active at a time. */
export function sendPendingEmails(): Promise<void> {
  if (!emailsEnabled()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await attempt('run', sendAll);
    } while (again);
  })().finally(() => { running = null; });
  return running;
}

export function startOrderEmails() {
  void sendPendingEmails();
  setInterval(() => void sendPendingEmails(), RETRY_EVERY_MS);
}
