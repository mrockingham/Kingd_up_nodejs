import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { canAccessCart } from '../utils/cartAccess';
import { FOR_SALE } from '../utils/catalog';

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

   const cart = await prisma.cart.findUnique({
      where: { id: cartId },
      include: {
        items: {
          include: {
            product: true,
            variant: true,
          },
        },
      },
    });

    if (!cart) {
 res.status(404).json({ error: 'Cart not found after update' });
      return;
    }

    const total = cart.items.reduce((acc, item) => {
      // Make sure item.variant exists before accessing price
      const price = item.variant?.price ?? 0;
      return acc + price * item.quantity;
    }, 0);

    res.status(200).json({ ...cart, total });
  } catch (error) {
    console.error('❌ Failed to add/update cart item:', error);
    res.status(500).json({ error: 'Failed to add/update cart item' });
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



