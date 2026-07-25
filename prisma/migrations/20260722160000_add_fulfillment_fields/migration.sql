ALTER TABLE "Order"
ADD COLUMN "stripePaymentIntentId" TEXT,
ADD COLUMN "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN "shippingCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'usd',
ADD COLUMN "printfulOrderId" TEXT,
ADD COLUMN "printfulStatus" TEXT,
ADD COLUMN "printfulShippingMethod" TEXT,
ADD COLUMN "fulfillmentError" TEXT,
ADD COLUMN "trackingNumber" TEXT,
ADD COLUMN "trackingUrl" TEXT;

CREATE UNIQUE INDEX "Order_stripePaymentIntentId_key" ON "Order"("stripePaymentIntentId");
CREATE UNIQUE INDEX "Order_printfulOrderId_key" ON "Order"("printfulOrderId");
