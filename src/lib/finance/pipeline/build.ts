/**
 * Point d'entrée unique du moteur de calcul financier prévisionnel.
 *
 * `buildFinCalc(data, dateDemarrage)` orchestre les 10 étapes du pipeline
 * et produit `FinCalcResult` (agrégats annuels + helpers de calendrier).
 *
 * R1 — Seul orchestrateur autorisé : les actions `controle/` délèguent ICI.
 * R2 — Ne jamais appeler depuis un composant React (Server Action uniquement).
 */

import { n } from "@/lib/finance/utils";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import type { FinCalcResult } from "@/lib/finance/types/results";
import type { YearAcc } from "@/lib/finance/types/series";
import type { HypotheseType } from "@/lib/schemas/hypothese";
import { HYPOTHESE_ACTIVE_DEFAULT } from "@/lib/schemas/hypothese";
import { buildScenarioCalendar } from "./calendar";

import { calcCapitalRembourse, fluxLigneEcheancier } from "@/lib/finance/calculs/emprunts";
import { immosLeveesOption } from "@/lib/finance/calculs/credit-bail";
import { calcAjustementNet, calcISDetail } from "@/lib/finance/calculs/is";
import {
  appliquerMontantsAutoTNS,
  detecterACRE,
  lignesAutoTNSDepuisBruts,
  montantsAutoTNS,
} from "@/lib/calcul/taux-tns";
import { dividendesSoumisCotisationsTNS } from "@/lib/finance/calculs/tns-dividendes";
import type { RegimeSocial } from "@/lib/schemas/personnel";
import { seriesDividendes } from "@/lib/finance/calculs/divers-bilan";
import {
  deductionFiscaleParticipation,
  detteParticipation,
  participationParExercice,
  seriesVersementsParticipation,
} from "@/lib/finance/calculs/charges-personnel";
import { calcTVA } from "@/lib/finance/calculs/calc-tva";
import { calcBfr } from "@/lib/finance/calculs/bfr";
import {
  buildMonthlyCalc,
  monthlyToYearAcc,
  firstMonthToYearAcc,
  lastMonthToYearAcc,
  type MonthlyCalcResult,
} from "@/lib/finance/calculs/monthly";

/**
 * Filtre un tableau d'entités par hypothèse active.
 * Conserve les lignes dont `hypothese` vaut `COMMUNE` ou correspond à l'hypothèse active.
 * Si le champ `hypothese` est absent (données legacy / fixtures de test), la ligne est considérée comme `COMMUNE`.
 */
function filterByHypothese<T extends { hypothese?: string }>(
  items: T[],
  hypotheseActive: HypotheseType,
): T[] {
  return items.filter(
    (item) => {
      const h = item.hypothese ?? "COMMUNE";
      return h === "COMMUNE" || h === hypotheseActive;
    },
  );
}

/**
 * Calcule l'intégralité des agrégats financiers prévisionnels.
 * Délègue tous les calculs à buildMonthlyCalc, puis somme les séries mensuelles.
 * Appeler cette fonction en tête de chaque action de contrôle.
 */
export function buildFinCalc(
  data: ScenarioFinData,
  dateDemarrage: Date,
  hypotheseActive: HypotheseType = HYPOTHESE_ACTIVE_DEFAULT,
): FinCalcResult {
  // ── Filtrage des données par hypothèse ──────────────────────────────────
  const d: ScenarioFinData = {
    ...data,
    activites: filterByHypothese(data.activites, hypotheseActive),
    activiteCommissions: filterByHypothese(data.activiteCommissions, hypotheseActive),
    subventionsExploitation: filterByHypothese(data.subventionsExploitation, hypotheseActive),
    productionsImmobilisees: filterByHypothese(data.productionsImmobilisees, hypotheseActive),
    fournitures: filterByHypothese(data.fournitures, hypotheseActive),
    services: filterByHypothese(data.services, hypotheseActive),
    impotsTaxes: filterByHypothese(data.impotsTaxes, hypotheseActive),
    salaries: filterByHypothese(data.salaries, hypotheseActive),
    dirigeants: filterByHypothese(data.dirigeants, hypotheseActive),
    cotisationsTNS: filterByHypothese(data.cotisationsTNS, hypotheseActive),
    taxesSalaires: filterByHypothese(data.taxesSalaires, hypotheseActive),
    immobilisations: filterByHypothese(data.immobilisations, hypotheseActive),
    provisions: filterByHypothese(data.provisions, hypotheseActive),
    chargesFinancieres: filterByHypothese(data.chargesFinancieres, hypotheseActive),
    chargesExceptionnelles: filterByHypothese(data.chargesExceptionnelles, hypotheseActive),
    chargesGestionCourante: filterByHypothese(data.chargesGestionCourante, hypotheseActive),
    reprisesProduits: filterByHypothese(data.reprisesProduits, hypotheseActive),
    financiersProduits: filterByHypothese(data.financiersProduits, hypotheseActive),
    exceptionnelsProduits: filterByHypothese(data.exceptionnelsProduits, hypotheseActive),
    transfertsProduits: filterByHypothese(data.transfertsProduits, hypotheseActive),
    gestionCouranteProduits: filterByHypothese(data.gestionCouranteProduits, hypotheseActive),
    emprunts: filterByHypothese(data.emprunts, hypotheseActive),
    apports: filterByHypothese(data.apports, hypotheseActive),
    subventions: filterByHypothese(data.subventions, hypotheseActive),
    diversEncaissements: filterByHypothese(data.diversEncaissements, hypotheseActive),
    diversDecaissements: filterByHypothese(data.diversDecaissements, hypotheseActive),
    diversRemboursementsCC: filterByHypothese(data.diversRemboursementsCC, hypotheseActive),
    ajustementsFiscaux: filterByHypothese(data.ajustementsFiscaux, hypotheseActive),
    cessionsImmobilisations: filterByHypothese(data.cessionsImmobilisations ?? [], hypotheseActive),
    creditsBaux: filterByHypothese(data.creditsBaux ?? [], hypotheseActive),
    operationsCapital: filterByHypothese(data.operationsCapital ?? [], hypotheseActive),
    prets: filterByHypothese(data.prets ?? [], hypotheseActive),
    chargesBilan: filterByHypothese(data.chargesBilan ?? [], hypotheseActive),
    produitsConstatesAvance: filterByHypothese(data.produitsConstatesAvance ?? [], hypotheseActive),
    dividendes: filterByHypothese(data.dividendes ?? [], hypotheseActive),
    lignesChargesPersonnel: filterByHypothese(data.lignesChargesPersonnel ?? [], hypotheseActive),
    deblocagesParticipation: filterByHypothese(data.deblocagesParticipation ?? [], hypotheseActive),
  };
  // Levées d'option de crédit-bail : immobilisations acquises en fin de contrat
  d.immobilisations = [...d.immobilisations, ...immosLeveesOption(d.creditsBaux)];
  // Franchise en base de TVA : la TVA payée sur les immobilisations n'est pas
  // récupérable ; elle fait partie du coût (PCG art. 213-8), amorti et décaissé TTC.
  if (d.scenario?.parametres?.regimeTVA === "FRANCHISE") {
    d.immobilisations = d.immobilisations.map((i) =>
      i.typeTva === "EXONEREE" ? i : { ...i, typeTva: "NON_RECUPERABLE" },
    );
  }

  const existingCalendar =
    typeof d.calendar?.dateToSlot === "function" ? d.calendar : null;
  const calendar = existingCalendar ?? buildScenarioCalendar({
    dossierDateDemarrage: dateDemarrage,
    dossierDureeProjection: d.dureeProjection,
    parametres: d.scenario.parametres,
  });
  d.dateDemarrage = calendar.dateDebut;
  d.dureeProjection = calendar.dureeProjection;
  d.calendar = calendar;
  // Cotisations TNS en calcul automatique : recalculées par le moteur (les montants
  // enregistrés peuvent dater d'une règle ou d'une saisie antérieure).
  // Revenu brut (avant abattement de 26 %, CSS art. L. 131-6 et L. 136-3) :
  // - société à l'IS : rémunération nette du gérant + cotisations (net → brut)
  //   + dividendes soumis (gérant majoritaire, au-delà de 10 %) ;
  // - entreprise à l'IR : bénéfice avant cotisations sociales de l'exploitant.
  if (d.dirigeants.some((x) => x.actif !== false)) {
    const regime = (d.scenario?.parametres?.tnsRegimeSocial ?? "commerce") as RegimeSocial;
    const dirigeants = d.dirigeants.map((x) => ({
      actif: x.actif,
      montantN: n(x.montantN),
      montantN1: n(x.montantN1),
      montantN2: n(x.montantN2),
      tauxFixe: n(x.tauxFixe),
      exonerationTNS: x.exonerationTNS ?? undefined,
    }));
    let lignes;
    if (d.isIS) {
      const r = montantsAutoTNS(dirigeants, regime, dividendesSoumisCotisationsTNS(d, calendar));
      lignes = r.lignes;
      d.tnsRevenuBrut = { N: r.bruts.brutN, N1: r.bruts.brutN1, N2: r.bruts.brutN2 };
    } else {
      // Bénéfice avant cotisations : résultat (charges admises fiscalement) + cotisations TNS
      const pre = buildMonthlyCalc(d, calendar.dateDebut, { y1: 0, y2: 0, y3: 0 });
      const ajust = calcAjustementNet(d);
      const tot = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
      const brut = (yk: "y1" | "y2" | "y3") =>
        Math.max(0, tot(pre.resCourant[yk]) + tot(pre.resExcep[yk]) + tot(pre.cotisationsTNS[yk]) + ajust[yk]);
      const bruts = { brutN: brut("y1"), brutN1: brut("y2"), brutN2: brut("y3") };
      lignes = lignesAutoTNSDepuisBruts(bruts, regime, detecterACRE(dirigeants));
      d.tnsRevenuBrut = { N: bruts.brutN, N1: bruts.brutN1, N2: bruts.brutN2 };
    }
    d.cotisationsTNS = appliquerMontantsAutoTNS(d.cotisationsTNS, lignes);
  }
  const anneeDebut = calendar.dateDebut.getFullYear();
  const moisDebut = calendar.dateDebut.getMonth();
  const { toExerciceKey, exBorne1, exBorne2, exBorne3, pFin, pDeb } = calendar;

  // Calcul TVA — source unique de vérité pour tout le pipeline
  const tva = calcTVA(d, {
    toExerciceKey,
    exBorne1,
    exBorne2,
    exBorne3,
    dureesMois: calendar.dureesMois,
    dateToSlot: calendar.dateToSlot,
  });

  const yearLabels = calendar.yearLabels;

  const dureeProjection = calendar.dureeProjection;

  // ── IS : nécessite resCourant et resExcep calculés d'abord ────────────────
  const _capital = calcCapitalRembourse(d, toExerciceKey);
  // Participation des salariés : déductible l'exercice suivant sa constatation
  const participation = participationParExercice(d.lignesChargesPersonnel);
  const _deductionParticipation = deductionFiscaleParticipation(participation);
  const _ajustementsSaisis = calcAjustementNet(d);
  const _ajustementNet = {
    y1: _ajustementsSaisis.y1 + _deductionParticipation.y1,
    y2: _ajustementsSaisis.y2 + _deductionParticipation.y2,
    y3: _ajustementsSaisis.y3 + _deductionParticipation.y3,
  };

  // Passe 1 : IS = 0 pour obtenir resCourant (IS dépend de RCAI → calcul après)
  const mc0: MonthlyCalcResult = buildMonthlyCalc(d, calendar.dateDebut, { y1: 0, y2: 0, y3: 0 });
  const _resCourant = monthlyToYearAcc(mc0.resCourant);
  // Résultat exceptionnel du moteur mensuel (inclut les plus ou moins-values de cession)
  const _resExcep = monthlyToYearAcc(mc0.resExcep);

  // Dividendes versés pendant l'exercice k : prélevés sur le bénéfice de k − 1
  const dividendesSeries = seriesDividendes(d.dividendes, calendar.dureesMois, (x) => calendar.dateToSlot(x));
  const dividendes = dividendesSeries.parExercice;
  const isDetail = calcISDetail(
    _resCourant,
    _resExcep,
    _ajustementNet,
    d.parametresIS,
    d.isIS,
    calendar.dureesMois,
    { y1: dividendes.y2, y2: dividendes.y3, y3: 0 },
  );
  const isParAnnee = isDetail.is;
  const { carryBack, imputationCarryBack, isAPayer, creanceCarryBack } = isDetail;

  // Passe 2 : re-calcul avec IS réel — séries mensuelles (resNet, caf, isSeries) correctes
  const mc: MonthlyCalcResult = buildMonthlyCalc(d, calendar.dateDebut, isParAnnee, carryBack);

  // ── Calcul des agrégats annuels (somme des séries mensuelles) ─────────────
  const sum = monthlyToYearAcc;

  const ca = sum(mc.ca);
  const achatsEffectues = sum(mc.achatsEffectues);
  // Stocks : niveaux de fin d'exercice → dernier mois (index 11), pas la somme
  const stockInitial = firstMonthToYearAcc(mc.stockInitial);
  const stockFinal = lastMonthToYearAcc(mc.stockFinal);
  const stockFinalSeries = mc.stockFinal;
  const stockInitialSeries = mc.stockInitial;
  const achatsConsommes = sum(mc.achatsConsommes);
  // Variation de stocks annuelle (pour CR/SIG) = achatsEffectués − achatsConsommés
  // ≠ lastMonthToYearAcc(mc.varStock) qui ne donne que le delta du dernier mois (≈ 0 en régime permanent)
  const varStock: YearAcc = {
    y1: achatsEffectues.y1 - achatsConsommes.y1,
    y2: achatsEffectues.y2 - achatsConsommes.y2,
    y3: achatsEffectues.y3 - achatsConsommes.y3,
  };
  const fournitures = sum(mc.fournitures);
  const creditBail = sum(mc.creditBail);
  const remboursementsFrais = sum(mc.remboursementsFrais);
  // À l'IR : rémunération de l'exploitant = prélèvements sur le bénéfice (hors charges)
  const prelevementsExploitant = { y1: 0, y2: 0, y3: 0 };
  if (!d.isIS) {
    for (const x of d.dirigeants.filter((x) => x.actif !== false)) {
      prelevementsExploitant.y1 += n(x.montantN);
      prelevementsExploitant.y2 += n(x.montantN1);
      prelevementsExploitant.y3 += n(x.montantN2);
    }
  }
  const autresChargesPersonnel = sum(mc.autresChargesPersonnel);
  const versementsParticipation = seriesVersementsParticipation(
    d.deblocagesParticipation, calendar.dureesMois, (x) => calendar.dateToSlot(x),
  ).parExercice;
  const detteParticipationSalaries = detteParticipation(participation, versementsParticipation);
  const assuranceEmprunts = sum(mc.assuranceEmprunts);
  const regulCA = sum(mc.regulCA);
  const regulChargesExt = sum(mc.regulChargesExt);
  const regulPersonnel = sum(mc.regulPersonnel);
  const regulImpots = sum(mc.regulImpots);
  const interetsPrets = sum(mc.interetsPrets);
  const produitsCession = sum(mc.produitsCession);
  const vncCession = sum(mc.vncCession);
  const services = sum(mc.services);
  const chargesExternes = sum(mc.chargesExternes);
  const subventions = sum(mc.subventions);
  const aidesSubventions = sum(mc.aidesSubventions);
  const impotsTaxes = sum(mc.impotsTaxes);
  const salairesBruts = sum(mc.salairesBruts);
  const chargesPatronales = sum(mc.chargesPatronales);
  const remuDirigeant = sum(mc.remuDirigeant);
  const cotisationsTNSTotal = sum(mc.cotisationsTNS);
  const taxesSalairesTotal = sum(mc.taxesSalaires);
  const chargesPersonnelTotal = sum(mc.chargesPersonnel);
  const chargesPersonnel = {
    salairesBruts,
    chargesPatronales,
    remuDirigeant,
    cotisationsTNSTotal,
    taxesSalairesTotal,
    total: chargesPersonnelTotal,
  };
  const valeurAjoutee = sum(mc.valeurAjoutee);
  const ebe = sum(mc.ebe);
  const dotationsAmort = sum(mc.dotationsAmort);
  const dotationsProvisions = sum(mc.dotationsProvisions);
  const reprises = sum(mc.reprises);
  // Commissions HT : incluses dans `ca` (affichées en détail du CA)
  const commissionsTotal = sum(mc.commissionsTotal);
  const prodImmo = sum(mc.prodImmo);
  const transferts = sum(mc.transferts);
  const autresProdGestion = sum(mc.autresProdGestion);
  const autresChargesGestion = sum(mc.autresChargesGestion);
  const totalProduitsExpl: YearAcc = {
    y1: ca.y1 + prodImmo.y1 + subventions.y1 + reprises.y1 + transferts.y1 + autresProdGestion.y1,
    y2: ca.y2 + prodImmo.y2 + subventions.y2 + reprises.y2 + transferts.y2 + autresProdGestion.y2,
    y3: ca.y3 + prodImmo.y3 + subventions.y3 + reprises.y3 + transferts.y3 + autresProdGestion.y3,
  };
  const resExpl = sum(mc.resExpl);
  const produitsFinanciers = sum(mc.produitsFinanciers);
  const interetsEmprunts = sum(mc.interetsEmprunts);
  const fraisDossierEmprunts = sum(mc.fraisDossierEmprunts);
  const autresChargesFinancieres = sum(mc.autresChargesFinancieres);
  const chargesFinTotal: YearAcc = {
    y1: interetsEmprunts.y1 + fraisDossierEmprunts.y1 + autresChargesFinancieres.y1,
    y2: interetsEmprunts.y2 + fraisDossierEmprunts.y2 + autresChargesFinancieres.y2,
    y3: interetsEmprunts.y3 + fraisDossierEmprunts.y3 + autresChargesFinancieres.y3,
  };
  const resFin = sum(mc.resFin);
  const resCourant = sum(mc.resCourant);
  const resExcep = sum(mc.resExcep);
  const quotePartSubventions = sum(mc.quotePartSubventions);
  const ajustementNet = _ajustementNet;
  // Passe 2 : resNet et caf incluent déjà l'IS réel (plus de correction post-hoc)
  const resNet = sum(mc.resNet);
  const caf = sum(mc.caf);
  const capitalRembourse = _capital;

  const autofinancement: YearAcc = {
    y1: caf.y1 - capitalRembourse.y1,
    y2: caf.y2 - capitalRembourse.y2,
    y3: caf.y3 - capitalRembourse.y3,
  };

  // ── Agrégats dérivés ────────────────────────────────────────────────────────
  const margeProd: YearAcc = {
    y1: ca.y1 - achatsConsommes.y1,
    y2: ca.y2 - achatsConsommes.y2,
    y3: ca.y3 - achatsConsommes.y3,
  };
  const totalChargesExpl: YearAcc = {
    y1: totalProduitsExpl.y1 - resExpl.y1,
    y2: totalProduitsExpl.y2 - resExpl.y2,
    y3: totalProduitsExpl.y3 - resExpl.y3,
  };

  // ── BFR — variation annuelle exposée dans FinCalcResult ──────────────────
  // Appel minimal : seuls stockFinal, tva, moisDebut, isParAnnee sont requis.
  const { variationBFR } = calcBfr(d, {
    stockFinal, tva, moisDebut, isParAnnee, isAPayer, creanceCarryBack, detteParticipationSalaries,
    exBorne1, exBorne2, exBorne3,
  });

  // ── Drill-down CAF ────────────────────────────────────────────────────────
  const dotationsParImmoAcc = mc.dotationsParImmo.map((d) => ({
    immo: d.immo,
    values: sum(d.series),
  }));

  const capitalRembourseParEmprunt = d.emprunts.map((emprunt) => {
    const values: YearAcc = { y1: 0, y2: 0, y3: 0 };
    for (const ligne of emprunt.lignesEcheancier) {
      const dateStr =
        ligne.dateEcheance instanceof Date
          ? ligne.dateEcheance.toISOString()
          : String(ligne.dateEcheance);
      const yk = toExerciceKey(dateStr);
      if (yk) values[yk] += fluxLigneEcheancier(ligne).capital;
    }
    return { emprunt: { id: emprunt.id, libelle: emprunt.libelle }, values };
  });

  return {
    anneeDebut,
    moisDebut,
    dureeProjection,
    calendar,
    yearLabels,
    toExerciceKey,
    exBorne1,
    exBorne2,
    exBorne3,
    pFin,
    pDeb,
    ca,
    caSeries: mc.ca,
    achatsEffectues,
    stockInitial,
    stockFinal,
    varStock,
    stockFinalSeries,
    stockInitialSeries,
    achatsConsommes,
    chargesExternes,
    fournitures,
    services,
    creditBail,
    remboursementsFrais,
    prelevementsExploitant,
    autresChargesPersonnel,
    participation,
    versementsParticipation,
    detteParticipationSalaries,
    assuranceEmprunts,
    regulCA,
    regulChargesExt,
    regulPersonnel,
    regulImpots,
    interetsPrets,
    produitsCession,
    vncCession,
    subventions,
    aidesSubventions,
    impotsTaxes,
    chargesPersonnel,
    valeurAjoutee,
    ebe,
    ebeSeries: mc.ebe,
    dotationsAmort,
    dotationsProvisions,
    reprises,
    commissionsTotal,
    prodImmo,
    transferts,
    autresProdGestion,
    autresChargesGestion,
    totalProduitsExpl,
    margeProd,
    totalChargesExpl,
    chargesFinTotal,
    resExpl,
    interetsEmprunts,
    fraisDossierEmprunts,
    capitalRembourse,
    produitsFinanciers,
    autresChargesFinancieres,
    resFin,
    resCourant,
    resExcep,
    quotePartSubventions,
    ajustementNet,
    isParAnnee,
    carryBack,
    imputationCarryBack,
    isAPayer,
    creanceCarryBack,
    dividendes,
    resNet,
    resNetSeries: mc.resNet,
    caf,
    capitalRembourseForCAF: capitalRembourse,
    autofinancement,
    variationBFR,
    dotationsParImmoAcc,
    capitalRembourseParEmprunt,
    tva,
    monthlyCalc: mc,
    filteredData: d,
  };
}
