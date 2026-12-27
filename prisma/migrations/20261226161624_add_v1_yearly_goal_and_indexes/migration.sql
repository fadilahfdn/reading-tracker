-- AlterTable
ALTER TABLE "User" ADD COLUMN     "yearlyGoal" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "User_resetToken_key" ON "User"("resetToken");

-- CreateIndex
CREATE INDEX "Book_userId_status_idx" ON "Book"("userId", "status");

-- CreateIndex
CREATE INDEX "Book_userId_completedAt_idx" ON "Book"("userId", "completedAt");
