-- Corrige le nom des scénarios par défaut créés avec un libellé mal encodé
-- (UTF-8 relu en Latin-1 : "ScÃ©nario rÃ©aliste" au lieu de "Scénario réaliste").
UPDATE "scenario"
SET "nom" = 'Scénario réaliste'
WHERE "nom" = 'ScÃ©nario rÃ©aliste';
