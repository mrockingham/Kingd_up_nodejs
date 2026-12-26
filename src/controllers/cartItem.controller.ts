import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { canAccessCart } from '../utils/cartAccess';
import { loadPricedCart, presentCart } from '../services/setPricing.services';
import { FOR_SALE, SET_FOR_SALE } from '../utils/catalog';

const prisma = new PrismaClient();

const MAX_QUANTITY = 99;
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

export const addOrUpdateCartItem = async (req: Request, res: Response): Promise<void> => {
  const { cartId, productId, variantId, quantity } = req.body;

  // quantity is a change to the current amount, so it can be negative.
  if (!isId(cartId) || !isId(productId) || !isId(variantId) || !Number.isSafeInteger(quantity) || !quantity) {
    res.status(400).json({ error: 'cartId, productId, variantId and quantity are required.' });
    return;
  }

  try {
    const owner = await prisma.cart.findUnique({ where: { id: cartId }, select: { id: true, userId: true } });
    if (!owner || !canAccessCart(req, owner)) {
      res.status(404).json({ error: 'Cart not found' });
      return;
    }

    const variant = await prisma.variant.findFirst({
      where: { id: variantId, productId, product: FOR_SALE },
      select: { id: true },
    });
    if (!variant) {
      res.status(400).json({ error: 'This item is not available.' });
      return;
    }

    const existingItem = await prisma.cartItem.findFirst({
      where: {
        cartId,
        productId,
        variantId,
      },
    });

    const newQuantity = (existingItem?.quantity ?? 0) + quantity;
    if (newQuantity < 1 || newQuantity > MAX_QUANTITY) {
      res.status(400).json({ error: `Quantity must be between 1 and ${MAX_QUANTITY}.` });
      return;
    }

    if (existingItem) {
      await prisma.cartItem.update({
        where: { id: existingItem.id },
        data: { quantity: newQuantity },
      });
    } else {
      await prisma.cartItem.create({
        data: {
          cartId,
          productId,
          variantId,
          quantity,
        },
      });
    }

    const cart = await loadPricedCart(cartId);
    if (!cart) {
      res.status(404).json({ error: 'Cart not found after update' });
      return;
    }

    res.status(200).json(presentCart(cart));
  } catch (error) {
    console.error('❌ Failed to add/update cart item:', error);
    res.status(500).json({ error: 'Failed to add/update cart item' });
  }
};


// Adds one of every piece in a set, or nothing. Body: { cartId, setId, variantIds: one per piece }.
export const addSetToCart = async (req: Request, res: Response): Promise<void> => {
  const { cartId, setId, variantIds } = req.body ?? {};
  if (!isId(cartId) || !isId(setId) || !Array.isArray(variantIds) || !variantIds.every(isId)) {
    res.status(400).json({ error: 'cartId, setId and variantIds are required.' });
    return;
  }

  try {
    const owner = await prisma.cart.findUnique({ where: { id: cartId }, select: { id: true, userId: true } });
    if (!owner || !canAccessCart(req, owner)) {
      res.status(404).json({ error: 'Cart not found' });
      return;
    }

    const set = await prisma.productSet.findFirst({ where: { id: setId, ...SET_FOR_SALE }, include: { pieces: true } });
    const variants = await prisma.variant.findMany({
      where: { id: { in: variantIds } },
      select: { id: true, productId: true },
    });
    const chosen = set?.pieces.map(({ productId }) => variants.filter((variant) => variant.productId === productId));
    if (!chosen || variantIds.length !== chosen.length || chosen.some((options) => options.length !== 1)) {
      res.status(400).json({ error: 'This set is not available.' });
      return;
    }

    const added = await prisma.$transaction(async (tx) => {
      const existing = await tx.cartItem.findMany({ where: { cartId, variantId: { in: variantIds } } });
      if (existing.some((item) => item.quantity >= MAX_QUANTITY)) return false;
      for (const [{ id: variantId, productId }] of chosen) {
        const item = existing.find((line) => line.variantId === variantId);
        if (item) {
          await tx.cartItem.update({ where: { id: item.id }, data: { quantity: { increment: 1 } } });
        } else {
          await tx.cartItem.create({ data: { cartId, productId, variantId, quantity: 1 } });
        }
      }
      return true;
    });
    if (!added) {
      res.status(400).json({ error: `Quantity must be between 1 and ${MAX_QUANTITY}.` });
      return;
    }
    res.status(200).json(presentCart(await loadPricedCart(cartId)));
  } catch (error) {
    console.error('Failed to add a set to the cart:', error);
    res.status(500).json({ error: 'Failed to add the set' });
  }
};


export const removeCartItem = async (req: Request, res: Response): Promise<void> => {
  const { itemId } = req.params;

  if (!isId(Number(itemId))) {
    res.status(400).json({ error: 'Invalid item ID' });
    return;
  }

  try {
    const item = await prisma.cartItem.findUnique({
      where: { id: Number(itemId) },
      include: { cart: { select: { id: true, userId: true } } },
    });
    if (!item || !canAccessCart(req, item.cart)) {
      res.status(404).json({ error: 'Item not found' });
      return;
    }

    await prisma.cartItem.delete({ where: { id: item.id } });

    res.status(200).json({ message: 'Item removed from cart' });
  } catch (error) {
    console.error('❌ Failed to remove item:', error);
    res.status(500).json({ error: 'Failed to remove item from cart' });
  }
};



