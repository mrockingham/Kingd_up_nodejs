ALTER TABLE "Variant" ADD COLUMN "syncVariantId" BIGINT;
DROP INDEX IF EXISTS "Variant_printfulId_key";
CREATE UNIQUE INDEX "Variant_syncVariantId_key" ON "Variant"("syncVariantId");
