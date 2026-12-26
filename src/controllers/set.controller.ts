import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { safeJsonResponse } from '../utils/safeJsonResponse';
import { SET_FOR_SALE } from '../utils/catalog';

const MIN_PIECES = 2;
const MAX_PIECES = 4;
const MAX_NAME = 100;
const MAX_DESCRIPTION = 2000;
const MAX_DISCOUNT = 50;

const withProducts = {
  pieces: { orderBy: { position: 'asc' }, include: { product: { include: { variants: true } } } },
} satisfies Prisma.ProductSetInclude;

type SetWithProducts = Prisma.ProductSetGetPayload<{ include: typeof withProducts }>;

const present = ({ pieces, ...set }: SetWithProducts) => ({ ...set, products: pieces.map(({ product }) => product) });

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

const isValid: Record<string, (value: unknown) => boolean> = {
  name: (value) => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NAME,
  description: (value) => typeof value === 'string' && value.length <= MAX_DESCRIPTION,
  hidden: (value) => typeof value === 'boolean',
  discountPercent: (value) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_DISCOUNT,
  productIds: (value) => Array.isArray(value) && value.length >= MIN_PIECES && value.length <= MAX_PIECES
    && value.every(isId) && new Set(value).size === value.length,
};

/** The first field that is unknown or has a value it can't take. */
const wrongField = (body: object) =>
  Object.entries(body).find(([key, value]) => !Object.prototype.hasOwnProperty.call(isValid, key) || !isValid[key](value))?.[0];

const explain = (field: string) => ({
  productIds: `Choose ${MIN_PIECES} to ${MAX_PIECES} different products.`,
  discountPercent: `The set discount must be a whole number from 0 to ${MAX_DISCOUNT}.`,
}[field] ?? `Check the ${field}.`);

const piecesOf = (productIds: number[]) => ({ create: productIds.map((productId, position) => ({ productId, position })) });

const productsExist = async (productIds: number[]) =>
  (await prisma.product.count({ where: { id: { in: productIds }, synced: true } })) === productIds.length;

const list = (where: Prisma.ProductSetWhereInput) => async (_req: Request, res: Response) => {
  try {
    const sets = await prisma.productSet.findMany({ where, include: withProducts, orderBy: { createdAt: 'desc' } });
    safeJsonResponse(res, sets.map(present));
  } catch (error) {
    console.error('Error listing sets:', error);
    res.status(500).json({ error: 'Failed to load sets' });
  }
};

export const listSets = list(SET_FOR_SALE);
export const listAllSets = list({});

export const createSet = async (req: Request, res: Response): Promise<void> => {
  const body = req.body ?? {};
  const wrong = wrongField({ name: body.name, productIds: body.productIds, ...body });
  if (wrong) {
    res.status(400).json({ error: explain(wrong) });
    return;
  }
  const { productIds, ...fields } = body;
  try {
    if (!(await productsExist(productIds))) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    const set = await prisma.productSet.create({
      data: { ...fields, name: fields.name.trim(), pieces: piecesOf(productIds) },
      include: withProducts,
    });
    safeJsonResponse(res, present(set), 201);
  } catch (error) {
    console.error('Error creating a set:', error);
    res.status(500).json({ error: 'Failed to create the set' });
  }
};

const notFound = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';

export const updateSet = async (req: Request, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  const body = req.body ?? {};
  if (!isId(id) || !Object.keys(body).length) {
    res.status(400).json({ error: 'Nothing to change.' });
    return;
  }
  const wrong = wrongField(body);
  if (wrong) {
    res.status(400).json({ error: explain(wrong) });
    return;
  }
  const { productIds, ...changes } = body;
  try {
    if (productIds && !(await productsExist(productIds))) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    const set = await prisma.productSet.update({
      where: { id },
      data: {
        ...changes,
        ...(changes.name && { name: changes.name.trim() }),
        ...(productIds && { pieces: { deleteMany: {}, ...piecesOf(productIds) } }),
      },
      include: withProducts,
    });
    safeJsonResponse(res, present(set));
  } catch (error) {
    if (notFound(error)) {
      res.status(404).json({ error: 'Set not found' });
      return;
    }
    console.error('Error updating a set:', error);
    res.status(500).json({ error: 'Failed to update the set' });
  }
};

// Only the grouping goes. The products, and pieces already in a bag, stay.
export const deleteSet = async (req: Request, res: Response): Promise<void> => {
  const id = Number(req.params.id);
  if (!isId(id)) {
    res.status(400).json({ error: 'Invalid set ID' });
    return;
  }
  try {
    await prisma.productSet.delete({ where: { id } });
    res.sendStatus(204);
  } catch (error) {
    if (notFound(error)) {
      res.status(404).json({ error: 'Set not found' });
      return;
    }
    console.error('Error deleting a set:', error);
    res.status(500).json({ error: 'Failed to delete the set' });
  }
};
