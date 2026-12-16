import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, type YearKey, type YearAcc } from "@/lib/finance/utils";

// ── Flux d'une ligne d'échéancier (source unique) ────────────────────────────

/** Champs d'une ligne d'échéancier utilisés par le moteur. */
export interface LigneEcheancierFlux {
  moisNumero?: number | null;
  interesMois: unknown;
  assuranceMois: unknown;
  capitalRembourse: unknown;
  mensualiteTotale?: unknown;
}

/**
 * Flux économiques d'une ligne d'échéancier.
 *
 * - `moisNumero = -1` (frais de dossier, traités via `emprunt.fraisDossier`)
 *   et `moisNumero = 0` (jour du déblocage, aucune échéance) ne portent aucun flux.
 * - `interets` = intérêts de la période : charge financière, payée ou capitalisée.
 * - `assurance` = assurance emprunteur : charge externe (PCG 616), payée avec
 *   l'échéance (ou capitalisée avec les intérêts pendant un différé total).
 * - `capital` = capital remboursé. Pendant un différé total (échéance payée = 0),
 *   il vaut −intérêts : les intérêts sont capitalisés, la dette augmente sans
 *   sortie de trésorerie. Ils sont ensuite remboursés avec le capital.
 *
 * Ainsi `interets + assurance + capital` = montant réellement décaissé, et
 * Σ capital = montant emprunté : plan de trésorerie, bilan et tableau de
 * financement restent cohérents.
 */
export function fluxLigneEcheancier(ligne: LigneEcheancierFlux): { interets: number; assurance: number; capital: number } {
  const mois = ligne.moisNumero ?? 1;
  if (mois <= 0) return { interets: 0, assurance: 0, capital: 0 };
  const interets = n(ligne.interesMois);
  const assurance = n(ligne.assuranceMois);
  const echeancePayee = ligne.mensualiteTotale;
  const differeTotal =
    echeancePayee !== undefined && echeancePayee !== null && n(echeancePayee) === 0 && interets + assurance > 0;
  const capital = differeTotal ? -(interets + assurance) : n(ligne.capitalRembourse);
  return { interets, assurance, capital };
}

// ── Intérêts d'emprunts (depuis l'échéancier) ────────────────────────────────

/**
 * Agrège les intérêts (hors assurance) de tous les emprunts actifs par exercice fiscal.
 *
 * @param toExerciceKey – mappeur date → "y1"|"y2"|"y3"|null (de makeExerciceHelpers)
 */
export function calcInteretsEmprunts(
  data: Pick<ScenarioFinData, "emprunts">,
  toExerciceKey: (date: Date | string) => YearKey | null,
): YearAcc {
  const acc: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const emprunt of data.emprunts) {
    for (const ligne of emprunt.lignesEcheancier) {
      const dateStr =
        ligne.dateEcheance instanceof Date
          ? ligne.dateEcheance.toISOString()
          : String(ligne.dateEcheance);
      const yk = toExerciceKey(dateStr);
      if (yk) {
        acc[yk] += fluxLigneEcheancier(ligne).interets;
      }
    }
  }
  return acc;
}

// ── Capital remboursé (depuis l'échéancier) ───────────────────────────────────

/**
 * Agrège le capital amorti (remboursement principal) par exercice fiscal.
 * Utile pour le tableau de financement et le bilan.
 */
export function calcCapitalRembourse(
  data: Pick<ScenarioFinData, "emprunts">,
  toExerciceKey: (date: Date | string) => YearKey | null,
): YearAcc {
  const acc: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const emprunt of data.emprunts) {
    for (const ligne of emprunt.lignesEcheancier) {
      const dateStr =
        ligne.dateEcheance instanceof Date
          ? ligne.dateEcheance.toISOString()
          : String(ligne.dateEcheance);
      const yk = toExerciceKey(dateStr);
      if (yk) {
        acc[yk] += fluxLigneEcheancier(ligne).capital;
      }
    }
  }
  return acc;
}

// ── Frais de dossier (depuis l'échéancier) ───────────────────────────────────

/**
 * Agrège les frais de dossier par exercice fiscal.
 * Source unique : emprunt.fraisDossier + emprunt.dateDéblocage (champs directs DB).
 */
export function calcFraisDossier(
  data: Pick<ScenarioFinData, "emprunts">,
  toExerciceKey: (date: Date | string) => YearKey | null,
): YearAcc {
  const acc: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const emprunt of data.emprunts) {
    const frais = n(emprunt.fraisDossier ?? 0);
    if (frais <= 0) continue;
    const yk = toExerciceKey(emprunt.dateDéblocage);
    if (yk) {
      acc[yk] += frais;
    }
  }
  return acc;
}
