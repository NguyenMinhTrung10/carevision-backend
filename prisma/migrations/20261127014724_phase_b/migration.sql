-- AlterTable
ALTER TABLE "Alert" ADD COLUMN     "escalatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Camera" ADD COLUMN     "enabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "escalationSeconds" INTEGER NOT NULL DEFAULT 120;
