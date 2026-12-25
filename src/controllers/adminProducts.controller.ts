import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { safeJsonResponse } from '../utils/safeJsonResponse';
import { getProductCosts } from '../services/printfulCatalog.services';
import { describeError } from '../utils/describeError';
import { CLOTHING_TYPES, COLLECTIONS } from '../utils/catalog';

const MAX_DESCRIPTION = 2000;

const oneOf = (values: readonly string[], value: unknown) => typeof value === 'string' && values.includes(value);

const isValid: Record<string, (value: unknown) => boolean> = {
  type: (value) => value === null || oneOf(CLOTHING_TYPES, value),
  collection: (value) => value === null || oneOf(COLLECTIONS, value),
  description: (value) => typeof value === 'string' && value.length <= MAX_DESCRIPTION,
  hidden: (value) => typeof value === 'boolean',
};

// Every product in the Printful store, hidden ones included.
export const listProducts = async (_req: Request, res: Response) => {
  try {
    const products = await prisma.product.findMany({
      where: { synced: true },
      include: { variants: true },
      orderBy: { createdAt: 'desc' },
    });
    safeJsonResponse(res, products);
  } catch (error) {
    console.error('Error listing products:', error);
    res.status(500).json({ error: 'Failed to load products' });
  }
};

// Changes only the store's own fields. Prices have their own route below. Name and pictures come from Printful.
export const updateProduct = async (req: Request, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  const changes = Object.entries(req.body ?? {});
  if (!Number.isSafeInteger(id) || id < 1 || !changes.length) {
    res.status(400).json({ error: 'Nothing to change.' });
    return;
  }
  const wrong = changes.find(([key, value]) => !Object.prototype.hasOwnProperty.call(isValid, key) || !isValid[key](value));
  if (wrong) {
    res.status(400).json({ error: `Check the ${wrong[0]}.` });
    return;
  }
  try {
    const product = await prisma.product.update({
      where: { id },
      data: Object.fromEntries(changes),
      include: { variants: true },
    });
    safeJsonResponse(res, product);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    console.error('Error updating product:', error);
    res.status(500).json({ error: 'Failed to update product' });
  }
};

const MIN_PRICE = 1;
const MAX_PRICE = 1000;

// Body: { prices: { [variant id]: dollars } }. An import from Printful keeps these prices.
export const setPrices = async (req: Request, res: Response): Promise<void> => {
  const productId = Number(req.params.id);
  const prices = Object.entries(req.body?.prices ?? {}).map(([id, price]) => ({ id: Number(id), price }));
  const isValidPrice = ({ id, price }: { id: number; price: unknown }) =>
    Number.isSafeInteger(id) && typeof price === 'number' && price >= MIN_PRICE && price <= MAX_PRICE;
  if (!Number.isSafeInteger(productId) || !prices.length || !prices.every(isValidPrice)) {
    res.status(400).json({ error: `Prices must be between $${MIN_PRICE} and $${MAX_PRICE}.` });
    return;
  }
  try {
    const owned = await prisma.variant.count({ where: { productId, id: { in: prices.map(({ id }) => id) } } });
    if (owned !== prices.length) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    await prisma.$transaction(prices.map(({ id, price }) => {
      const ownPrice = Math.round((price as number) * 100) / 100;
      // The shop shows retailPrice and checkout charges price, so they always change together.
      return prisma.variant.update({ where: { id }, data: { ownPrice, price: ownPrice, retailPrice: ownPrice.toFixed(2) } });
    }));
    safeJsonResponse(res, await prisma.product.findUnique({ where: { id: productId }, include: { variants: true } }));
  } catch (error) {
    console.error('Error saving prices:', error);
    res.status(500).json({ error: 'Failed to save the prices' });
  }
};

// Printful's estimated cost for each variant id. Null when it can't be worked out.
export const productCosts = async (req: Request, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  const product = Number.isSafeInteger(id)
    ? await prisma.product.findUnique({ where: { id }, include: { variants: true } })
    : null;
  if (!product) {
    res.status(404).json({ error: 'Product not found' });
    return;
  }
  try {
    const costs = await getProductCosts(product.printfulId);
    res.json(Object.fromEntries(product.variants.map((v) => [v.id, costs.get(String(v.syncVariantId)) ?? null])));
  } catch (error) {
    console.error('Could not load costs from Printful:', describeError(error));
    res.status(502).json({ error: 'Printful didn’t return the costs. Try again in a minute.' });
  }
};
