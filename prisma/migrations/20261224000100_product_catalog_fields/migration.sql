-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "collection" TEXT,
ADD COLUMN     "hidden" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "type" TEXT;

-- The lion and logo pieces sold before collections existed are the Originals.
UPDATE "Product" SET "collection" = 'originals';
