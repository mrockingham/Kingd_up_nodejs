import { Router } from 'express';
import { createCheckoutSession, getShippingRates } from '../controllers/checkout.controller';

const router = Router();
router.post('/shipping-rates', getShippingRates);
router.post('/create-checkout-session', createCheckoutSession);
export default router;
