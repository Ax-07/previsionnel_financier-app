-- Report en arrière des déficits (carry-back)
ALTER TABLE "parametres_is" ADD COLUMN "carryBackEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "beneficeAnterieur" DECIMAL(15,2) NOT NULL DEFAULT 0;
