import { Router } from "express";
import { authenticate } from "../middleware/auth";
import { isAdmin } from "../middleware/admin";
import {
  getAllOrders,
  updateOrderStatus,
  syncPrintfulHandler,
} from "../controllers/admin.controller";
import { listProducts, productCosts, setPrices, updateProduct } from "../controllers/adminProducts.controller";
import { retryFulfillment } from "../controllers/checkout.controller";
import { shippingUpdatesStatus, syncOrderShipping, turnOnShippingUpdates } from "../controllers/shipping.controller";
import { printfulGarment, printfulStatus } from "../controllers/printfulCatalog.controller";

const router = Router();
router.use(authenticate, isAdmin);


// GET /api/admin/orders - Get all orders
router.get("/orders", getAllOrders);

// PUT /api/admin/orders/:orderId - Update an order's status
router.put("/orders/:orderId", updateOrderStatus);

// POST /api/admin/orders/:orderId/retry-fulfillment - Send a paid order to Printful again
router.post("/orders/:orderId/retry-fulfillment", retryFulfillment);

// POST /api/admin/orders/:orderId/sync-shipping - Ask Printful what has shipped for this order
router.post("/orders/:orderId/sync-shipping", syncOrderShipping);

// GET /api/admin/shipping-updates - Whether Printful tells the store about shipments, and whether emails are on
router.get("/shipping-updates", shippingUpdatesStatus);

// POST /api/admin/shipping-updates - Point Printful's webhook at this server
router.post("/shipping-updates", turnOnShippingUpdates);

// GET /api/admin/products - Every product in the Printful store, hidden ones included
router.get("/products", listProducts);

// PATCH /api/admin/products/:id - Change a product's type, collection, description or visibility
router.patch("/products/:id", updateProduct);

// PUT /api/admin/products/:id/prices - Set the store's own prices, which imports keep
router.put("/products/:id/prices", setPrices);

// GET /api/admin/products/:id/costs - What Printful charges for each variant (read-only)
router.get("/products/:id/costs", productCosts);

// --- Other Admin Routes ---

// POST /api/admin/sync-printful - Your existing sync function
router.post("/sync-printful", syncPrintfulHandler);

// GET /api/admin/printful/status - Store type and what the Printful key may do (read-only)
router.get("/printful/status", printfulStatus);

// GET /api/admin/printful/garments/:key - A blank's colors, costs and print areas (read-only)
router.get("/printful/garments/:key", printfulGarment);

export default router;