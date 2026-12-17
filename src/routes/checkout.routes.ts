import { Router } from 'express';
import { createCheckoutSession, reconcile } from '../controllers/checkout.controller';

const router = Router();
router.post('/create-checkout-session', createCheckoutSession);
router.post('/reconcile', reconcile);
export default router;