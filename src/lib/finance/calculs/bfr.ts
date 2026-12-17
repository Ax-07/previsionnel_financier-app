import { dividendesSoumisCotisationsTNS } from "@/lib/finance/calculs/tns-dividendes";
import { subventionsAuBilan } from "@/lib/finance/calculs/subventions";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { calcCommissionFlux } from "@/lib/finance/calculs/ca";
import { n } from "@/lib/finance/utils";
import type { YearKey4 } from "@/lib/finance/utils";
import type { FinCalcResult } from "./index";
import {
  seasonalMonthly,
  ponctuelMonthly,
  uniformMonthly,
  computeStocksAchatsSeries,
  type MonthlySeries,
} from "@/lib/finance/calculs/monthly";
import { encoursFinExercice, planPaiementIS, salarieMonthlyBrut } from "@/lib/finance/tresorerie-engine";
import { chargeExtTTCSeries } from "@/lib/finance/calculs/decaissements";
import { regularisations } from "@/lib/finance/calculs/divers-bilan";
import {
  simulerTresorerieUrssafSur3Ans,
  trouverBrutPourNet,
  detecterACRE,
  remuTNSBase,
} from "@/lib/calcul/taux-tns";
import type { RegimeSocial } from "@/lib/schemas/personnel";
import { buildScenarioCalendar, type ScenarioCalendar } from "@/lib/finance/pipeline/calendar";

type YearAcc4 = Record<YearKey4, number>;

/** Données d'une ligne achats matières, exposées pour le drill-down. */
export interface BfrAchatRow {
  libelle: string;
  /** Coefficient d'achat pré-calculé : Math.max(0, 1 − tauxMarge / 100) */
  coef: number;
  tvaAchats: number;
  joursStock: number;
  joursFournisseur: number;
  montantN: number;
  montantN1: number;
  montantN2: number;
  /** Stock initial ponctuel (somme des achats ponctuels N de l'activité) */
  stockPonctuelY0: number;
  /** Somme des achats ponctuels HT de l'exercice N (= y1) */
  ponctuelSommeY1: number;
  /** Somme des achats ponctuels HT de l'exercice N1 (= y2) */
  ponctuelSommeY2: number;
  /** Somme des achats ponctuels HT de l'exercice N2 (= y3) */
  ponctuelSommeY3: number;
  /**
   * Stock en fin d'exercice = dernier mois saisonnalisé × joursStock/30
   * Conforme §12.2 : encours au dernier mois réel, jamais montant_annuel × jours/360
   */
  m11StockY1: number;
  m11StockY2: number;
  m11StockY3: number;
  /**
   * Dette fournisseur en fin d'exercice = dernier mois saisonnalisé × joursFournisseur/30
   * Conforme §12.3 : cohérent avec le total dettes fournisseurs du moteur
   */
  m11FournY1: number;
  m11FournY2: number;
  m11FournY3: number;
}

/** Données d'une ligne charge externe, exposées pour le drill-down. */
export interface BfrChargeExtRow {
  libelle: string;
  montantN: number;
  montantN1: number;
  montantN2: number;
  delaiReglement: number;
  tauxTVA: number;
  /**
   * Dette charge externe en fin d'exercice = dernier mois série réelle × délai/30
   * Conforme §12.2 : cohérent avec le total dettesChargesExternes du moteur
   */
  m11ChargeY1: number;
  m11ChargeY2: number;
  m11ChargeY3: number;
}

export interface BfrCalcResult {
  // ── Besoins ──────────────────────────────────────────────────────────────
  stocksMatieres: YearAcc4;
  creditTVA: YearAcc4;
  /** Charges constatées d'avance (actif). */
  chargesConstateesAvance: YearAcc4;
  /** Charges à payer (passif). */
  chargesAPayer: YearAcc4;
  /** Produits constatés d'avance (passif). */
  produitsConstatesAvance: YearAcc4;
  creancesClients: YearAcc4;
  totalBesoins: YearAcc4;
  // ── Ressources ───────────────────────────────────────────────────────────
  dettesFournisseurs: YearAcc4;
  dettesChargesExternes: YearAcc4;
  /** Participation des salariés restant à verser (passif). */
  detteParticipation: YearAcc4;
  /** Créance de report en arrière des déficits restant à imputer (actif). */
  creanceCarryBack: YearAcc4;
  /** Subventions et aides obtenues non encore encaissées (actif). */
  subventionsARecevoir: YearAcc4;
  dettesImpots: YearAcc4;
  dettesPersonnel: YearAcc4;
  tvaAPayer: YearAcc4;
  dettesIS: YearAcc4;
  totalRessources: YearAcc4;
  // ── BFR ──────────────────────────────────────────────────────────────────
  bfr: YearAcc4;
  variationBFR: YearAcc4;
  // ── Détail drill-down ────────────────────────────────────────────────────
  achatsRows: BfrAchatRow[];
  chargesExtRows: BfrChargeExtRow[];
}

// ── Helper privé ───────────────────────────────────────────────────────────────────────────────

/**
 * Calcule les dettes de personnel, dirigeants et TNS en fin d'exercice (clôture).
 *
 * Extrait de `calcBfr()` pour améliorer la lisibilité et la testabilité.
 * Conforme §12.2 : encours calculé via séries mensuelles réelles, jamais forfait annuel ÷ 12.
 *
 * @param data      Données brutes du scénario
 * @param moisDebut Mois de début de l'exercice (FinCalcResult.moisDebut)
 * @returns         Dettes personnel en fin d'exercice par exercice {y1, y2, y3}
 */
function calcDettesPersonnelTNS(
  data: ScenarioFinData,
  moisDebut: number,
): { y1: number; y2: number; y3: number } {
  const _exercices = data.scenario.parametres?.exercices ?? [];
  const nMoisCtx = data.calendar?.dureesMois ?? {
    y1: _exercices[0]?.duree ?? 12,
    y2: _exercices[1]?.duree ?? 12,
    y3: _exercices[2]?.duree ?? 12,
  };
  const delaiPaie = Math.max(0, n(data.scenario.parametres?.moisPaiementSalaires ?? 1));

  /** Somme des derniers `delay` mois d'une série mensuelle (encours fin d'exercice). */
  function sumLastMonths(series: MonthlySeries, delay: number, nMois: number): number {
    if (delay <= 0) return 0;
    let acc = 0;
    for (let i = Math.max(0, nMois - delay); i < nMois; i++) acc += series[i] ?? 0;
    return acc;
  }

  let lastPersonnelY1 = 0, lastPersonnelY2 = 0, lastPersonnelY3 = 0;

  for (const sal of (data.salaries ?? []).filter((s) => s.actif !== false)) {
    const tCotPat = n(sal.tauxCotPat) / 100;
    const b1 = salarieMonthlyBrut(n(sal.montantN), sal.detailMensuelN, moisDebut, nMoisCtx.y1);
    const b2 = salarieMonthlyBrut(n(sal.montantN1), sal.detailMensuelN1, moisDebut, nMoisCtx.y2);
    const b3 = salarieMonthlyBrut(n(sal.montantN2), sal.detailMensuelN2, moisDebut, nMoisCtx.y3);
    // Coût total employeur = brut × (1 + tCotPat) — les cotisations salariales
    // sont reversées à l'organisme par l'employeur donc comptent dans la dette.
    lastPersonnelY1 += sumLastMonths(b1, delaiPaie, nMoisCtx.y1) * (1 + tCotPat);
    lastPersonnelY2 += sumLastMonths(b2, delaiPaie, nMoisCtx.y2) * (1 + tCotPat);
    lastPersonnelY3 += sumLastMonths(b3, delaiPaie, nMoisCtx.y3) * (1 + tCotPat);
  }

  // À l'IR, pas de dette : les prélèvements de l'exploitant sont faits au comptant
  for (const d of (data.isIS ? (data.dirigeants ?? []) : []).filter((d) => d.actif !== false)) {
    const b1 = salarieMonthlyBrut(n(d.montantN), d.detailMensuelN, moisDebut, nMoisCtx.y1);
    const b2 = salarieMonthlyBrut(n(d.montantN1), d.detailMensuelN1, moisDebut, nMoisCtx.y2);
    const b3 = salarieMonthlyBrut(n(d.montantN2), d.detailMensuelN2, moisDebut, nMoisCtx.y3);
    lastPersonnelY1 += sumLastMonths(b1, delaiPaie, nMoisCtx.y1);
    lastPersonnelY2 += sumLastMonths(b2, delaiPaie, nMoisCtx.y2);
    lastPersonnelY3 += sumLastMonths(b3, delaiPaie, nMoisCtx.y3);
  }

  // TNS : calcul de la dette URSSAF en fin d'exercice selon le mode de calcul.
  const tnsModeCalcul = data.scenario.parametres?.tnsModeCalcul ?? "DEFINITIF";
  const tnsActifs = (data.cotisationsTNS ?? []).filter((c) => c.actif !== false);
  const tnsDefY1 = tnsActifs.reduce((s, c) => s + n(c.montantN), 0);
  const tnsDefY2 = tnsActifs.reduce((s, c) => s + n(c.montantN1), 0);
  const tnsDefY3 = tnsActifs.reduce((s, c) => s + n(c.montantN2), 0);

  // Séparation URSSAF obligatoires (calcAuto=true) / facultatives (calcAuto=false, ex. Madelin)
  // Utilisée en mode DEBUT_ACTIVITE_FORFAIT pour éviter de gonfler la dette de régularisation URSSAF
  // avec des montants qui ne passent pas par l'URSSAF (cotisations facultatives).
  const tnsUrssafActifs = tnsActifs.filter((c) => c.calcAuto);
  const tnsFacActifs    = tnsActifs.filter((c) => !c.calcAuto);
  const tnsUrssafY1 = tnsUrssafActifs.reduce((s, c) => s + n(c.montantN), 0);
  const tnsUrssafY2 = tnsUrssafActifs.reduce((s, c) => s + n(c.montantN1), 0);
  const tnsUrssafY3 = tnsUrssafActifs.reduce((s, c) => s + n(c.montantN2), 0);
  const tnsFacY1 = tnsFacActifs.reduce((s, c) => s + n(c.montantN), 0);
  const tnsFacY2 = tnsFacActifs.reduce((s, c) => s + n(c.montantN1), 0);
  const tnsFacY3 = tnsFacActifs.reduce((s, c) => s + n(c.montantN2), 0);

  if (tnsModeCalcul === "DEBUT_ACTIVITE_FORFAIT" && (data.dirigeants ?? []).filter((d) => d.actif !== false).length > 0) {
    // En mode « Début d'activité forfait » :
    // La charge comptable (CR) = montants DEFINITIFS.
    // L'URSSAF encaisse des appels PROVISIONNELS (forfait) pendant l'exercice,
    // puis réclame la régularisation l'exercice suivant.
    // → Dette URSSAF au bilan = DEFINITIF_annuel - forfait_provisoire_payé_dans_l'année
    //   = montant de la régularisation à payer à l'URSSAF l'année suivante.
    const regime = (data.scenario.parametres?.tnsRegimeSocial ?? "commerce") as RegimeSocial;
    const tnsDir = (data.dirigeants ?? [])
      .filter((d) => d.actif !== false)
      .map((d) => ({
        actif: d.actif,
        montantN: n(d.montantN),
        montantN1: n(d.montantN1),
        montantN2: n(d.montantN2),
        tauxFixe: n(d.tauxFixe),
        exonerationTNS: d.exonerationTNS ?? undefined,
      }));
    const base = remuTNSBase(tnsDir);
    // Mêmes revenus que le compte de résultat et la trésorerie : rémunération + dividendes soumis
    const divSoumis = data.calendar
      ? dividendesSoumisCotisationsTNS(data, data.calendar)
      : { N: 0, N1: 0, N2: 0 };
    const remuN = base.remuN + divSoumis.N;
    const remuN1 = base.remuN1 + divSoumis.N1;
    const remuN2 = base.remuN2 + divSoumis.N2;
    const acreN = detecterACRE(tnsDir);
    // Revenu brut fixé par le pipeline (IS : net → brut + dividendes ; IR : bénéfice)
    const rb = data.tnsRevenuBrut;
    const brutN  = rb ? rb.N  : trouverBrutPourNet(remuN,  regime, acreN,  { mode: "DEFINITIF" }).brut;
    const brutN1 = rb ? rb.N1 : trouverBrutPourNet(remuN1, regime, false, { mode: "DEFINITIF" }).brut;
    const brutN2 = rb ? rb.N2 : trouverBrutPourNet(remuN2, regime, false, { mode: "DEFINITIF" }).brut;
    // Fix H4 : try/catch — un échec de simulerTresorerieUrssafSur3Ans ne doit
    // pas rendre l'onglet BFR entièrement inutilisable.
    let treso: ReturnType<typeof simulerTresorerieUrssafSur3Ans>;
    try {
      treso = simulerTresorerieUrssafSur3Ans({ brutN, brutN1, brutN2, regime, acreN });
    } catch (err) {
      console.error("[calculs/bfr] simulerTresorerieUrssafSur3Ans a échoué — dettes TNS ignorées", err);
      treso = [
        { totalPaye: 0, regularisation: 0 },
        { totalPaye: 0, regularisation: 0 },
        { totalPaye: 0, regularisation: 0 },
      ] as ReturnType<typeof simulerTresorerieUrssafSur3Ans>;
    }
    // Dette URSSAF = régularisation future + dernier delaiPaie mois de cash en transit.
    //
    // Formule par exercice i :
    //   dettes_i = max(0, DEFINITIF_i - PROVISIONNEL_i) + totalPaye_i / nbMoisExercice_i × delaiPaie
    //
    // • DEFINITIF_i - PROVISIONNEL_i  = régularisation due à l'URSSAF l'exercice suivant.
    //   provN = totalPaye_i - regularisation_i (= appels provisionnels seuls, sans régul précédente).
    //   Note : treso[0].regularisation = 0 (pas de régul l'année 1).
    //
    // • totalPaye_i / nbMoisExercice_i × delaiPaie = transit (cotisations des derniers mois non encore décaissées).
    //   Cohérent avec shiftYk3(uniformMonthly(totalPaye), delaiPaie) dans decaissements.ts.
    //
    // Cette formule préserve l'égalité trésorerie-bilan = solde-tableau pour les 3 exercices.
    const provN  = treso[0].totalPaye;                               // = forfN (regularisation = 0)
    const provN1 = treso[1].totalPaye - treso[1].regularisation;     // = forfN1 seul
    const provN2 = treso[2].totalPaye - treso[2].regularisation;     // = provisionnelN2

    // URSSAF obligatoires : régularisation de fin d'exercice + transit en cours de paiement
    lastPersonnelY1 += Math.max(0, tnsUrssafY1 - provN)  + treso[0].totalPaye / nMoisCtx.y1 * delaiPaie;
    lastPersonnelY2 += Math.max(0, tnsUrssafY2 - provN1) + treso[1].totalPaye / nMoisCtx.y2 * delaiPaie;
    lastPersonnelY3 += Math.max(0, tnsUrssafY3 - provN2) + treso[2].totalPaye / nMoisCtx.y3 * delaiPaie;
    // Cotisations facultatives (Madelin etc.) : traitement DEFINITIF (encours mensuel uniforme)
    lastPersonnelY1 += tnsFacY1 / nMoisCtx.y1 * delaiPaie;
    lastPersonnelY2 += tnsFacY2 / nMoisCtx.y2 * delaiPaie;
    lastPersonnelY3 += tnsFacY3 / nMoisCtx.y3 * delaiPaie;
  } else {
    // Mode DEFINITIF : encours de paiement standard — derniers delaiPaie mois d'appels uniformes.
    // Si paiement mois courant (delay=0), aucune dette en fin d'exercice.
    lastPersonnelY1 += tnsDefY1 / nMoisCtx.y1 * delaiPaie;
    lastPersonnelY2 += tnsDefY2 / nMoisCtx.y2 * delaiPaie;
    lastPersonnelY3 += tnsDefY3 / nMoisCtx.y3 * delaiPaie;
  }

  // Taxes sur salaires : si date précise → déjà payée avant clôture → 0 ; sinon encours × delay
  for (const taxe of data.taxesSalaires ?? []) {
    if (!taxe.dateN) lastPersonnelY1 += n(taxe.montantN) / nMoisCtx.y1 * delaiPaie;
    if (!taxe.dateN1) lastPersonnelY2 += n(taxe.montantN1) / nMoisCtx.y2 * delaiPaie;
    if (!taxe.dateN2) lastPersonnelY3 += n(taxe.montantN2) / nMoisCtx.y3 * delaiPaie;
  }

  return { y1: lastPersonnelY1, y2: lastPersonnelY2, y3: lastPersonnelY3 };
}

/**
 * Source unique de vérité pour le calcul du BFR.
 *
 * Utilisée par l'action `fetchBfr` (tableau de contrôle BFR) ET par
 * `fetchPlanFinancement` (variation du BFR dans le plan de financement).
 * Toute modification de la logique BFR doit se faire ici.
 *
 * @param data  Données du scénario (fetchScenarioData)
 * @param fc    Résultat de buildFinCalc (impôts, charges personnel, IS)
 */
export function calcBfr(
  data: ScenarioFinData,
  fc: Pick<FinCalcResult, "stockFinal" | "tva" | "moisDebut" | "isParAnnee" | "exBorne1" | "exBorne2" | "exBorne3">
    & Partial<Pick<FinCalcResult, "isAPayer" | "creanceCarryBack" | "detteParticipationSalaries">>,
): BfrCalcResult {
  const { isIS, activites, fournitures, services, scenario } = data;
  const _exercices = data.scenario.parametres?.exercices ?? [];
  const nMoisCtx = data.calendar?.dureesMois ?? {
    y1: _exercices[0]?.duree ?? 12,
    y2: _exercices[1]?.duree ?? 12,
    y3: _exercices[2]?.duree ?? 12,
  };
  const actifsActifs = activites.filter((a) => a.actif !== false);
  const achatsActifsMois = actifsActifs.filter((a) => a.typeActivite !== "PRESTATION_SERVICES");
  const allChargesActif = [
    ...fournitures.filter((f) => f.actif !== false),
    ...services.filter((s) => s.actif !== false),
  ];

  // Régime TVA — détermine si la TVA est récupérable sur les achats/charges.
  // Cohérent avec decaissements.ts (isFranchise dans TemporelCtx).
  const isFranchise = scenario.parametres?.regimeTVA === "FRANCHISE";

  // ── Achats matières (activités commerce / production) ───────────────────
  const achatsRows: BfrAchatRow[] = actifsActifs
    .filter((a) => a.typeActivite !== "PRESTATION_SERVICES")
    .map((a) => {
      const ponctuelRec = a.achatsStockPonctuel as Record<string, number[]> | undefined;
      const ponctuelN  = ponctuelRec?.N  ?? [];
      const ponctuelN1 = ponctuelRec?.N1 ?? [];
      const ponctuelN2 = ponctuelRec?.N2 ?? [];
      const sumArr = (arr: number[]) => arr.reduce((acc: number, v: number) => acc + v, 0);
      const coef = Math.max(0, 1 - n(a.tauxMarge) / 100);
      const joursStock = n(a.stocks ?? 0);
      const joursFournisseur = n(a.reglementFournisseurs ?? 30);
      const delaiFournMois = joursFournisseur / 30;
      // Séries mensuelles saisonnalisées (achats consommés HT)
      const sm1 = seasonalMonthly(n(a.montantN) * coef, a.saisonnaliteAchats, "N", nMoisCtx.y1);
      const sm2 = seasonalMonthly(n(a.montantN1) * coef, a.saisonnaliteAchats, "N1", nMoisCtx.y2);
      const sm3 = seasonalMonthly(n(a.montantN2) * coef, a.saisonnaliteAchats, "N2", nMoisCtx.y3);
      // Achats ponctuels par mois
      const p1 = ponctuelMonthly(a.achatsStockPonctuel, "N", nMoisCtx.y1);
      const p2 = ponctuelMonthly(a.achatsStockPonctuel, "N1", nMoisCtx.y2);
      const p3 = ponctuelMonthly(a.achatsStockPonctuel, "N2", nMoisCtx.y3);
      // Séries mensuelles cumulatives RCA (cohérentes avec monthly.ts)
      const rY1 = computeStocksAchatsSeries(sm1, p1, joursStock, 0, nMoisCtx.y1);
      const rY2 = computeStocksAchatsSeries(sm2, p2, joursStock, rY1.sfFinal, nMoisCtx.y2);
      const rY3 = computeStocksAchatsSeries(sm3, p3, joursStock, rY2.sfFinal, nMoisCtx.y3);
      // coefTTC : identique à decaissements.ts (coefTVA = isFranchise ? 1 : 1 + tauxTVA)
      const coefTTC = isFranchise ? 1 : 1 + n(a.tvaAchats ?? 20) / 100;
      return {
        libelle: a.libelle,
        coef,
        tvaAchats: n(a.tvaAchats ?? 20),
        joursStock,
        joursFournisseur,
        montantN: n(a.montantN),
        montantN1: n(a.montantN1),
        montantN2: n(a.montantN2),
        stockPonctuelY0: ponctuelN[0] ?? 0,
        ponctuelSommeY1: sumArr(ponctuelN),
        ponctuelSommeY2: sumArr(ponctuelN1),
        ponctuelSommeY3: sumArr(ponctuelN2),
        // Stock fin d'exercice = dernier mois réel de la série cumulative RCA.
        m11StockY1: rY1.sfFinal,
        m11StockY2: rY2.sfFinal,
        m11StockY3: rY3.sfFinal,
        // Dettes fournisseurs TTC : achatsEffectués_mois11 × coefTTC × délai
        // achatsEffDernierMois = conso + sf - si sur le dernier mois réel.
        // Encours exact à la clôture (même décalage que le plan de trésorerie)
        ...(() => {
          const e = encoursFinExercice(
            {
              y1: rY1.achatsEffSeries.map((v) => v * coefTTC),
              y2: rY2.achatsEffSeries.map((v) => v * coefTTC),
              y3: rY3.achatsEffSeries.map((v) => v * coefTTC),
            },
            delaiFournMois,
            nMoisCtx,
          );
          return { m11FournY1: e.y1, m11FournY2: e.y2, m11FournY3: e.y3 };
        })(),
      };
    });

  // ── Stocks de matières en fin d'exercice ────────────────────────────────
  // Règle §4.6 + §12.2 : stockFin[y] = achatsConsommés_annuel[y] × joursStock / 360
  // Source : fc.stockFinal pré-calculé dans monthly.ts via la formule cumulative.
  // fc.stockFinal = dernier mois réel de la série cumulative RCA par exercice.
  //    → niveau exact en clôture, cohérent avec monthly.ts et le bilan.
  //
  // Règle BFR initial : ponctuelN[0] est le stock initial ponctuel (mois de démarrage).
  const stockInitialPonctuel = actifsActifs
    .filter((a) => a.typeActivite !== "PRESTATION_SERVICES")
    .reduce((s, a) => {
      const ponctuelRec = a.achatsStockPonctuel as Record<string, number[]> | undefined;
      return s + (ponctuelRec?.N?.[0] ?? 0);
    }, 0);
  const stocksMatieres: YearAcc4 = {
    y0: stockInitialPonctuel,
    y1: fc.stockFinal.y1,
    y2: fc.stockFinal.y2,
    y3: fc.stockFinal.y3,
  };

  // ── Dettes fournisseurs (achats matières) ────────────────────────────────
  // Règle §12.3 : achatsEffectués_mois11 TTC × délai.
  // achatsEff du dernier mois réel = conso + sf - si (formule RCA cumulative).
  let dfY1 = 0, dfY2 = 0, dfY3 = 0;
  for (const a of achatsActifsMois) {
    const coef = Math.max(0, 1 - n(a.tauxMarge) / 100);
    const delaiMois = n(a.reglementFournisseurs ?? 30) / 30;
    const coefTTC = isFranchise ? 1 : 1 + n(a.tvaAchats ?? 20) / 100;
    const jours = n(a.stocks ?? 0);
    const m1 = seasonalMonthly(n(a.montantN) * coef, a.saisonnaliteAchats, "N", nMoisCtx.y1);
    const m2 = seasonalMonthly(n(a.montantN1) * coef, a.saisonnaliteAchats, "N1", nMoisCtx.y2);
    const m3 = seasonalMonthly(n(a.montantN2) * coef, a.saisonnaliteAchats, "N2", nMoisCtx.y3);
    const p1 = ponctuelMonthly(a.achatsStockPonctuel, "N", nMoisCtx.y1);
    const p2 = ponctuelMonthly(a.achatsStockPonctuel, "N1", nMoisCtx.y2);
    const p3 = ponctuelMonthly(a.achatsStockPonctuel, "N2", nMoisCtx.y3);
    // Série cumulative RCA — pour avoir achatsEff[nMois-1] exact
    const rY1 = computeStocksAchatsSeries(m1, p1, jours, 0, nMoisCtx.y1);
    const rY2 = computeStocksAchatsSeries(m2, p2, jours, rY1.sfFinal, nMoisCtx.y2);
    const rY3 = computeStocksAchatsSeries(m3, p3, jours, rY2.sfFinal, nMoisCtx.y3);
    // Dette fournisseur = achats TTC non encore payés à la clôture (même décalage que la trésorerie)
    const encours = encoursFinExercice(
      {
        y1: rY1.achatsEffSeries.map((v) => v * coefTTC),
        y2: rY2.achatsEffSeries.map((v) => v * coefTTC),
        y3: rY3.achatsEffSeries.map((v) => v * coefTTC),
      },
      delaiMois,
      nMoisCtx,
    );
    dfY1 += encours.y1;
    dfY2 += encours.y2;
    dfY3 += encours.y3;
  }
  // Activités commissionnées : reversements aux commettants non encore payés à la clôture
  // (même convention que les achats : dernier mois TTC × délai ; exact pour une série uniforme).
  for (const c of data.activiteCommissions ?? []) {
    if (c.actif === false) continue;
    const delaiMois = n(c.reglementFournisseurs ?? 30) / 30;
    const encours = encoursFinExercice(
      {
        y1: uniformMonthly(calcCommissionFlux(c, n(c.montantN), isFranchise).reversementTTC, nMoisCtx.y1),
        y2: uniformMonthly(calcCommissionFlux(c, n(c.montantN1), isFranchise).reversementTTC, nMoisCtx.y2),
        y3: uniformMonthly(calcCommissionFlux(c, n(c.montantN2), isFranchise).reversementTTC, nMoisCtx.y3),
      },
      delaiMois,
      nMoisCtx,
    );
    dfY1 += encours.y1;
    dfY2 += encours.y2;
    dfY3 += encours.y3;
  }
  const dettesFournisseurs: YearAcc4 = { y0: 0, y1: dfY1, y2: dfY2, y3: dfY3 };

  // ── Charges externes (fournitures + services) ────────────────────────────
  const chargesExtRows: BfrChargeExtRow[] = [
    ...fournitures.filter((f) => f.actif !== false),
    ...services.filter((s) => s.actif !== false),
  ].map((c) => {
    const delaiMois = n(c.delaiReglement ?? 30) / 30;
    const encours = encoursFinExercice(chargeExtTTCSeries(c, isFranchise, nMoisCtx), delaiMois, nMoisCtx);
    return {
      libelle: c.libelle,
      montantN: n(c.montantN),
      montantN1: n(c.montantN1),
      montantN2: n(c.montantN2),
      delaiReglement: n(c.delaiReglement ?? 30),
      tauxTVA: n(c.tauxTVA ?? 20),
      // Dettes charges ext TTC : encours exact à la clôture (même décalage que la trésorerie)
      m11ChargeY1: encours.y1,
      m11ChargeY2: encours.y2,
      m11ChargeY3: encours.y3,
    };
  });

  // ── Charges externes : dettes TTC — M12(HT) × coefTTC × délai ─────────────
  // TTC pour cohérence avec buildChargeExt (decaissements.ts) qui décaisse TTC.
  // La composante TVA est en transit : déductible dès réception de la facture (creditTVA),
  // mais seulement payée au fournisseur après le délai → ressource BFR en TTC.
  let dceY1 = 0, dceY2 = 0, dceY3 = 0;
  for (const c of allChargesActif) {
    const delaiMois = n(c.delaiReglement ?? 30) / 30;
    const encours = encoursFinExercice(chargeExtTTCSeries(c, isFranchise, nMoisCtx), delaiMois, nMoisCtx);
    dceY1 += encours.y1;
    dceY2 += encours.y2;
    dceY3 += encours.y3;
  }
  const dettesChargesExternes: YearAcc4 = { y0: 0, y1: dceY1, y2: dceY2, y3: dceY3 };

  // ── TVA (source unique : fc.tva) ─────────────────────────────────────────
  // Tout le calcul TVA est centralisé dans calcTVA() → pipeline/build.ts → fc.tva.
  const creditTVA: YearAcc4 = {
    y0: fc.tva.creditInitial + fc.tva.tvaY0StockInit,
    y1: fc.tva.y1.finalCredit,
    y2: fc.tva.y2.finalCredit,
    y3: fc.tva.y3.finalCredit,
  };

  // TVA à payer = dernier mois de tvaAPayerMonthly (règle dernier mois §12.2)
  const tvaAPayer: YearAcc4 = {
    y0: 0,
    y1: fc.tva.y1.tvaAPayerMonthly[fc.tva.y1.tvaAPayerMonthly.length - 1] ?? 0,
    y2: fc.tva.y2.tvaAPayerMonthly[fc.tva.y2.tvaAPayerMonthly.length - 1] ?? 0,
    y3: fc.tva.y3.tvaAPayerMonthly[fc.tva.y3.tvaAPayerMonthly.length - 1] ?? 0,
  };

  // ── Dettes fiscales et sociales ──────────────────────────────────────────
  // Impôts et taxes : sans date, payés chaque mois au rythme de la charge (aucune
  // dette) ; avec une date, la dette est le montant de l'exercice payé après sa
  // clôture.
  const dettesImpots: YearAcc4 = { y0: 0, y1: 0, y2: 0, y3: 0 };
  {
    const bornes = { y1: fc.exBorne1, y2: fc.exBorne2, y3: fc.exBorne3 };
    for (const impot of data.impotsTaxes.filter((i) => i.actif !== false)) {
      const lignes = [["y1", impot.dateN, impot.montantN], ["y2", impot.dateN1, impot.montantN1], ["y3", impot.dateN2, impot.montantN2]] as const;
      for (const [yk, date, montant] of lignes) {
        if (date && new Date(date) >= bornes[yk]) dettesImpots[yk] += n(montant ?? 0);
      }
    }
  }

  // Dettes personnel (salariés + dirigeants + TNS + taxes sur salaires).
  const { y1: dpY1, y2: dpY2, y3: dpY3 } = calcDettesPersonnelTNS(data, fc.moisDebut);
  const dettesPersonnel: YearAcc4 = { y0: 0, y1: dpY1, y2: dpY2, y3: dpY3 };

  // IS : dette au bilan = IS de l'exercice − acomptes versés pendant l'exercice
  // (planPaiementIS, même calendrier que le plan de trésorerie ; négative = créance).
  const calendrierIS =
    (fc as { calendar?: ScenarioCalendar }).calendar ??
    (typeof data.calendar?.dateToSlot === "function" ? data.calendar : null) ??
    buildScenarioCalendar({
      dossierDateDemarrage: data.dateDemarrage,
      dossierDureeProjection: data.dureeProjection,
      parametres: data.scenario.parametres,
    });
  // IS restant à payer : la part réglée par la créance de report en arrière ne se paie pas
  const planIS = planPaiementIS(fc.isAPayer ?? fc.isParAnnee, nMoisCtx, calendrierIS.yearStarts);
  const dettesIS: YearAcc4 = { y0: 0, ...planIS.dette };

  // ── Créances clients (cash immobilisé en attente de paiement) ─────────────
  // Règle §12.3 : créancesClients[y] = CA_TTC du dernier mois réel × (délaiClients / 30)
  // Toujours utiliser le dernier mois saisonnalisé (index 11), jamais montant_annuel × delai/360.
  // Pour les sociétés franchiséees TVA : tauxTVA = 0 → coefTTC = 1, créances = CA HT.
  const creancesClients: YearAcc4 = { y0: 0, y1: 0, y2: 0, y3: 0 };
  for (const a of actifsActifs) {
    // Créances = ventes TTC non encore encaissées à la clôture (même décalage que la trésorerie,
    // exact quelle que soit la saisonnalité). Franchise : HT.
    const coefTTC = isFranchise ? 1 : 1 + n(a.tauxTVA) / 100;
    const delaiMois = n(a.reglementClients ?? 30) / 30;
    const encours = encoursFinExercice(
      {
        y1: seasonalMonthly(n(a.montantN) * coefTTC, a.saisonnaliteCA, "N", nMoisCtx.y1),
        y2: seasonalMonthly(n(a.montantN1) * coefTTC, a.saisonnaliteCA, "N1", nMoisCtx.y2),
        y3: seasonalMonthly(n(a.montantN2) * coefTTC, a.saisonnaliteCA, "N2", nMoisCtx.y3),
      },
      delaiMois,
      nMoisCtx,
    );
    creancesClients.y1 += encours.y1;
    creancesClients.y2 += encours.y2;
    creancesClients.y3 += encours.y3;
  }

  // ── Régularisations (soldes de fin d'exercice) ─────────────────────────
  const regul = regularisations(data.chargesBilan ?? [], data.produitsConstatesAvance ?? []);
  const chargesConstateesAvance: YearAcc4 = { y0: 0, ...regul.cca };
  const chargesAPayer: YearAcc4 = { y0: 0, ...regul.cap };
  const produitsConstatesAvance: YearAcc4 = { y0: 0, ...regul.pca };
  // Participation des salariés restant à verser
  const detteParticipation: YearAcc4 = { y0: 0, ...(fc.detteParticipationSalaries ?? { y1: 0, y2: 0, y3: 0 }) };
  // Créance de report en arrière des déficits (sur l'État)
  const creanceCarryBack: YearAcc4 = { y0: 0, ...(fc.creanceCarryBack ?? { y1: 0, y2: 0, y3: 0 }) };
  // Subventions et aides obtenues, encaissées après la clôture
  const subventionsARecevoir: YearAcc4 = {
    y0: 0,
    ...subventionsAuBilan(data.subventions ?? [], { y1: 0, y2: 0, y3: 0 }, {
      y1: fc.exBorne1, y2: fc.exBorne2, y3: fc.exBorne3,
    }).aRecevoir,
  };

  // ── Totaux BFR ───────────────────────────────────────────────────────────
  const totalBesoins: YearAcc4 = {
    y0: stocksMatieres.y0 + creditTVA.y0,
    y1: stocksMatieres.y1 + creditTVA.y1 + creancesClients.y1 + chargesConstateesAvance.y1 + subventionsARecevoir.y1 + creanceCarryBack.y1,
    y2: stocksMatieres.y2 + creditTVA.y2 + creancesClients.y2 + chargesConstateesAvance.y2 + subventionsARecevoir.y2 + creanceCarryBack.y2,
    y3: stocksMatieres.y3 + creditTVA.y3 + creancesClients.y3 + chargesConstateesAvance.y3 + subventionsARecevoir.y3 + creanceCarryBack.y3,
  };

  const totalRessources: YearAcc4 = {
    y0:
      dettesFournisseurs.y0 +
      dettesChargesExternes.y0 +
      dettesImpots.y0 +
      dettesPersonnel.y0 +
      tvaAPayer.y0 +
      (isIS ? dettesIS.y0 : 0),
    y1:
      dettesFournisseurs.y1 +
      dettesChargesExternes.y1 +
      dettesImpots.y1 +
      dettesPersonnel.y1 +
      tvaAPayer.y1 +
      (isIS ? dettesIS.y1 : 0) +
      chargesAPayer.y1 +
      produitsConstatesAvance.y1 +
      detteParticipation.y1,
    y2:
      dettesFournisseurs.y2 +
      dettesChargesExternes.y2 +
      dettesImpots.y2 +
      dettesPersonnel.y2 +
      tvaAPayer.y2 +
      (isIS ? dettesIS.y2 : 0) +
      chargesAPayer.y2 +
      produitsConstatesAvance.y2 +
      detteParticipation.y2,
    y3:
      dettesFournisseurs.y3 +
      dettesChargesExternes.y3 +
      dettesImpots.y3 +
      dettesPersonnel.y3 +
      tvaAPayer.y3 +
      (isIS ? dettesIS.y3 : 0) +
      chargesAPayer.y3 +
      produitsConstatesAvance.y3 +
      detteParticipation.y3,
  };

  const bfr: YearAcc4 = {
    y0: totalBesoins.y0 - totalRessources.y0,
    y1: totalBesoins.y1 - totalRessources.y1,
    y2: totalBesoins.y2 - totalRessources.y2,
    y3: totalBesoins.y3 - totalRessources.y3,
  };

  // Variation : y0 = BFR initial, y1-y3 = incréments annuels (delta par rapport à la période précédente)
  // y1 = bfr.y1 - bfr.y0 : accroissement entre le BFR initial et la fin de l'exercice 1
  // (cohérent avec y2 = bfr.y2 - bfr.y1 et y3 = bfr.y3 - bfr.y2)
  const variationBFR: YearAcc4 = {
    y0: bfr.y0,
    y1: bfr.y1 - bfr.y0,
    y2: bfr.y2 - bfr.y1,
    y3: bfr.y3 - bfr.y2,
  };

  return {
    stocksMatieres,
    creditTVA,
    chargesConstateesAvance,
    subventionsARecevoir,
    creanceCarryBack,
    detteParticipation,
    chargesAPayer,
    produitsConstatesAvance,
    creancesClients,
    tvaAPayer,
    dettesFournisseurs,
    dettesChargesExternes,
    dettesImpots,
    dettesPersonnel,
    dettesIS,
    totalBesoins,
    totalRessources,
    bfr,
    variationBFR,
    achatsRows,
    chargesExtRows,
  };
}
