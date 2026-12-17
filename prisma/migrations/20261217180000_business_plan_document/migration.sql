-- Document « Business plan » (éditeur), un par scénario
CREATE TABLE "business_plan_document" (
    "id" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "contenu" JSONB NOT NULL,
    "miseEnPage" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_plan_document_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_plan_document_scenarioId_key" ON "business_plan_document"("scenarioId");

ALTER TABLE "business_plan_document" ADD CONSTRAINT "business_plan_document_scenarioId_fkey"
    FOREIGN KEY ("scenarioId") REFERENCES "scenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;
