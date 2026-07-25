import { Request, Response } from 'express';
import { checkPrintfulConnection, syncPrintfulProducts } from '../services/printful.services';
import { AuthedRequest } from '../middleware/auth';
import { checkStripeConnection } from '../services/stripe.services';
// 1. Import PrismaClient
import { PrismaClient } from '@prisma/client';

// 2. Initialize Prisma
const prisma = new PrismaClient();

export const getAdminAccount = async (req: AuthedRequest, res: Response) => {
  const user = req.user;
  res.status(200).json({
    id: user.id,
    name: user.name,
    email: user.email,
    isAdmin: user.isAdmin,
  });
};

export const getAdminUsers = async (_req: Request, res: Response) => {
  try {
    const admins = await prisma.user.findMany({
      where: { isAdmin: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, email: true, createdAt: true },
    });
    res.status(200).json({ admins });
  } catch (error) {
    console.error('Error fetching admin users:', error);
    res.status(500).json({ error: 'Failed to fetch admin users' });
  }
};

export const getPrintfulStatus = async (_req: Request, res: Response) => {
  const printful = await checkPrintfulConnection();
  res.status(200).json({ checkedAt: new Date().toISOString(), printful });
};

export const getStripeStatus = async (_req: Request, res: Response) => {
  const stripe = await checkStripeConnection();
  res.status(200).json({ checkedAt: new Date().toISOString(), stripe });
};

export const getAdminHealth = async (_req: Request, res: Response) => {
  let database: { connected: boolean; error?: string } = { connected: false };
  try {
    await prisma.$queryRaw`SELECT 1`;
    database = { connected: true };
  } catch (error: any) {
    database = { connected: false, error: error.message || 'Database connection failed' };
  }

  const [printful, stripe] = await Promise.all([
    checkPrintfulConnection(),
    checkStripeConnection(),
  ]);
  res.status(200).json({
    status: database.connected && printful.connected && stripe.connected ? 'ok' : 'degraded',
    checkedAt: new Date().toISOString(),
    api: { connected: true },
    database,
    printful,
    stripe,
  });
};


export const syncPrintfulHandler = async (req: Request, res: Response) => {
  try {
    await syncPrintfulProducts();
    res.status(200).json({ message: 'Printful products synced successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Printful sync failed' });
  }
};


export const getAllOrders = async (req: Request, res: Response) => {
  try {
    const orders = await prisma.order.findMany({
      orderBy: { createdAt: 'desc' },
      include: {

        user: {
          select: { name: true, email: true },
        },

        guest: true,
      },
    });
    res.status(200).json(orders);
  } catch (error) {
    console.error('Error fetching all orders:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
};


export const updateOrderStatus = async (req: Request, res: Response) => {
  try {
    const { orderId } = req.params;
    const { status } = req.body;

 if (!status) {

      res.status(400).json({ error: 'Status is required' });

      return;

    }

    const updatedOrder = await prisma.order.update({
      where: { id: parseInt(orderId, 10) },
      data: { status: status },

      include: {
        shipping: true,
        orderItems: {
          include: {
            product: true,
            variant: true,
          },
        },
      },
    });

    res.status(200).json(updatedOrder);
  } catch (error) {
    console.error('Error updating order status:', error);
    res.status(500).json({ error: 'Failed to update order' });
  }
};
