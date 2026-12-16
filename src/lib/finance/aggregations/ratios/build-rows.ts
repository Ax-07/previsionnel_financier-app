/**
 * Construction des lignes de présentation des Ratios financiers.
 *
 * Responsabilité unique : assembler les résultats des calculs de bilan/BFR en une
 * structure `RatiosData` consommable par le composant UI.
 *
 * @module aggregations/ratios/build-rows
 */

import type { FinCalcResult } from "@/lib/finance/calculs";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { buildBilanContext } from "../bilan/context";
import { mkRow, safeDiv } from "./helpers";
import type { YearAcc } from "@/lib/finance/utils";
import type { RatiosData } from "./types";

export function buildRatiosRows(
  data: ScenarioFinData,
  fc: FinCalcResult,
): RatiosData {
  const { yearLabels } = fc;
  const ctx = buildBilanContext(data, fc);

  const {
    bfr,
    capitalRestantDu,
    capitauxPropres,
    stocks,
    totalDettesExploitation,
    actifCirculant,
    totalActif,
    totalDettes,
  } = ctx;

  const caf = fc.caf;
  const resultatNet = fc.resNet;

  // ── Bases des délais (M7) ──────────────────────────────────────────────────
  // Jours de l'exercice (durée réelle), achats issus du moteur mensuel.
  const jours: YearAcc = {
    y1: (fc.calendar.dureesMois.y1 * 365) / 12,
    y2: (fc.calendar.dureesMois.y2 * 365) / 12,
    y3: (fc.calendar.dureesMois.y3 * 365) / 12,
  };
  // Les dettes fournisseurs sont TTC : on les rapporte aux achats TTC
  // (taux de TVA moyen des achats, pondéré par les montants consommés).
  const isFranchise = data.scenario.parametres?.regimeTVA === "FRANCHISE";
  const tauxTVAAchats = (k: "montantN" | "montantN1" | "montantN2") => {
    const base = bfr.achatsRows.reduce((s, r) => s + r[k] * r.coef, 0);
    if (isFranchise || base <= 0) return 0;
    return bfr.achatsRows.reduce((s, r) => s + r[k] * r.coef * r.tvaAchats, 0) / base / 100;
  };
  const achatsTTC: YearAcc = {
    y1: fc.achatsEffectues.y1 * (1 + tauxTVAAchats("montantN")),
    y2: fc.achatsEffectues.y2 * (1 + tauxTVAAchats("montantN1")),
    y3: fc.achatsEffectues.y3 * (1 + tauxTVAAchats("montantN2")),
  };

  const rows = [
    // ── Rotation ─────────────────────────────────────────────────────────────
    // Stock de fin d'exercice / achats consommés (HT)
    mkRow("delai_stocks", "Délai des stocks de matières", "jours", 1, {
      y1: safeDiv(stocks.y1 * jours.y1, fc.achatsConsommes.y1),
      y2: safeDiv(stocks.y2 * jours.y2, fc.achatsConsommes.y2),
      y3: safeDiv(stocks.y3 * jours.y3, fc.achatsConsommes.y3),
    }),
    // Dettes fournisseurs TTC / achats effectués TTC
    mkRow("delai_fournisseurs", "Délai des dettes fournisseurs", "jours", 1, {
      y1: safeDiv(bfr.dettesFournisseurs.y1 * jours.y1, achatsTTC.y1),
      y2: safeDiv(bfr.dettesFournisseurs.y2 * jours.y2, achatsTTC.y2),
      y3: safeDiv(bfr.dettesFournisseurs.y3 * jours.y3, achatsTTC.y3),
    }),
    // ── Structure financière ──────────────────────────────────────────────────
    mkRow("autonomie_lt", "Autonomie financière à long terme", "%", 1, {
      y1: safeDiv(capitauxPropres.y1 * 100, totalActif.y1),
      y2: safeDiv(capitauxPropres.y2 * 100, totalActif.y2),
      y3: safeDiv(capitauxPropres.y3 * 100, totalActif.y3),
    }),
    mkRow("solvabilite_mt", "Solvabilité à moyen terme", "%", 1, {
      y1: safeDiv(totalActif.y1 * 100, totalDettes.y1),
      y2: safeDiv(totalActif.y2 * 100, totalDettes.y2),
      y3: safeDiv(totalActif.y3 * 100, totalDettes.y3),
    }),
    mkRow("solvabilite_ct", "Solvabilité à court terme", "%", 1, {
      y1: safeDiv(actifCirculant.y1 * 100, totalDettesExploitation.y1),
      y2: safeDiv(actifCirculant.y2 * 100, totalDettesExploitation.y2),
      y3: safeDiv(actifCirculant.y3 * 100, totalDettesExploitation.y3),
    }),
    mkRow("taux_endettement", "Taux d'endettement", "%", 1, {
      y1: safeDiv(totalDettes.y1 * 100, capitauxPropres.y1),
      y2: safeDiv(totalDettes.y2 * 100, capitauxPropres.y2),
      y3: safeDiv(totalDettes.y3 * 100, capitauxPropres.y3),
    }),
    // ── Capacité de remboursement ─────────────────────────────────────────────
    mkRow("capacite_remboursement", "Capacité de remboursement", "années", 2, {
      y1: safeDiv(capitalRestantDu.y1, caf.y1),
      y2: safeDiv(capitalRestantDu.y2, caf.y2),
      y3: safeDiv(capitalRestantDu.y3, caf.y3),
    }),
  ];

  return { yearLabels, rows };
}
