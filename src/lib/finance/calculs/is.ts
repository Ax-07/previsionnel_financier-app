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

/**
 * Calcule l'IS pour chaque exercice à partir du résultat fiscal.
 *
 * Résultat fiscal = resCourant + resExcep + ajustementNet (+ déficit reporté).
 *
 * - Plafond du taux réduit ajusté à la durée de l'exercice (CGI art. 219 I-b) :
 *   plafond × durée / 12.
 * - Déficit reporté en avant (CGI art. 209 I), imputable dans la limite de
 *   1 M€ majoré de 50 % du bénéfice excédant 1 M€ ; le surplus reste reportable.
 * - Crédit d'impôt imputé sur l'IS ; la part non imputée (exercice déficitaire ou IS
 *   insuffisant) est reportée sur les exercices suivants.
 *
 * Retourne zéro pour les entreprises soumises à l'IR (isIS = false)
 * ou si les paramètres IS sont désactivés (isEnabled = false).
 */
export function calcISParAnnee(
  resCourant: YearAcc,
  resExcep: YearAcc,
  ajustementNet: YearAcc,
  parametresIS: ScenarioFinData["parametresIS"],
  isIS: boolean,
  dureesMois: YearAcc = { y1: 12, y2: 12, y3: 12 },
): YearAcc {
  if (!isIS || parametresIS?.isEnabled === false) {
    return { y1: 0, y2: 0, y3: 0 };
  }
  const p = parametresIS;
  const params = {
    y1: { plafond: p?.plafondReduitN, reduit: p?.tauxReduitN, normal: p?.tauxNormalN, credit: p?.creditImpotN, contrib: p?.contributionVolN },
    y2: { plafond: p?.plafondReduitN1, reduit: p?.tauxReduitN1, normal: p?.tauxNormalN1, credit: p?.creditImpotN1, contrib: p?.contributionVolN1 },
    y3: { plafond: p?.plafondReduitN2, reduit: p?.tauxReduitN2, normal: p?.tauxNormalN2, credit: p?.creditImpotN2, contrib: p?.contributionVolN2 },
  };

  const out: YearAcc = { y1: 0, y2: 0, y3: 0 };
  let deficitStock = 0; // ≥ 0 : déficits reportables restant à imputer
  let creditReporte = 0; // ≥ 0
  for (const yk of ["y1", "y2", "y3"] as const) {
    const q = params[yk];
    const resultatFiscal = resCourant[yk] + resExcep[yk] + ajustementNet[yk];
    let base = resultatFiscal;
    if (resultatFiscal > 0) {
      const limite = PLAFOND_IMPUTATION_DEFICIT + 0.5 * Math.max(0, resultatFiscal - PLAFOND_IMPUTATION_DEFICIT);
      const impute = Math.min(deficitStock, limite);
      base = resultatFiscal - impute;
      deficitStock -= impute;
    } else {
      deficitStock += -resultatFiscal;
    }
    const duree = dureesMois[yk] > 0 ? dureesMois[yk] : 12;
    const plafond = (n(q.plafond ?? 42500) * duree) / 12;
    const isBrut = calcIS(base, plafond, n(q.reduit ?? 15), n(q.normal ?? 25), 0, n(q.contrib ?? 0));
    const creditDispo = n(q.credit ?? 0) + creditReporte;
    const impute = Math.min(isBrut, creditDispo);
    out[yk] = isBrut - impute;
    creditReporte = creditDispo - impute;
  }
  return out;
}
