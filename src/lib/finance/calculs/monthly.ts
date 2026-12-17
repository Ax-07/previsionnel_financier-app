/**
 * Calculs mensuels (source unique de vérité)
 *
 * `buildMonthlyCalc(data, dateDemarrage)` distribue chaque poste financier
 * sur 12 mois × 3 exercices.
 *
 * Règles de répartition :
 *  - CA / Achats   → saisonnaliteCA / saisonnaliteAchats (JSON % par mois)
 *                    ou répartition uniforme si absente
 *  - ChargeExpl.   → frequence (MENSUELLE / TRIMESTRIELLE / ANNUELLE) + moisPaiement
 *  - Emprunts      → tableau d'échéancier (mois exact)
 *  - Amortissements→ dotationAnnuelle ÷ 12 par exercice (pFin/pDeb appliqués)
 *  - Autres postes → répartition uniforme ÷ 12
 *
 * `buildFinCalc` importe ce module et somme les séries pour ses YearAcc.
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n } from "@/lib/finance/utils";
import type { YearKey } from "@/lib/finance/utils";
import { buildScenarioCalendar } from "@/lib/finance/pipeline/calendar";
import { fluxLigneEcheancier } from "@/lib/finance/calculs/emprunts";
import { commissionHT } from "@/lib/finance/calculs/ca";
import { grilleExercices, planAmortMensuel } from "@/lib/finance/calculs/amortissements";
import { seriesAutresFlux, type AutreFluxRow } from "@/lib/finance/calculs/autres-flux";
import { seriesCreditBail } from "@/lib/finance/calculs/credit-bail";
import { moisCessionParImmo, resoudreCessions } from "@/lib/finance/calculs/cessions";
import { regularisations, seriesPrets } from "@/lib/finance/calculs/divers-bilan";
import {
  participationParExercice,
  seriesAutresChargesPersonnel,
  seriesRemboursementsFrais,
} from "@/lib/finance/calculs/charges-personnel";
import {
  dateComptableSubvention,
  estAideExploitation,
  quotePartSubventionsMensuelle,
  subventionsActives,
} from "@/lib/finance/calculs/subventions";

// ── Types ─────────────────────────────────────────────────────────────────────

// Définis dans types/series.ts et re-exportés ici pour compatibilité.
import type { MonthlySeries, MonthlyAcc } from "@/lib/finance/types/series";
export type { MonthlySeries, MonthlyAcc };

// ── Helpers de séries mensuelles (source unique de vérité) ───────────────────

export const FR_MONTHS = [
  "Jan", "Fév", "Mar", "Avr", "Mai", "Jun",
  "Jul", "Aoû", "Sep", "Oct", "Nov", "Déc",
] as const;

/**
 * Crée une série de 12 zéros mutables.
 * Retourne `number[]` (mutable) pour permettre l'accumulation interne.
 * Les consommateurs reçoivent la valeur via `MonthlySeries` (readonly) à la frontière publique.
 */
export function zeroSeries(nMois = 12): number[] {
  return Array(nMois).fill(0) as number[];
}

export function sumSeries(a: MonthlySeries, b: MonthlySeries): MonthlySeries {
  return a.map((v, i) => v + (b[i] ?? 0));
}

export function subSeries(a: MonthlySeries, b: MonthlySeries): MonthlySeries {
  return a.map((v, i) => v - (b[i] ?? 0));
}

export function sumAll(...series: MonthlySeries[]): MonthlySeries {
  const nMois = series[0]?.length ?? 12;
  return series.reduce((acc, s) => sumSeries(acc, s), zeroSeries(nMois) as MonthlySeries);
}

export function totalOf(s: MonthlySeries): number {
  return s.reduce((acc, v) => acc + v, 0);
}

/** Répartition uniforme d'un total annuel sur nMois mois. */
export function uniformMonthly(total: number, nMois = 12): MonthlySeries {
  const v = total / nMois;
  return Array(nMois).fill(v) as MonthlySeries;
}

/** Alias interne non exporté pour la compatibilité avec buildMonthlyCalc. */
const uniform = uniformMonthly;

/** Construit les labels de mois (ex: "Jan 2026") pour les 12 mois d'un exercice. */
export function buildMonthLabels(startMonth: number, startYear: number, nMois = 12): string[] {
  return Array.from({ length: nMois }, (_, i) => {
    const m = (startMonth + i) % 12;
    const y = startYear + Math.floor((startMonth + i) / 12);
    return `${FR_MONTHS[m]} ${y}`;
  });
}

/** Somme les séries de chaque exercice pour obtenir un YearAcc. */
export function monthlyToYearAcc(m: MonthlyAcc): Record<YearKey, number> {
  return { y1: totalOf(m.y1), y2: totalOf(m.y2), y3: totalOf(m.y3) };
}

/**
 * Retourne la valeur du **dernier mois** (index 11) pour chaque exercice.
 * À utiliser pour les **niveaux** (stocks, créances, dettes) qui sont des
 * instantanés de fin d'exercice — jamais une somme.
 */
export function lastMonthToYearAcc(m: MonthlyAcc): Record<YearKey, number> {
  return {
    y1: m.y1[m.y1.length - 1] ?? 0,
    y2: m.y2[m.y2.length - 1] ?? 0,
    y3: m.y3[m.y3.length - 1] ?? 0,
  };
}

/**
 * Extrait la valeur du **premier mois** (index 0 = janvier) de chaque année.
 * À utiliser pour les **niveaux d'ouverture** (stock initial d'exercice) qui
 * correspondent au 1er jour de l'exercice — pas à la fin.
 */
export function firstMonthToYearAcc(m: MonthlyAcc): Record<YearKey, number> {
  return { y1: m.y1[0] ?? 0, y2: m.y2[0] ?? 0, y3: m.y3[0] ?? 0 };
}

/**
 * Répartit un total annuel selon la saisonnalité JSON { N: number[], N1: number[], N2: number[] }
 * (pourcentages mensuels), ou uniformément si absente/incomplète.
 */
export function seasonalMonthly(
  total: number,
  saisonnalite: unknown,
  yearKey: "N" | "N1" | "N2",
  nMois = 12,
): MonthlySeries {
  if (saisonnalite && typeof saisonnalite === "object") {
    const rec = saisonnalite as Record<string, unknown>;
    const pcts = rec[yearKey];
    if (Array.isArray(pcts) && pcts.length >= nMois) {
      return (pcts as number[]).slice(0, nMois).map((p) => (total * p) / 100);
    }
  }
  return uniform(total, nMois);
}

/** Alias interne pour la compatibilité avec buildMonthlyCalc. */
const withSaisonnalite = seasonalMonthly;

/**
 * Convertit le JSON { N: number[], N1: number[], N2: number[] } des achats ponctuels
 * en MonthlySeries (montants bruts par mois, pas des pourcentages).
 * La longueur peut être < 12 si l'exercice est incomplet ; on complète avec 0.
 */
export function ponctuelMonthly(
  ponctuel: unknown,
  yearKey: "N" | "N1" | "N2",
  nMois = 12,
): MonthlySeries {
  if (ponctuel && typeof ponctuel === "object") {
    const rec = ponctuel as Record<string, unknown>;
    const vals = rec[yearKey];
    if (Array.isArray(vals) && vals.length > 0) {
      const series = zeroSeries(nMois);
      (vals as number[]).forEach((v, i) => {
        if (i < nMois) series[i] = v;
      });
      return series;
    }
  }
  return zeroSeries(nMois);
}

/**
 * Distribue le montant d'un exercice selon la fréquence de paiement.
 *  - MENSUELLE     → réparti sur tous les mois de l'exercice
 *  - TRIMESTRIELLE → une échéance tous les 3 mois à partir du mois de paiement
 *  - SEMESTRIELLE  → une échéance tous les 6 mois
 *  - ANNUELLE      → une échéance tous les 12 mois
 * Le montant est partagé entre les échéances qui tombent dans l'exercice
 * (4 / 2 / 1 sur 12 mois ; moins sur un exercice court, plus sur un exercice long).
 */
export function distributeByFrequency(
  total: number,
  frequence: string | null | undefined,
  moisPaiement: number | null | undefined, // 1..12, relatif au début de l'exercice
  nMois = 12,
): MonthlySeries {
  const series = zeroSeries(nMois);
  if (total === 0 || nMois <= 0) return series;
  const freq = (frequence ?? "MENSUELLE").toUpperCase();
  const periode =
    freq === "TRIMESTRIELLE" ? 3 : freq === "SEMESTRIELLE" ? 6 : freq === "ANNUELLE" ? 12 : 0;
  if (periode === 0) return uniform(total, nMois);

  // Échéances : mois de paiement puis tous les `periode` mois, dans les limites de
  // l'exercice. Le montant de l'exercice est réparti entre ses échéances, de sorte
  // qu'aucun montant n'est perdu sur un exercice court (ou long).
  // Sur 12 mois, on retrouve exactement les échéances habituelles (4, 2 ou 1).
  const debut = (((moisPaiement ?? 1) - 1) % periode + periode) % periode;
  const echeances: number[] = [];
  for (let m = debut; m < nMois; m += periode) echeances.push(m);
  if (echeances.length === 0) echeances.push(nMois - 1);
  const part = total / echeances.length;
  for (const m of echeances) series[m]! += part;
  return series;
}

/**
 * Distribue un montant de `ChargeExploitation` en respectant son mode de calcul :
 * - POURCENTAGE_CA → saisonnalité stockée dans `detailCalc.saisonnaliteCA`
 * - fréquence PERSONNALISEE → répartition mensuelle saisie (`detailCalc.saisonnaliteCA`),
 *   identique à celle du plan de trésorerie
 * - FIXE (défaut)  → `distributeByFrequency` selon la fréquence de paiement
 */
export function chargeExplMonthly(
  montant: number,
  row: {
    frequence?: string | null;
    moisPaiement?: number | null;
    detailCalc?: unknown;
  },
  yearKey: "N" | "N1" | "N2",
  nMois = 12,
): MonthlySeries {
  const detail = row.detailCalc as Record<string, unknown> | null | undefined;
  if (detail?.modeCalc === "POURCENTAGE_CA" || row.frequence === "PERSONNALISEE") {
    return seasonalMonthly(montant, detail?.["saisonnaliteCA"], yearKey, nMois);
  }
  return distributeByFrequency(montant, row.frequence, row.moisPaiement, nMois);
}

/** Accumule les séries d'un tableau de lignes dans un accumulateur mutable. */
function addSeries(acc: Record<YearKey, number[]>, yk: YearKey, s: MonthlySeries): void {
  const len = acc[yk].length;
  for (let i = 0; i < len; i++) acc[yk][i]! += s[i] ?? 0;
}

// ── Résultat de buildMonthlyCalc ──────────────────────────────────────────────

export interface MonthlyCalcResult {
  // ── Méta ──────────────────────────────────────────────────────────────────
  anneeDebut: number;
  moisDebut: number;

  // ── CA & stocks ───────────────────────────────────────────────────────────
  ca: MonthlyAcc;
  /** Drill-down par activité */
  caByActivity: { libelle: string; series: MonthlyAcc }[];
  caByType: {
    productionVendue: MonthlyAcc;
    prestationServices: MonthlyAcc;
    ventesMarchandises: MonthlyAcc;
  };
  achatsEffectues: MonthlyAcc;
  /** Drill-down par activité */
  achatsByActivity: { libelle: string; series: MonthlyAcc }[];
  stockInitial: MonthlyAcc;
  /** Drill-down par activité */
  stockInitialByActivity: { libelle: string; series: MonthlyAcc }[];
  stockFinal: MonthlyAcc;
  /** Drill-down par activité */
  stockFinalByActivity: { libelle: string; series: MonthlyAcc }[];
  varStock: MonthlyAcc;
  /** Drill-down par activité */
  varStockByActivity: { libelle: string; series: MonthlyAcc }[];
  achatsConsommes: MonthlyAcc;

  // ── Charges d'exploitation ────────────────────────────────────────────────
  fournitures: MonthlyAcc;
  services: MonthlyAcc;
  chargesExternes: MonthlyAcc;
  /** Redevances de crédit-bail HT (incluses dans chargesExternes). */
  creditBail: MonthlyAcc;
  /** Assurance emprunteur (incluse dans chargesExternes). */
  assuranceEmprunts: MonthlyAcc;
  /** Remboursements de frais au personnel (inclus dans chargesExternes). */
  remboursementsFrais: MonthlyAcc;
  /** Autres charges de personnel saisies (incluses dans chargesPersonnel). */
  autresChargesPersonnel: MonthlyAcc;
  /** Participation des salariés aux résultats (après le résultat exceptionnel). */
  participation: MonthlyAcc;
  /** Régularisations (variations de CCA / CAP / PCA) incluses dans les totaux. */
  regulCA: MonthlyAcc;
  regulChargesExt: MonthlyAcc;
  regulPersonnel: MonthlyAcc;
  regulImpots: MonthlyAcc;
  /** Intérêts des prêts accordés (inclus dans produitsFinanciers). */
  interetsPrets: MonthlyAcc;
  impotsTaxes: MonthlyAcc;

  // ── Personnel ─────────────────────────────────────────────────────────────
  salairesBruts: MonthlyAcc;
  chargesPatronales: MonthlyAcc;
  remuDirigeant: MonthlyAcc;
  cotisationsTNS: MonthlyAcc;
  taxesSalaires: MonthlyAcc;
  chargesPersonnel: MonthlyAcc;

  // ── SIG ───────────────────────────────────────────────────────────────────
  margeGlobale: MonthlyAcc;
  chargesExtTotal: MonthlyAcc;
  valeurAjoutee: MonthlyAcc;
  /** Aides du module Financement en subventions d'exploitation (incluses dans subventions). */
  aidesSubventions: MonthlyAcc;
  subventions: MonthlyAcc;
  ebe: MonthlyAcc;

  // ── Amortissements & provisions ───────────────────────────────────────────
  dotationsAmort: MonthlyAcc;
  /** Drill-down par immo avec nature */
  dotationsParImmo: {
    immo: { id: string; libelle: string; nature: string };
    series: MonthlyAcc;
  }[];
  dotationsProvisions: MonthlyAcc;
  reprises: MonthlyAcc;

  // ── Autres produits / charges exploitation ────────────────────────────────
  commissionsTotal: MonthlyAcc;
  prodImmo: MonthlyAcc;
  transferts: MonthlyAcc;
  autresProdGestion: MonthlyAcc;
  autresChargesGestion: MonthlyAcc;

  // ── Résultat d'exploitation ───────────────────────────────────────────────
  resExpl: MonthlyAcc;

  // ── Financier ─────────────────────────────────────────────────────────────
  produitsFinanciers: MonthlyAcc;
  interetsEmprunts: MonthlyAcc;
  fraisDossierEmprunts: MonthlyAcc;
  autresChargesFinancieres: MonthlyAcc;
  chargesFinancieres: MonthlyAcc;
  resFin: MonthlyAcc;

  // ── Résultats ─────────────────────────────────────────────────────────────
  resCourant: MonthlyAcc;
  produitsExcep: MonthlyAcc;
  chargesExcep: MonthlyAcc;
  /** Prix de cession HT (inclus dans produitsExcep). */
  produitsCession: MonthlyAcc;
  /** VNC des immobilisations cédées (incluse dans chargesExcep). */
  vncCession: MonthlyAcc;
  resExcep: MonthlyAcc;
  /** Quote-part des subventions d'investissement virée au résultat (incluse dans produitsExcep). */
  quotePartSubventions: MonthlyAcc;

  // ── IS (réparti uniformément depuis le calcul annuel) ─────────────────────
  isParAnnee: Record<YearKey, number>;
  isSeries: MonthlyAcc;

  // ── Résultat net & CAF ────────────────────────────────────────────────────
  resNet: MonthlyAcc;
  caf: MonthlyAcc;
}

// ── Formule RCA : séries mensuelles stock/achats ──────────────────────────────
//
// Utilisée par buildMonthlyCalc ET par calcBfr (bfr.ts) pour garantir
// la cohérence des ΔStock par activité dans le calcul des dettes fournisseurs.
//
// achatsEff[j] = consommes[j] + sf[j] − si[j]  (ponctuel implicite dans sf−si)
//
// Stock de fin de mois = stock de roulement + reliquat des achats ponctuels.
// - Stock de roulement : consommation moyenne de l'exercice × jours de stock,
//   constitué dès le 1er mois (stock initial acheté à l'ouverture, M9) puis
//   maintenu ; en fin d'exercice de 12 mois il vaut consommés × jours / 360.
// - Reliquat ponctuel : achats ponctuels (et excédent du stock d'ouverture)
//   écoulés au prorata de la consommation cumulée.

export function computeStocksAchatsSeries(
  consommesMonthly: MonthlySeries,
  ponctuelM: MonthlySeries,
  stocksJoursCible: number,
  stockInitial: number,
  nMois = 12,
): { siSeries: MonthlySeries; sfSeries: MonthlySeries; achatsEffSeries: MonthlySeries; sfFinal: number } {
  const totalConsommes = totalOf(consommesMonthly);
  const totalPonctuels = totalOf(ponctuelM); // dénominateur stable pour ratioCumul
  const siSeries = zeroSeries(nMois);
  const sfSeries = zeroSeries(nMois);
  const achatsEffSeries = zeroSeries(nMois);
  const stockRoulement = totalConsommes > 0 && nMois > 0
    ? (totalConsommes / nMois) * (stocksJoursCible / 30)
    : 0;
  let cumulConsommes = 0;
  let reliquat = 0;
  for (let j = 0; j < nMois; j++) {
    const si = j === 0 ? stockInitial : (sfSeries[j - 1] ?? 0);
    siSeries[j] = si;
    const conso = consommesMonthly[j] ?? 0;
    const ponc = ponctuelM[j] ?? 0;
    cumulConsommes += conso;
    const ratioCumul = (totalConsommes + totalPonctuels) > 0 ? cumulConsommes / (totalConsommes + totalPonctuels) : 0;
    const reliquatDebut = j === 0 ? Math.max(0, stockInitial - stockRoulement) : reliquat;
    reliquat = (ponc + reliquatDebut) * (1 - ratioCumul);
    const sf = stockRoulement + reliquat;
    sfSeries[j] = sf;
    achatsEffSeries[j] = conso + sf - si;
  }
  return { siSeries, sfSeries, achatsEffSeries, sfFinal: sfSeries[nMois - 1] ?? 0 };
}

// ── Fonction principale ───────────────────────────────────────────────────────

/**
 * Construit toutes les séries mensuelles à partir des données brutes.
 *
 * @param data           – résultat de fetchScenarioData
 * @param dateDemarrage  – date de démarrage du premier exercice
 * @param isParAnnee     – IS calculé annuellement (depuis buildFinCalc / calcISParAnnee)
 */
export function buildMonthlyCalc(
  data: ScenarioFinData,
  dateDemarrage: Date,
  isParAnnee: Record<YearKey, number>,
  /** Produit de report en arrière (carry-back), constaté au dernier mois de l'exercice. */
  produitCarryBack: Record<YearKey, number> = { y1: 0, y2: 0, y3: 0 },
): MonthlyCalcResult {
  const existingCalendar =
    typeof data.calendar?.dateToSlot === "function" ? data.calendar : null;
  const calendar = existingCalendar ?? buildScenarioCalendar({
    dossierDateDemarrage: dateDemarrage,
    dossierDureeProjection: data.dureeProjection,
    parametres: data.scenario.parametres,
  });
  const dateDebut = calendar.dateDebut;
  const anneeDebut = dateDebut.getFullYear();
  const moisDebut = dateDebut.getMonth(); // 0-based
  const pFin = moisDebut === 0 ? 0 : moisDebut / 12;

  // Durées réelles des exercices (en mois) — issues des ExercicesPrevisionnels
  const nMoisCtx: Record<YearKey, number> = calendar.dureesMois;

  // ── Helpers locaux ────────────────────────────────────────────────────────

  function emptyAcc(): Record<YearKey, number[]> {
    return { y1: zeroSeries(nMoisCtx.y1), y2: zeroSeries(nMoisCtx.y2), y3: zeroSeries(nMoisCtx.y3) };
  }

  /** Résout la YearKey + index mois (0-based) d'une date ISO/Date, en utilisant les bornes réelles. */
  function ykAndMonthIdx(
    dateStr: string,
  ): { yk: YearKey; idx: number } | null {
    const { yk, mi } = calendar.dateToSlot(dateStr);
    if (!yk || mi < 0 || mi >= nMoisCtx[yk]) return null;
    return { yk, idx: mi };
  }

  /** Autres produits / charges datés : au mois de leur date (HT), sinon uniformes. */
  function autresFluxHT(rows: readonly AutreFluxRow[]): MonthlyAcc {
    return seriesAutresFlux(rows, nMoisCtx, (d) => calendar.dateToSlot(d), false).ht as MonthlyAcc;
  }

  // ── CA ────────────────────────────────────────────────────────────────────

  function buildMonthlyCa() {
    const caAcc = emptyAcc();
    const caByActivity: { libelle: string; series: MonthlyAcc }[] = [];
    const caByType = {
      productionVendue: emptyAcc(),
      prestationServices: emptyAcc(),
      ventesMarchandises: emptyAcc(),
    };
    for (const a of data.activites) {
      if (a.actif === false) continue;
      const actSeries: MonthlyAcc = {
        y1: withSaisonnalite(n(a.montantN), a.saisonnaliteCA, "N", nMoisCtx.y1),
        y2: withSaisonnalite(n(a.montantN1), a.saisonnaliteCA, "N1", nMoisCtx.y2),
        y3: withSaisonnalite(n(a.montantN2), a.saisonnaliteCA, "N2", nMoisCtx.y3),
      };
      addSeries(caAcc, "y1", actSeries.y1);
      addSeries(caAcc, "y2", actSeries.y2);
      addSeries(caAcc, "y3", actSeries.y3);
      caByActivity.push({ libelle: a.libelle, series: actSeries });
      const typeKey =
        a.typeActivite === "PRODUCTION_VENDUE"
          ? "productionVendue"
          : a.typeActivite === "PRESTATION_SERVICES"
            ? "prestationServices"
            : "ventesMarchandises";
      addSeries(caByType[typeKey], "y1", actSeries.y1);
      addSeries(caByType[typeKey], "y2", actSeries.y2);
      addSeries(caByType[typeKey], "y3", actSeries.y3);
    }
    // Activités commissionnées : seule la commission HT entre au CA (prestation de services, 706).
    const commissionsAcc = emptyAcc();
    for (const c of data.activiteCommissions) {
      if (c.actif === false) continue;
      const series: MonthlyAcc = {
        y1: uniform(commissionHT(c, "N"), nMoisCtx.y1),
        y2: uniform(commissionHT(c, "N1"), nMoisCtx.y2),
        y3: uniform(commissionHT(c, "N2"), nMoisCtx.y3),
      };
      for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
        addSeries(caAcc, yk, series[yk]);
        addSeries(commissionsAcc, yk, series[yk]);
        addSeries(caByType.prestationServices, yk, series[yk]);
      }
      caByActivity.push({ libelle: `Commission – ${c.libelle}`, series });
    }
    return { caAcc, caByActivity, caByType, commissionsAcc };
  }

  const { caAcc: caAvantRegul, caByActivity, caByType, commissionsAcc } = buildMonthlyCa();

  // ── Régularisations de fin d'exercice (CCA / CAP / PCA) ───────────────────
  // Variation des soldes imputée au dernier mois de l'exercice, sans effet trésorerie.
  const regul = regularisations(data.chargesBilan ?? [], data.produitsConstatesAvance ?? []);
  const auDernierMois = (v: Record<YearKey, number>): MonthlyAcc => {
    const acc = emptyAcc();
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      if (nMoisCtx[yk] > 0 && v[yk] !== 0) acc[yk][nMoisCtx[yk] - 1] = v[yk];
    }
    return acc;
  };
  const regulCAAcc = auDernierMois(regul.chiffreAffaires);
  const regulChargesExtAcc = auDernierMois(regul.chargesExternes);
  const regulPersonnelAcc = auDernierMois(regul.personnel);
  const regulImpotsAcc = auDernierMois(regul.impotsTaxes);
  const caAcc: MonthlyAcc = {
    y1: sumSeries(caAvantRegul.y1, regulCAAcc.y1),
    y2: sumSeries(caAvantRegul.y2, regulCAAcc.y2),
    y3: sumSeries(caAvantRegul.y3, regulCAAcc.y3),
  };

  // ── Achats & stocks ───────────────────────────────────────────────────────
  //
  // Formule RCA cumulative mensuelle (identique à computeStocksAchats dans use-activite-calculs.ts) :
  //   sfBase[j]    = cumulConsommes[j] × joursStock / 360
  //   ratioCumul[j] = cumulConsommes[j] / (totalConsommes + ponctuel[j])
  //   sf[j]        = sfBase[j] + (ponctuel[j] + si[j]) × (1 − ratioCumul[j])
  //   achatsEff[j] = consommes[j] + sf[j] − si[j]
  //      (ponctuel implicite dans sf − si, pas de double comptage)
  //
  // Tout repose sur les séries mensuelles réelles — aucun raccourci annuel.

  type ActivityStockData = {
    libelle: string;
    sfFinalY1: number; sfFinalY2: number; sfFinalY3: number;
    siSeriesY1: MonthlySeries; sfSeriesY1: MonthlySeries;
    siSeriesY2: MonthlySeries; sfSeriesY2: MonthlySeries;
    siSeriesY3: MonthlySeries; sfSeriesY3: MonthlySeries;
  };

  function buildMonthlyAchatsStocks() {
    const achatsConsommesAcc = emptyAcc();
    const achatsByActivity: { libelle: string; series: MonthlyAcc }[] = [];
    const stockInitialAccSeries = emptyAcc();
    const stockFinalAccSeries = emptyAcc();
    const achatsEffectuesAccSeries = emptyAcc();
    const activityStocks: ActivityStockData[] = [];

    for (const a of data.activites) {
      if (a.actif === false || a.typeActivite === "PRESTATION_SERVICES") continue;
      const taux = Math.max(0, 1 - n(a.tauxMarge) / 100);
      const stocks = n(a.stocks ?? 0);
      const aN = n(a.montantN) * taux;
      const aN1 = n(a.montantN1) * taux;
      const aN2 = n(a.montantN2) * taux;
      const ponctuelSeries: MonthlyAcc = {
        y1: ponctuelMonthly(a.achatsStockPonctuel, "N", nMoisCtx.y1),
        y2: ponctuelMonthly(a.achatsStockPonctuel, "N1", nMoisCtx.y2),
        y3: ponctuelMonthly(a.achatsStockPonctuel, "N2", nMoisCtx.y3),
      };
      const ponctuelTotal = totalOf(ponctuelSeries.y1) + totalOf(ponctuelSeries.y2) + totalOf(ponctuelSeries.y3);
      const consommesSeries: MonthlyAcc = {
        y1: withSaisonnalite(aN, a.saisonnaliteAchats, "N", nMoisCtx.y1),
        y2: withSaisonnalite(aN1, a.saisonnaliteAchats, "N1", nMoisCtx.y2),
        y3: withSaisonnalite(aN2, a.saisonnaliteAchats, "N2", nMoisCtx.y3),
      };
      addSeries(achatsConsommesAcc, "y1", consommesSeries.y1);
      addSeries(achatsConsommesAcc, "y2", consommesSeries.y2);
      addSeries(achatsConsommesAcc, "y3", consommesSeries.y3);
      const rY1 = computeStocksAchatsSeries(consommesSeries.y1, ponctuelSeries.y1, stocks, 0, nMoisCtx.y1);
      const rY2 = computeStocksAchatsSeries(consommesSeries.y2, ponctuelSeries.y2, stocks, rY1.sfFinal, nMoisCtx.y2);
      const rY3 = computeStocksAchatsSeries(consommesSeries.y3, ponctuelSeries.y3, stocks, rY2.sfFinal, nMoisCtx.y3);
      addSeries(stockInitialAccSeries, "y1", rY1.siSeries);
      addSeries(stockInitialAccSeries, "y2", rY2.siSeries);
      addSeries(stockInitialAccSeries, "y3", rY3.siSeries);
      addSeries(stockFinalAccSeries, "y1", rY1.sfSeries);
      addSeries(stockFinalAccSeries, "y2", rY2.sfSeries);
      addSeries(stockFinalAccSeries, "y3", rY3.sfSeries);
      addSeries(achatsEffectuesAccSeries, "y1", rY1.achatsEffSeries);
      addSeries(achatsEffectuesAccSeries, "y2", rY2.achatsEffSeries);
      addSeries(achatsEffectuesAccSeries, "y3", rY3.achatsEffSeries);
      if (aN !== 0 || aN1 !== 0 || aN2 !== 0 || ponctuelTotal !== 0) {
        activityStocks.push({
          libelle: a.libelle,
          sfFinalY1: rY1.sfFinal, sfFinalY2: rY2.sfFinal, sfFinalY3: rY3.sfFinal,
          siSeriesY1: rY1.siSeries, sfSeriesY1: rY1.sfSeries,
          siSeriesY2: rY2.siSeries, sfSeriesY2: rY2.sfSeries,
          siSeriesY3: rY3.siSeries, sfSeriesY3: rY3.sfSeries,
        });
        achatsByActivity.push({
          libelle: `Achats – ${a.libelle}`,
          series: { y1: rY1.achatsEffSeries, y2: rY2.achatsEffSeries, y3: rY3.achatsEffSeries },
        });
      }
    }

    const stockInitialByActivity = activityStocks.map((s) => ({
      libelle: s.libelle,
      series: { y1: s.siSeriesY1, y2: s.siSeriesY2, y3: s.siSeriesY3 } as MonthlyAcc,
    }));
    const stockFinalByActivity = activityStocks.map((s) => ({
      libelle: s.libelle,
      series: { y1: s.sfSeriesY1, y2: s.sfSeriesY2, y3: s.sfSeriesY3 } as MonthlyAcc,
    }));
    const varStockByActivity = activityStocks.map((s) => ({
      libelle: s.libelle,
      series: {
        y1: s.sfSeriesY1.map((sf, j) => sf - (s.siSeriesY1[j] ?? 0)) as MonthlySeries,
        y2: s.sfSeriesY2.map((sf, j) => sf - (s.siSeriesY2[j] ?? 0)) as MonthlySeries,
        y3: s.sfSeriesY3.map((sf, j) => sf - (s.siSeriesY3[j] ?? 0)) as MonthlySeries,
      } as MonthlyAcc,
    }));
    const varStockAcc: MonthlyAcc = {
      y1: stockFinalAccSeries.y1.map((sf, j) => sf - (stockInitialAccSeries.y1[j] ?? 0)) as MonthlySeries,
      y2: stockFinalAccSeries.y2.map((sf, j) => sf - (stockInitialAccSeries.y2[j] ?? 0)) as MonthlySeries,
      y3: stockFinalAccSeries.y3.map((sf, j) => sf - (stockInitialAccSeries.y3[j] ?? 0)) as MonthlySeries,
    };
    const margeGlobaleAcc: MonthlyAcc = {
      y1: caAcc.y1.map((v, i) => v - (achatsConsommesAcc.y1[i] ?? 0)),
      y2: caAcc.y2.map((v, i) => v - (achatsConsommesAcc.y2[i] ?? 0)),
      y3: caAcc.y3.map((v, i) => v - (achatsConsommesAcc.y3[i] ?? 0)),
    };
    return {
      achatsConsommesAcc,
      achatsByActivity,
      stockInitialAcc: stockInitialAccSeries as MonthlyAcc,
      stockFinalAcc: stockFinalAccSeries as MonthlyAcc,
      achatsEffectuesAcc: achatsEffectuesAccSeries as MonthlyAcc,
      stockInitialByActivity,
      stockFinalByActivity,
      varStockByActivity,
      varStockAcc,
      margeGlobaleAcc,
    };
  }

  const {
    achatsConsommesAcc,
    achatsByActivity,
    stockInitialAcc,
    stockFinalAcc,
    achatsEffectuesAcc,
    stockInitialByActivity,
    stockFinalByActivity,
    varStockByActivity,
    varStockAcc,
    margeGlobaleAcc,
  } = buildMonthlyAchatsStocks();

  // ── Charges d'exploitation ────────────────────────────────────────────────

  function chargesExplSeries(
    rows: {
      montantN: unknown;
      montantN1: unknown;
      montantN2: unknown;
      frequence?: string | null;
      moisPaiement?: number | null;
      actif?: boolean | null;
      detailCalc?: unknown;
    }[],
  ): MonthlyAcc {
    const acc = emptyAcc();
    for (const r of rows) {
      if (r.actif === false) continue;
      addSeries(acc, "y1", chargeExplMonthly(n(r.montantN), r, "N", nMoisCtx.y1));
      addSeries(acc, "y2", chargeExplMonthly(n(r.montantN1), r, "N1", nMoisCtx.y2));
      addSeries(acc, "y3", chargeExplMonthly(n(r.montantN2), r, "N2", nMoisCtx.y3));
    }
    return acc;
  }

  const fournituresAcc = chargesExplSeries(data.fournitures);
  const servicesAcc = chargesExplSeries(data.services);
  // Redevances de crédit-bail (charges externes, au mois de chaque échéance)
  const creditBailAcc = seriesCreditBail(
    data.creditsBaux ?? [], nMoisCtx, (d) => calendar.dateToSlot(d), false,
  ).ht as MonthlyAcc;
  // Assurance emprunteur : charge externe (PCG 616), au mois de chaque échéance
  const assuranceEmpruntsAcc = emptyAcc();
  for (const emprunt of data.emprunts) {
    for (const ligne of emprunt.lignesEcheancier) {
      const dateStr =
        ligne.dateEcheance instanceof Date
          ? ligne.dateEcheance.toISOString()
          : String(ligne.dateEcheance ?? "");
      if (!dateStr) continue;
      const r = ykAndMonthIdx(dateStr);
      if (r) assuranceEmpruntsAcc[r.yk][r.idx]! += fluxLigneEcheancier(ligne).assurance;
    }
  }
  // Remboursements de frais au personnel : charges externes (PCG 625)
  const remboursementsFraisAcc = seriesRemboursementsFrais(
    data.lignesChargesPersonnel, nMoisCtx, (d) => calendar.dateToSlot(d),
  ) as MonthlyAcc;
  const chargesExternesAcc: MonthlyAcc = {
    y1: sumAll(fournituresAcc.y1, servicesAcc.y1, creditBailAcc.y1, regulChargesExtAcc.y1, assuranceEmpruntsAcc.y1, remboursementsFraisAcc.y1),
    y2: sumAll(fournituresAcc.y2, servicesAcc.y2, creditBailAcc.y2, regulChargesExtAcc.y2, assuranceEmpruntsAcc.y2, remboursementsFraisAcc.y2),
    y3: sumAll(fournituresAcc.y3, servicesAcc.y3, creditBailAcc.y3, regulChargesExtAcc.y3, assuranceEmpruntsAcc.y3, remboursementsFraisAcc.y3),
  };
  const impotsTaxesHorsRegul = chargesExplSeries(data.impotsTaxes);
  const impotsTaxesAcc: MonthlyAcc = {
    y1: sumSeries(impotsTaxesHorsRegul.y1, regulImpotsAcc.y1),
    y2: sumSeries(impotsTaxesHorsRegul.y2, regulImpotsAcc.y2),
    y3: sumSeries(impotsTaxesHorsRegul.y3, regulImpotsAcc.y3),
  };

  // ── Personnel ─────────────────────────────────────────────────────────────

  /** Parse un champ detailMensuel JSON en { effectif, brutIndividuel } ou null. */
  function parseDetailMensuel(json: unknown): { effectif: number[]; brutIndividuel: number[] } | null {
    if (!json || typeof json !== "object") return null;
    const obj = json as Record<string, unknown>;
    if (!Array.isArray(obj["effectif"]) || !Array.isArray(obj["brutIndividuel"])) return null;
    if ((obj["effectif"] as unknown[]).length < 12 || (obj["brutIndividuel"] as unknown[]).length < 12) return null;
    return { effectif: obj["effectif"] as number[], brutIndividuel: obj["brutIndividuel"] as number[] };
  }

  /**
   * Retourne une série mensuelle depuis le détail mensuel si disponible,
   * sinon répartition uniforme du total annuel.
   * Les tableaux `effectif` et `brutIndividuel` sont indexés par mois civil (0=Jan),
   * on pivote selon moisDebut pour obtenir les 12 mois de l'exercice fiscal.
   */
  function detailOrUniform(json: unknown, fallbackTotal: number, nMois: number): MonthlySeries {
    const detail = parseDetailMensuel(json);
    if (!detail) return uniform(fallbackTotal, nMois);
    // Sécurité : si le détail est entièrement à zéro (sauvegarde stale du modal
    // avant que le montant ait été saisi), on utilise la répartition uniforme
    // du montant annuel pour ne pas bloquer le calcul.
    const detailTotal = detail.brutIndividuel.reduce((s, v) => s + v, 0);
    if (detailTotal === 0 && fallbackTotal > 0) return uniform(fallbackTotal, nMois);
    return Array.from({ length: nMois }, (_, i) => {
      const m = (moisDebut + i) % 12;
      return (detail.effectif[m] ?? 0) * (detail.brutIndividuel[m] ?? 0);
    }) as MonthlySeries;
  }

  function simpleUniform(
    rows: {
      montantN: unknown;
      montantN1: unknown;
      montantN2: unknown;
      actif?: boolean | null;
      detailMensuelN?: unknown;
      detailMensuelN1?: unknown;
      detailMensuelN2?: unknown;
    }[],
  ): MonthlyAcc {
    const acc = emptyAcc();
    for (const r of rows) {
      if (r.actif === false) continue;
      addSeries(acc, "y1", detailOrUniform(r.detailMensuelN, n(r.montantN), nMoisCtx.y1));
      addSeries(acc, "y2", detailOrUniform(r.detailMensuelN1, n(r.montantN1), nMoisCtx.y2));
      addSeries(acc, "y3", detailOrUniform(r.detailMensuelN2, n(r.montantN2), nMoisCtx.y3));
    }
    return acc;
  }

  function buildMonthlyPersonnel() {
    const salairesBrutsAcc = simpleUniform(data.salaries);
    const chargesPatronalesAcc: MonthlyAcc = (() => {
      const acc = emptyAcc();
      for (const r of data.salaries) {
        if (r.actif === false) continue;
        const brutN  = detailOrUniform(r.detailMensuelN,  n(r.montantN), nMoisCtx.y1);
        const brutN1 = detailOrUniform(r.detailMensuelN1, n(r.montantN1), nMoisCtx.y2);
        const brutN2 = detailOrUniform(r.detailMensuelN2, n(r.montantN2), nMoisCtx.y3);
        addSeries(acc, "y1", brutN.map(v => v * (n(r.tauxCotPat) / 100)) as MonthlySeries);
        addSeries(acc, "y2", brutN1.map(v => v * (n(r.tauxCotPat) / 100)) as MonthlySeries);
        addSeries(acc, "y3", brutN2.map(v => v * (n(r.tauxCotPat) / 100)) as MonthlySeries);
      }
      return acc;
    })();
    // À l'IR (entreprise individuelle, société de personnes), la rémunération de
    // l'exploitant / associé est un prélèvement sur le bénéfice, pas une charge
    // (BOI-BIC-CHG-40-40-10) : elle sort du compte de résultat.
    const remuDirigeantAcc = data.isIS ? simpleUniform(data.dirigeants) : emptyAcc();
    const cotisationsTNSAcc = simpleUniform(data.cotisationsTNS);
    const taxesSalairesAcc = simpleUniform(data.taxesSalaires);
    const chargesPersonnelAcc = { y1: zeroSeries(nMoisCtx.y1), y2: zeroSeries(nMoisCtx.y2), y3: zeroSeries(nMoisCtx.y3) };
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      for (let i = 0; i < nMoisCtx[yk]; i++) {
        chargesPersonnelAcc[yk][i] =
          (salairesBrutsAcc[yk][i] ?? 0) +
          (chargesPatronalesAcc[yk][i] ?? 0) +
          (remuDirigeantAcc[yk][i] ?? 0) +
          (cotisationsTNSAcc[yk][i] ?? 0) +
          (taxesSalairesAcc[yk][i] ?? 0);
      }
    }
    return { salairesBrutsAcc, chargesPatronalesAcc, remuDirigeantAcc, cotisationsTNSAcc, taxesSalairesAcc, chargesPersonnelAcc };
  }

  const {
    salairesBrutsAcc,
    chargesPatronalesAcc,
    remuDirigeantAcc,
    cotisationsTNSAcc,
    taxesSalairesAcc,
    chargesPersonnelAcc: chargesPersonnelHorsRegul,
  } = buildMonthlyPersonnel();
  // Autres charges de personnel saisies (primes, indemnités, intéressement…)
  const autresChargesPersonnelAcc = seriesAutresChargesPersonnel(
    data.lignesChargesPersonnel, nMoisCtx, (d) => calendar.dateToSlot(d),
  ) as MonthlyAcc;
  const chargesPersonnelAcc: MonthlyAcc = {
    y1: sumAll(chargesPersonnelHorsRegul.y1, regulPersonnelAcc.y1, autresChargesPersonnelAcc.y1),
    y2: sumAll(chargesPersonnelHorsRegul.y2, regulPersonnelAcc.y2, autresChargesPersonnelAcc.y2),
    y3: sumAll(chargesPersonnelHorsRegul.y3, regulPersonnelAcc.y3, autresChargesPersonnelAcc.y3),
  };

  // ── Prêts accordés : intérêts reçus ───────────────────────────────────────
  const interetsPretsAcc = seriesPrets(data.prets ?? [], nMoisCtx, (d) => calendar.dateToSlot(d)).interets as MonthlyAcc;

  // ── Cessions d'immobilisations ────────────────────────────────────────────
  const cessions = resoudreCessions(data, calendar.dateDebut, calendar.dureesMois);
  const moisCessionImmo = moisCessionParImmo(cessions);
  const produitsCessionAcc = emptyAcc();
  const vncCessionAcc = emptyAcc();
  for (const c of cessions) {
    const { yk, mi } = calendar.dateToSlot(c.date);
    if (!yk || mi < 0 || mi >= nMoisCtx[yk]) continue;
    produitsCessionAcc[yk][mi]! += c.prixVenteHT;
    vncCessionAcc[yk][mi]! += c.vnc;
  }

  // ── Production immobilisée (production de l'exercice → entre dans la VA) ──
  function buildMonthlyProdImmo(): MonthlyAcc {
    const prodImmoAcc = emptyAcc();
    for (const p of data.productionsImmobilisees) {
      if (p.actif === false) continue;
      const m = n(p.montant);
      if (m === 0) continue;
      if (p.date) {
        const dateStr = typeof p.date === "object" ? (p.date as Date).toISOString() : String(p.date);
        const r = ykAndMonthIdx(dateStr);
        if (r) {
          prodImmoAcc[r.yk][r.idx]! += m;
          continue;
        }
      }
      addSeries(prodImmoAcc, "y1", uniform(m, nMoisCtx.y1));
    }

    return prodImmoAcc;
  }
  const prodImmoAcc = buildMonthlyProdImmo();

  // ── SIG ───────────────────────────────────────────────────────────────────

  function buildMonthlySig() {
    // Aides du module Financement (aide au démarrage, autre…) : subventions
    // d'exploitation (PCG 74) au mois de leur obtention
    const aidesAcc = emptyAcc();
    for (const s of subventionsActives(data.subventions)) {
      if (!estAideExploitation(s)) continue;
      const d = dateComptableSubvention(s);
      const r = d
        ? ykAndMonthIdx(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)
        : null;
      if (r) aidesAcc[r.yk][r.idx]! += n(s.montant);
    }
    const subvExplSaisies = simpleUniform(data.subventionsExploitation);
    const subventionsAcc: MonthlyAcc = {
      y1: sumSeries(subvExplSaisies.y1, aidesAcc.y1),
      y2: sumSeries(subvExplSaisies.y2, aidesAcc.y2),
      y3: sumSeries(subvExplSaisies.y3, aidesAcc.y3),
    };
    const valeurAjouteeAcc: MonthlyAcc = {
      // VA = marge + production immobilisée − consommations en provenance des tiers (PCG)
      y1: margeGlobaleAcc.y1.map((v, i) => v + (prodImmoAcc.y1[i] ?? 0) - (chargesExternesAcc.y1[i] ?? 0)),
      y2: margeGlobaleAcc.y2.map((v, i) => v + (prodImmoAcc.y2[i] ?? 0) - (chargesExternesAcc.y2[i] ?? 0)),
      y3: margeGlobaleAcc.y3.map((v, i) => v + (prodImmoAcc.y3[i] ?? 0) - (chargesExternesAcc.y3[i] ?? 0)),
    };
    const ebeAcc = { y1: zeroSeries(nMoisCtx.y1), y2: zeroSeries(nMoisCtx.y2), y3: zeroSeries(nMoisCtx.y3) };
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      for (let i = 0; i < nMoisCtx[yk]; i++) {
        ebeAcc[yk][i] =
          (valeurAjouteeAcc[yk][i] ?? 0) -
          (impotsTaxesAcc[yk][i] ?? 0) -
          (chargesPersonnelAcc[yk][i] ?? 0) +
          (subventionsAcc[yk][i] ?? 0);
      }
    }
    return { subventionsAcc, aidesAcc, valeurAjouteeAcc, ebeAcc };
  }

  const { subventionsAcc, aidesAcc, valeurAjouteeAcc, ebeAcc } = buildMonthlySig();

  // ── Amortissements, provisions, autres produits & résultat d'exploitation ──

  function buildMonthlyAmortEtResultatExpl() {
    const dotationsAmortAcc = emptyAcc();
    const ex1Start = anneeDebut * 12 + moisDebut;
    const grilleAmort = grilleExercices(anneeDebut, moisDebut, nMoisCtx);
    const dotationsParImmo: {
      immo: { id: string; libelle: string; nature: string };
      series: MonthlyAcc;
    }[] = [];

  for (const immo of data.immobilisations) {
    if (immo.actif === false) continue;
    // Immobilisation cédée : plus d'amortissement à partir du mois de cession
    const finCession = moisCessionImmo.get(immo.id) ?? Number.POSITIVE_INFINITY;
    const immoSeries = emptyAcc();
    const exStarts = [ex1Start, ex1Start + nMoisCtx.y1, ex1Start + nMoisCtx.y1 + nMoisCtx.y2];
    const exNMois = [nMoisCtx.y1, nMoisCtx.y2, nMoisCtx.y3];
    for (const [absMonth, dot] of planAmortMensuel(immo, grilleAmort)) {
      if (absMonth >= finCession) continue;
      for (let e = 0; e < 3; e++) {
        const exStart = exStarts[e]!;
        if (absMonth >= exStart && absMonth < exStart + exNMois[e]!) {
          const yk = (["y1", "y2", "y3"] as YearKey[])[e]!;
          immoSeries[yk][absMonth - exStart]! += dot;
          dotationsAmortAcc[yk][absMonth - exStart]! += dot;
          break;
        }
      }
    }

    dotationsParImmo.push({
      immo: { id: immo.id, libelle: immo.libelle, nature: immo.nature },
      series: immoSeries,
    });
  }

    const dotationsProvisionsAcc = simpleUniform(data.provisions);
    const reprisesAcc = simpleUniform(data.reprisesProduits);

    // Commissions HT : déjà intégrées au CA (donc à la VA et à l'EBE) — exposées pour l'affichage.
    const commissionsTotalAcc = commissionsAcc;

    const transfertsAcc = autresFluxHT(data.transfertsProduits);
    const autresProdGestionAcc = autresFluxHT(data.gestionCouranteProduits);
    const autresChargesGestionAcc = autresFluxHT(data.chargesGestionCourante);

  // ── Résultat d'exploitation ───────────────────────────────────────────────

    const resExplAcc = { y1: zeroSeries(nMoisCtx.y1), y2: zeroSeries(nMoisCtx.y2), y3: zeroSeries(nMoisCtx.y3) };
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      for (let i = 0; i < nMoisCtx[yk]; i++) {
        resExplAcc[yk][i] =
          (ebeAcc[yk][i] ?? 0) -
          (dotationsAmortAcc[yk][i] ?? 0) -
          (dotationsProvisionsAcc[yk][i] ?? 0) +
          (reprisesAcc[yk][i] ?? 0) +
          (transfertsAcc[yk][i] ?? 0) +
          (autresProdGestionAcc[yk][i] ?? 0) -
          (autresChargesGestionAcc[yk][i] ?? 0);
      }
    }
    return {
      dotationsAmortAcc, dotationsParImmo, dotationsProvisionsAcc, reprisesAcc,
      commissionsTotalAcc, transfertsAcc,
      autresProdGestionAcc, autresChargesGestionAcc, resExplAcc,
    };
  }

  const {
    dotationsAmortAcc, dotationsParImmo, dotationsProvisionsAcc, reprisesAcc,
    commissionsTotalAcc, transfertsAcc,
    autresProdGestionAcc, autresChargesGestionAcc, resExplAcc,
  } = buildMonthlyAmortEtResultatExpl();

  // ── Financier, résultats & CAF ────────────────────────────────────────────

  function buildMonthlyFinancierEtResultats() {
    // Produits financiers datés + intérêts des prêts accordés
    const produitsFinHorsPrets = autresFluxHT(data.financiersProduits);
    const produitsFinanciersAcc: MonthlyAcc = {
      y1: sumSeries(produitsFinHorsPrets.y1, interetsPretsAcc.y1),
      y2: sumSeries(produitsFinHorsPrets.y2, interetsPretsAcc.y2),
      y3: sumSeries(produitsFinHorsPrets.y3, interetsPretsAcc.y3),
    };

    const interetsEmpruntsAcc = emptyAcc();
    for (const emprunt of data.emprunts) {
      for (const ligne of emprunt.lignesEcheancier) {
        const dateStr =
          ligne.dateEcheance instanceof Date
            ? ligne.dateEcheance.toISOString()
            : String(ligne.dateEcheance ?? "");
        if (!dateStr) continue;
        const r = ykAndMonthIdx(dateStr);
        if (r) {
          interetsEmpruntsAcc[r.yk][r.idx]! += fluxLigneEcheancier(ligne).interets;
        }
      }
    }

    const fraisDossierAcc = emptyAcc();
    for (const emprunt of data.emprunts) {
      const frais = n(emprunt.fraisDossier ?? 0);
      if (frais <= 0) continue;
      const dateStr =
        emprunt.dateDéblocage instanceof Date
          ? emprunt.dateDéblocage.toISOString()
          : String(emprunt.dateDéblocage ?? "");
      if (!dateStr) continue;
      const r = ykAndMonthIdx(dateStr);
      if (r) {
        fraisDossierAcc[r.yk][r.idx]! += frais;
      }
    }

    const autresChargesFinancieresAcc = autresFluxHT(data.chargesFinancieres);
    const chargesFinancieresAcc: MonthlyAcc = {
      y1: sumSeries(sumSeries(interetsEmpruntsAcc.y1, fraisDossierAcc.y1), autresChargesFinancieresAcc.y1),
      y2: sumSeries(sumSeries(interetsEmpruntsAcc.y2, fraisDossierAcc.y2), autresChargesFinancieresAcc.y2),
      y3: sumSeries(sumSeries(interetsEmpruntsAcc.y3, fraisDossierAcc.y3), autresChargesFinancieresAcc.y3),
    };
    const resFinAcc: MonthlyAcc = {
      y1: produitsFinanciersAcc.y1.map((v, i) => v - (chargesFinancieresAcc.y1[i] ?? 0)),
      y2: produitsFinanciersAcc.y2.map((v, i) => v - (chargesFinancieresAcc.y2[i] ?? 0)),
      y3: produitsFinanciersAcc.y3.map((v, i) => v - (chargesFinancieresAcc.y3[i] ?? 0)),
    };
    const resCourantAcc: MonthlyAcc = {
      y1: resExplAcc.y1.map((v, i) => v + (resFinAcc.y1[i] ?? 0)),
      y2: resExplAcc.y2.map((v, i) => v + (resFinAcc.y2[i] ?? 0)),
      y3: resExplAcc.y3.map((v, i) => v + (resFinAcc.y3[i] ?? 0)),
    };
    const produitsExcepHorsCession = autresFluxHT(data.exceptionnelsProduits);
    // Quote-part des subventions d'investissement virée au résultat (PCG 777)
    const quotePartSubvAcc = emptyAcc();
    {
      const ex1 = anneeDebut * 12 + moisDebut;
      const debuts = [ex1, ex1 + nMoisCtx.y1, ex1 + nMoisCtx.y1 + nMoisCtx.y2];
      const qp = quotePartSubventionsMensuelle(
        data.subventions ?? [], data.immobilisations, grilleExercices(anneeDebut, moisDebut, nMoisCtx), moisCessionImmo,
      );
      for (const [m, v] of qp) {
        for (let e = 0; e < 3; e++) {
          const yk = (["y1", "y2", "y3"] as YearKey[])[e]!;
          if (m >= debuts[e]! && m < debuts[e]! + nMoisCtx[yk]) { quotePartSubvAcc[yk][m - debuts[e]!]! += v; break; }
        }
      }
    }
    const produitsExcepAcc: MonthlyAcc = {
      y1: sumAll(produitsExcepHorsCession.y1, produitsCessionAcc.y1, quotePartSubvAcc.y1),
      y2: sumAll(produitsExcepHorsCession.y2, produitsCessionAcc.y2, quotePartSubvAcc.y2),
      y3: sumAll(produitsExcepHorsCession.y3, produitsCessionAcc.y3, quotePartSubvAcc.y3),
    };
    const chargesExcepHorsCession = autresFluxHT(data.chargesExceptionnelles);
    const chargesExcepAcc: MonthlyAcc = {
      y1: sumSeries(chargesExcepHorsCession.y1, vncCessionAcc.y1),
      y2: sumSeries(chargesExcepHorsCession.y2, vncCessionAcc.y2),
      y3: sumSeries(chargesExcepHorsCession.y3, vncCessionAcc.y3),
    };
    const resExcepAcc: MonthlyAcc = {
      y1: produitsExcepAcc.y1.map((v, i) => v - (chargesExcepAcc.y1[i] ?? 0)),
      y2: produitsExcepAcc.y2.map((v, i) => v - (chargesExcepAcc.y2[i] ?? 0)),
      y3: produitsExcepAcc.y3.map((v, i) => v - (chargesExcepAcc.y3[i] ?? 0)),
    };
    const isSeries: MonthlyAcc = {
      y1: uniform(isParAnnee.y1, nMoisCtx.y1),
      y2: uniform(isParAnnee.y2, nMoisCtx.y2),
      y3: uniform(isParAnnee.y3, nMoisCtx.y3),
    };
    // Participation des salariés (PCG 691) : constatée à la clôture de l'exercice
    const participation = participationParExercice(data.lignesChargesPersonnel);
    const participationAcc = emptyAcc();
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      if (nMoisCtx[yk] > 0) participationAcc[yk][nMoisCtx[yk] - 1]! += participation[yk];
    }
    const resNetAcc = { y1: zeroSeries(nMoisCtx.y1), y2: zeroSeries(nMoisCtx.y2), y3: zeroSeries(nMoisCtx.y3) };
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      for (let i = 0; i < nMoisCtx[yk]; i++) {
        resNetAcc[yk][i] =
          (resCourantAcc[yk][i] ?? 0) +
          (resExcepAcc[yk][i] ?? 0) -
          (participationAcc[yk][i] ?? 0) -
          (isSeries[yk][i] ?? 0) +
          (i === nMoisCtx[yk] - 1 ? produitCarryBack[yk] : 0);
      }
    }
    const cafAcc = { y1: zeroSeries(nMoisCtx.y1), y2: zeroSeries(nMoisCtx.y2), y3: zeroSeries(nMoisCtx.y3) };
    for (const yk of ["y1", "y2", "y3"] as YearKey[]) {
      for (let i = 0; i < nMoisCtx[yk]; i++) {
        cafAcc[yk][i] =
          (resNetAcc[yk][i] ?? 0) +
          (dotationsAmortAcc[yk][i] ?? 0) +
          (dotationsProvisionsAcc[yk][i] ?? 0) -
          (reprisesAcc[yk][i] ?? 0) -
          // CAF hors cessions : − produits de cession + VNC des éléments cédés
          (produitsCessionAcc[yk][i] ?? 0) +
          (vncCessionAcc[yk][i] ?? 0) -
          // Quote-part de subvention : produit calculé, sans encaissement
          (quotePartSubvAcc[yk][i] ?? 0);
      }
    }
    return {
      produitsFinanciersAcc, interetsEmpruntsAcc, fraisDossierAcc,
      autresChargesFinancieresAcc, chargesFinancieresAcc, resFinAcc,
      resCourantAcc, produitsExcepAcc, chargesExcepAcc, resExcepAcc,
      isSeries, resNetAcc, cafAcc, quotePartSubvAcc, participationAcc,
    };
  }

  const {
    produitsFinanciersAcc, interetsEmpruntsAcc, fraisDossierAcc,
    autresChargesFinancieresAcc, chargesFinancieresAcc, resFinAcc,
    resCourantAcc, produitsExcepAcc, chargesExcepAcc, resExcepAcc,
    isSeries, resNetAcc, cafAcc, quotePartSubvAcc, participationAcc,
  } = buildMonthlyFinancierEtResultats();

  // Supprimer la variable inutilisée pour éviter l'avertissement TS
  void pFin;

  return {
    anneeDebut,
    moisDebut,
    ca: caAcc,
    caByActivity,
    caByType,
    achatsEffectues: achatsEffectuesAcc,
    achatsByActivity,
    stockInitial: stockInitialAcc,
    stockInitialByActivity,
    stockFinal: stockFinalAcc,
    stockFinalByActivity,
    varStock: varStockAcc,
    varStockByActivity,
    achatsConsommes: achatsConsommesAcc,
    fournitures: fournituresAcc,
    services: servicesAcc,
    chargesExternes: chargesExternesAcc,
    chargesExtTotal: chargesExternesAcc,
    creditBail: creditBailAcc,
    assuranceEmprunts: assuranceEmpruntsAcc,
    remboursementsFrais: remboursementsFraisAcc,
    autresChargesPersonnel: autresChargesPersonnelAcc,
    participation: participationAcc,
    regulCA: regulCAAcc,
    regulChargesExt: regulChargesExtAcc,
    regulPersonnel: regulPersonnelAcc,
    regulImpots: regulImpotsAcc,
    interetsPrets: interetsPretsAcc,
    impotsTaxes: impotsTaxesAcc,
    salairesBruts: salairesBrutsAcc,
    chargesPatronales: chargesPatronalesAcc,
    remuDirigeant: remuDirigeantAcc,
    cotisationsTNS: cotisationsTNSAcc,
    taxesSalaires: taxesSalairesAcc,
    chargesPersonnel: chargesPersonnelAcc,
    margeGlobale: margeGlobaleAcc,
    valeurAjoutee: valeurAjouteeAcc,
    subventions: subventionsAcc,
    aidesSubventions: aidesAcc,
    ebe: ebeAcc,
    dotationsAmort: dotationsAmortAcc,
    dotationsParImmo,
    dotationsProvisions: dotationsProvisionsAcc,
    reprises: reprisesAcc,
    commissionsTotal: commissionsTotalAcc,
    prodImmo: prodImmoAcc,
    transferts: transfertsAcc,
    autresProdGestion: autresProdGestionAcc,
    autresChargesGestion: autresChargesGestionAcc,
    resExpl: resExplAcc,
    produitsFinanciers: produitsFinanciersAcc,
    interetsEmprunts: interetsEmpruntsAcc,
    fraisDossierEmprunts: fraisDossierAcc,
    autresChargesFinancieres: autresChargesFinancieresAcc,
    chargesFinancieres: chargesFinancieresAcc,
    resFin: resFinAcc,
    resCourant: resCourantAcc,
    produitsExcep: produitsExcepAcc,
    chargesExcep: chargesExcepAcc,
    resExcep: resExcepAcc,
    quotePartSubventions: quotePartSubvAcc,
    produitsCession: produitsCessionAcc,
    vncCession: vncCessionAcc,
    isParAnnee,
    isSeries,
    resNet: resNetAcc,
    caf: cafAcc,
  };
}
