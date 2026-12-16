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

// ── Impôt sur les Sociétés ────────────────────────────────────────────────────

/**
 * Calcule l'IS pour chaque exercice à partir du résultat fiscal.
 *
 * Résultat fiscal = resCourant + resExcep + ajustementNet (+ déficit reporté).
 *
 * - Plafond du taux réduit ajusté à la durée de l'exercice (CGI art. 219 I-b) :
 *   plafond × durée / 12.
 * - Déficit reporté en avant (CGI art. 209 I).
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
  let deficitReporte = 0; // ≤ 0
  let creditReporte = 0; // ≥ 0
  for (const yk of ["y1", "y2", "y3"] as const) {
    const q = params[yk];
    const base = resCourant[yk] + resExcep[yk] + ajustementNet[yk] + deficitReporte;
    const duree = dureesMois[yk] > 0 ? dureesMois[yk] : 12;
    const plafond = (n(q.plafond ?? 42500) * duree) / 12;
    const isBrut = calcIS(base, plafond, n(q.reduit ?? 15), n(q.normal ?? 25), 0, n(q.contrib ?? 0));
    const creditDispo = n(q.credit ?? 0) + creditReporte;
    const impute = Math.min(isBrut, creditDispo);
    out[yk] = isBrut - impute;
    creditReporte = creditDispo - impute;
    deficitReporte = Math.min(0, base);
  }
  return out;
}
