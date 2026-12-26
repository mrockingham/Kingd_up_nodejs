-- CreateTable
CREATE TABLE "ProductSet" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT true,
    "discountPercent" INTEGER NOT NULL DEFAULT 5,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductSetPiece" (
    "setId" INTEGER NOT NULL,
    "productId" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "ProductSetPiece_pkey" PRIMARY KEY ("setId","productId")
);

-- CreateIndex
CREATE INDEX "ProductSetPiece_productId_idx" ON "ProductSetPiece"("productId");

-- AddForeignKey
ALTER TABLE "ProductSetPiece" ADD CONSTRAINT "ProductSetPiece_setId_fkey" FOREIGN KEY ("setId") REFERENCES "ProductSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductSetPiece" ADD CONSTRAINT "ProductSetPiece_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

