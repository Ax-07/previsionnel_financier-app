/**
 * Types du résultat global du moteur de calcul financier.
 *
 * `FinCalcResult` est décomposé en interfaces composables pour typer finement les consommateurs.
 * Chaque interface représente un domaine métier indépendant.
 *
 * Usage recommandé :
 * - Passer `FinCalcResult` aux orchestrateurs.
 * - Passer une interface spécialisée (ex: `FinCalcActivite`) aux fonctions ne consommant qu'un sous-ensemble.
 */
import type { YearAcc, YearAcc4, MonthlyAcc } from "./series";
import type { MonthlyCalcResult } from "@/lib/finance/calculs/monthly";
import type { TVACalcResult } from "@/lib/finance/calculs/calc-tva";
import type { ScenarioCalendar } from "@/lib/finance/pipeline/calendar";
export type { TVACalcResult };

// ── Interfaces composables ─────────────────────────────────────────────────────

/** Méta-données temporelles et helpers de navigation dans les exercices. */
export interface FinCalcMeta {
  anneeDebut: number;
  moisDebut: number;
  /** Durée de projection configurée (1, 2 ou 3 ans). Les consommateurs utilisent ce champ pour masquer les colonnes y2/y3. */
  dureeProjection: 1 | 2 | 3;
  calendar: ScenarioCalendar;
  yearLabels: Record<"y1" | "y2" | "y3", string>;
  toExerciceKey: (date: Date | string) => "y1" | "y2" | "y3" | null;
  exBorne1: Date;
  exBorne2: Date;
  exBorne3: Date;
  pFin: number;
  pDeb: number;
}

/** CA HT, achats effectués et stocks (niveaux annuels + séries mensuelles). */
export interface FinCalcActivite {
  ca: YearAcc;
  /** Séries mensuelles du CA HT par exercice (issues du moteur mensuel). */
  caSeries: MonthlyAcc;
  achatsEffectues: YearAcc;
  /** Niveau de stock fin d'exercice (= dernier mois de la série cumulative RCA). */
  stockInitial: YearAcc;
  stockFinal: YearAcc;
  varStock: YearAcc;
  achatsConsommes: YearAcc;
  /**
   * Séries mensuelles des stocks finaux par exercice.
   * À utiliser pour les calculs de BFR/dettes qui nécessitent la variation du dernier mois.
   */
  stockFinalSeries: MonthlyAcc;
  stockInitialSeries: MonthlyAcc;
}

/** Charges d'exploitation : externes, impôts/taxes et personnel. */
export interface FinCalcCharges {
  chargesExternes: YearAcc;
  fournitures: YearAcc;
  /** Redevances de crédit-bail HT (charges externes). */
  creditBail: YearAcc;
  /** Remboursements de frais au personnel (inclus dans chargesExternes, PCG 625). */
  remboursementsFrais: YearAcc;
  /** Entreprise à l'IR : rémunération de l'exploitant, prélevée sur le bénéfice (hors charges). */
  prelevementsExploitant: YearAcc;
  /** Autres charges de personnel saisies (incluses dans chargesPersonnel.total). */
  autresChargesPersonnel: YearAcc;
  /** Participation des salariés aux résultats (PCG 691), après le résultat exceptionnel. */
  participation: YearAcc;
  /** Versements de la participation aux salariés ou au plan d'épargne. */
  versementsParticipation: YearAcc;
  /** Participation restant due aux salariés à la clôture (dette). */
  detteParticipationSalaries: YearAcc;
  /** Assurance emprunteur (incluse dans chargesExternes, PCG 616). */
  assuranceEmprunts: YearAcc;
  /** Régularisations de fin d'exercice (variations), incluses dans les totaux. */
  regulCA: YearAcc;
  regulChargesExt: YearAcc;
  regulPersonnel: YearAcc;
  regulImpots: YearAcc;
  /** Intérêts des prêts accordés (inclus dans les produits financiers). */
  interetsPrets: YearAcc;
  /** Prix de cession HT des immobilisations (produits exceptionnels). */
  produitsCession: YearAcc;
  /** Valeur nette comptable des immobilisations cédées (charges exceptionnelles). */
  vncCession: YearAcc;
  services: YearAcc;
  subventions: YearAcc;
  /** Aides du module Financement comptabilisées en subventions d'exploitation (incluses dans subventions). */
  aidesSubventions: YearAcc;
  impotsTaxes: YearAcc;
  chargesPersonnel: {
    salairesBruts: YearAcc;
    chargesPatronales: YearAcc;
    remuDirigeant: YearAcc;
    cotisationsTNSTotal: YearAcc;
    taxesSalairesTotal: YearAcc;
    total: YearAcc;
  };
}

/** SIG : VA, EBE, dotations, autres produits/charges, agrégats dérivés. */
export interface FinCalcSIG {
  valeurAjoutee: YearAcc;
  ebe: YearAcc;
  /** Séries mensuelles de l'EBE par exercice (avec saisonnalité réelle). */
  ebeSeries: MonthlyAcc;
  dotationsAmort: YearAcc;
  dotationsProvisions: YearAcc;
  reprises: YearAcc;
  commissionsTotal: YearAcc;
  prodImmo: YearAcc;
  transferts: YearAcc;
  autresProdGestion: YearAcc;
  autresChargesGestion: YearAcc;
  totalProduitsExpl: YearAcc;
  /** Marge sur production : ca − achatsConsommés */
  margeProd: YearAcc;
  /** Total des charges d'exploitation : totalProduitsExpl − resExpl */
  totalChargesExpl: YearAcc;
  /** Charges financières totales : intérêts + frais dossier + autres charges fin. */
  chargesFinTotal: YearAcc;
}

/** Résultats : exploitation, financier, courant, exceptionnel, IS et net. */
export interface FinCalcResultats {
  resExpl: YearAcc;
  interetsEmprunts: YearAcc;
  fraisDossierEmprunts: YearAcc;
  capitalRembourse: YearAcc;
  produitsFinanciers: YearAcc;
  autresChargesFinancieres: YearAcc;
  resFin: YearAcc;
  resCourant: YearAcc;
  /** Quote-part des subventions d'investissement virée au résultat (dans resExcep). */
  quotePartSubventions: YearAcc;
  resExcep: YearAcc;
  ajustementNet: YearAcc;
  isParAnnee: YearAcc;
  /** Produit de report en arrière des déficits (créance née à la clôture de l'exercice déficitaire). */
  carryBack: YearAcc;
  /** Part de l'IS de l'exercice réglée par la créance de report en arrière. */
  imputationCarryBack: YearAcc;
  /** IS restant à payer en trésorerie (IS − imputation de la créance de report en arrière). */
  isAPayer: YearAcc;
  /** Créance de report en arrière restant à la clôture. */
  creanceCarryBack: YearAcc;
  /** Dividendes versés pendant l'exercice. */
  dividendes: YearAcc;
  resNet: YearAcc;
  /** Séries mensuelles du résultat net par exercice (IS réel, passe 2). */
  resNetSeries: MonthlyAcc;
}

/** Variation du BFR (besoin en fonds de roulement). */
export interface FinCalcBFR {
  /**
   * Variation du BFR par exercice (y0 = BFR initial, y1-y3 = delta par rapport à la période précédente).
   * Source unique : calcBfr(). Consommé par buildPlanFinancementRows.
   */
  variationBFR: YearAcc4;
}

/** CAF, autofinancement et drill-down par immobilisation / emprunt. */
export interface FinCalcCAF {
  caf: YearAcc;
  capitalRembourseForCAF: YearAcc;
  autofinancement: YearAcc;
  dotationsParImmoAcc: { immo: { id: string; libelle: string; nature: string }; values: YearAcc }[];
  capitalRembourseParEmprunt: { emprunt: { id: string; libelle: string }; values: YearAcc }[];
}

/** TVA calculée (source unique de vérité). */
export interface FinCalcTVA {
  /**
   * Résultat de `calcTVA` — toutes les séries TVA calculées une seule fois.
   * Consommé par `calcBfr`, `calcDecaissements`, `buildTVARows`.
   */
  tva: TVACalcResult;
}

/** Séries mensuelles brutes issues du moteur mensuel (passe 2 — IS réel). */
export interface FinCalcMensuel {
  /**
   * Résultat complet du moteur mensuel (passe 2, IS réel inclus).
   * Utilisé par `useBudgetData` pour éviter de rappeler `buildMonthlyCalc`.
   */
  monthlyCalc: MonthlyCalcResult;
}

/** Données d'entrée filtrées par hypothèse active. */
export interface FinCalcFilteredData {
  /**
   * Données ScenarioFinData filtrées par l'hypothèse active.
   * À utiliser dans les builders de drill-down (CR, SIG, budget, etc.)
   * au lieu du `data` brut du store.
   */
  filteredData: import("@/lib/finance/fetch-scenario").ScenarioFinData;
}

/** Données d'entrée filtrées par hypothèse active. */
export interface FinCalcFilteredData {
  /**
   * Données ScenarioFinData filtrées par l'hypothèse active.
   * À utiliser dans les builders de drill-down (CR, SIG, budget, etc.)
   * au lieu du `data` brut du store.
   */
  filteredData: import("@/lib/finance/fetch-scenario").ScenarioFinData;
}

// ── Type agrégé ───────────────────────────────────────────────────────────────

/**
 * Type du résultat global du moteur de calcul financier.
 * Source unique de vérité — importé par pipeline/build.ts, calculs/index.ts et tous les consommateurs.
 *
 * Composé à partir des interfaces spécialisées :
 * `FinCalcMeta & FinCalcActivite & FinCalcCharges & FinCalcSIG & FinCalcResultats
 *  & FinCalcBFR & FinCalcCAF & FinCalcTVA & FinCalcMensuel`
 */
export interface FinCalcResult
  extends FinCalcMeta,
    FinCalcActivite,
    FinCalcCharges,
    FinCalcSIG,
    FinCalcResultats,
    FinCalcBFR,
    FinCalcCAF,
    FinCalcTVA,
    FinCalcMensuel,
    FinCalcFilteredData {}
