/**
 * Contexte partagé Bilan — centralise les 7 calculs `calcXxx()` utilisés à
 * la fois par `aggregations/bilan/build-rows.ts` et `aggregations/ratios/build-rows.ts`.
 *
 * Avant ce refactoring (P3/R7), chacun des deux modules appelait
 * indépendamment les mêmes fonctions lourdes (`calcBfr`, `calcImmosBilan`,
 * `calcApportsCumulatifs`, etc.), produisant un double calcul inutile et
 * un risque de divergence si l'un des deux était mis à jour sans l'autre.
 *
 * Usage :
 *   const ctx = buildBilanContext(data, fc);
 *   // puis passer ctx à buildBilanRows et buildRatiosRows
 *
 * @module aggregations/bilan/context
 */

import { subventionsAuBilan } from "@/lib/finance/calculs/subventions";
import { resoudreCessions } from "@/lib/finance/calculs/cessions";
import { encoursPrets, incorporationsCumulees, seriesReductionsCapital } from "@/lib/finance/calculs/divers-bilan";
import type { FinCalcResult } from "@/lib/finance/calculs";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { calcBfr } from "@/lib/finance/calculs/bfr";
import type { BfrCalcResult } from "@/lib/finance/calculs/bfr";
import {
  calcImmosBilan,
  calcApportsCumulatifs,
  calcEmpruntsPassif,
  calcProvisionsCumul,
  calcCapitauxPropres,
  calcTresorerieBilan,
  calcFluxNonPLCumul,
} from "@/lib/finance/calculs/bilan";
import type { ImmoBilanResult } from "@/lib/finance/calculs/bilan";
import type { YearAcc } from "@/lib/finance/utils";

// ── Interface BilanContext ────────────────────────────────────────────────────

/**
 * Résultat de `buildBilanContext` — source unique de vérité pour toutes
 * les données intermédiaires nécessaires au bilan et aux ratios.
 */
export interface BilanContext {
  // ── Résultats bruts des calculs spécialisés ────────────────────────────
  bfr: BfrCalcResult;
  immos: ImmoBilanResult;
  apportsCapital: YearAcc;
  apportsCC: YearAcc;
  capitalRestantDu: YearAcc;
  empruntsDebloques: YearAcc;
  remboursementsCumul: YearAcc;
  provisionsCumul: YearAcc;
  capitalSocial: YearAcc;
  /** Valeur nette des actifs antérieurs au prévisionnel cédés pendant la projection. */
  capitauxOuverture: YearAcc;
  comptesCoursants: YearAcc;
  reportANouveau: YearAcc;
  /** Entreprise à l'IR : prélèvements cumulés de l'exploitant (inclus dans le report à nouveau). */
  prelevementsCumul: YearAcc;
  /** Subventions d'investissement nettes des quotes-parts virées au résultat. */
  subventionsInvest: YearAcc;
  capitauxPropres: YearAcc;
  disponibilites: YearAcc;
  decouvert: YearAcc;

  // ── Dérivés pré-calculés (évitent la répétition dans build-rows.ts / ratios/build-rows.ts) ─
  /** Stocks de matières (= bfr.stocksMatieres). */
  stocks: YearAcc;
  /** Crédit de TVA (= bfr.creditTVA). */
  creditTVA: YearAcc;
  /** Créances clients (= bfr.creancesClients). */
  creancesClients: YearAcc;
  /** Stocks + crédit TVA + créances clients. */
  stocksCumul: YearAcc;
  /** Total dettes d'exploitation (= bfr.totalRessources). */
  totalDettesExploitation: YearAcc;
  /** Actif circulant = stocksCumul + disponibilites. */
  actifCirculant: YearAcc;
  /** Total actif = immos.immoNette + actifCirculant. */
  totalActif: YearAcc;
  /** Total dettes = capitalRestantDu + totalDettesExploitation + decouvert. */
  totalDettes: YearAcc;
}

// ── Builder ───────────────────────────────────────────────────────────────────

/**
 * Calcule le BilanContext une seule fois pour un dossier donné.
 *
 * Cette fonction centralise tous les appels lourds nécessaires au bilan et
 * aux ratios, évitant le double calcul précédemment présent dans chaque module.
 */
export function buildBilanContext(
  data: ScenarioFinData,
  fc: FinCalcResult,
): BilanContext {
  const { anneeDebut, moisDebut, exBorne1, exBorne2, exBorne3 } = fc;

  const bfr = calcBfr(data, fc);
  const cessions = resoudreCessions(data, fc.calendar.dateDebut, fc.calendar.dureesMois);
  const immos = calcImmosBilan(
    data,
    anneeDebut,
    moisDebut,
    exBorne1,
    exBorne2,
    exBorne3,
    fc.dotationsParImmoAcc,
    cessions,
    encoursPrets(data.prets ?? [], { y1: exBorne1, y2: exBorne2, y3: exBorne3 }),
  );
  const { apportsCapital: apportsCapitalBruts, apportsCC } = calcApportsCumulatifs(
    data,
    exBorne1,
    exBorne2,
    exBorne3,
  );
  // Réductions de capital remboursées aux associés (cumul) : capital et trésorerie ↓
  const reductions = seriesReductionsCapital(
    data.operationsCapital ?? [], fc.calendar.dureesMois, (d) => fc.calendar.dateToSlot(d),
  ).parExercice;
  const apportsCapital: YearAcc = {
    y1: apportsCapitalBruts.y1 - reductions.y1,
    y2: apportsCapitalBruts.y2 - reductions.y1 - reductions.y2,
    y3: apportsCapitalBruts.y3 - reductions.y1 - reductions.y2 - reductions.y3,
  };
  const incorporations = incorporationsCumulees(data.operationsCapital ?? []);
  const { capitalRestantDu, empruntsDebloques, remboursementsCumul } =
    calcEmpruntsPassif(data, exBorne1, exBorne2, exBorne3);
  const provisionsCumul = calcProvisionsCumul(fc);
  // Actifs antérieurs au prévisionnel cédés : capitaux d'ouverture = leur VNC
  const vncAnterieurs = cessions.filter((c) => !c.immoId).reduce((a, c) => a + c.vnc, 0);
  const capitauxOuverture: YearAcc = { y1: vncAnterieurs, y2: vncAnterieurs, y3: vncAnterieurs };
  const subventions = subventionsAuBilan(
    data.subventions ?? [], fc.quotePartSubventions, { y1: exBorne1, y2: exBorne2, y3: exBorne3 },
  );
  const cp = calcCapitauxPropres(
    apportsCapital, apportsCC, fc.resNet, capitauxOuverture, incorporations, subventions.subventionsInvest,
  );
  const { capitalSocial, comptesCoursants, subventionsInvest } = cp;
  // Dividendes versés (cumul) : prélevés sur les réserves et le report à nouveau
  // et prélèvements de l'exploitant (entreprise à l'IR), imputés sur son compte
  const prelevementsCumul: YearAcc = {
    y1: fc.prelevementsExploitant.y1,
    y2: fc.prelevementsExploitant.y1 + fc.prelevementsExploitant.y2,
    y3: fc.prelevementsExploitant.y1 + fc.prelevementsExploitant.y2 + fc.prelevementsExploitant.y3,
  };
  const dividendesCumul: YearAcc = {
    y1: fc.dividendes.y1 + prelevementsCumul.y1,
    y2: fc.dividendes.y1 + fc.dividendes.y2 + prelevementsCumul.y2,
    y3: fc.dividendes.y1 + fc.dividendes.y2 + fc.dividendes.y3 + prelevementsCumul.y3,
  };
  const reportANouveau: YearAcc = {
    y1: cp.reportANouveau.y1 - dividendesCumul.y1,
    y2: cp.reportANouveau.y2 - dividendesCumul.y2,
    y3: cp.reportANouveau.y3 - dividendesCumul.y3,
  };
  const capitauxPropres: YearAcc = {
    y1: cp.capitauxPropres.y1 - dividendesCumul.y1,
    y2: cp.capitauxPropres.y2 - dividendesCumul.y2,
    y3: cp.capitauxPropres.y3 - dividendesCumul.y3,
  };
  const { encFluxNonPLCumul: encFluxHorsCessions, decFluxNonPLCumul: decFluxHorsDividendes } = calcFluxNonPLCumul(
    data,
    exBorne1,
    exBorne2,
    exBorne3,
  );
  const decFluxNonPLCumul: YearAcc = {
    y1: decFluxHorsDividendes.y1 + dividendesCumul.y1,
    y2: decFluxHorsDividendes.y2 + dividendesCumul.y2,
    y3: decFluxHorsDividendes.y3 + dividendesCumul.y3,
  };

  // Prix de cession HT : ressource hors CAF (la TVA collectée transite par le BFR)
  const encFluxNonPLCumul: YearAcc = { ...encFluxHorsCessions };
  for (const c of cessions) {
    if (c.date < exBorne1) encFluxNonPLCumul.y1 += c.prixVenteHT;
    if (c.date < exBorne2) encFluxNonPLCumul.y2 += c.prixVenteHT;
    if (c.date < exBorne3) encFluxNonPLCumul.y3 += c.prixVenteHT;
  }

  const stocks: YearAcc = bfr.stocksMatieres;
  const creditTVA: YearAcc = bfr.creditTVA;
  const creancesClients: YearAcc = bfr.creancesClients;
  const totalDettesExploitation: YearAcc = bfr.totalRessources;
  const chargesConstateesAvance: YearAcc = bfr.chargesConstateesAvance;
  const stocksCumul: YearAcc = {
    y1: stocks.y1 + creditTVA.y1 + creancesClients.y1 + chargesConstateesAvance.y1 + bfr.subventionsARecevoir.y1
      + bfr.creanceCarryBack.y1,
    y2: stocks.y2 + creditTVA.y2 + creancesClients.y2 + chargesConstateesAvance.y2 + bfr.subventionsARecevoir.y2
      + bfr.creanceCarryBack.y2,
    y3: stocks.y3 + creditTVA.y3 + creancesClients.y3 + chargesConstateesAvance.y3 + bfr.subventionsARecevoir.y3
      + bfr.creanceCarryBack.y3,
  };

  const { disponibilites, decouvert } = calcTresorerieBilan({
    caf: fc.caf,
    apportsCapital,
    apportsCC,
    empruntsDebloques,
    immoAcquises: immos.immoAcquises,
    stocksCumul,
    totalDettesExploitation,
    remboursementsCumul,
    encFluxNonPLCumul,
    decFluxNonPLCumul,
  });

  const actifCirculant: YearAcc = {
    y1: stocksCumul.y1 + disponibilites.y1,
    y2: stocksCumul.y2 + disponibilites.y2,
    y3: stocksCumul.y3 + disponibilites.y3,
  };
  const totalActif: YearAcc = {
    y1: immos.immoNette.y1 + actifCirculant.y1,
    y2: immos.immoNette.y2 + actifCirculant.y2,
    y3: immos.immoNette.y3 + actifCirculant.y3,
  };
  const totalDettes: YearAcc = {
    y1: capitalRestantDu.y1 + totalDettesExploitation.y1 + decouvert.y1,
    y2: capitalRestantDu.y2 + totalDettesExploitation.y2 + decouvert.y2,
    y3: capitalRestantDu.y3 + totalDettesExploitation.y3 + decouvert.y3,
  };

  return {
    bfr,
    immos,
    apportsCapital,
    apportsCC,
    capitalRestantDu,
    empruntsDebloques,
    remboursementsCumul,
    provisionsCumul,
    capitalSocial,
    capitauxOuverture,
    comptesCoursants,
    reportANouveau,
    subventionsInvest,
    prelevementsCumul,
    capitauxPropres,
    disponibilites,
    decouvert,
    stocks,
    creditTVA,
    creancesClients,
    stocksCumul,
    totalDettesExploitation,
    actifCirculant,
    totalActif,
    totalDettes,
  };
}
