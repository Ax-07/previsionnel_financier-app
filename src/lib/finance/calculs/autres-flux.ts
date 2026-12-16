/**
 * « Autres » produits et charges datés (comptes 75/76/77/79 et 65/66/67 hors emprunts) :
 * produits financiers, exceptionnels, de gestion courante, transferts de charges ;
 * charges financières hors emprunts, exceptionnelles, de gestion courante.
 *
 * Source unique pour le compte de résultat mensuel, la TVA et la trésorerie :
 * - mois : date saisie (dateN / dateN1 / dateN2) si elle tombe dans l'exercice
 *   correspondant, sinon répartition uniforme ;
 * - TVA : taux saisi, sauf franchise ou régime « non récupérable » / « non applicable »
 *   (le montant saisi est alors le coût ou le produit définitif) ;
 * - trésorerie : montant TTC au même mois (pas de délai de règlement sur ces lignes).
 */

import type { YearKey } from "@/lib/finance/types/series";
import { n } from "@/lib/finance/utils";

export type SlotFn = (d: Date) => { yk: YearKey | null; mi: number };

export interface AutreFluxRow {
  actif?: boolean | null;
  montantN: unknown;
  montantN1: unknown;
  montantN2: unknown;
  dateN?: string | Date | null;
  dateN1?: string | Date | null;
  dateN2?: string | Date | null;
  tauxTVA?: unknown;
  typeTVA?: string | null;
}

export interface AutresFluxSeries {
  /** Montants HT (compte de résultat). */
  ht: Record<YearKey, number[]>;
  /** TVA collectée (produits) ou déductible (charges). */
  tva: Record<YearKey, number[]>;
  /** Flux de trésorerie TTC. */
  ttc: Record<YearKey, number[]>;
}

const YKS: readonly YearKey[] = ["y1", "y2", "y3"];

function montantOf(r: AutreFluxRow, yk: YearKey): number {
  return n(yk === "y1" ? r.montantN : yk === "y2" ? r.montantN1 : r.montantN2);
}

function dateOf(r: AutreFluxRow, yk: YearKey): string | Date | null | undefined {
  return yk === "y1" ? r.dateN : yk === "y2" ? r.dateN1 : r.dateN2;
}

/** Place `montant` au mois de `date` s'il appartient à l'exercice `yk`, sinon le répartit uniformément. */
export function serieDatee(
  montant: number,
  date: string | Date | null | undefined,
  yk: YearKey,
  nMois: number,
  slot: SlotFn,
): number[] {
  const s = Array<number>(nMois).fill(0);
  if (montant === 0 || nMois <= 0) return s;
  if (date) {
    const d = date instanceof Date ? date : new Date(String(date));
    if (!isNaN(d.getTime())) {
      const r = slot(d);
      if (r.yk === yk && r.mi >= 0 && r.mi < nMois) {
        s[r.mi] = montant;
        return s;
      }
    }
  }
  return s.fill(montant / nMois);
}

/** Taux de TVA applicable (0 en franchise ou si la TVA n'est ni collectée ni récupérable). */
export function tauxTVAAutreFlux(row: AutreFluxRow, isFranchise: boolean): number {
  if (isFranchise) return 0;
  if (row.typeTVA === "NON_RECUPERABLE" || row.typeTVA === "NON_APPLICABLE") return 0;
  return n(row.tauxTVA) / 100;
}

/** Séries HT / TVA / TTC d'un ensemble de lignes (les lignes inactives sont ignorées). */
export function seriesAutresFlux(
  rows: readonly AutreFluxRow[] | null | undefined,
  nMois: Record<YearKey, number>,
  slot: SlotFn,
  isFranchise: boolean,
): AutresFluxSeries {
  const zero = () => ({
    y1: Array<number>(nMois.y1).fill(0),
    y2: Array<number>(nMois.y2).fill(0),
    y3: Array<number>(nMois.y3).fill(0),
  });
  const out: AutresFluxSeries = { ht: zero(), tva: zero(), ttc: zero() };
  for (const r of rows ?? []) {
    if (r.actif === false) continue;
    const t = tauxTVAAutreFlux(r, isFranchise);
    for (const yk of YKS) {
      const s = serieDatee(montantOf(r, yk), dateOf(r, yk), yk, nMois[yk], slot);
      for (let i = 0; i < s.length; i++) {
        const v = s[i] ?? 0;
        out.ht[yk][i]! += v;
        out.tva[yk][i]! += v * t;
        out.ttc[yk][i]! += v * (1 + t);
      }
    }
  }
  return out;
}
