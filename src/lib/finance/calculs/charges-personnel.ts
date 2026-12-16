/**
 * Lignes « Autres charges / Remboursements de frais / Participation » de l'onglet
 * Personnel, et versements de la participation (Divers).
 *
 * - AUTRE (primes, indemnités, avantages, intéressement…) : charges de personnel,
 *   payées à la date saisie (sinon réparties sur l'exercice).
 * - REMBOURSEMENT (frais de déplacement, repas…) : charges externes (PCG 625),
 *   payées à la date saisie (sinon réparties).
 * - PARTICIPATION (réserve spéciale de participation) : charge de l'exercice
 *   (PCG 691), constatée à la clôture, présentée après le résultat exceptionnel.
 *   Elle reste due aux salariés (dette) jusqu'à son versement, saisi dans Divers
 *   (« Versements de la participation »). Fiscalement, elle est déductible de
 *   l'exercice au cours duquel elle est répartie, soit l'exercice suivant
 *   (CGI art. 237 bis A II).
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import type { YearKey } from "@/lib/finance/types/series";
import { n } from "@/lib/finance/utils";
import { serieDatee, type SlotFn } from "@/lib/finance/calculs/autres-flux";

type YearAcc = Record<YearKey, number>;
type Ligne = ScenarioFinData["lignesChargesPersonnel"][number];
type FluxDate = ScenarioFinData["deblocagesParticipation"][number];
type Series = Record<YearKey, number[]>;

const YKS = ["y1", "y2", "y3"] as const;

function vide(nMois: Record<YearKey, number>): Series {
  return { y1: Array<number>(nMois.y1).fill(0), y2: Array<number>(nMois.y2).fill(0), y3: Array<number>(nMois.y3).fill(0) };
}

function lignesDatees(
  rows: readonly { actif?: boolean | null; dateN?: string | null; montantN: unknown; dateN1?: string | null; montantN1: unknown; dateN2?: string | null; montantN2: unknown }[],
  nMois: Record<YearKey, number>,
  slot: SlotFn,
): Series {
  const out = vide(nMois);
  for (const r of rows) {
    if (r.actif === false) continue;
    const lignes = [["y1", r.dateN, r.montantN], ["y2", r.dateN1, r.montantN1], ["y3", r.dateN2, r.montantN2]] as const;
    for (const [yk, date, montant] of lignes) {
      const m = n(montant);
      if (m === 0 || nMois[yk] <= 0) continue;
      const s = serieDatee(m, date || null, yk, nMois[yk], slot);
      for (let i = 0; i < nMois[yk]; i++) out[yk][i]! += s[i] ?? 0;
    }
  }
  return out;
}

/** Autres charges de personnel (type AUTRE), au mois de leur date. */
export function seriesAutresChargesPersonnel(
  rows: readonly Ligne[] | null | undefined, nMois: Record<YearKey, number>, slot: SlotFn,
): Series {
  return lignesDatees((rows ?? []).filter((r) => r.type === "AUTRE"), nMois, slot);
}

/** Remboursements de frais (type REMBOURSEMENT), au mois de leur date. */
export function seriesRemboursementsFrais(
  rows: readonly Ligne[] | null | undefined, nMois: Record<YearKey, number>, slot: SlotFn,
): Series {
  return lignesDatees((rows ?? []).filter((r) => r.type === "REMBOURSEMENT"), nMois, slot);
}

/** Participation des salariés de chaque exercice (charge constatée à la clôture). */
export function participationParExercice(rows: readonly Ligne[] | null | undefined): YearAcc {
  const out: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const r of rows ?? []) {
    if (r.actif === false || r.type !== "PARTICIPATION") continue;
    out.y1 += n(r.montantN);
    out.y2 += n(r.montantN1);
    out.y3 += n(r.montantN2);
  }
  return out;
}

/** Versements de la participation (Divers), au mois de leur date. */
export function seriesVersementsParticipation(
  rows: readonly FluxDate[] | null | undefined, nMois: Record<YearKey, number>, slot: SlotFn,
): { series: Series; parExercice: YearAcc } {
  const series = lignesDatees(rows ?? [], nMois, slot);
  const parExercice: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const yk of YKS) parExercice[yk] = series[yk].reduce((a, v) => a + v, 0);
  return { series, parExercice };
}

/** Dette de participation envers les salariés à la clôture (charges − versements cumulés). */
export function detteParticipation(charges: YearAcc, versements: YearAcc): YearAcc {
  const out: YearAcc = { y1: 0, y2: 0, y3: 0 };
  let cumul = 0;
  for (const yk of YKS) {
    cumul += charges[yk] - versements[yk];
    out[yk] = cumul;
  }
  return out;
}

/**
 * Ajustement fiscal de la participation : déductible l'exercice suivant celui de
 * sa constatation (la participation de l'exercice est hors base taxable de
 * l'exercice puisqu'elle est comptée après le résultat exceptionnel).
 */
export function deductionFiscaleParticipation(charges: YearAcc): YearAcc {
  return { y1: 0, y2: -charges.y1, y3: -charges.y2 };
}
