/**
 * Calcul du seuil de rentabilité et de la marge de sécurité.
 *
 * Responsabilité :
 *   - Produit `BreakEvenData` (lignes de tableau prêtes pour l'UI)
 *   - Séparation coûts variables / coûts fixes
 *   - Seuil économique et financier (avec remboursement capital + IS)
 *
 * Convention : Option B — base d'activité = CA + subventions d'exploitation.
 * Cohérent avec le calcul de l'EBE dans le SIG (PCG).
 *
 * Sources de données :
 *   - `ScenarioFinData` : activites (pour typeActivite + tauxMarge),
 *     subventionsExploitation, isIS
 *   - `FinCalcResult` : coûts fixes (chargesExternes, chargesPersonnel,
 *     dotations, impôtsTaxes), capitalRembourse, isParAnnee, yearLabels
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, pct } from "@/lib/finance/utils";
import type { YearKey } from "@/lib/finance/utils";
import type { FinCalcResult } from "@/lib/finance/calculs";

// ── Types publics ─────────────────────────────────────────────────────────────

export interface BreakEvenValue {
  /** Montant en € (ou nombre de jours pour point mort). null = non calculable (ex: marge nulle) */
  amount: number | null;
  /** % par rapport aux ventes+production (null si non applicable) */
  pct: number | null;
}

export interface BreakEvenRow {
  key: string;
  label: string;
  /** Signe affiché devant le libellé */
  sign?: "+" | "−" | "=";
  /** Style de rendu */
  style: "section" | "normal" | "indent" | "subtotal" | "highlight" | "separator";
  /** Afficher la colonne % */
  showPct: boolean;
  values: Record<YearKey, BreakEvenValue>;
}

export interface BreakEvenData {
  yearLabels: Record<YearKey, string>;
  rows: BreakEvenRow[];
}

// ── Helpers internes ──────────────────────────────────────────────────────────

function mkRow(
  key: string,
  label: string,
  sign: BreakEvenRow["sign"] | undefined,
  style: BreakEvenRow["style"],
  showPct: boolean,
  vals: Record<YearKey, number>,
  base: Record<YearKey, number>,
): BreakEvenRow {
  return {
    key,
    label,
    sign,
    style,
    showPct,
    values: {
      y1: { amount: vals.y1, pct: showPct ? pct(vals.y1, base.y1) : null },
      y2: { amount: vals.y2, pct: showPct ? pct(vals.y2, base.y2) : null },
      y3: { amount: vals.y3, pct: showPct ? pct(vals.y3, base.y3) : null },
    },
  };
}

function mkSeparator(key: string): BreakEvenRow {
  return {
    key,
    label: "",
    style: "separator",
    showPct: false,
    values: {
      y1: { amount: 0, pct: null },
      y2: { amount: 0, pct: null },
      y3: { amount: 0, pct: null },
    },
  };
}

function mkSection(key: string, label: string): BreakEvenRow {
  return {
    key,
    label,
    style: "section",
    showPct: false,
    values: {
      y1: { amount: 0, pct: null },
      y2: { amount: 0, pct: null },
      y3: { amount: 0, pct: null },
    },
  };
}

// ── Fonction pure principale ──────────────────────────────────────────────────

/**
 * Calcule le tableau complet du seuil de rentabilité.
 *
 * @param data - Données brutes du scénario (activites, subventions, isIS)
 * @param fc   - Résultat du moteur financier (source unique de vérité pour les coûts fixes)
 */
export function calcSeuil(
  data: Pick<ScenarioFinData, "activites" | "subventionsExploitation" | "isIS"> &
    Partial<Pick<ScenarioFinData, "fournitures" | "services">>,
  fc: FinCalcResult,
): BreakEvenData {
  const YKS = ["y1", "y2", "y3"] as const;
  const map = (f: (k: YearKey) => number): Record<YearKey, number> => ({ y1: f("y1"), y2: f("y2"), y3: f("y3") });

  // ── Base d'activité : chiffre d'affaires (commissions HT incluses) ─────────
  const ventesProduction = map((k) => fc.ca[k]);

  // ── Coûts variables : achats consommés + charges externes saisies en % du CA ─
  const achatsConsommes = map((k) => fc.achatsConsommes[k]);
  const montantKey = { y1: "montantN", y2: "montantN1", y3: "montantN2" } as const;
  const chargesExtVariables = map((k) =>
    [...(data.fournitures ?? []), ...(data.services ?? [])]
      .filter((c) => c.actif !== false && (c.detailCalc as { modeCalc?: string } | null)?.modeCalc === "POURCENTAGE_CA")
      .reduce((acc, c) => acc + n(c[montantKey[k]]), 0),
  );
  const totalCoutsVariables = map((k) => achatsConsommes[k] + chargesExtVariables[k]);

  // ── Marge sur coût variable ──────────────────────────────────────────────────
  const margeCV = map((k) => ventesProduction[k] - totalCoutsVariables[k]);
  const tauxMargeCVPct = map((k) => (ventesProduction[k] > 0 ? (margeCV[k] / ventesProduction[k]) * 100 : 0));

  // ── Coûts fixes : définis pour que MCV − CF = résultat courant ───────────────
  const chargesExternes = map((k) => fc.chargesExternes[k] - chargesExtVariables[k]);
  const chargesPersonnel = fc.chargesPersonnel.total;
  const totalDotations = map((k) => fc.dotationsAmort[k] + fc.dotationsProvisions[k] - fc.reprises[k]);
  const impotsEtTaxes = fc.impotsTaxes;
  const chargesFinNettes = map((k) => fc.chargesFinTotal[k] - fc.produitsFinanciers[k]);
  // Autres éléments d'exploitation (signe « coût ») : subventions, production immobilisée,
  // transferts et autres produits de gestion viennent en déduction des coûts fixes.
  const autresNets = map(
    (k) => fc.autresChargesGestion[k] - fc.autresProdGestion[k] - fc.transferts[k] - fc.subventions[k] - fc.prodImmo[k],
  );
  const totalCoutsFixes = map(
    (k) => chargesExternes[k] + chargesPersonnel[k] + totalDotations[k] + impotsEtTaxes[k] + chargesFinNettes[k] + autresNets[k],
  );

  // Résultat courant (= fc.resCourant, par construction)
  const resExpl = map((k) => margeCV[k] - totalCoutsFixes[k]);

  // ── Seuil de rentabilité économique ─────────────────────────────────────────
  // null = non calculable (marge sur coût variable nulle → seuil mathématiquement infini)
  const ZERO: Record<YearKey, number> = { y1: 0, y2: 0, y3: 0 };
  const seuilEco: Record<YearKey, number | null> = { y1: null, y2: null, y3: null };
  for (const k of YKS) seuilEco[k] = tauxMargeCVPct[k] !== 0 ? totalCoutsFixes[k] / (tauxMargeCVPct[k] / 100) : null;

  const excedentEco: Record<YearKey, number | null> = { y1: null, y2: null, y3: null };
  for (const k of YKS) excedentEco[k] = seuilEco[k] !== null ? ventesProduction[k] - seuilEco[k]! : null;

  // Point mort : jours de l'exercice nécessaires pour atteindre le seuil (CA supposé régulier)
  const joursExercice = map((k) => (fc.calendar?.dureesMois?.[k] ?? 12) * (365 / 12));
  const pointMort = (seuil: Record<YearKey, number | null>): Record<YearKey, number | null> => {
    const out: Record<YearKey, number | null> = { y1: null, y2: null, y3: null };
    for (const k of YKS) {
      out[k] = seuil[k] === null ? null : ventesProduction[k] > 0 ? (seuil[k]! / ventesProduction[k]) * joursExercice[k] : 0;
    }
    return out;
  };
  const pointMortEco = pointMort(seuilEco);

  // ── Point mort de trésorerie (seuil « financier ») ──────────────────────────
  // Coûts fixes décaissés : sans les dotations nettes (non décaissées), avec le
  // remboursement du capital des emprunts. L'IS est nul au seuil, il n'est pas ajouté.
  const remboursementCapital = fc.capitalRembourse;
  const dotationsNonDecaissees = totalDotations;
  const coutsFixesDecaisses = map((k) => totalCoutsFixes[k] - dotationsNonDecaissees[k] + remboursementCapital[k]);
  const seuilFin: Record<YearKey, number | null> = { y1: null, y2: null, y3: null };
  for (const k of YKS) seuilFin[k] = tauxMargeCVPct[k] !== 0 ? coutsFixesDecaisses[k] / (tauxMargeCVPct[k] / 100) : null;
  const excedentFin: Record<YearKey, number | null> = { y1: null, y2: null, y3: null };
  for (const k of YKS) excedentFin[k] = seuilFin[k] !== null ? ventesProduction[k] - seuilFin[k]! : null;
  const pointMortFin = pointMort(seuilFin);

  // ── Assemblage des lignes ─────────────────────────────────────────────────────
  const vp = ventesProduction;
  const tauxMargeCVRow: BreakEvenRow = {
    key: "taux_marge_cv",
    label: "Taux de marge sur coût variable",
    style: "normal",
    showPct: false,
    values: {
      y1: { amount: tauxMargeCVPct.y1, pct: null },
      y2: { amount: tauxMargeCVPct.y2, pct: null },
      y3: { amount: tauxMargeCVPct.y3, pct: null },
    },
  };

  const rows: BreakEvenRow[] = [
    mkSection("sec_activite", "Base d'activité"),
    mkRow("ventes_production", "Ventes + Production réelle", undefined, "highlight", true, vp, vp),

    mkSection("sec_cv", "Coûts variables"),
    mkRow("achats_consommes", "Achats consommés", undefined, "indent", true, achatsConsommes, vp),
    ...(YKS.some((k) => chargesExtVariables[k] !== 0)
      ? [mkRow("charges_ext_variables", "Charges externes proportionnelles au CA", undefined, "indent", true, chargesExtVariables, vp)]
      : []),
    mkRow("total_cv", "Total coûts variables", "=", "subtotal", true, totalCoutsVariables, vp),

    mkRow("marge_cv", "Marge sur coût variable", "=", "highlight", true, margeCV, vp),
    tauxMargeCVRow,

    mkSection("sec_cf", "Coûts fixes"),
    mkRow("charges_ext", "Charges externes", undefined, "indent", true, chargesExternes, vp),
    mkRow("charges_pers", "Charges de personnel", undefined, "indent", true, chargesPersonnel, vp),
    mkRow("dotations", "Dotations nettes aux amortissements et provisions", undefined, "indent", true, totalDotations, vp),
    mkRow("impots_taxes", "Impôts et taxes", undefined, "indent", true, impotsEtTaxes, vp),
    ...(YKS.some((k) => chargesFinNettes[k] !== 0)
      ? [mkRow("charges_fin_nettes", "Charges financières nettes", undefined, "indent", true, chargesFinNettes, vp)]
      : []),
    ...(YKS.some((k) => autresNets[k] !== 0)
      ? [mkRow("autres_nets", "Autres charges − autres produits d'exploitation (subventions…)", undefined, "indent", true, autresNets, vp)]
      : []),
    mkRow("total_cf", "Total coûts fixes", "=", "subtotal", true, totalCoutsFixes, vp),

    mkRow("resultat", "Résultat courant avant impôt", "=", "highlight", true, resExpl, vp),

    mkSeparator("sep_eco"),
    mkSection("sec_eco", "Seuil de rentabilité économique"),
    {
      key: "seuil_eco",
      label: "Seuil de rentabilité économique",
      style: "highlight" as const,
      showPct: false,
      values: {
        y1: { amount: seuilEco.y1, pct: null },
        y2: { amount: seuilEco.y2, pct: null },
        y3: { amount: seuilEco.y3, pct: null },
      },
    },
    {
      key: "excedent_eco",
      label: "Excédent / insuffisance d'activité",
      style: "normal" as const,
      showPct: false,
      values: {
        y1: { amount: excedentEco.y1, pct: null },
        y2: { amount: excedentEco.y2, pct: null },
        y3: { amount: excedentEco.y3, pct: null },
      },
    },
    {
      key: "point_mort_eco",
      label: "Point mort (jours)",
      style: "normal" as const,
      showPct: false,
      values: {
        y1: { amount: pointMortEco.y1 !== null ? Math.round(pointMortEco.y1) : null, pct: null },
        y2: { amount: pointMortEco.y2 !== null ? Math.round(pointMortEco.y2) : null, pct: null },
        y3: { amount: pointMortEco.y3 !== null ? Math.round(pointMortEco.y3) : null, pct: null },
      },
    },

    mkSeparator("sep_fin"),
    mkSection("sec_fin", "Point mort de trésorerie"),
    mkRow("dotations_non_decaissees", "− Dotations nettes (non décaissées)", "−", "indent", false, dotationsNonDecaissees, ZERO),
    ...(YKS.some((k) => remboursementCapital[k] !== 0)
      ? [mkRow("remboursement_capital", "+ Remboursement des emprunts (capital)", "+", "indent", false, remboursementCapital, ZERO)]
      : []),
    {
      key: "seuil_fin",
      label: "Point mort de trésorerie (CA nécessaire)",
      style: "highlight" as const,
      showPct: false,
      values: {
        y1: { amount: seuilFin.y1, pct: null },
        y2: { amount: seuilFin.y2, pct: null },
        y3: { amount: seuilFin.y3, pct: null },
      },
    },
    {
      key: "excedent_fin",
      label: "Excédent / insuffisance d'activité",
      style: "normal" as const,
      showPct: false,
      values: {
        y1: { amount: excedentFin.y1, pct: null },
        y2: { amount: excedentFin.y2, pct: null },
        y3: { amount: excedentFin.y3, pct: null },
      },
    },
    {
      key: "point_mort_fin",
      label: "Point mort de trésorerie (jours)",
      style: "normal" as const,
      showPct: false,
      values: {
        y1: { amount: pointMortFin.y1 !== null ? Math.round(pointMortFin.y1) : null, pct: null },
        y2: { amount: pointMortFin.y2 !== null ? Math.round(pointMortFin.y2) : null, pct: null },
        y3: { amount: pointMortFin.y3 !== null ? Math.round(pointMortFin.y3) : null, pct: null },
      },
    },
  ];

  return { yearLabels: fc.yearLabels, rows };
}
