import Stripe from 'stripe';

const options = { maxNetworkRetries: 2 };
const testKey = process.env.STRIPE_SECRET_KEY || '';
const liveKey = process.env.STRIPE_LIVE_SECRET_KEY || '';

// Each slot only accepts its own kind of key, so a live key can't end up in the test slot.
export const testStripe = /^(sk|rk)_test_/.test(testKey) ? new Stripe(testKey, options) : null;
export const liveStripe = /^(sk|rk)_live_/.test(liveKey) ? new Stripe(liveKey, options) : null;

export const stripeFor = (live: boolean) => (live ? liveStripe : testStripe);

export const printfulConfigured = () =>
  Boolean(process.env.PRINTFUL_API_KEY) &&
  /^https:\/\/api\.printful\.com\/?$/.test(process.env.PRINTFUL_BASE_URL || '');

// Paid live orders wait in Printful as drafts unless this is on.
export const autoConfirmPrintful = () => process.env.PRINTFUL_AUTO_CONFIRM === 'true';

export function missingLiveSettings(): string[] {
  return [
    !liveStripe && 'STRIPE_LIVE_SECRET_KEY',
    !process.env.STRIPE_LIVE_WEBHOOK_SECRET && 'STRIPE_LIVE_WEBHOOK_SECRET',
    !printfulConfigured() && 'PRINTFUL_API_KEY and PRINTFUL_BASE_URL',
  ].filter((name): name is string => Boolean(name));
}

export type CheckoutMode = 'live' | 'test' | 'off';

// The switch only decides how new checkouts start. Payments already taken in either mode
// are still processed after it changes. A half-configured live mode turns checkout off
// instead of quietly giving shoppers a test checkout.
export function getCheckoutMode(): CheckoutMode {
  if (process.env.LIVE_CHECKOUT_ENABLED === 'true') return missingLiveSettings().length ? 'off' : 'live';
  return testStripe ? 'test' : 'off';
}

// Stripe Tax has to be set up in Stripe first, separately for the sandbox and live.
// Stripe then only adds tax where the store has a registration.
export const taxEnabled = (live: boolean) =>
  (live ? process.env.STRIPE_LIVE_TAX_ENABLED : process.env.STRIPE_TAX_ENABLED) === 'true';
