import { Router } from 'express';
import { getMyOrders,getOrderById,getOrderByLookup,getOrderBySessionId } from '../controllers/order.controller';
import { authenticate } from '../middleware/auth';

const router = Router();

// Orders are only created by checkout, after Stripe confirms the payment.
router.get('/session/:sessionId', getOrderBySessionId);
router.get('/myorders', authenticate, getMyOrders);
router.get('/:orderId', authenticate, getOrderById); 


router.post('/lookup', getOrderByLookup);

export default router;
