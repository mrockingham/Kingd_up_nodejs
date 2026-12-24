import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { safeJsonResponse } from '../utils/safeJsonResponse';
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

// Changes only the store's own fields. Name, price and pictures come from Printful.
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
