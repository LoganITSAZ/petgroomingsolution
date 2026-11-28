-- AlterTable
ALTER TABLE "staff" ADD COLUMN     "sessionVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "sessionVersion" INTEGER NOT NULL DEFAULT 0;
