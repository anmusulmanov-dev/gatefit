-- AlterTable
ALTER TABLE "memberships" ADD COLUMN     "training_days" SMALLINT[] DEFAULT ARRAY[]::SMALLINT[];

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "training_days" SMALLINT[] DEFAULT ARRAY[]::SMALLINT[];
