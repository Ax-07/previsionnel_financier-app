/**
 * Moteur de calcul trésorerie — helpers métier extraits de tresorerie.ts.
 *
 * Contient les fonctions de bas niveau manipulant des séries mensuelles
 * spécifiques au tableau de trésorerie prévisionnel.
 */

import type { MonthlySeries } from "@/lib/finance/calculs/monthly";
import { zeroSeries, uniformMonthly } from "@/lib/finance/calculs/monthly";

// ── Parsers salariés ──────────────────────────────────────────────────────────

/**
 * Lit un détail mensuel JSON `{ effectif: number[12], brutIndividuel: number[12] }`
 * et retourne la série brut mensuel (effectif × brutIndividuel par mois).
 * Retourne `null` si le détail est absent, mal formé ou entièrement nul.
 */
export function parseDetailMensuel(json: unknown): MonthlySeries | null {
  if (!json || typeof json !== "object") return null;
  const obj = json as Record<string, unknown>;
  const effectif = obj["effectif"];
  const brutIndividuel = obj["brutIndividuel"];
  if (!Array.isArray(effectif) || !Array.isArray(brutIndividuel)) return null;
  if (effectif.length < 12 || brutIndividuel.length < 12) return null;
  const series = Array.from(
    { length: 12 },
    (_, i) => Number(effectif[i] ?? 0) * Number(brutIndividuel[i] ?? 0),
  ) as MonthlySeries;
  const total = series.reduce((a, b) => a + b, 0);
  return total > 0 ? series : null;
}

/**
 * Retourne la série mensuelle brut d'un salarié/dirigeant :
 *  - depuis le détailMensuel JSON si disponible et non nul
 *  - sinon répartition annuelle uniforme sur 12 mois
 *
 * `moisDebut` (0 = Jan) permet de pivoter la série depuis l'indexation
 * calendaire vers l'indexation relative à l'exercice, corrigeant le
 * décalage quand l'exercice ne commence pas en janvier.
 */
export function salarieMonthlyBrut(
  montantAnnuel: number,
  detail: unknown,
  moisDebut = 0,
  nMois = 12,
): MonthlySeries {
  const raw = parseDetailMensuel(detail);
  if (!raw) return uniformMonthly(montantAnnuel, nMois);
  // Pivot : exercice[k] = calendrier[(moisDebut + k) % 12]
  return Array.from({ length: nMois }, (_, k) => raw[(moisDebut + k) % 12]!) as MonthlySeries;
}

// ── Décalages client / fournisseur ────────────────────────────────────────────

/**
 * Décale une série mensuelle de `delayMonths` mois entiers.
 * Le flux qui dépasse M12 est retourné dans `overflow` pour être
 * injecté comme `prevYearOverflow` de l'exercice suivant.
 */
export function shiftSeries(
  series: MonthlySeries,
  delayMonths: number,
  prevYearOverflow?: MonthlySeries,
  outputLength = series.length,
  overflowLength = series.length,
): { shifted: MonthlySeries; overflow: MonthlySeries } {
  const shifted = zeroSeries(outputLength);
  const overflow = zeroSeries(overflowLength);

  if (prevYearOverflow) {
    for (let m = 0; m < outputLength; m++) {
      shifted[m] = (shifted[m] ?? 0) + (prevYearOverflow[m] ?? 0);
    }
  }

  for (let m = 0; m < series.length; m++) {
    const val = series[m] ?? 0;
    const target = m + delayMonths;
    if (target < outputLength) {
      shifted[target] = (shifted[target] ?? 0) + val;
    } else if (target < outputLength + overflowLength) {
      overflow[target - outputLength] = (overflow[target - outputLength] ?? 0) + val;
    }
  }
  return { shifted, overflow };
}

/**
 * Décale une série mensuelle d'un délai fractionnaire (en mois, ex : 1.5 pour 45 j).
 * La fraction est répartie linéairement entre les deux mois adjacents :
 *   - `(1 - frac) × valeur` → mois `m + floor`
 *   - `frac × valeur`       → mois `m + floor + 1`
 *
 * Permet de distinguer 15 j, 30 j, 45 j, 60 j avec une précision demi-mois.
 */
export function shiftSeriesWeighted(
  series: MonthlySeries,
  delayMonths: number,
  prevYearOverflow?: MonthlySeries,
  outputLength = series.length,
  overflowLength = series.length,
): { shifted: MonthlySeries; overflow: MonthlySeries } {
  const shifted = zeroSeries(outputLength);
  const overflow = zeroSeries(overflowLength);

  if (prevYearOverflow) {
    for (let m = 0; m < outputLength; m++) {
      shifted[m] = (shifted[m] ?? 0) + (prevYearOverflow[m] ?? 0);
    }
  }

  const floor = Math.floor(delayMonths);
  const frac = delayMonths - floor;
  const w0 = 1 - frac;
  const w1 = frac;

  for (let m = 0; m < series.length; m++) {
    const val = series[m] ?? 0;
    if (val === 0) continue;

    if (w0 > 0) {
      const t0 = m + floor;
      if (t0 < outputLength) shifted[t0] = (shifted[t0] ?? 0) + val * w0;
      else if (t0 < outputLength + overflowLength) overflow[t0 - outputLength] = (overflow[t0 - outputLength] ?? 0) + val * w0;
    }

    if (w1 > 0) {
      const t1 = m + floor + 1;
      if (t1 < outputLength) shifted[t1] = (shifted[t1] ?? 0) + val * w1;
      else if (t1 < outputLength + overflowLength) overflow[t1 - outputLength] = (overflow[t1 - outputLength] ?? 0) + val * w1;
    }
  }
  return { shifted, overflow };
}

/**
 * Encours de fin d'exercice d'un flux réglé avec délai (créances clients, dettes
 * fournisseurs) : part des montants de l'exercice qui ne sera encaissée ou payée
 * qu'après la clôture. Calculé avec le même décalage que le plan de trésorerie
 * (`shiftSeriesWeighted`), donc exact quelle que soit la saisonnalité.
 */
export function encoursFinExercice(
  series: { y1: MonthlySeries; y2: MonthlySeries; y3: MonthlySeries },
  delayMonths: number,
  durees: { y1: number; y2: number; y3: number },
): { y1: number; y2: number; y3: number } {
  if (!(delayMonths > 0)) return { y1: 0, y2: 0, y3: 0 };
  const total = (s: MonthlySeries) => s.reduce((a, v) => a + (v ?? 0), 0);
  const a = shiftSeriesWeighted(series.y1, delayMonths, undefined, durees.y1, durees.y2);
  const b = shiftSeriesWeighted(series.y2, delayMonths, a.overflow, durees.y2, durees.y3);
  const c = shiftSeriesWeighted(series.y3, delayMonths, b.overflow, durees.y3, Math.max(12, durees.y3));
  return { y1: total(a.overflow), y2: total(b.overflow), y3: total(c.overflow) };
}

// ── Soldes ────────────────────────────────────────────────────────────────────

/**
 * Calcule le solde de trésorerie cumulé mois par mois.
 *
 * @param variation    - flux net mensuel (encaissements − décaissements)
 * @param initialSolde - solde d'ouverture de l'exercice
 */
export function computeSoldeMonthly(
  variation: MonthlySeries,
  initialSolde: number,
): { soldePrecedent: MonthlySeries; soldeFinal: MonthlySeries } {
  const soldePrecedent = zeroSeries(variation.length);
  const soldeFinal = zeroSeries(variation.length);
  let running = initialSolde;
  for (let m = 0; m < variation.length; m++) {
    soldePrecedent[m] = running;
    soldeFinal[m] = running + (variation[m] ?? 0);
    running = soldeFinal[m]!;
  }
  return { soldePrecedent, soldeFinal };
}

// ── IS ────────────────────────────────────────────────────────────────────────

/**
 * Répartit l'IS annuel en 4 acomptes trimestriels versés aux mois 3, 6, 9 et 12
 * (index 2, 5, 8, 11 en base zéro).
 */
export function isQuarterly(isTotal: number, nMois = 12): MonthlySeries {
  if (isTotal <= 0) return zeroSeries(nMois);
  const q = isTotal / 4;
  const s = zeroSeries(nMois);
  for (const idx of quarterSlots(nMois, true)) s[idx] = (s[idx] ?? 0) + q;
  return s;
}

/**
 * Calendrier de paiement de l'IS (CGI art. 1668), source unique pour le plan de
 * trésorerie et la dette d'IS au bilan :
 * - 1er exercice : aucun acompte ;
 * - exercices suivants : 4 acomptes trimestriels (3e, 6e, 9e, 12e mois de l'exercice)
 *   de 25 % de l'IS de l'exercice précédent ramené à 12 mois, dus seulement si cet IS
 *   dépasse 3 000 € ;
 * - solde (IS − acomptes, remboursé s'il est négatif) : le 15 du 4e mois suivant la
 *   clôture, ou le 15 mai pour un exercice clos le 31 décembre.
 *
 * `dette` = IS de l'exercice − acomptes versés (négative = créance sur l'État).
 */
export function planPaiementIS(
  isParAnnee: { y1: number; y2: number; y3: number },
  durees: { y1: number; y2: number; y3: number },
  yearStarts: readonly [Date, Date, Date, Date],
): {
  series: { y1: number[]; y2: number[]; y3: number[] };
  acomptes: { y1: number; y2: number; y3: number };
  dette: { y1: number; y2: number; y3: number };
} {
  const YK = ["y1", "y2", "y3"] as const;
  const series = { y1: zeroSeries(durees.y1), y2: zeroSeries(durees.y2), y3: zeroSeries(durees.y3) };
  const acomptes = { y1: 0, y2: 0, y3: 0 };
  for (let k = 0; k < 3; k++) {
    const yk = YK[k]!;
    const nMois = durees[yk];
    if (k === 0) continue;
    const prev = YK[k - 1]!;
    // Acomptes de l'exercice : 25 % de l'IS précédent ramené à 12 mois
    const base = durees[prev] > 0 ? (isParAnnee[prev] * 12) / durees[prev] : 0;
    if (base > 3000) {
      for (let i = 0; i < nMois; i++) {
        if ((i + 1) % 3 === 0) {
          series[yk][i] = (series[yk][i] ?? 0) + base / 4;
          acomptes[yk] += base / 4;
        }
      }
    }
    // Solde de l'exercice précédent
    const clotureDecembre = yearStarts[k]!.getMonth() === 0;
    const idx = Math.min(clotureDecembre ? 4 : 3, nMois - 1);
    if (idx >= 0) series[yk][idx] = (series[yk][idx] ?? 0) + isParAnnee[prev] - acomptes[prev];
  }
  return {
    series,
    acomptes,
    dette: {
      y1: isParAnnee.y1 - acomptes.y1,
      y2: isParAnnee.y2 - acomptes.y2,
      y3: isParAnnee.y3 - acomptes.y3,
    },
  };
}

function quarterSlots(nMois: number, includeLast: boolean): number[] {
  if (nMois === 12) return includeLast ? [2, 5, 8, 11] : [2, 5, 8];
  const factors = includeLast ? [0.25, 0.5, 0.75, 1] : [0.25, 0.5, 0.75];
  return Array.from(
    new Set(
      factors
        .map((f) => Math.min(nMois - 1, Math.max(0, Math.ceil(nMois * f) - 1)))
        .filter((idx) => idx >= 0),
    ),
  );
}
