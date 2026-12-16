/**
 * Opérations sans équivalent dans les autres modules :
 * - prêts accordés par l'entreprise (prêts inter-entreprises) ;
 * - opérations sur le capital (incorporation de réserves, réduction de capital) ;
 * - régularisations de fin d'exercice : charges constatées d'avance (CCA), charges à
 *   payer (CAP), produits constatés d'avance (PCA).
 *
 * Source unique pour le compte de résultat, la trésorerie, le bilan et le plan de
 * financement.
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import type { YearKey } from "@/lib/finance/types/series";
import { n } from "@/lib/finance/utils";
import { serieDatee, type SlotFn } from "@/lib/finance/calculs/autres-flux";

type YearAcc = Record<YearKey, number>;
const YKS: readonly YearKey[] = ["y1", "y2", "y3"];
const MONTANT: Record<YearKey, "montantN" | "montantN1" | "montantN2"> = { y1: "montantN", y2: "montantN1", y3: "montantN2" };

function toDate(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}

function addMois(d: Date, mois: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + mois, d.getDate());
}

// ═══ Prêts accordés ═══════════════════════════════════════════════════════════

type Pret = NonNullable<ScenarioFinData["prets"]>[number];

export interface EcheancePret {
  date: Date;
  interets: number;
  capital: number;
}

/**
 * Échéancier d'un prêt accordé : échéances constantes, taux proportionnel
 * (taux annuel / nombre d'échéances par an), 1re échéance une période après le
 * versement (même formule que l'écran de saisie).
 */
export function echeancierPret(p: Pret): { versement: { date: Date; montant: number } | null; echeances: EcheancePret[] } {
  const debut = toDate(p.dateDebut);
  const capital = n(p.capital);
  if (!debut || capital <= 0 || n(p.dureeMois) <= 0) return { versement: null, echeances: [] };
  const parAn = p.periodicite === "TRIMESTRIELLE" ? 4 : p.periodicite === "ANNUELLE" ? 1 : 12;
  const mpp = 12 / parAn;
  const nb = Math.max(1, Math.ceil((n(p.dureeMois) / 12) * parAn));
  const t = n(p.taux) / 100 / parAn;
  const annuite = t === 0 ? capital / nb : (capital * t) / (1 - Math.pow(1 + t, -nb));
  let crd = capital;
  const echeances: EcheancePret[] = [];
  for (let k = 1; k <= nb; k++) {
    const interets = crd * t;
    const cap = k === nb ? crd : annuite - interets;
    crd -= cap;
    echeances.push({ date: addMois(debut, k * mpp), interets, capital: cap });
  }
  return { versement: { date: debut, montant: capital }, echeances };
}

export interface PretsSeries {
  /** Intérêts reçus (produits financiers), par mois d'exercice. */
  interets: Record<YearKey, number[]>;
  /** Encaissements : échéances reçues (capital + intérêts). */
  encaissements: Record<YearKey, number[]>;
  /** Décaissements : capital prêté. */
  decaissements: Record<YearKey, number[]>;
}

export function seriesPrets(
  rows: readonly Pret[] | null | undefined,
  nMois: Record<YearKey, number>,
  slot: SlotFn,
): PretsSeries {
  const zero = () => ({
    y1: Array<number>(nMois.y1).fill(0),
    y2: Array<number>(nMois.y2).fill(0),
    y3: Array<number>(nMois.y3).fill(0),
  });
  const out: PretsSeries = { interets: zero(), encaissements: zero(), decaissements: zero() };
  const add = (acc: Record<YearKey, number[]>, d: Date, v: number) => {
    const { yk, mi } = slot(d);
    if (yk && mi >= 0 && mi < nMois[yk]) acc[yk][mi]! += v;
  };
  for (const p of rows ?? []) {
    if (p.actif === false) continue;
    const { versement, echeances } = echeancierPret(p);
    if (versement) add(out.decaissements, versement.date, versement.montant);
    for (const e of echeances) {
      add(out.interets, e.date, e.interets);
      add(out.encaissements, e.date, e.interets + e.capital);
    }
  }
  return out;
}

/** Capital restant dû par les emprunteurs à chaque clôture (actif financier). */
export function encoursPrets(
  rows: readonly Pret[] | null | undefined,
  bornes: Record<YearKey, Date>,
): YearAcc {
  const out: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const p of rows ?? []) {
    if (p.actif === false) continue;
    const { versement, echeances } = echeancierPret(p);
    if (!versement) continue;
    for (const k of YKS) {
      if (versement.date >= bornes[k]) continue;
      const rembourse = echeances.filter((e) => e.date < bornes[k]).reduce((a, e) => a + e.capital, 0);
      out[k] += versement.montant - rembourse;
    }
  }
  return out;
}

// ═══ Opérations sur le capital ════════════════════════════════════════════════

type OperationCapital = NonNullable<ScenarioFinData["operationsCapital"]>[number];

/** Incorporations de réserves cumulées à chaque clôture (capital ↑, réserves ↓). */
export function incorporationsCumulees(rows: readonly OperationCapital[] | null | undefined): YearAcc {
  const actives = (rows ?? []).filter((r) => r.actif !== false && r.type === "AUGMENTATION_INCORPORATION");
  const par = (k: YearKey) => actives.reduce((a, r) => a + n(r[MONTANT[k]]), 0);
  return { y1: par("y1"), y2: par("y1") + par("y2"), y3: par("y1") + par("y2") + par("y3") };
}

/**
 * Réductions de capital remboursées aux associés : montant de chaque exercice payé
 * à la date saisie si elle tombe dans l'exercice, sinon au dernier mois.
 */
export function seriesReductionsCapital(
  rows: readonly OperationCapital[] | null | undefined,
  nMois: Record<YearKey, number>,
  slot: SlotFn,
): { series: Record<YearKey, number[]>; parExercice: YearAcc } {
  const series = {
    y1: Array<number>(nMois.y1).fill(0),
    y2: Array<number>(nMois.y2).fill(0),
    y3: Array<number>(nMois.y3).fill(0),
  };
  const parExercice: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const r of rows ?? []) {
    if (r.actif === false || r.type !== "REDUCTION") continue;
    const date = toDate(r.date);
    for (const k of YKS) {
      const m = n(r[MONTANT[k]]);
      if (m === 0 || nMois[k] <= 0) continue;
      const pos = date ? slot(date) : null;
      const mi = pos && pos.yk === k && pos.mi >= 0 && pos.mi < nMois[k] ? pos.mi : nMois[k] - 1;
      series[k][mi]! += m;
      parExercice[k] += m;
    }
  }
  return { series, parExercice };
}

// ═══ Régularisations de fin d'exercice ════════════════════════════════════════

type ChargeBilan = NonNullable<ScenarioFinData["chargesBilan"]>[number];
type ProduitConstate = NonNullable<ScenarioFinData["produitsConstatesAvance"]>[number];

export interface Regularisations {
  /** Soldes au bilan à chaque clôture. */
  cca: YearAcc;
  cap: YearAcc;
  pca: YearAcc;
  /**
   * Effet sur le compte de résultat (signe « charge » : positif = charge en plus) :
   * variation des CAP − variation des CCA, par catégorie.
   */
  chargesExternes: YearAcc;
  personnel: YearAcc;
  impotsTaxes: YearAcc;
  /** Effet sur le chiffre d'affaires : − variation des PCA. */
  chiffreAffaires: YearAcc;
}

/**
 * Les montants saisis sont des soldes de fin d'exercice. Le compte de résultat de
 * l'exercice est corrigé de leur variation (solde − solde précédent), sans effet sur
 * la trésorerie ; les soldes figurent au bilan (CCA à l'actif, CAP et PCA au passif).
 * Nature « Personnel » → charges de personnel ; « Impôts et taxes » → impôts et taxes ;
 * autres natures → charges externes.
 */
export function regularisations(
  charges: readonly ChargeBilan[] | null | undefined,
  produits: readonly ProduitConstate[] | null | undefined,
): Regularisations {
  const z = (): YearAcc => ({ y1: 0, y2: 0, y3: 0 });
  const r: Regularisations = {
    cca: z(), cap: z(), pca: z(), chargesExternes: z(), personnel: z(), impotsTaxes: z(), chiffreAffaires: z(),
  };
  for (const c of charges ?? []) {
    if (c.actif === false) continue;
    const signe = c.type === "CHARGE_A_PAYER" ? 1 : -1;
    const cible = c.nature === "PERSONNEL" ? r.personnel : c.nature === "IMPOTS_TAXES" ? r.impotsTaxes : r.chargesExternes;
    let precedent = 0;
    for (const k of YKS) {
      const solde = n(c[MONTANT[k]]);
      (c.type === "CHARGE_A_PAYER" ? r.cap : r.cca)[k] += solde;
      cible[k] += signe * (solde - precedent);
      precedent = solde;
    }
  }
  for (const p of produits ?? []) {
    if (p.actif === false) continue;
    let precedent = 0;
    for (const k of YKS) {
      const solde = n(p[MONTANT[k]]);
      r.pca[k] += solde;
      r.chiffreAffaires[k] -= solde - precedent;
      precedent = solde;
    }
  }
  return r;
}

// ── Dividendes ───────────────────────────────────────────────────────────────

type FluxDate = ScenarioFinData["dividendes"][number];

/**
 * Dividendes versés (flux datés, montant par exercice de versement) : décaissement
 * à la date saisie (sinon répartis sur l'exercice), prélevés sur les réserves et le
 * report à nouveau. Le montant versé pendant l'exercice k est réputé prélevé sur le
 * bénéfice de l'exercice k − 1 (exclu du bénéfice d'imputation du report en arrière).
 */
export function seriesDividendes(
  rows: readonly FluxDate[] | null | undefined,
  nMois: Record<YearKey, number>,
  slot: SlotFn,
): { series: Record<YearKey, number[]>; parExercice: YearAcc } {
  const series: Record<YearKey, number[]> = {
    y1: Array<number>(nMois.y1).fill(0),
    y2: Array<number>(nMois.y2).fill(0),
    y3: Array<number>(nMois.y3).fill(0),
  };
  const parExercice: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const r of rows ?? []) {
    if (r.actif === false) continue;
    const lignes = [["y1", r.dateN, r.montantN], ["y2", r.dateN1, r.montantN1], ["y3", r.dateN2, r.montantN2]] as const;
    for (const [yk, date, montant] of lignes) {
      const m = n(montant);
      if (m <= 0 || nMois[yk] <= 0) continue;
      const s = serieDatee(m, date, yk, nMois[yk], slot);
      for (let i = 0; i < nMois[yk]; i++) series[yk][i]! += s[i] ?? 0;
      parExercice[yk] += m;
    }
  }
  return { series, parExercice };
}
