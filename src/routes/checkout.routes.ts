import { Router } from 'express';
import { createCheckoutSession, getCheckoutConfig, reconcile } from '../controllers/checkout.controller';

const router = Router();
router.get('/config', getCheckoutConfig);
router.post('/create-checkout-session', createCheckoutSession);
router.post('/reconcile', reconcile);
export default router;