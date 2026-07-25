import Stripe from 'stripe';

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2025-05-28.basil',
});

export type StripeConnectionStatus = {
  configured: boolean;
  connected: boolean;
  livemode?: boolean;
  chargesEnabled?: boolean;
  country?: string;
  defaultCurrency?: string;
  latencyMs: number;
  error?: string;
};

export const checkStripeConnection = async (): Promise<StripeConnectionStatus> => {
  const startedAt = Date.now();
  if (!process.env.STRIPE_SECRET_KEY) {
    return { configured: false, connected: false, latencyMs: 0, error: 'STRIPE_SECRET_KEY is not configured' };
  }

  try {
    const account = await stripe.accounts.retrieve();
    return {
      configured: true,
      connected: true,
      livemode: !process.env.STRIPE_SECRET_KEY.startsWith('sk_test_'),
      chargesEnabled: account.charges_enabled,
      country: account.country,
      defaultCurrency: account.default_currency,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error: any) {
    return {
      configured: true,
      connected: false,
      latencyMs: Date.now() - startedAt,
      error: error.raw?.message || error.message || 'Unable to reach Stripe',
    };
  }
};
