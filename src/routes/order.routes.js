import { Router } from 'express';
import { createOrder, getOrderByNumber } from '../controllers/order.controller.js';

const router = Router();

router.post('/', createOrder);
router.get('/:orderNumber', getOrderByNumber);

export default router;
