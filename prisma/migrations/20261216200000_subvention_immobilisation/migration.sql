-- Subvention : immobilisation financée (quote-part au rythme de son amortissement) et activation
ALTER TABLE "subvention" ADD COLUMN "immobilisationId" TEXT,
ADD COLUMN "actif" BOOLEAN NOT NULL DEFAULT true;
