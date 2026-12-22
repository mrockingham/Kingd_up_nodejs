import { Router } from "express";
import { authenticate } from "../middleware/auth";
import { isAdmin } from "../middleware/admin";
import {
  getAllOrders,
  updateOrderStatus,
  syncPrintfulHandler,
} from "../controllers/admin.controller";
import { retryFulfillment } from "../controllers/checkout.controller";

const router = Router();
router.use(authenticate, isAdmin);


// GET /api/admin/orders - Get all orders
router.get("/orders", getAllOrders);

// PUT /api/admin/orders/:orderId - Update an order's status
router.put("/orders/:orderId", updateOrderStatus);

// POST /api/admin/orders/:orderId/retry-fulfillment - Send a paid order to Printful again
router.post("/orders/:orderId/retry-fulfillment", retryFulfillment);

// --- Other Admin Routes ---

// POST /api/admin/sync-printful - Your existing sync function
router.post("/sync-printful", syncPrintfulHandler);

export default router;