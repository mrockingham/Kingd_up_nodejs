/** What a product must be for shoppers to see and buy it. */
export const FOR_SALE = { synced: true, hidden: false } as const;

/** A set is for sale only while every piece in it is. */
export const SET_FOR_SALE = { hidden: false, pieces: { some: {}, every: { product: FOR_SALE } } };

/** The shop has a page for each of these. Keep in step with src/data/collections.ts in the frontend. */
export const COLLECTIONS = ['crown', 'originals', 'off-script', 'root-access'] as const;

/** Keep in step with src/data/clothingTypes.ts in the frontend. */
export const CLOTHING_TYPES = [
  'tee', 'hoodie', 'sweatshirt', 'sweatpants', 'polo', 'jacket', 'hat', 'other',
] as const;
export type ClothingType = (typeof CLOTHING_TYPES)[number];

// The first match wins, so a "Hooded Sweatshirt" is a hoodie and a "Crew Neck T-Shirt" is a tee.
const PATTERNS: [ClothingType, RegExp][] = [
  ['sweatpants', /\b(sweatpants?|joggers?|track pants)\b/i],
  ['hoodie', /\b(hoodie|hooded)\b/i],
  ['polo', /\bpolo\b/i],
  ['hat', /\b(hat|cap|beanie|visor|snapback)\b/i],
  ['jacket', /\b(jacket|windbreaker|anorak|vest)\b/i],
  ['tee', /\b(t-?shirt|tee)\b/i],
  ['sweatshirt', /\b(sweatshirt|sweater|pullover|crew ?neck)\b/i],
];

/** Works out the type from Printful's name for the blank garment, such as "Gildan 18500 Unisex Heavy Blend Hoodie". */
export const clothingTypeOf = (garmentName: string): ClothingType =>
  PATTERNS.find(([, pattern]) => pattern.test(garmentName))?.[0] ?? 'other';
