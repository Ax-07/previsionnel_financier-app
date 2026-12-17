/**
 * Tests de non-régression issus de la vérification des calculs financiers (déc. 2026).
 *
 * 1. Emprunts : pas d'intérêts le jour du déblocage, différé total sans décaissement.
 * 2. Commissions : seule la commission (ventes × taux) entre au chiffre d'affaires.
 * 3. Cohérence plan de trésorerie (flux directs) = disponibilités du bilan (méthode
 *    indirecte), pour chaque type de ligne saisissable déjà cohérent.
 *
 * Les écarts encore connus sont listés en `it.todo` : les passer en `it` au fur et
 * à mesure des corrections.
 */

import { describe, it, expect } from "vitest";
import {
  buildFinCalc,
  buildTemporelCtx,
  calcDecaissements,
  calcEncaissements,
  subSeries,
} from "@/lib/finance/calculs";
import { computeSoldeMonthly } from "@/lib/finance/tresorerie-engine";
import { buildBilanRows } from "@/lib/finance/aggregations/bilan";
import { buildPlanFinancementRows } from "@/lib/finance/aggregations/plan-financement";
import { calculerEcheancier, type ParamsEcheancier } from "@/lib/calcul/echeancier";
import { calcISParAnnee } from "@/lib/finance/calculs/is";
import { calcSeuil } from "@/lib/finance/calculs/seuil";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import {
  ACTIVITE_CREATION,
  DATE_DEMARRAGE,
  SCENARIO_CREATION,
  SCENARIO_CREATION_SALARIE,
} from "../fixtures/scenario-creation";

const YK = ["y1", "y2", "y3"] as const;

// ── Helpers ──────────────────────────────────────────────────────────────────

function scenario(overrides: Record<string, unknown>): ScenarioFinData {
  return { ...SCENARIO_CREATION, ...overrides } as unknown as ScenarioFinData;
}

const PARAMS_EMPRUNT: ParamsEcheancier = {
  montant: 120000,
  tauxAnnuel: 4,
  tauxAssurance: 0,
  dureeEnMois: 60,
  periodicite: "MENSUEL",
  dateDéblocage: "2026-01-15",
  typeDiffere: "AUCUN",
  dureeDiffereEnMois: 0,
  fraisDossier: 0,
};

function emprunt(p: Partial<ParamsEcheancier> = {}) {
  const params = { ...PARAMS_EMPRUNT, ...p };
  return {
    id: "emp",
    libelle: "Prêt",
    hypothese: "COMMUNE",
    ...params,
    dateDéblocage: new Date(params.dateDéblocage),
    lignesEcheancier: calculerEcheancier(params).map((l) => ({
      ...l,
      dateEcheance: new Date(l.dateEcheance),
    })),
  };
}

function commission(o: Record<string, unknown> = {}) {
  return {
    id: "com",
    libelle: "Dépôt-vente",
    hypothese: "COMMUNE",
    actif: true,
    montantN: 100000,
    montantN1: 100000,
    montantN2: 100000,
    calculCommission: "HT",
    tauxCommission: 10,
    tvaCommission: 20,
    stocks: 0,
    reglementFournisseurs: 30,
    ...o,
  };
}

function ligne(o: Record<string, unknown> = {}) {
  return {
    id: `l-${Math.random()}`,
    libelle: "Ligne",
    hypothese: "COMMUNE",
    actif: true,
    montantN: 5000,
    montantN1: 5000,
    montantN2: 5000,
    ...o,
  };
}

const SAISON_NOVEMBRE = (() => {
  const m = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 45, 5];
  return { N: m, N1: m, N2: m };
})();

function immo(o: Record<string, unknown> = {}) {
  return {
    id: "i", libelle: "Four", nature: "CORPOREL", actif: true, hypothese: "COMMUNE", montantHT: 12000,
    dureeAmortissement: 3, dateAcquisition: new Date("2026-07-15"), modeAmortissement: "LINEAIRE",
    tauxTVA: 20, typeTva: "RECUPERABLE", lignesAmortissement: [], ...o,
  };
}

const APPORT_NATURE = {
  id: "an", libelle: "Véhicule apporté", type: "APPORT_NATURE", montant: 10000,
  dateApport: new Date("2026-01-01"), hypothese: "COMMUNE",
};

function cession(o: Record<string, unknown> = {}) {
  return {
    id: `c-${Math.random()}`, libelle: "Four", nature: "CORPOREL", hypothese: "COMMUNE", actif: true,
    dateCession: new Date("2027-06-15"), prixVente: 9000, prixAchat: 0, dejaAmortie: 0, tauxTVA: 0, ...o,
  };
}

function creditBail(o: Record<string, unknown> = {}) {
  return {
    id: `cb-${Math.random()}`, libelle: "Camion", hypothese: "COMMUNE", actif: true,
    dateDebut: new Date("2026-01-01"), montantHT: 36000, taux: 0, duree: 36, periodicite: "MENSUEL",
    dateEcheance: null, valeurResiduelle: 0, premierLoyer: 0, loyerHT: 0, tauxTVA: 20, ...o,
  };
}

const IMMO_CEDEE = { id: "four", libelle: "Four", nature: "CORPOREL", actif: true, hypothese: "COMMUNE", montantHT: 12000,
  dureeAmortissement: 5, dateAcquisition: new Date("2026-02-01"), modeAmortissement: "LINEAIRE",
  tauxTVA: 20, typeTva: "RECUPERABLE", lignesAmortissement: [] };

function pret(o: Record<string, unknown> = {}) {
  return { id: `p-${Math.random()}`, libelle: "Prêt filiale", hypothese: "COMMUNE", actif: true,
    dateDebut: "2026-03-01", capital: 12000, taux: 5, dureeMois: 24, periodicite: "MENSUELLE", ...o };
}
function operationCapital(o: Record<string, unknown> = {}) {
  return { id: `oc-${Math.random()}`, libelle: "Opération", hypothese: "COMMUNE", actif: true,
    type: "REDUCTION", date: "2027-06-15", montantN: 0, montantN1: 5000, montantN2: 0, ...o };
}
function chargeBilan(o: Record<string, unknown> = {}) {
  return { id: `cb-${Math.random()}`, libelle: "Assurance payée d'avance", hypothese: "COMMUNE", actif: true,
    type: "CHARGE_CONSTATEE_AVANCE", nature: "CHARGES_EXTERNES", montantN: 1200, montantN1: 0, montantN2: 0, ...o };
}
function pca(o: Record<string, unknown> = {}) {
  return { id: `pca-${Math.random()}`, libelle: "Abonnements encaissés d'avance", hypothese: "COMMUNE", actif: true,
    nature: "CLIENTS", montantN: 3000, montantN1: 0, montantN2: 0, ...o };
}

function subvention(o: Record<string, unknown> = {}) {
  return { id: `s-${Math.random()}`, libelle: "Subvention région", hypothese: "COMMUNE", type: "SUBVENTION_INVESTISSEMENT",
    montant: 6000, dateObtention: "2026-02-01", dateEncaissement: "2026-05-01", imposable: true, ...o };
}

function lignePerso(o: Record<string, unknown> = {}) {
  return { id: `lp-${Math.random()}`, libelle: "Ligne personnel", hypothese: "COMMUNE", actif: true, type: "AUTRE",
    calcAuto: false, dateN: "", montantN: 0, dateN1: "", montantN1: 0, dateN2: "", montantN2: 0, ...o };
}

/** Scénario avec exercices de durées données (1er exercice démarrant le 1er septembre 2026). */
function exercices(dureeY1: number, overrides: Record<string, unknown> = {}): ScenarioFinData {
  const debut = new Date("2026-09-01");
  const cloture = (mois: number) => new Date(debut.getFullYear(), debut.getMonth() + mois, 0);
  return scenario({
    ...overrides,
    scenario: {
      ...SCENARIO_CREATION.scenario,
      parametres: {
        ...(SCENARIO_CREATION.scenario.parametres ?? {}),
        dateDebutExerciceN: debut,
        dureePrevisionnelle: 3,
        exercices: [
          { ordre: 1, dateCloture: cloture(dureeY1), duree: dureeY1, annee: 2026 },
          { ordre: 2, dateCloture: cloture(dureeY1 + 12), duree: 12, annee: 2027 },
          { ordre: 3, dateCloture: cloture(dureeY1 + 24), duree: 12, annee: 2028 },
        ],
      },
    },
  });
}

/** Solde de fin d'exercice du plan de trésorerie mensuel (flux directs). */
function soldePlan(data: ScenarioFinData, date = DATE_DEMARRAGE) {
  const fc = buildFinCalc(data, date);
  const isFranchise = data.scenario.parametres?.regimeTVA === "FRANCHISE";
  const ctx = buildTemporelCtx(fc.calendar, isFranchise);
  const enc = calcEncaissements(fc.filteredData, ctx);
  const dec = calcDecaissements(
    fc.filteredData,
    ctx,
    data.scenario.parametres?.moisPaiementSalaires ?? 1,
    fc.isAPayer,
    fc.tva,
  );
  let prev = 0;
  const out: Record<(typeof YK)[number], number> = { y1: 0, y2: 0, y3: 0 };
  for (const k of YK) {
    const s = computeSoldeMonthly(subSeries(enc.totalEnc[k], dec.totalDec[k]), prev);
    prev = s.soldeFinal[s.soldeFinal.length - 1] ?? 0;
    out[k] = prev;
  }
  return { fc, dec, solde: out };
}

/** Disponibilités − découvert du bilan. */
function tresoBilan(data: ScenarioFinData, date = DATE_DEMARRAGE) {
  const fc = buildFinCalc(data, date);
  const bilan = buildBilanRows(fc.filteredData, fc);
  const amt = (key: string, k: (typeof YK)[number]) =>
    bilan.rows.find((r) => r.key === key)?.values[k].amount ?? 0;
  return {
    equilibre: bilan.equilibre,
    treso: Object.fromEntries(YK.map((k) => [k, amt("disponibilites", k) - amt("decouvert", k)])) as Record<
      (typeof YK)[number],
      number
    >,
  };
}

// ── 1. Emprunts ──────────────────────────────────────────────────────────────

describe("Emprunts — échéancier et flux", () => {
  it("la ligne du jour de déblocage ne porte ni intérêts ni assurance", () => {
    const l0 = calculerEcheancier({ ...PARAMS_EMPRUNT, tauxAssurance: 0.3 }).find((l) => l.moisNumero === 0);
    expect(l0?.interesMois).toBe(0);
    expect(l0?.assuranceMois).toBe(0);
  });

  it("intérêts et capital par exercice = calcul d'annuité indépendant", () => {
    const t = 0.04 / 12;
    const A = (120000 * t) / (1 - Math.pow(1 + t, -60));
    let crd = 120000;
    const ref = { y1: 0, y2: 0, y3: 0 };
    const refCap = { y1: 0, y2: 0, y3: 0 };
    // 1re échéance le 15/02/2026 : 11 échéances en Y1, 12 en Y2 et Y3
    for (let k = 1; k <= 35; k++) {
      const i = crd * t;
      const c = A - i;
      crd -= c;
      const yk = k <= 11 ? "y1" : k <= 23 ? "y2" : "y3";
      ref[yk] += i;
      refCap[yk] += c;
    }
    const fc = buildFinCalc(scenario({ emprunts: [emprunt()] }), DATE_DEMARRAGE);
    for (const k of YK) {
      expect(fc.interetsEmprunts[k]).toBeCloseTo(ref[k], 1);
      expect(fc.capitalRembourse[k]).toBeCloseTo(refCap[k], 1);
    }
  });

  it("différé total : aucun décaissement pendant le différé, capital net = montant emprunté", () => {
    const e = emprunt({ typeDiffere: "TOTAL", dureeDiffereEnMois: 12 });
    const { dec } = soldePlan(scenario({ emprunts: [e] }));
    const totalY1 = dec.decEmprunts.y1.reduce((a, b) => a + b, 0);
    expect(totalY1).toBeCloseTo(0, 2);

    const fc = buildFinCalc(scenario({ emprunts: [e] }), DATE_DEMARRAGE);
    // Y1 : intérêts capitalisés → capital net négatif, la dette augmente
    expect(fc.capitalRembourse.y1).toBeLessThan(0);
    expect(fc.interetsEmprunts.y1).toBeGreaterThan(0);
    expect(fc.capitalRembourse.y1 + fc.interetsEmprunts.y1).toBeCloseTo(0, 2);
  });
});

// ── 2. Commissions ───────────────────────────────────────────────────────────

describe("Activités commissionnées", () => {
  const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);

  it("seule la commission (ventes × taux) entre au CA, à la VA et à l'EBE", () => {
    const fc = buildFinCalc(scenario({ activiteCommissions: [commission()] }), DATE_DEMARRAGE);
    for (const k of YK) {
      expect(fc.commissionsTotal[k]).toBeCloseTo(10000, 2);
      expect(fc.ca[k] - base.ca[k]).toBeCloseTo(10000, 2);
      expect(fc.ebe[k] - base.ebe[k]).toBeCloseTo(10000, 2);
      expect(fc.resExpl[k] - base.resExpl[k]).toBeCloseTo(10000, 2);
      // pas de double comptage dans le total des produits d'exploitation
      expect(fc.totalProduitsExpl[k] - base.totalProduitsExpl[k]).toBeCloseTo(10000, 2);
    }
  });

  it("mode TTC : commission calculée sur les ventes TTC", () => {
    const fc = buildFinCalc(
      scenario({ activiteCommissions: [commission({ calculCommission: "TTC" })] }),
      DATE_DEMARRAGE,
    );
    expect(fc.commissionsTotal.y1).toBeCloseTo(12000, 2);
  });

  it("TVA collectée sur la commission uniquement", () => {
    const fc = buildFinCalc(scenario({ activiteCommissions: [commission()] }), DATE_DEMARRAGE);
    const sum = (s: readonly number[]) => s.reduce((a, b) => a + b, 0);
    const delta = sum(fc.tva.tvaCollectee.y1) - sum(base.tva.tvaCollectee.y1);
    expect(delta).toBeCloseTo(2000, 2);
  });

  it("une ligne inactive n'a aucun effet", () => {
    const fc = buildFinCalc(
      scenario({ activiteCommissions: [commission({ actif: false })] }),
      DATE_DEMARRAGE,
    );
    expect(fc.ca.y1).toBeCloseTo(base.ca.y1, 2);
  });
});

// ── 2 bis. Autres produits et charges datés ──────────────────────────────────

describe("Autres produits et charges datés", () => {
  it("placés au mois de leur date au compte de résultat, montant annuel inchangé", () => {
    const fc = buildFinCalc(
      scenario({ chargesExceptionnelles: [ligne({ dateN: "2026-09-05" })] }),
      DATE_DEMARRAGE,
    );
    expect(fc.monthlyCalc.chargesExcep.y1[8]).toBeCloseTo(5000, 2);
    expect(fc.resExcep.y1).toBeCloseTo(-5000, 2);
  });

  it("TVA collectée sur les produits, déductible sur les charges, aucune si non récupérable", () => {
    const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const sum = (s: readonly number[]) => s.reduce((a, b) => a + b, 0);
    const fc = buildFinCalc(
      scenario({
        gestionCouranteProduits: [ligne({ tauxTVA: 20, typeTVA: "FACTURATION" })],
        chargesExceptionnelles: [ligne({ tauxTVA: 20, typeTVA: "FACTURATION" })],
        chargesGestionCourante: [ligne({ tauxTVA: 20, typeTVA: "NON_RECUPERABLE" })],
      }),
      DATE_DEMARRAGE,
    );
    expect(sum(fc.tva.tvaCollectee.y1) - sum(base.tva.tvaCollectee.y1)).toBeCloseTo(1000, 2);
    expect(sum(fc.tva.tvaDeductibleCharges.y1) - sum(base.tva.tvaDeductibleCharges.y1)).toBeCloseTo(1000, 2);
  });
});

// ── 2 ter. Immobilisations, production immobilisée, apport en nature ─────────

describe("Immobilisations et actifs sans décaissement", () => {
  const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
  const montantBilan = (data: ScenarioFinData, key: string) => {
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    return buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === key)?.values.y1.amount ?? 0;
  };

  it("TVA non récupérable : amortissement calculé sur le coût TTC", () => {
    const fc = buildFinCalc(scenario({ immobilisations: [immo({ typeTva: "NON_RECUPERABLE" })] }), DATE_DEMARRAGE);
    // 14 400 € TTC sur 36 mois = 400 €/mois ; du 15/07 : 16/30 de juillet + 5 mois
    expect(fc.dotationsAmort.y1).toBeCloseTo(400 * (16 / 30 + 5), 2);
  });

  it("immobilisation exonérée : décaissement HT", () => {
    const data = scenario({ immobilisations: [immo({ typeTva: "EXONEREE" })] });
    const { dec } = soldePlan(data);
    expect(dec.decImmoTTC.y1.reduce((a, b) => a + b, 0)).toBeCloseTo(12000, 2);
  });

  it("production immobilisée : dans la valeur ajoutée, pas après l'EBE", () => {
    const fc = buildFinCalc(
      scenario({ productionsImmobilisees: [{ id: "p", libelle: "x", hypothese: "COMMUNE", actif: true, montant: 8000, date: "2026-06-01" }] }),
      DATE_DEMARRAGE,
    );
    expect(fc.valeurAjoutee.y1 - base.valeurAjoutee.y1).toBeCloseTo(8000, 2);
    expect(fc.resExpl.y1 - base.resExpl.y1).toBeCloseTo(8000, 2);
  });

  it("apport en nature : aucun encaissement, immobilisation à l'actif", () => {
    const data = scenario({ apports: [APPORT_NATURE] });
    const plan = soldePlan(data).solde;
    const planBase = soldePlan(SCENARIO_CREATION).solde;
    expect(plan.y1).toBeCloseTo(planBase.y1, 0);
    expect(montantBilan(data, "total_actif") - montantBilan(SCENARIO_CREATION, "total_actif")).toBeCloseTo(10000, 0);
  });
});

// ── 2 quater. IS, exercices de durée ≠ 12 mois, seuil de rentabilité ────────

describe("Impôt sur les sociétés", () => {
  it("plafond du taux réduit proratisé sur un exercice de 4 mois", () => {
    const fc = buildFinCalc(exercices(4), new Date("2026-01-01"));
    const plafond = (42500 * 4) / 12;
    const base = fc.resCourant.y1;
    expect(fc.calendar.dureesMois.y1).toBe(4);
    expect(fc.isParAnnee.y1).toBeCloseTo(plafond * 0.15 + (base - plafond) * 0.25, 2);
  });

  it("crédit d'impôt non imputé reporté sur l'exercice suivant", () => {
    const zero = { y1: 0, y2: 0, y3: 0 };
    const is = calcISParAnnee(
      { y1: -10000, y2: 50000, y3: 50000 }, zero, zero,
      { isEnabled: true, creditImpotN: 3000 } as never, true,
    );
    // Y2 : base 40 000 → 6 000 d'IS brut − 3 000 de crédit reporté
    expect(is.y1).toBe(0);
    expect(is.y2).toBeCloseTo(6000 - 3000, 2);
  });

  it("aucun acompte la 1re année ; dette d'IS au bilan = IS de l'exercice", () => {
    const fc = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const { dec } = soldePlan(SCENARIO_CREATION);
    expect(dec.decIS.y1.reduce((a, b) => a + b, 0)).toBe(0);
    const dette = buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === "dettes_is")?.values.y1.amount ?? 0;
    expect(dette).toBeCloseTo(fc.isParAnnee.y1, 2);
  });
});

describe("Exercices de durée différente de 12 mois", () => {
  const charge = (frequence: string) =>
    ligne({ montantN: 1200, montantN1: 1200, montantN2: 1200, frequence, moisPaiement: null, tauxTVA: 20, detailCalc: null });

  for (const frequence of ["MENSUELLE", "TRIMESTRIELLE", "SEMESTRIELLE", "ANNUELLE"]) {
    it(`charge ${frequence.toLowerCase()} : montant de l'exercice conservé (4 et 18 mois)`, () => {
      for (const duree of [4, 18]) {
        const fc = buildFinCalc(exercices(duree, { services: [charge(frequence)] }), new Date("2026-01-01"));
        expect(fc.services.y1).toBeCloseTo(1200, 2);
      }
    });
  }

  it("charge trimestrielle sur 18 mois : 6 échéances", () => {
    const fc = buildFinCalc(exercices(18, { services: [charge("TRIMESTRIELLE")] }), new Date("2026-01-01"));
    expect(fc.monthlyCalc.services.y1.filter((v) => v > 0)).toHaveLength(6);
  });
});

describe("Seuil de rentabilité", () => {
  it("marge sur coûts variables − coûts fixes = résultat courant", () => {
    const data = scenario({
      emprunts: [emprunt()],
      services: [ligne({ montantN: 12000, montantN1: 12000, montantN2: 12000, frequence: "MENSUELLE", tauxTVA: 20, detailCalc: null })],
      subventionsExploitation: [ligne()],
      financiersProduits: [ligne({ montantN: 800, montantN1: 800, montantN2: 800 })],
    });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    const rows = calcSeuil(fc.filteredData, fc).rows;
    const v = (key: string, k: (typeof YK)[number]) => rows.find((r) => r.key === key)?.values[k].amount ?? 0;
    for (const k of YK) {
      expect(v("marge_cv", k) - v("total_cf", k)).toBeCloseTo(fc.resCourant[k], 2);
      // au seuil, la marge sur coûts variables couvre exactement les coûts fixes
      expect((v("seuil_eco", k) * v("taux_marge_cv", k)) / 100).toBeCloseTo(v("total_cf", k), 2);
    }
    expect(v("charges_fin_nettes", "y1")).toBeCloseTo(fc.chargesFinTotal.y1 - fc.produitsFinanciers.y1, 2);
  });

  it("charges en % du CA classées en coûts variables", () => {
    const data = scenario({
      services: [ligne({ montantN: 9000, montantN1: 9000, montantN2: 9000, frequence: "MENSUELLE", tauxTVA: 20, detailCalc: { modeCalc: "POURCENTAGE_CA" } })],
    });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    const rows = calcSeuil(fc.filteredData, fc).rows;
    expect(rows.find((r) => r.key === "charges_ext_variables")?.values.y1.amount).toBeCloseTo(9000, 2);
    expect(rows.find((r) => r.key === "charges_ext")?.values.y1.amount).toBeCloseTo(0, 2);
  });
});

// ── 2 quinquies. Cessions et crédit-bail (C1) ──────────────────────────────

describe("Cessions d'immobilisations", () => {
  const caf = (fc: ReturnType<typeof buildFinCalc>, k: (typeof YK)[number]) =>
    fc.resNet[k] + fc.dotationsAmort[k] + fc.dotationsProvisions[k] - fc.reprises[k] - fc.produitsCession[k] + fc.vncCession[k];

  it("immobilisation du prévisionnel : amortissement arrêté, VNC calculée, plus-value en exceptionnel", () => {
    const fc = buildFinCalc(scenario({ immobilisations: [IMMO_CEDEE], cessionsImmobilisations: [cession()] }), DATE_DEMARRAGE);
    // 12 000 € sur 60 mois = 200 €/mois ; Y1 : 11 mois, Y2 : 5 mois (janvier → mai)
    expect(fc.dotationsAmort.y1).toBeCloseTo(2200, 2);
    expect(fc.dotationsAmort.y2).toBeCloseTo(1000, 2);
    expect(fc.dotationsAmort.y3).toBeCloseTo(0, 2);
    expect(fc.vncCession.y2).toBeCloseTo(12000 - 16 * 200, 2);
    expect(fc.resExcep.y2).toBeCloseTo(9000 - 8800, 2);
    for (const k of YK) expect(fc.caf[k]).toBeCloseTo(caf(fc, k), 2);
  });

  it("actif antérieur : VNC = prix d'achat − amortissements déjà pratiqués, au bilan jusqu'à la cession", () => {
    const data = scenario({ cessionsImmobilisations: [cession({ libelle: "Ancien véhicule", prixAchat: 20000, dejaAmortie: 15000, prixVente: 8000 })] });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    expect(fc.resExcep.y2).toBeCloseTo(8000 - 5000, 2);
    const rows = buildBilanRows(fc.filteredData, fc).rows;
    const v = (key: string, k: (typeof YK)[number]) => rows.find((r) => r.key === key)?.values[k].amount ?? 0;
    expect(v("capitaux_ouverture", "y1")).toBeCloseTo(5000, 2);
  });

  it("le résultat de cession entre dans la base de l'IS", () => {
    const sans = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const avec = buildFinCalc(scenario({ cessionsImmobilisations: [cession({ libelle: "Terrain", prixAchat: 10000, prixVente: 30000 })] }), DATE_DEMARRAGE);
    expect(avec.isParAnnee.y2 - sans.isParAnnee.y2).toBeCloseTo(20000 * 0.25, 2);
  });
});

describe("Crédit-bail", () => {
  it("loyers en charges externes (VA), calculés si non saisis, TVA déductible", () => {
    const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const fc = buildFinCalc(scenario({ creditsBaux: [creditBail()] }), DATE_DEMARRAGE);
    // 36 000 € sur 36 mois sans intérêts : 1 000 €/mois
    expect(fc.creditBail.y1).toBeCloseTo(12000, 2);
    expect(fc.valeurAjoutee.y1 - base.valeurAjoutee.y1).toBeCloseTo(-12000, 2);
    const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
    expect(sum(fc.tva.tvaDeductibleCharges.y1) - sum(base.tva.tvaDeductibleCharges.y1)).toBeCloseTo(2400, 2);
  });

  it("loyer saisi prioritaire ; 1er loyer majoré", () => {
    const fc = buildFinCalc(scenario({ creditsBaux: [creditBail({ loyerHT: 800, premierLoyer: 5000 })] }), DATE_DEMARRAGE);
    expect(fc.creditBail.y1).toBeCloseTo(5000 + 11 * 800, 2);
  });

  it("levée d'option : immobilisation en fin de contrat", () => {
    const data = scenario({ creditsBaux: [creditBail({ duree: 24, valeurResiduelle: 2000 })] });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    const brut = (k: (typeof YK)[number]) =>
      buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === "immo_corp_brute")?.values[k].amount ?? 0;
    expect(brut("y2")).toBeCloseTo(0, 2);
    expect(brut("y3")).toBeCloseTo(2000, 2); // option levée le 01/01/2028
  });

  it("cession d'une immobilisation du prévisionnel : sortie du bilan", () => {
    const data = scenario({ immobilisations: [IMMO_CEDEE], cessionsImmobilisations: [cession()] });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    const nette = (k: (typeof YK)[number]) =>
      buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === "immo_corp_nette")?.values[k].amount ?? 0;
    expect(nette("y1")).toBeCloseTo(12000 - 2200, 2);
    expect(nette("y2")).toBeCloseTo(0, 2);
  });
});

// ── 2 sexies. Prêts, capital, régularisations (C1) ─────────────────────────

describe("Prêts accordés", () => {
  it("intérêts en produits financiers, encours en immobilisation financière", () => {
    const data = scenario({ prets: [pret()] });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    // Référence : 12 000 € à 5 %/12 sur 24 mois, 1re échéance le 01/04/2026 → 9 échéances en Y1
    const t = 0.05 / 12;
    const a = (12000 * t) / (1 - Math.pow(1 + t, -24));
    let crd = 12000, interetsY1 = 0;
    for (let k = 1; k <= 9; k++) { const i = crd * t; interetsY1 += i; crd -= a - i; }
    expect(fc.interetsPrets.y1).toBeCloseTo(interetsY1, 2);
    const brutFin = buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === "immo_fin_brute")?.values.y1.amount ?? 0;
    expect(brutFin).toBeCloseTo(crd, 2);
  });
});

describe("Opérations sur le capital", () => {
  const v = (data: ScenarioFinData, key: string, k: (typeof YK)[number]) => {
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    return buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === key)?.values[k].amount ?? 0;
  };

  it("réduction de capital : capital et trésorerie diminuent à la date saisie", () => {
    const data = scenario({ operationsCapital: [operationCapital()] });
    expect(v(SCENARIO_CREATION, "capital_social", "y2") - v(data, "capital_social", "y2")).toBeCloseTo(5000, 2);
    const { dec } = soldePlan(data);
    expect(dec.decReductionCapital.y2[5]).toBeCloseTo(5000, 2); // juin 2027
  });

  it("incorporation de réserves : capital ↑, réserves ↓, capitaux propres inchangés", () => {
    const data = scenario({ operationsCapital: [operationCapital({ type: "AUGMENTATION_INCORPORATION", montantN1: 3000 })] });
    expect(v(data, "capital_social", "y2") - v(SCENARIO_CREATION, "capital_social", "y2")).toBeCloseTo(3000, 2);
    expect(v(data, "report_a_nouveau", "y2") - v(SCENARIO_CREATION, "report_a_nouveau", "y2")).toBeCloseTo(-3000, 2);
    expect(v(data, "capitaux_propres", "y2")).toBeCloseTo(v(SCENARIO_CREATION, "capitaux_propres", "y2"), 2);
  });
});

describe("Régularisations de fin d'exercice", () => {
  const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);

  it("CCA : charges externes corrigées de la variation, solde à l'actif", () => {
    const data = scenario({ chargesBilan: [chargeBilan()] });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    expect(fc.chargesExternes.y1 - base.chargesExternes.y1).toBeCloseTo(-1200, 2);
    expect(fc.chargesExternes.y2 - base.chargesExternes.y2).toBeCloseTo(1200, 2);
    expect(buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === "charges_constatees_avance")?.values.y1.amount).toBeCloseTo(1200, 2);
  });

  it("CAP de personnel : charge de l'exercice, dette au passif", () => {
    const data = scenario({ chargesBilan: [chargeBilan({ type: "CHARGE_A_PAYER", nature: "PERSONNEL", montantN: 2000, montantN1: 2000 })] });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    expect(fc.chargesPersonnel.total.y1 - base.chargesPersonnel.total.y1).toBeCloseTo(2000, 2);
    expect(fc.chargesPersonnel.total.y2 - base.chargesPersonnel.total.y2).toBeCloseTo(0, 2);
  });

  it("PCA : chiffre d'affaires reporté sur l'exercice suivant", () => {
    const fc = buildFinCalc(scenario({ produitsConstatesAvance: [pca()] }), DATE_DEMARRAGE);
    expect(fc.ca.y1 - base.ca.y1).toBeCloseTo(-3000, 2);
    expect(fc.ca.y2 - base.ca.y2).toBeCloseTo(3000, 2);
  });
});

// ── 3. Plan de trésorerie = bilan ────────────────────────────────────────────

const PARAMS = SCENARIO_CREATION.scenario.parametres as Record<string, unknown>;

const CAS_COHERENTS: Record<string, ScenarioFinData> = {
  "scénario de référence": SCENARIO_CREATION,
  "délai client 60 jours": scenario({ activites: [{ ...ACTIVITE_CREATION, reglementClients: 60 }] }),
  "emprunt amortissable": scenario({ emprunts: [emprunt()] }),
  "emprunt avec différé total": scenario({ emprunts: [emprunt({ typeDiffere: "TOTAL", dureeDiffereEnMois: 12 })] }),
  "emprunt avec différé partiel": scenario({ emprunts: [emprunt({ typeDiffere: "PARTIEL", dureeDiffereEnMois: 6 })] }),
  "emprunt avec frais de dossier et assurance": scenario({ emprunts: [emprunt({ fraisDossier: 1000, tauxAssurance: 0.36 })] }),
  "emprunt in fine": scenario({ emprunts: [emprunt({ typeEmprunt: "IN_FINE" } as Partial<ParamsEcheancier>)] }),
  "activité commissionnée": scenario({ activiteCommissions: [commission()] }),
  "activité commissionnée, reversement à 60 jours": scenario({ activiteCommissions: [commission({ reglementFournisseurs: 60 })] }),
  "apport en capital": scenario({
    apports: [{ id: "a", libelle: "Capital", type: "CAPITAL", montant: 10000, dateApport: new Date("2026-01-01"), hypothese: "COMMUNE" }],
  }),
  "immobilisation (TVA récupérable)": scenario({
    immobilisations: [{
      id: "i", libelle: "Four", nature: "CORPOREL", actif: true, hypothese: "COMMUNE", montantHT: 12000,
      dureeAmortissement: 3, dateAcquisition: new Date("2026-07-15"), modeAmortissement: "LINEAIRE",
      tauxTVA: 20, typeTva: "RECUPERABLE", lignesAmortissement: [],
    }],
  }),
  "salarié": SCENARIO_CREATION_SALARIE,
  "services extérieurs": scenario({ services: [ligne({ montantN: 12000, montantN1: 12000, montantN2: 12000, frequence: "MENSUELLE", tauxTVA: 20, detailCalc: null })] }),
  "subvention d'exploitation": scenario({ subventionsExploitation: [ligne()] }),
  "provision": scenario({ provisions: [ligne()] }),
  "franchise de TVA": scenario({ scenario: { id: "s", parametres: { ...PARAMS, regimeTVA: "FRANCHISE" } } }),
  "TVA trimestrielle": scenario({ scenario: { id: "s", parametres: { ...PARAMS, periodiciteDeclarationTVA: "trimestriel" } } }),
  // C2 — autres produits et charges datés
  "produits financiers": scenario({ financiersProduits: [ligne()] }),
  "produits exceptionnels datés avec TVA": scenario({
    exceptionnelsProduits: [ligne({ dateN: "2026-06-10", dateN1: "2027-03-01", dateN2: "2028-11-20", tauxTVA: 20, typeTVA: "FACTURATION" })],
  }),
  "transferts de charges": scenario({ transfertsProduits: [ligne()] }),
  "autres produits de gestion courante": scenario({ gestionCouranteProduits: [ligne({ tauxTVA: 20, typeTVA: "ENCAISSEMENT" })] }),
  "charges financières hors emprunts": scenario({ chargesFinancieres: [ligne()] }),
  "charges exceptionnelles datées avec TVA": scenario({
    chargesExceptionnelles: [ligne({ dateN: "2026-09-05", tauxTVA: 20, typeTVA: "FACTURATION" })],
  }),
  "charges de gestion courante, TVA non récupérable": scenario({
    chargesGestionCourante: [ligne({ tauxTVA: 20, typeTVA: "NON_RECUPERABLE" })],
  }),
  "activité désactivée": scenario({ activites: [ACTIVITE_CREATION, { ...ACTIVITE_CREATION, id: "off", actif: false }] }),
  // I4 — créances et dettes avec saisonnalité et délai > 30 jours
  "pic de ventes en novembre, clients à 45 jours": scenario({
    activites: [{ ...ACTIVITE_CREATION, reglementClients: 45, saisonnaliteCA: SAISON_NOVEMBRE }],
  }),
  "achats saisonniers, fournisseurs à 75 jours": scenario({
    activites: [{ ...ACTIVITE_CREATION, reglementFournisseurs: 75, saisonnaliteAchats: SAISON_NOVEMBRE }],
  }),
  "charge trimestrielle réglée à 60 jours": scenario({
    services: [ligne({ montantN: 12000, montantN1: 12000, montantN2: 12000, frequence: "TRIMESTRIELLE", moisPaiement: 2, tauxTVA: 20, delaiReglement: 60, detailCalc: null })],
  }),
  // I5 — TVA des immobilisations
  "immobilisation à TVA non récupérable": scenario({ immobilisations: [immo({ typeTva: "NON_RECUPERABLE" })] }),
  "immobilisation exonérée de TVA": scenario({ immobilisations: [immo({ typeTva: "EXONEREE" })] }),
  // I6 / I7 — actifs sans décaissement
  "production immobilisée": scenario({
    productionsImmobilisees: [{ id: "p", libelle: "Agencement réalisé en interne", hypothese: "COMMUNE", actif: true, montant: 8000, date: "2026-06-01" }],
  }),
  "apport en nature": scenario({ apports: [APPORT_NATURE] }),
  // C1 — cessions et crédit-bail
  "cession d'une immobilisation du prévisionnel": scenario({ immobilisations: [IMMO_CEDEE], cessionsImmobilisations: [cession()] }),
  "cession avec TVA d'un actif antérieur": scenario({
    cessionsImmobilisations: [cession({ libelle: "Ancien véhicule", prixAchat: 20000, dejaAmortie: 15000, prixVente: 8000, tauxTVA: 20 })],
  }),
  "crédit-bail, loyer calculé avec intérêts": scenario({ creditsBaux: [creditBail({ taux: 5, valeurResiduelle: 1500 })] }),
  "crédit-bail trimestriel avec 1er loyer majoré et levée d'option": scenario({
    creditsBaux: [creditBail({ periodicite: "TRIMESTRIEL", duree: 24, premierLoyer: 6000, taux: 4, valeurResiduelle: 2000 })],
  }),
  // C1 — prêts, capital, régularisations
  "prêt accordé mensuel": scenario({ prets: [pret()] }),
  "prêt accordé trimestriel sans intérêt": scenario({ prets: [pret({ taux: 0, periodicite: "TRIMESTRIELLE", dureeMois: 36 })] }),
  "réduction de capital": scenario({ operationsCapital: [operationCapital()] }),
  "réduction de capital sans date": scenario({ operationsCapital: [operationCapital({ date: null, montantN: 2000 })] }),
  "incorporation de réserves": scenario({ operationsCapital: [operationCapital({ type: "AUGMENTATION_INCORPORATION", montantN1: 3000 })] }),
  "charges constatées d'avance et à payer": scenario({
    chargesBilan: [chargeBilan(), chargeBilan({ type: "CHARGE_A_PAYER", nature: "IMPOTS_TAXES", montantN: 800, montantN1: 900, montantN2: 1000 })],
  }),
  "produits constatés d'avance": scenario({ produitsConstatesAvance: [pca({ montantN1: 1500 })] }),
  // I1 à I3 — exercices courts / longs, calendrier de l'IS
  "1er exercice de 4 mois, charge trimestrielle et emprunt": exercices(4, {
    emprunts: [emprunt({ dateDéblocage: "2026-09-15" })],
    services: [ligne({ montantN: 1200, montantN1: 4800, montantN2: 4800, frequence: "TRIMESTRIELLE", tauxTVA: 20, detailCalc: null })],
  }),
  "1er exercice de 18 mois": exercices(18, {
    services: [ligne({ montantN: 18000, montantN1: 12000, montantN2: 12000, frequence: "SEMESTRIELLE", tauxTVA: 20, detailCalc: null })],
  }),
  // Mineures (M1 à M10)
  "impôts et taxes sans date": scenario({ impotsTaxes: [ligne()] }),
  "impôts et taxes datés, dont un payé après la clôture": scenario({
    impotsTaxes: [ligne({ dateN: "2026-12-15", dateN1: "2028-02-15", dateN2: "2028-10-15" })],
  }),
  "charge à répartition personnalisée": scenario({
    services: [ligne({ frequence: "PERSONNALISEE", tauxTVA: 20, detailCalc: { saisonnaliteCA: { N: [0, 0, 50, 0, 0, 0, 0, 0, 50, 0, 0, 0], N1: [100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], N2: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100] } } })],
  }),
  "subvention d'investissement et immobilisation": scenario({
    immobilisations: [immo({ dateAcquisition: new Date("2026-03-01") })],
    subventions: [subvention()],
  }),
  "aide au démarrage": scenario({ subventions: [subvention({ type: "AIDE_DEMARRAGE", montant: 4000 })] }),
  "aide obtenue en décembre, encaissée l'année suivante": scenario({
    subventions: [subvention({ type: "AIDE_DEMARRAGE", dateObtention: "2026-12-01", dateEncaissement: "2027-03-01" })],
  }),
  "subvention liée à un bien cédé, encaissée l'année suivante": scenario({
    immobilisations: [IMMO_CEDEE],
    cessionsImmobilisations: [cession()],
    subventions: [subvention({ immobilisationId: IMMO_CEDEE.id, dateObtention: "2026-11-01", dateEncaissement: "2027-01-15" })],
  }),
  "franchise de TVA avec immobilisation": scenario({
    immobilisations: [immo({ dateAcquisition: new Date("2026-02-01") })],
    scenario: { ...SCENARIO_CREATION.scenario, parametres: { ...SCENARIO_CREATION.scenario.parametres, regimeTVA: "FRANCHISE" } },
  }),
  "immobilisation en dégressif": scenario({ immobilisations: [immo({ modeAmortissement: "DEGRESSIF", dureeAmortissement: 5 })] }),
  "emprunt avec assurance": scenario({ emprunts: [emprunt({ tauxAssurance: 0.36 })] }),
  // Report en arrière des déficits et dividendes
  "déficit en Y2 reporté en arrière sur Y1": scenario({
    chargesExceptionnelles: [ligne({ montantN: 0, montantN1: 250000, montantN2: 0, dateN1: "2027-06-15" })],
  }),
  "entreprise existante : déficit Y1 reporté sur l'exercice antérieur": scenario({
    parametresIS: { ...SCENARIO_CREATION.parametresIS, beneficeAnterieur: 80000 },
    chargesExceptionnelles: [ligne({ montantN: 250000, montantN1: 0, montantN2: 0, dateN: "2026-06-15" })],
  }),
  "dividendes versés": scenario({
    dividendes: [{ id: "d", libelle: "Dividendes", hypothese: "COMMUNE", actif: true, type: "DIVIDENDE",
      dateN: null, montantN: 0, dateN1: "2027-06-30", montantN1: 10000, dateN2: null, montantN2: 8000 }],
  }),
  // Lignes de l'onglet Personnel et participation
  "autres charges de personnel et remboursements de frais": scenario({
    lignesChargesPersonnel: [
      lignePerso({ type: "AUTRE", dateN: "2026-12-15", montantN: 3000, dateN1: "", montantN1: 3500 }),
      lignePerso({ type: "REMBOURSEMENT", dateN: "", montantN: 1200, montantN1: 1200, montantN2: 1200 }),
    ],
  }),
  "participation versée l'année suivante": scenario({
    lignesChargesPersonnel: [lignePerso({ type: "PARTICIPATION", montantN: 4000, montantN1: 5000, montantN2: 6000 })],
    deblocagesParticipation: [{ id: "dp", libelle: "Participation", hypothese: "COMMUNE", actif: true, type: "DEBLOCAGE_PARTICIPATION",
      dateN: null, montantN: 0, dateN1: "2027-05-31", montantN1: 4000, dateN2: "2028-05-31", montantN2: 5000 }],
  }),
  // Gérant majoritaire TNS : dividendes soumis à cotisations
  ...Object.fromEntries((["DEFINITIF", "DEBUT_ACTIVITE_FORFAIT", "FORFAIT_SANS_DIV"] as const).map((m) => [m === "FORFAIT_SANS_DIV" ? "DEBUT_ACTIVITE_FORFAIT" : m, m] as const).map(([mode, cle]) => [
    `gérant majoritaire SARL avec dividendes (${cle})`,
    scenario({
      scenario: { ...SCENARIO_CREATION.scenario, parametres: { ...SCENARIO_CREATION.scenario.parametres,
        formeJuridique: "SARL", tnsModeCalcul: mode, tnsPartCapitalGerants: 100 } },
      dirigeants: [{ id: "g", libelle: "Gérant", hypothese: "COMMUNE", actif: true, montantN: 24000, montantN1: 30000,
        montantN2: 30000, tauxFixe: 100, exonerationTNS: null }],
      cotisationsTNS: ["Allocations familiales", "Maladie-maternité", "Indemnités journalières (IJ)",
        "Retraite (base + compl) + invalidité-décès", "CSG/CRDS", "CFP (forfait PASS)"].map((libelle) => ({
        id: libelle, libelle, hypothese: "COMMUNE", actif: true, calcAuto: true, montantN: 0, montantN1: 0, montantN2: 0 })),
      dividendes: [{ id: "dv", libelle: "Dividendes", hypothese: "COMMUNE", actif: true, type: "DIVIDENDE",
        dateN: null, montantN: 0, dateN1: "2027-06-30", montantN1: cle === "FORFAIT_SANS_DIV" ? 0 : 12000, dateN2: "2028-06-30", montantN2: 12000 }],
    }),
  ])),
  // Entreprise individuelle à l'IR : prélèvements, cotisations sur le bénéfice
  ...Object.fromEntries((["DEFINITIF", "DEBUT_ACTIVITE_FORFAIT"] as const).map((mode) => [
    `entreprise individuelle à l'IR (${mode})`,
    scenario({
      isIS: false,
      scenario: { ...SCENARIO_CREATION.scenario, parametres: { ...SCENARIO_CREATION.scenario.parametres,
        regimeFiscal: "IR", formeJuridique: "EI", tnsModeCalcul: mode } },
      dirigeants: [{ id: "x", libelle: "Exploitant", hypothese: "COMMUNE", actif: true, montantN: 24000, montantN1: 30000,
        montantN2: 30000, tauxFixe: 100, exonerationTNS: null }],
      cotisationsTNS: [...["Allocations familiales", "Maladie-maternité", "Indemnités journalières (IJ)",
        "Retraite (base + compl) + invalidité-décès", "CSG/CRDS", "CFP (forfait PASS)"].map((libelle) => ({
        id: libelle, libelle, hypothese: "COMMUNE", actif: true, calcAuto: true, montantN: 0, montantN1: 0, montantN2: 0 })),
        { id: "madelin", libelle: "Madelin", hypothese: "COMMUNE", actif: true, calcAuto: false, montantN: 1200, montantN1: 1200, montantN2: 1200 }],
    }),
  ])),
  "charges et impôts désactivés": scenario({
    services: [ligne({ actif: false, frequence: "MENSUELLE", tauxTVA: 20, detailCalc: null })],
    impotsTaxes: [ligne({ actif: false, frequence: "ANNUELLE", detailCalc: null })],
    chargesExceptionnelles: [ligne({ actif: false })],
  }),
};

describe("Cohérence plan de trésorerie = bilan", () => {
  for (const [nom, data] of Object.entries(CAS_COHERENTS)) {
    it(nom, () => {
      const plan = soldePlan(data).solde;
      const { treso, equilibre } = tresoBilan(data);
      const fc = buildFinCalc(data, DATE_DEMARRAGE);
      const pf = buildPlanFinancementRows(fc.filteredData, fc).rows;
      for (const k of YK) {
        expect(equilibre[k]).toBe(true);
        expect(plan[k]).toBeCloseTo(treso[k], 0);
        // le plan de financement aboutit à la même trésorerie
        const soldePf = pf.find((r) => r.key === "solde_tresorerie")?.values[k].amount ?? 0;
        expect(soldePf).toBeCloseTo(treso[k], 0);
      }
    });
  }

  it("exercice décalé (avril)", () => {
    const date = new Date("2026-04-01");
    const data = scenario({ dateDemarrage: date, emprunts: [emprunt({ dateDéblocage: "2026-04-15" })], activiteCommissions: [commission()] });
    const plan = soldePlan(data, date).solde;
    const { treso } = tresoBilan(data, date);
    for (const k of YK) expect(plan[k]).toBeCloseTo(treso[k], 0);
  });

});
