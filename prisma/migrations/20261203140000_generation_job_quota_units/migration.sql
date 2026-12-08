-- AlterTable
ALTER TABLE "GenerationJob" ADD COLUMN "outputType" "OutputType" NOT NULL DEFAULT 'IMAGE',
ADD COLUMN "quotaUnits" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "GenerationJob_adapterType_outputType_createdAt_idx" ON "GenerationJob"("adapterType", "outputType", "createdAt");

-- CreateIndex
CREATE INDEX "GenerationJob_userId_outputType_createdAt_idx" ON "GenerationJob"("userId", "outputType", "createdAt");
