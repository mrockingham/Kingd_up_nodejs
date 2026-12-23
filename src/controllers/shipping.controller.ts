import { Request, Response } from 'express';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { enableShippingUpdates, getShippingUpdates, syncShipments } from '../services/shipping.services';
import { emailsEnabled } from '../services/email.services';
import { sendPendingEmails } from '../services/orderEmails.services';

const prisma = new PrismaClient();

// An axios error holds the Printful key in its headers. Never log one whole.
const describe = (error: unknown) =>
  axios.isAxiosError(error)
    ? `${error.config?.url} ${error.response?.status ?? error.code}`
    : error instanceof Error ? error.message : 'unknown error';

const isId = (value: unknown) => /^[1-9]\d{0,17}$/.test(String(value ?? ''));

// Printful doesn't sign these calls, so nothing in the body is trusted. It only says which
// order to read back from Printful.
export const handlePrintfulWebhook = async (req: Request, res: Response) => {
  const { type, data } = req.body ?? {};
  const orderId = data?.order?.id;
  if (type !== 'package_shipped' || !isId(orderId)) {
    res.sendStatus(200);
    return;
  }
  try {
    const shipments = await syncShipments(String(orderId));
    const expected = data.shipment?.id;
    // Not listed yet. Any answer but 2xx makes Printful try again later.
    if (shipments && isId(expected) && !shipments.includes(String(expected))) {
      res.sendStatus(503);
      return;
    }
    res.sendStatus(200);
    void sendPendingEmails();
  } catch (error) {
    console.error('Shipping update failed:', describe(error));
    res.sendStatus(503);
  }
};

export const syncOrderShipping = async (req: Request, res: Response) => {
  const order = isId(req.params.orderId)
    && await prisma.order.findUnique({ where: { id: Number(req.params.orderId) } });
  const snapshot = order && order.stripeSessionId
    && await prisma.checkoutSnapshot.findUnique({ where: { sessionId: order.stripeSessionId } });
  if (!snapshot || !snapshot.printfulId) {
    res.status(404).json({ error: 'This order isn’t in Printful.' });
    return;
  }
  try {
    const shipments = await syncShipments(snapshot.printfulId);
    res.json({ shipments: shipments?.length ?? 0 });
    void sendPendingEmails();
  } catch (error) {
    console.error('Shipping check failed:', describe(error));
    res.status(502).json({ error: 'Printful didn’t answer. Try again in a minute.' });
  }
};

const webhookError = (res: Response, error: unknown) => {
  console.error('Printful webhook settings failed:', describe(error));
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 401 || status === 403) {
    res.status(502).json({ error: 'Printful refused. The key in Render needs the “View and manage store webhooks” permission.' });
  } else {
    res.status(502).json({ error: 'Couldn’t reach Printful’s webhook settings. Try again in a minute.' });
  }
};

export const shippingUpdatesStatus = async (_req: Request, res: Response) => {
  try {
    res.json({ ...(await getShippingUpdates()), emailsOn: emailsEnabled() });
  } catch (error) {
    webhookError(res, error);
  }
};

export const turnOnShippingUpdates = async (_req: Request, res: Response) => {
  try {
    res.json({ ...(await enableShippingUpdates()), emailsOn: emailsEnabled() });
  } catch (error) {
    webhookError(res, error);
  }
};
