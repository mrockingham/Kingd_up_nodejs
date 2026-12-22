import { Request } from 'express';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from './jwtSecret';

// The signed-in user, or null for a guest or an expired login.
export function getRequestUserId(req: Request): number | null {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const { userId } = jwt.verify(header.slice(7), JWT_SECRET) as { userId?: number | string };
    const id = Number(userId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

// Cart ids are sequential, so a guest proves ownership with a token issued with the cart.
export const signGuestCart = (cartId: number) => jwt.sign({ guestCartId: cartId }, JWT_SECRET);

export function canAccessCart(req: Request, cart: { id: number; userId: number | null }): boolean {
  if (cart.userId !== null) return getRequestUserId(req) === cart.userId;
  const token = req.get('x-cart-token');
  if (!token) return false;
  try {
    return (jwt.verify(token, JWT_SECRET) as { guestCartId?: number }).guestCartId === cart.id;
  } catch {
    return false;
  }
}
