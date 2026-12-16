import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, calcIS, type YearAcc } from "@/lib/finance/utils";

// ── Ajustements fiscaux ───────────────────────────────────────────────────────

/**
 * Calcule le solde net des ajustements fiscaux (réintégrations − déductions).
 * Réintégrations (+), Déductions (−).
 */
export function calcAjustementNet(
  data: Pick<ScenarioFinData, "ajustementsFiscaux">,
): YearAcc {
  const acc: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const a of data.ajustementsFiscaux) {
    const sign = a.type === "REINTEGRATION" ? 1 : -1;
    acc.y1 += sign * n(a.montantN ?? 0);
    acc.y2 += sign * n(a.montantN1 ?? 0);
    acc.y3 += sign * n(a.montantN2 ?? 0);
  }
  return acc;
}

/** CGI art. 209 I : fraction du bénéfice sur laquelle le déficit s'impute sans limite. */
export const PLAFOND_IMPUTATION_DEFICIT = 1_000_000;

// ── Impôt sur les Sociétés ────────────────────────────────────────────────────

/** CGI art. 220 quinquies : plafond du déficit reportable en arrière. */
export const PLAFOND_CARRY_BACK = 1_000_000;

export interface ISDetail {
  /** IS dû au titre de l'exercice (charge, après crédits d'impôt). */
  is: YearAcc;
  /** Produit de report en arrière : créance née à la clôture de l'exercice déficitaire. */
  carryBack: YearAcc;
  /** Part de l'IS de l'exercice réglée par imputation de la créance de report en arrière. */
  imputationCarryBack: YearAcc;
  /** IS restant à payer en trésorerie (is − imputationCarryBack). */
  isAPayer: YearAcc;
  /** Créance de report en arrière restant à la clôture. */
  creanceCarryBack: YearAcc;
}

/**
 * IS par exercice, avec report des déficits en avant et, sur option, en arrière.
 *
 * Résultat fiscal = resCourant + resExcep + ajustementNet.
 *
 * - Plafond du taux réduit ajusté à la durée de l'exercice (CGI art. 219 I-b) :
 *   plafond × durée / 12.
 * - Report en arrière (CGI art. 220 quinquies), si l'option est active : le déficit
 *   s'impute sur le bénéfice non distribué de l'exercice précédent, dans la limite de
 *   1 M€, d'abord sur la part taxée au taux normal. Il fait naître une créance égale
 *   à l'IS payé sur ce bénéfice, imputée sur l'IS des exercices suivants. Pour le
 *   1er exercice, l'exercice précédent est le bénéfice saisi (`beneficeAnterieur`),
 *   taxé aux taux de l'exercice N.
 * - Report en avant du solde (CGI art. 209 I), imputable dans la limite de 1 M€
 *   majoré de 50 % du bénéfice excédant 1 M€ ; le surplus reste reportable.
 * - Crédit d'impôt imputé sur l'IS ; la part non imputée est reportée.
 *
 * `distributions[yk]` : bénéfice de l'exercice distribué (exclu du bénéfice d'imputation).
 */
export function calcISDetail(
  resCourant: YearAcc,
  resExcep: YearAcc,
  ajustementNet: YearAcc,
  parametresIS: ScenarioFinData["parametresIS"],
  isIS: boolean,
  dureesMois: YearAcc = { y1: 12, y2: 12, y3: 12 },
  distributions: YearAcc = { y1: 0, y2: 0, y3: 0 },
): ISDetail {
  const zero = (): YearAcc => ({ y1: 0, y2: 0, y3: 0 });
  const out: ISDetail = { is: zero(), carryBack: zero(), imputationCarryBack: zero(), isAPayer: zero(), creanceCarryBack: zero() };
  if (!isIS || parametresIS?.isEnabled === false) return out;
  const p = parametresIS;
  const params = {
    y1: { plafond: p?.plafondReduitN, reduit: p?.tauxReduitN, normal: p?.tauxNormalN, credit: p?.creditImpotN, contrib: p?.contributionVolN },
    y2: { plafond: p?.plafondReduitN1, reduit: p?.tauxReduitN1, normal: p?.tauxNormalN1, credit: p?.creditImpotN1, contrib: p?.contributionVolN1 },
    y3: { plafond: p?.plafondReduitN2, reduit: p?.tauxReduitN2, normal: p?.tauxNormalN2, credit: p?.creditImpotN2, contrib: p?.contributionVolN2 },
  };
  const carryBackActif = (p as { carryBackEnabled?: boolean } | null)?.carryBackEnabled !== false;

  // Bénéfice d'imputation de l'exercice précédent, par tranche (taux normal / réduit)
  type Imputable = { normal: number; reduit: number; tauxNormal: number; tauxReduit: number };
  const qN = params.y1;
  const benefAnterieur = Math.max(0, n((p as { beneficeAnterieur?: unknown } | null)?.beneficeAnterieur ?? 0));
  const plafondN = n(qN.plafond ?? 42500);
  let precedent: Imputable = {
    normal: Math.max(0, benefAnterieur - plafondN),
    reduit: Math.min(benefAnterieur, plafondN),
    tauxNormal: n(qN.normal ?? 25) / 100,
    tauxReduit: n(qN.reduit ?? 15) / 100,
  };

  let deficitStock = 0; // ≥ 0 : déficits reportables en avant restant à imputer
  let creditReporte = 0; // ≥ 0
  let creance = 0; // créance de report en arrière disponible
  for (const yk of ["y1", "y2", "y3"] as const) {
    const q = params[yk];
    const duree = dureesMois[yk] > 0 ? dureesMois[yk] : 12;
    const plafond = (n(q.plafond ?? 42500) * duree) / 12;
    const tauxReduit = n(q.reduit ?? 15);
    const tauxNormal = n(q.normal ?? 25);
    const resultatFiscal = resCourant[yk] + resExcep[yk] + ajustementNet[yk];
    let base = resultatFiscal;
    let carryBack = 0;
    if (resultatFiscal > 0) {
      const limite = PLAFOND_IMPUTATION_DEFICIT + 0.5 * Math.max(0, resultatFiscal - PLAFOND_IMPUTATION_DEFICIT);
      const impute = Math.min(deficitStock, limite);
      base = resultatFiscal - impute;
      deficitStock -= impute;
    } else {
      let deficit = -resultatFiscal;
      if (carryBackActif && deficit > 0) {
        // d'abord sur la part taxée au taux normal, puis au taux réduit
        let reste = Math.min(deficit, PLAFOND_CARRY_BACK);
        const surNormal = Math.min(reste, precedent.normal);
        reste -= surNormal;
        const surReduit = Math.min(reste, precedent.reduit);
        carryBack = surNormal * precedent.tauxNormal + surReduit * precedent.tauxReduit;
        deficit -= surNormal + surReduit;
      }
      deficitStock += deficit;
    }
    const isBrut = calcIS(base, plafond, tauxReduit, tauxNormal, 0, n(q.contrib ?? 0));
    const creditDispo = n(q.credit ?? 0) + creditReporte;
    const imputeCredit = Math.min(isBrut, creditDispo);
    const isDu = isBrut - imputeCredit;
    creditReporte = creditDispo - imputeCredit;

    // Créance de report en arrière : réglement de l'IS de l'exercice, puis nouvelle créance
    const imputationCB = Math.min(isDu, creance);
    creance = creance - imputationCB + carryBack;

    out.is[yk] = isDu;
    out.carryBack[yk] = carryBack;
    out.imputationCarryBack[yk] = imputationCB;
    out.isAPayer[yk] = isDu - imputationCB;
    out.creanceCarryBack[yk] = creance;

    // Bénéfice d'imputation pour l'exercice suivant : bénéfice taxé, hors part
    // distribuée et hors part dont l'IS a été payé par crédit d'impôt (au prorata).
    const taxe = Math.max(0, base);
    const partNonDistribuee = taxe > 0 ? Math.max(0, taxe - Math.max(0, distributions[yk])) / taxe : 0;
    const partPayee = isBrut > 0 ? (isBrut - imputeCredit) / isBrut : 0;
    const facteur = partNonDistribuee * partPayee;
    precedent = {
      normal: Math.max(0, taxe - plafond) * facteur,
      reduit: Math.min(taxe, plafond) * facteur,
      tauxNormal: tauxNormal / 100,
      tauxReduit: tauxReduit / 100,
    };
  }
  return out;
}

/** IS dû par exercice (voir `calcISDetail`). */
export function calcISParAnnee(
  resCourant: YearAcc,
  resExcep: YearAcc,
  ajustementNet: YearAcc,
  parametresIS: ScenarioFinData["parametresIS"],
  isIS: boolean,
  dureesMois: YearAcc = { y1: 12, y2: 12, y3: 12 },
  distributions: YearAcc = { y1: 0, y2: 0, y3: 0 },
): YearAcc {
  return calcISDetail(resCourant, resExcep, ajustementNet, parametresIS, isIS, dureesMois, distributions).is;
}
