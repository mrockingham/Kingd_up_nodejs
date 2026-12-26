import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { SET_FOR_SALE } from '../utils/catalog';

const withDetails = {
  items: { include: { product: true, variant: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.CartInclude;

type CartWithDetails = Prisma.CartGetPayload<{ include: typeof withDetails }>;
type CartItem = CartWithDetails['items'][number];
type SetOffer = { discountPercent: number; productIds: number[] };

/** Some units of one cart item that cost the same. An item is split when only part of it is in a set. */
export type PricedLine = { item: CartItem; quantity: number; cents: number };

/** What one piece costs in a set. Keep in step with setPrice in src/utils/price.ts in the frontend. */
export const setPieceCents = (cents: number, discountPercent: number) =>
  cents - Math.round((cents * discountPercent) / 100);

const centsOf = (item: CartItem) => Math.round((item.variant?.price ?? 0) * 100);

/** Prices a cart. Each complete set in it gets the set's price, however its pieces were added. */
export function priceItems(items: CartItem[], sets: SetOffer[]): PricedLine[] {
  const left = new Map(items.map((item) => [item.id, item.quantity]));
  const lines: PricedLine[] = [];
  const add = (item: CartItem, quantity: number, cents: number) => {
    left.set(item.id, left.get(item.id) - quantity);
    const same = lines.find((line) => line.item.id === item.id && line.cents === cents);
    if (same) same.quantity += quantity;
    else lines.push({ item, quantity, cents });
  };

  // Best price first, for a product that is in two sets.
  for (const set of [...sets].sort((a, b) => b.discountPercent - a.discountPercent)) {
    for (;;) {
      const pieces = set.productIds.map((id) => items.find((item) => item.productId === id && left.get(item.id) > 0));
      if (!pieces.length || pieces.some((piece) => !piece)) break;
      const quantity = Math.min(...pieces.map((piece) => left.get(piece.id)));
      pieces.forEach((piece) => add(piece, quantity, setPieceCents(centsOf(piece), set.discountPercent)));
    }
  }
  items.filter((item) => left.get(item.id) > 0).forEach((item) => add(item, left.get(item.id), centsOf(item)));
  return lines.sort((a, b) => a.item.id - b.item.id);
}

/** The cart with what it costs now, or null when there is no such cart. */
export async function loadPricedCart(cartId: number) {
  const cart = await prisma.cart.findUnique({ where: { id: cartId }, include: withDetails });
  if (!cart) return null;
  const sets = await prisma.productSet.findMany({
    where: {
      ...SET_FOR_SALE,
      discountPercent: { gt: 0 },
      pieces: { ...SET_FOR_SALE.pieces, some: { productId: { in: cart.items.map((item) => item.productId) } } },
    },
    include: { pieces: true },
    orderBy: { id: 'asc' },
  });
  const lines = priceItems(cart.items, sets.map(({ discountPercent, pieces }) => ({
    discountPercent, productIds: pieces.map(({ productId }) => productId),
  })));
  const total = lines.reduce((sum, line) => sum + line.quantity * line.cents, 0);
  const separately = cart.items.reduce((sum, item) => sum + item.quantity * centsOf(item), 0);
  return { cart, lines, total: total / 100, setSavings: (separately - total) / 100 };
}

/** The cart as the shop's bag shows it. */
export const presentCart = ({ cart, total, setSavings }: Awaited<ReturnType<typeof loadPricedCart>>) =>
  ({ ...cart, total, setSavings });
