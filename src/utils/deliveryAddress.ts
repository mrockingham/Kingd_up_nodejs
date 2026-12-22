export type DeliveryAddress = {
  name: string; email: string; phone?: string;
  line1: string; line2?: string; city: string; state: string; zip: string; country: 'US' | 'CA';
};

const STATES = {
  US: ('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY ' +
    'NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY').split(' '),
  CA: 'AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '),
};
const ZIP = {
  US: /^\d{5}(-\d{4})?$/,
  CA: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/,
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Returns the cleaned address, or a message the shopper can act on.
export function parseDeliveryAddress(input: unknown): { address: DeliveryAddress } | { error: string } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = (key: string, max: number) => {
    const value = raw[key];
    return typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
  };
  const country = text('country', 2).toUpperCase();
  if (country !== 'US' && country !== 'CA') return { error: 'We deliver to the United States and Canada.' };

  const address: DeliveryAddress = {
    name: text('name', 100),
    email: text('email', 200),
    line1: text('line1', 100),
    city: text('city', 80),
    state: text('state', 2).toUpperCase(),
    zip: text('zip', 10).toUpperCase(),
    country,
  };
  const line2 = text('line2', 100);
  const phone = text('phone', 30);
  if (line2) address.line2 = line2;
  if (phone) address.phone = phone;

  if (!address.name) return { error: 'Enter the name for the delivery.' };
  if (!EMAIL.test(address.email)) return { error: 'Enter a valid email address.' };
  if (!address.line1 || !address.city) return { error: 'Enter the street address and city.' };
  if (!STATES[country].includes(address.state))
    return { error: country === 'US' ? 'Choose a state.' : 'Choose a province or territory.' };
  if (!ZIP[country].test(address.zip))
    return { error: country === 'US' ? 'Enter a valid ZIP code.' : 'Enter a valid postal code.' };
  return { address };
}
