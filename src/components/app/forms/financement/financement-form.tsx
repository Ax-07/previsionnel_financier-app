"use client";

import type { ApportRow, EmpruntWithEcheancier, SubventionRow } from "@/lib/schemas/financement";
import type { ImmobilisationRow } from "@/lib/schemas/investissement";
import { TableauApports } from "./tableau-apports";
import { TableauEmprunts } from "./tableau-emprunts";
import { TableauSubventions } from "./tableau-subventions";

export interface FinancementFormProps {
  dossierId: string;
  apports?:  ApportRow[];
  emprunts?: EmpruntWithEcheancier[];
  subventions?: SubventionRow[];
  immobilisations?: ImmobilisationRow[];
  dateDebutExerciceN?: string;
}

export function FinancementForm({
  dossierId,
  apports  = [],
  emprunts = [],
  subventions = [],
  immobilisations = [],
  dateDebutExerciceN,
}: FinancementFormProps) {
  return (
    <div className="h-full space-y-10 overflow-y-auto py-8 px-4 2xl:px-32">
      <TableauApports  dossierId={dossierId} initialData={apports}  dateDebutExerciceN={dateDebutExerciceN} />
      <TableauEmprunts dossierId={dossierId} initialData={emprunts} dateDebutExerciceN={dateDebutExerciceN} />
      <TableauSubventions
        dossierId={dossierId}
        initialData={subventions}
        immobilisations={immobilisations}
        dateDebutExerciceN={dateDebutExerciceN}
      />
    </div>
  );
}
