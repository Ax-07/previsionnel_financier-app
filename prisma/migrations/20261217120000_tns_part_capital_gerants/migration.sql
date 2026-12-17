-- Part du capital des gérants TNS (dividendes soumis à cotisations au-delà de 10 %)
ALTER TABLE "parametres_entreprise" ADD COLUMN "tnsPartCapitalGerants" DECIMAL(5,2) NOT NULL DEFAULT 100;
