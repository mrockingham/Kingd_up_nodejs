import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { canAccessCart, getRequestUserId, signGuestCart } from '../utils/cartAccess';
import { loadPricedCart, presentCart } from '../services/setPricing.services';

const prisma = new PrismaClient();

export const createOrGetCart = async (req: Request, res: Response): Promise<void> => {
  // The owner comes from the login token, never from the request body.
  const userId = getRequestUserId(req);

  try {
    if (userId) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        res.status(404).json({ message: 'User not found' });
        return;
      }

      const cart = await prisma.cart.upsert({
        where: { userId },
        update: {},
        create: { userId },
        include: { items: true },
      });

      res.status(200).json(cart);
    } else {
      // Guest cart
      const cart = await prisma.cart.create({
        data: { userId: null },
        include: { items: true },
      });

      res.status(201).json({ ...cart, cartToken: signGuestCart(cart.id) });
    }
  } catch (error) {
    console.error('❌ Error creating/fetching cart:', error);
    res.status(500).json({ message: 'Failed to create or fetch cart' });
  }
};

export const getCartWithTotal = async (req: Request, res: Response): Promise<any> => {
  const cartId = Number(req.params.cartId);

  if (!Number.isSafeInteger(cartId) || cartId < 1) {
    return res.status(400).json({ error: 'Invalid cart ID' });
  }

  try {
    const priced = await loadPricedCart(cartId);

    // The same answer for a missing cart and someone else's cart.
    if (!priced || !canAccessCart(req, priced.cart)) {
      return res.status(404).json({ error: 'Cart not found' });
    }

    res.status(200).json(presentCart(priced));
  } catch (error) {
    console.error('❌ Failed to calculate cart total:', error);
    res.status(500).json({ error: 'Failed to calculate cart total' });
  }
};
