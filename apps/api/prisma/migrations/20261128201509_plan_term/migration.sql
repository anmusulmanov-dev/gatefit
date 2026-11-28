-- CreateEnum
CREATE TYPE "plan_term" AS ENUM ('rolling', 'calendar_month');

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "term" "plan_term" NOT NULL DEFAULT 'rolling';
