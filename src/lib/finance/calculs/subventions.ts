/**
 * Subventions et aides du module « Financement » (table `subvention`).
 *
 * - PRET_HONNEUR : dette envers le dirigeant, traitée avec les comptes courants.
 * - SUBVENTION_INVESTISSEMENT : capitaux propres (PCG 131) à la date
 *   d'encaissement, puis virée au résultat (produit exceptionnel, PCG 777) au
 *   rythme des amortissements. Sans lien saisi avec une immobilisation, la
 *   quote-part suit les dotations de l'ensemble des immobilisations amortissables :
 *   quote-part du mois = montant × dotations du mois / valeur restant à amortir
 *   à la date de la subvention. Elle n'est pas encaissée et sort de la CAF.
 * - Autres types (aide au démarrage, autre, subvention d'exploitation saisie
 *   ici) : ressource non remboursable, présentée en capitaux propres
 *   (« Autres aides reçues »), sans reprise au résultat.
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, type YearAcc } from "@/lib/finance/utils";
import {
  planAmortMensuel,
  type GrilleExercices,
  type ImmoAmortInput,
} from "@/lib/finance/calculs/amortissements";

type SubventionRow = ScenarioFinData["subventions"][number];

/** Date d'entrée en trésorerie et au bilan : encaissement, à défaut obtention. */
export function dateRefSubvention(s: Pick<SubventionRow, "dateEncaissement" | "dateObtention">): Date | null {
  const raw = s.dateEncaissement ?? s.dateObtention;
  if (!raw) return null;
  const d = new Date(String(raw instanceof Date ? raw.toISOString() : raw));
  return isNaN(d.getTime()) ? null : d;
}

export function estSubventionInvestissement(s: Pick<SubventionRow, "type">): boolean {
  return s.type === "SUBVENTION_INVESTISSEMENT";
}

/**
 * Quote-part des subventions d'investissement virée au résultat,
 * par mois absolu (année × 12 + mois 0-based).
 */
export function quotePartSubventionsMensuelle(
  subventions: readonly SubventionRow[],
  immobilisations: readonly (ImmoAmortInput & { actif?: boolean | null })[],
  grille: GrilleExercices,
): Map<number, number> {
  const out = new Map<number, number>();
  const subvs = subventions.filter((s) => estSubventionInvestissement(s) && n(s.montant) > 0 && dateRefSubvention(s));
  if (subvs.length === 0) return out;

  const dotations = new Map<number, number>();
  for (const immo of immobilisations) {
    if (immo.actif === false) continue;
    for (const [m, v] of planAmortMensuel(immo, grille)) dotations.set(m, (dotations.get(m) ?? 0) + v);
  }
  const mois = [...dotations.keys()].sort((a, b) => a - b);

  for (const s of subvs) {
    const d = dateRefSubvention(s)!;
    const debut = d.getFullYear() * 12 + d.getMonth();
    const restant = mois.filter((m) => m >= debut).reduce((a, m) => a + dotations.get(m)!, 0);
    if (restant <= 0) continue;
    const montant = n(s.montant);
    for (const m of mois) {
      if (m < debut) continue;
      out.set(m, (out.get(m) ?? 0) + (montant * dotations.get(m)!) / restant);
    }
  }
  return out;
}

/**
 * Soldes de fin d'exercice des subventions au passif (capitaux propres).
 * `quotePartParExercice` : quote-part virée au résultat pendant chaque exercice.
 */
export function subventionsAuBilan(
  subventions: readonly SubventionRow[],
  quotePartParExercice: YearAcc,
  bornes: { y1: Date; y2: Date; y3: Date },
): { subventionsInvest: YearAcc; autresAides: YearAcc } {
  const subventionsInvest: YearAcc = { y1: 0, y2: 0, y3: 0 };
  const autresAides: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const s of subventions) {
    if (s.type === "PRET_HONNEUR") continue;
    const d = dateRefSubvention(s);
    if (!d) continue;
    const cible = estSubventionInvestissement(s) ? subventionsInvest : autresAides;
    for (const yk of ["y1", "y2", "y3"] as const) if (d < bornes[yk]) cible[yk] += n(s.montant);
  }
  subventionsInvest.y1 -= quotePartParExercice.y1;
  subventionsInvest.y2 -= quotePartParExercice.y1 + quotePartParExercice.y2;
  subventionsInvest.y3 -= quotePartParExercice.y1 + quotePartParExercice.y2 + quotePartParExercice.y3;
  return { subventionsInvest, autresAides };
}
