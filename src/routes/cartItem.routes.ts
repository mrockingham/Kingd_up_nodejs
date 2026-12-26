import { Router } from 'express';
import { addOrUpdateCartItem, addSetToCart, removeCartItem } from '../controllers/cartItem.controller';

const router = Router();

router.post('/', addOrUpdateCartItem);
router.post('/set', addSetToCart);
router.delete('/:itemId', removeCartItem);

export default router;
