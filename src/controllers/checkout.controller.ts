import { Request, Response } from 'express';
import Stripe from 'stripe';
import { PrismaClient } from '@prisma/client';
import {
  createPrintfulOrder,
  getPrintfulShippingRates,
  PrintfulRecipient,
  PrintfulShippingRate,
} from '../services/printful.services';
import { stripe } from '../services/stripe.services';

const prisma = new PrismaClient();
const ALLOWED_COUNTRIES = new Set(['US', 'CA']);

type CheckoutRecipient = PrintfulRecipient & { email?: string };

const normalizeRecipient = (value: any): CheckoutRecipient | null => {
  if (!value || typeof value !== 'object') return null;

  const recipient: CheckoutRecipient = {
    name: String(value.name || '').trim(),
    address1: String(value.address1 || '').trim(),
    address2: String(value.address2 || '').trim() || undefined,
    city: String(value.city || '').trim(),
    stateCode: String(value.stateCode || '').trim().toUpperCase(),
    countryCode: String(value.countryCode || '').trim().toUpperCase(),
    zip: String(value.zip || '').trim(),
    phone: String(value.phone || '').trim() || undefined,
    email: String(value.email || '').trim() || undefined,
  };

  if (
    !recipient.name || !recipient.address1 || !recipient.city ||
    !recipient.stateCode || !recipient.countryCode || !recipient.zip ||
    !ALLOWED_COUNTRIES.has(recipient.countryCode)
  ) return null;

  return recipient;
};

const loadCartForCheckout = async (cartId: number) => {
  return prisma.cart.findUnique({
    where: { id: cartId },
    include: {
      items: { include: { product: true, variant: true } },
    },
  });
};

const buildPrintfulRateItems = (cart: Awaited<ReturnType<typeof loadCartForCheckout>>) => {
  if (!cart || cart.items.length === 0) throw new Error('Cart is empty or does not exist.');

  return cart.items.map((item) => {
    if (!item.variant) throw new Error(`Cart item ${item.id} has no variant.`);
    if (!item.variant.printfulId) throw new Error(`Variant ${item.variant.id} has no Printful ID.`);
    if (item.quantity < 1) throw new Error(`Cart item ${item.id} has an invalid quantity.`);

    return {
      variantId: Number(item.variant.printfulId),
      quantity: item.quantity,
      value: item.variant.price.toFixed(2),
    };
  });
};

const fetchRates = async (cartId: number, recipient: CheckoutRecipient) => {
  const cart = await loadCartForCheckout(cartId);
  const items = buildPrintfulRateItems(cart);
  const rates = await getPrintfulShippingRates(recipient, items);
  return { cart: cart!, rates };
};

const publicRate = (rate: PrintfulShippingRate) => ({
  id: rate.id,
  name: rate.name,
  amount: Number(rate.rate),
  currency: rate.currency.toLowerCase(),
  minDeliveryDays: rate.minDeliveryDays,
  maxDeliveryDays: rate.maxDeliveryDays,
  minDeliveryDate: rate.minDeliveryDate,
  maxDeliveryDate: rate.maxDeliveryDate,
});

export const getShippingRates = async (req: Request, res: Response): Promise<void> => {
  const cartId = Number(req.body?.cartId);
  const recipient = normalizeRecipient(req.body?.recipient);

  if (!Number.isInteger(cartId) || cartId < 1 || !recipient) {
    res.status(400).json({
      error: 'A valid cartId and complete US/CA recipient address are required.',
    });
    return;
  }

  try {
    const { rates } = await fetchRates(cartId, recipient);
    res.status(200).json({ rates: rates.map(publicRate) });
  } catch (error: any) {
    console.error('Failed to calculate Printful shipping rates:', error.response?.data || error.message);
    const status = error.response?.status === 400 ? 422 : 500;
    res.status(status).json({
      error: error.response?.data?.error?.message || error.message || 'Failed to calculate shipping rates',
    });
  }
};

export const createCheckoutSession = async (req: Request, res: Response): Promise<void> => {
  const cartId = Number(req.body?.cartId);
  const shippingRateId = String(req.body?.shippingRateId || '');
  const recipient = normalizeRecipient(req.body?.recipient);

  if (!Number.isInteger(cartId) || cartId < 1 || !shippingRateId || !recipient) {
    res.status(400).json({
      error: 'cartId, shippingRateId, and a complete US/CA recipient address are required.',
    });
    return;
  }

  try {
    // Re-fetch the live rate here. The browser never supplies a trusted amount.
    const { cart, rates } = await fetchRates(cartId, recipient);
    const selectedRate = rates.find((rate) => rate.id === shippingRateId);
    if (!selectedRate) {
      res.status(422).json({ error: 'The selected shipping rate is no longer available. Refresh shipping rates.' });
      return;
    }

    const shippingAmountCents = Math.round(Number(selectedRate.rate) * 100);
    if (!Number.isSafeInteger(shippingAmountCents) || shippingAmountCents < 0) {
      throw new Error('Printful returned an invalid shipping amount.');
    }

    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = cart.items.map((item) => {
      if (!item.variant || item.variant.price < 0) throw new Error(`Cart item ${item.id} has invalid pricing.`);

      const productData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData.ProductData = {
        name: item.product.name,
        description: [item.variant.size, item.variant.color].filter(Boolean).join(' / ') || undefined,
      };
      if (item.product.thumbnailUrl) productData.images = [item.product.thumbnailUrl];

      return {
        price_data: {
          currency: 'usd',
          product_data: productData,
          unit_amount: Math.round(item.variant.price * 100),
        },
        quantity: item.quantity,
      };
    });

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      client_reference_id: String(cart.id),
      line_items: lineItems,
      success_url: `${process.env.FRONTEND_URL}/order-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.FRONTEND_URL}/`,
      customer_email: recipient.email,
      phone_number_collection: { enabled: !recipient.phone },
      payment_intent_data: {
        shipping: {
          name: recipient.name,
          phone: recipient.phone,
          address: {
            line1: recipient.address1,
            line2: recipient.address2,
            city: recipient.city,
            state: recipient.stateCode,
            country: recipient.countryCode,
            postal_code: recipient.zip,
          },
        },
        metadata: { cartId: String(cart.id), printfulShippingRateId: selectedRate.id },
      },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: selectedRate.name.slice(0, 100),
          fixed_amount: { amount: shippingAmountCents, currency: 'usd' },
          delivery_estimate: selectedRate.minDeliveryDays && selectedRate.maxDeliveryDays ? {
            minimum: { unit: 'business_day', value: selectedRate.minDeliveryDays },
            maximum: { unit: 'business_day', value: selectedRate.maxDeliveryDays },
          } : undefined,
        },
      }],
      metadata: {
        cartId: String(cart.id),
        printfulShippingRateId: selectedRate.id,
      },
    });

    res.status(200).json({ url: session.url, sessionId: session.id });
  } catch (error: any) {
    console.error('Stripe checkout session error:', error.response?.data || error.message);
    const status = error.response?.status === 400 ? 422 : 500;
    res.status(status).json({
      error: error.response?.data?.error?.message || error.message || 'Failed to create checkout session',
    });
  }
};

const fulfillPaidSession = async (session: Stripe.Checkout.Session) => {
  if (session.payment_status !== 'paid') return;

  const cartId = Number(session.metadata?.cartId);
  const shippingMethod = session.metadata?.printfulShippingRateId;
  const paymentIntentId = typeof session.payment_intent === 'string'
    ? session.payment_intent
    : session.payment_intent?.id;

  if (!Number.isInteger(cartId) || !shippingMethod || !paymentIntentId) {
    throw new Error(`Session ${session.id} is missing fulfillment metadata.`);
  }

  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  const shipping = paymentIntent.shipping;
  const customerEmail = session.customer_details?.email || session.customer_email;
  const customerPhone = shipping?.phone || session.customer_details?.phone;

  if (!shipping?.address || !shipping.name || !customerEmail) {
    throw new Error(`Session ${session.id} is missing shipping or customer data.`);
  }

  let order: any = await prisma.order.findUnique({ where: { stripeSessionId: session.id } });
  const cart = await prisma.cart.findUnique({
    where: { id: cartId },
    include: { items: { include: { variant: true } } },
  });

  if (!cart && !order) throw new Error(`Cart ${cartId} not found.`);
  if (order?.printfulOrderId) return;
  if (!cart) throw new Error(`Cart ${cartId} is unavailable for fulfillment retry.`);

  if (!order) {
    order = await prisma.$transaction(async (tx) => {
      const shippingAddress = await tx.shippingAddress.create({
        data: {
          line1: shipping.address!.line1!,
          line2: shipping.address!.line2 || undefined,
          city: shipping.address!.city!,
          state: shipping.address!.state!,
          zip: shipping.address!.postal_code!,
          country: shipping.address!.country!,
        },
      });

      let guestId: number | undefined;
      if (!cart.userId) {
        let guest = await tx.guest.findFirst({ where: { email: customerEmail } });
        guest = guest
          ? await tx.guest.update({
              where: { id: guest.id },
              data: { name: shipping.name!, phone: customerPhone || '' },
            })
          : await tx.guest.create({
              data: { email: customerEmail!, name: shipping.name!, phone: customerPhone || '' },
            });
        guestId = guest.id;
      }

      return tx.order.create({
        data: {
          userId: cart.userId || undefined,
          guestId,
          shippingId: shippingAddress.id,
          stripeSessionId: session.id,
          stripePaymentIntentId: paymentIntentId,
          subtotal: (session.amount_subtotal || 0) / 100,
          shippingCost: (session.total_details?.amount_shipping || 0) / 100,
          total: (session.amount_total || 0) / 100,
          currency: session.currency || 'usd',
          status: 'PAID',
          printfulShippingMethod: shippingMethod,
          orderItems: {
            create: cart.items.map((item) => {
              if (!item.variant) throw new Error(`Cart item ${item.id} is missing variant data.`);
              return {
                productId: item.productId,
                variantId: item.variantId!,
                quantity: item.quantity,
                price: item.variant.price,
              };
            }),
          },
        },
      });
    });
  }

  try {
    const printfulOrder = await createPrintfulOrder(
      order.id,
      cartId,
      { address: shipping.address, name: shipping.name },
      customerEmail,
      customerPhone || null,
      shippingMethod
    );

    await prisma.order.update({
      where: { id: order.id },
      data: {
        printfulOrderId: String(printfulOrder.id),
        printfulStatus: printfulOrder.status,
        status: process.env.PRINTFUL_CONFIRM_ORDERS === 'true' ? 'SUBMITTED' : 'PRINTFUL_DRAFT',
        fulfillmentError: null,
      },
    });

    await prisma.cartItem.deleteMany({ where: { cartId } });
    await prisma.cart.delete({ where: { id: cartId } });
  } catch (error: any) {
    await prisma.order.update({
      where: { id: order.id },
      data: { status: 'FULFILLMENT_FAILED', fulfillmentError: error.message },
    });
    throw error;
  }
};

export const handleStripeWebhook = async (req: Request, res: Response): Promise<void> => {
  const signature = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (typeof signature !== 'string' || !webhookSecret) {
    res.status(400).send('Webhook Error: Missing signature or webhook secret');
    return;
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (error: any) {
    res.status(400).send(`Webhook Error: ${error.message}`);
    return;
  }

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      await fulfillPaidSession(event.data.object as Stripe.Checkout.Session);
    } else if (event.type === 'checkout.session.async_payment_failed') {
      const session = event.data.object as Stripe.Checkout.Session;
      await prisma.order.updateMany({
        where: { stripeSessionId: session.id },
        data: { status: 'PAYMENT_FAILED' },
      });
    }

    res.status(200).json({ received: true });
  } catch (error: any) {
    console.error(`Failed to process Stripe event ${event.id}:`, error);
    res.status(500).json({ error: 'Failed to process order' });
  }
};
