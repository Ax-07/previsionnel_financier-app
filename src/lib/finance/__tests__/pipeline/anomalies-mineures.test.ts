/**
 * Non-régression des anomalies mineures M1 à M10 (vérification des calculs, déc. 2026).
 * Les cas « plan de trésorerie = plan de financement = bilan » correspondants
 * sont dans regressions-audit.test.ts.
 */
import { describe, it, expect } from "vitest";
import { buildFinCalc } from "@/lib/finance/calculs";
import { buildBilanRows } from "@/lib/finance/aggregations/bilan";
import { buildRatiosRows } from "@/lib/finance/aggregations/ratios";
import { buildBfrRows } from "@/lib/finance/aggregations/bfr";
import {
  distribuerAmortParExercice,
  grilleExercices,
  planAmortMensuel,
} from "@/lib/finance/calculs/amortissements";
import { calcISDetail, calcISParAnnee } from "@/lib/finance/calculs/is";
import { calculerEcheancier } from "@/lib/calcul/echeancier";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { DATE_DEMARRAGE, SCENARIO_CREATION } from "../fixtures/scenario-creation";

function scenario(overrides: Record<string, unknown>): ScenarioFinData {
  return { ...SCENARIO_CREATION, ...overrides } as unknown as ScenarioFinData;
}

function immo(o: Record<string, unknown> = {}) {
  return {
    id: "i", libelle: "Machine", nature: "CORPOREL", actif: true, hypothese: "COMMUNE", montantHT: 12000,
    dureeAmortissement: 3, dateAcquisition: "2026-07-15", modeAmortissement: "LINEAIRE",
    tauxTVA: 20, typeTva: "RECUPERABLE", lignesAmortissement: [], ...o,
  };
}

const total = (m: Map<number, number>) => [...m.values()].reduce((a, b) => a + b, 0);
const BILAN = (data: ScenarioFinData) => {
  const fc = buildFinCalc(data, DATE_DEMARRAGE);
  const rows = buildBilanRows(fc.filteredData, fc).rows;
  return { fc, v: (k: string) => rows.find((r) => r.key === k)?.values };
};

// ── M1 — linéaire au prorata des jours ───────────────────────────────────────

describe("M1 — amortissement linéaire au prorata des jours", () => {
  it("acquisition le 15/07 : 16/30 de juillet, reliquat après la fin de la durée", () => {
    const plan = planAmortMensuel(immo(), grilleExercices(2026, 0));
    const juillet = 2026 * 12 + 6;
    expect(plan.get(juillet)).toBeCloseTo((12000 / 36) * (16 / 30), 6);
    expect(plan.get(juillet + 36)).toBeCloseTo((12000 / 36) * (14 / 30), 6);
    expect(total(plan)).toBeCloseTo(12000, 6);
  });

  it("acquisition le 1er du mois : mois entier", () => {
    const plan = planAmortMensuel(immo({ dateAcquisition: "2026-07-01" }), grilleExercices(2026, 0));
    expect(plan.get(2026 * 12 + 6)).toBeCloseTo(12000 / 36, 6);
    expect(plan.size).toBe(36);
  });
});

// ── M2 — dégressif par exercice ──────────────────────────────────────────────

describe("M2 — amortissement dégressif calculé par exercice", () => {
  const deg = (o: Record<string, unknown> = {}) =>
    immo({ montantHT: 10000, dureeAmortissement: 5, modeAmortissement: "DEGRESSIF", dateAcquisition: "2026-04-01", ...o });

  it("exercice civil : 35 % au prorata de 9 mois, puis bascule en linéaire", () => {
    const d = distribuerAmortParExercice(deg(), 2026, 0);
    expect(d.y1).toBeCloseTo(10000 * 0.35 * 9 / 12, 2); // 2 625
    expect(d.y2).toBeCloseTo(7375 * 0.35, 2); // 2 581,25
    expect(d.y3).toBeCloseTo(4793.75 * 0.35, 2); // 35 % > 1/3 : encore dégressif
    // 2029 : 2 ans restants → 50 % > 35 % : bascule en linéaire
    const plan = planAmortMensuel(deg(), grilleExercices(2026, 0));
    const an = (y: number) => [...plan].filter(([m]) => Math.floor(m / 12) === y).reduce((a, [, v]) => a + v, 0);
    expect(an(2029)).toBeCloseTo((4793.75 - 1677.8125) / 2, 2);
    expect(an(2030)).toBeCloseTo((4793.75 - 1677.8125) / 2, 2);
    expect(an(2031)).toBe(0);
    expect(total(plan)).toBeCloseTo(10000, 6);
  });

  it("exercice ouvert en juillet : dotations rattachées aux exercices, pas aux années civiles", () => {
    // Acquis en avril 2026 : exercice juil. 2025 – juin 2026 (3 mois), puis Y1 = juil. 2026 – juin 2027
    const d = distribuerAmortParExercice(deg(), 2026, 6);
    expect(d.y1).toBeCloseTo((10000 - 875) * 0.35, 2);
  });

  it("exercice de 18 mois : dotation proportionnelle à la durée", () => {
    const d = distribuerAmortParExercice(deg({ dateAcquisition: "2026-01-01" }), 2026, 0, { y1: 18, y2: 12, y3: 12 });
    expect(d.y1).toBeCloseTo(10000 * 0.35 * 18 / 12, 2);
  });

  it("durée inférieure à 3 ans : non éligible, amorti en linéaire", () => {
    const plan = planAmortMensuel(deg({ dureeAmortissement: 2, dateAcquisition: "2026-01-01" }), grilleExercices(2026, 0));
    expect(plan.get(2026 * 12)).toBeCloseTo(10000 / 24, 6);
  });
});

// ── M3 — assurance emprunteur en charges externes ────────────────────────────

describe("M3 — assurance emprunteur", () => {
  it("classée en charges externes, pas en charges financières ; résultat inchangé", () => {
    const params = {
      montant: 120000, tauxAnnuel: 4, tauxAssurance: 0.36, dureeEnMois: 60, periodicite: "MENSUEL" as const,
      dateDéblocage: "2026-01-15", typeDiffere: "AUCUN" as const, dureeDiffereEnMois: 0, fraisDossier: 0,
    };
    const lignes = calculerEcheancier(params).map((l, i) => ({ id: `l${i}`, ...l }));
    const assuranceY1 = lignes
      .filter((l) => (l.moisNumero ?? 0) > 0 && new Date(l.dateEcheance).getFullYear() === 2026)
      .reduce((a, l) => a + Number(l.assuranceMois), 0);
    expect(assuranceY1).toBeGreaterThan(0);
    const emprunt = { id: "e", libelle: "Prêt", hypothese: "COMMUNE", actif: true, ...params, lignesEcheancier: lignes };
    const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const fc = buildFinCalc(scenario({ emprunts: [emprunt] }), DATE_DEMARRAGE);
    expect(fc.assuranceEmprunts.y1).toBeCloseTo(assuranceY1, 2);
    expect(fc.chargesExternes.y1 - base.chargesExternes.y1).toBeCloseTo(assuranceY1, 2);
    expect(fc.interetsEmprunts.y1 + fc.assuranceEmprunts.y1).toBeCloseTo(
      lignes
        .filter((l) => (l.moisNumero ?? 0) > 0 && new Date(l.dateEcheance).getFullYear() === 2026)
        .reduce((a, l) => a + Number(l.interesMois) + Number(l.assuranceMois), 0),
      2,
    );
  });
});

// ── M4 — limite d'imputation des déficits ────────────────────────────────────

describe("M4 — report de déficit plafonné (CGI art. 209 I)", () => {
  it("1 M€ + 50 % de l'excédent ; le surplus reste reportable", () => {
    const z = { y1: 0, y2: 0, y3: 0 };
    const is = calcISParAnnee({ y1: -3_000_000, y2: 2_000_000, y3: 1_000_000 }, z, z, null, true);
    // Y2 : imputation 1 M€ + 0,5 × 1 M€ = 1,5 M€ → base 500 000 € ; reste 1,5 M€ de déficit
    expect(is.y2).toBeCloseTo(42500 * 0.15 + (500_000 - 42500) * 0.25, 2);
    // Y3 : imputation limitée à 1 M€ → base 0
    expect(is.y3).toBe(0);
  });

  it("petit déficit : imputé en totalité", () => {
    const z = { y1: 0, y2: 0, y3: 0 };
    const is = calcISParAnnee({ y1: -50_000, y2: 80_000, y3: 0 }, z, z, null, true);
    expect(is.y2).toBeCloseTo(30_000 * 0.15, 2);
  });
});

// ── M5 — subventions et aides ────────────────────────────────────────────────

describe("M5 — subventions d'investissement et aides", () => {
  const subv = { id: "s", libelle: "Subvention", hypothese: "COMMUNE", type: "SUBVENTION_INVESTISSEMENT",
    montant: 6000, dateObtention: "2026-04-01", dateEncaissement: "2026-05-01", imposable: true };
  const machine = immo({ dateAcquisition: "2026-03-01" });
  const vehicule = immo({ id: "v", libelle: "Véhicule", montantHT: 20000, dureeAmortissement: 5, dateAcquisition: "2026-01-01" });

  it("quote-part au rythme des amortissements restant à pratiquer à l'obtention", () => {
    const { fc, v } = BILAN(scenario({ immobilisations: [machine], subventions: [subv] }));
    // Reste à amortir au 1er avril : 12 000 − 333,33 ; dotations avril → déc. : 9 × 333,33
    const qpY1 = 6000 * (9 * 12000 / 36) / (12000 - 12000 / 36);
    expect(fc.quotePartSubventions.y1).toBeCloseTo(qpY1, 2);
    expect(v("subventions_invest")?.y1.amount).toBeCloseTo(6000 - qpY1, 2);
  });

  it("subvention liée à un bien : suit l'amortissement de ce seul bien", () => {
    const fc = buildFinCalc(scenario({
      immobilisations: [machine, vehicule],
      subventions: [{ ...subv, immobilisationId: "i" }],
    }), DATE_DEMARRAGE);
    expect(fc.quotePartSubventions.y1).toBeCloseTo(6000 * (9 * 12000 / 36) / (12000 - 12000 / 36), 2);
  });

  it("bien financé cédé : le solde de la subvention est viré au résultat", () => {
    const cession = { id: "c", libelle: "Machine", nature: "CORPOREL", hypothese: "COMMUNE", actif: true,
      dateCession: "2027-06-15", prixVente: 5000, tauxTVA: 20, prixAchat: 0, dejaAmortie: 0 };
    const fc = buildFinCalc(scenario({
      immobilisations: [machine], cessionsImmobilisations: [cession], subventions: [{ ...subv, immobilisationId: "i" }],
    }), DATE_DEMARRAGE);
    expect(fc.quotePartSubventions.y1 + fc.quotePartSubventions.y2).toBeCloseTo(6000, 2);
    expect(fc.quotePartSubventions.y3).toBe(0);
  });

  it("la quote-part n'entre pas dans la CAF", () => {
    const sans = buildFinCalc(scenario({ immobilisations: [machine] }), DATE_DEMARRAGE);
    const avec = buildFinCalc(scenario({ immobilisations: [machine], subventions: [subv] }), DATE_DEMARRAGE);
    // seul l'IS supplémentaire sur la quote-part réduit la CAF
    expect(avec.caf.y1 - sans.caf.y1).toBeCloseTo(-(avec.isParAnnee.y1 - sans.isParAnnee.y1), 2);
  });

  it("obtenue en décembre, encaissée en février : subvention à recevoir au bilan", () => {
    const { v } = BILAN(scenario({
      immobilisations: [machine], subventions: [{ ...subv, dateObtention: "2026-12-10", dateEncaissement: "2027-02-10" }],
    }));
    expect(v("subventions_a_recevoir")?.y1.amount).toBeCloseTo(6000, 2);
    expect(v("subventions_a_recevoir")?.y2.amount ?? 0).toBe(0);
    expect(v("total_actif")?.y1.amount).toBeCloseTo(v("total_passif")?.y1.amount ?? 0, 2);
  });

  it("aide au démarrage : subvention d'exploitation dans l'EBE à son obtention", () => {
    const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const fc = buildFinCalc(scenario({ subventions: [{ ...subv, type: "AIDE_DEMARRAGE" }] }), DATE_DEMARRAGE);
    expect(fc.aidesSubventions.y1).toBeCloseTo(6000, 2);
    expect(fc.ebe.y1 - base.ebe.y1).toBeCloseTo(6000, 2);
    expect(fc.monthlyCalc.aidesSubventions.y1[3]).toBeCloseTo(6000, 2); // avril
  });
});

// ── Franchise en base de TVA ─────────────────────────────────────────────────

describe("Franchise en base de TVA", () => {
  it("immobilisation inscrite, amortie et payée TTC", () => {
    const franchise = scenario({
      immobilisations: [immo({ dateAcquisition: "2026-01-01" })],
      scenario: { ...SCENARIO_CREATION.scenario, parametres: { ...SCENARIO_CREATION.scenario.parametres, regimeTVA: "FRANCHISE" } },
    });
    const fc = buildFinCalc(franchise, DATE_DEMARRAGE);
    expect(fc.dotationsAmort.y1).toBeCloseTo(14400 / 3, 2);
  });
});

// ── M6 — fréquence personnalisée ─────────────────────────────────────────────

describe("M6 — fréquence personnalisée", () => {
  it("le compte de résultat suit la répartition saisie, comme la trésorerie", () => {
    const fc = buildFinCalc(scenario({
      services: [{ id: "c", libelle: "Entretien", hypothese: "COMMUNE", actif: true, montantN: 6000, montantN1: 0, montantN2: 0,
        frequence: "PERSONNALISEE", tauxTVA: 20,
        detailCalc: { saisonnaliteCA: { N: [0, 0, 50, 0, 0, 0, 0, 0, 50, 0, 0, 0] } } }],
    }), DATE_DEMARRAGE);
    expect(fc.monthlyCalc.services.y1[2]).toBeCloseTo(3000, 2);
    expect(fc.monthlyCalc.services.y1[0]).toBe(0);
  });
});

// ── M7 — ratios ──────────────────────────────────────────────────────────────

describe("M7 — délais des ratios", () => {
  it("délai fournisseurs : dettes TTC / achats TTC ≈ délai saisi (30 jours)", () => {
    const fc = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const row = buildRatiosRows(fc.filteredData, fc).rows.find((r) => r.key === "delai_fournisseurs");
    expect(row?.values.y2.value).toBeCloseTo(30.4, 0);
  });
});

// ── M9 — stock initial ───────────────────────────────────────────────────────

describe("M9 — stock initial constitué à l'ouverture", () => {
  it("le stock de 30 jours est acheté dès le 1er mois", () => {
    const fc = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    // 180 000 € × 40 % d'achats consommés / 12 = 6 000 €/mois → 30 jours = 6 000 €
    expect(fc.monthlyCalc.stockFinal.y1[0]).toBeCloseTo(6000, 2);
    expect(fc.monthlyCalc.achatsEffectues.y1[0]).toBeCloseTo(12000, 2);
  });
});

// ── Tableau du BFR : les lignes affichées se réconcilient avec les totaux ──────

describe("Tableau du BFR", () => {
  it("la somme des lignes de besoins et de ressources égale les totaux", () => {
    const data = scenario({
      activites: [{ ...SCENARIO_CREATION.activites[0], reglementClients: 45 }],
      subventions: [{ id: "s", libelle: "Aide", hypothese: "COMMUNE", type: "AIDE_DEMARRAGE", montant: 3000,
        dateObtention: "2026-12-01", dateEncaissement: "2027-02-01", imposable: true }],
      chargesBilan: [{ id: "cb", libelle: "Assurance", hypothese: "COMMUNE", actif: true, type: "CHARGE_CONSTATEE_AVANCE",
        nature: "CHARGES_EXTERNES", montantN: 1200, montantN1: 0, montantN2: 0 }],
    });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    const rows = buildBfrRows(fc.filteredData, fc).rows;
    const val = (k: string) => rows.find((r) => r.key === k)?.values.y1.amount ?? 0;
    const besoins = ["stocks", "credit_tva", "creances_clients", "subventions_a_recevoir", "charges_constatees_avance"];
    expect(besoins.reduce((a, k) => a + val(k), 0)).toBeCloseTo(val("total_besoins"), 2);
    expect(val("subventions_a_recevoir")).toBeCloseTo(3000, 2);
    expect(val("creances_clients")).toBeGreaterThan(0);
  });
});

// ── Report en arrière des déficits (CGI art. 220 quinquies) ──────────────────

describe("Report en arrière des déficits", () => {
  const z = { y1: 0, y2: 0, y3: 0 };
  const res = { y1: 100_000, y2: -60_000, y3: 50_000 };

  it("créance = IS payé sur le bénéfice précédent, d'abord sur la part à 25 %", () => {
    const d = calcISDetail(res, z, z, null, true);
    expect(d.is.y1).toBeCloseTo(42_500 * 0.15 + 57_500 * 0.25, 2); // 20 750
    expect(d.carryBack.y2).toBeCloseTo(57_500 * 0.25 + 2_500 * 0.15, 2); // 14 750
    // Y3 : IS 8 250 réglé par la créance, aucun déficit reporté en avant
    expect(d.is.y3).toBeCloseTo(42_500 * 0.15 + 7_500 * 0.25, 2);
    expect(d.imputationCarryBack.y3).toBeCloseTo(d.is.y3, 2);
    expect(d.isAPayer.y3).toBe(0);
    expect(d.creanceCarryBack.y3).toBeCloseTo(14_750 - 8_250, 2);
  });

  it("bénéfice distribué exclu du bénéfice d'imputation", () => {
    const d = calcISDetail(res, z, z, null, true, undefined, { y1: 40_000, y2: 0, y3: 0 });
    expect(d.carryBack.y2).toBeCloseTo(57_500 * 0.6 * 0.25 + 42_500 * 0.6 * 0.15, 2);
  });

  it("option désactivée : déficit reporté en avant", () => {
    const params = { carryBackEnabled: false } as unknown as Parameters<typeof calcISDetail>[3];
    const d = calcISDetail(res, z, z, params, true);
    expect(d.carryBack.y2).toBe(0);
    expect(d.is.y3).toBe(0); // 50 000 − 60 000 de déficit
  });

  it("entreprise existante : 1er exercice déficitaire reporté sur le bénéfice antérieur saisi", () => {
    const params = { beneficeAnterieur: 30_000 } as unknown as Parameters<typeof calcISDetail>[3];
    const d = calcISDetail({ y1: -50_000, y2: 40_000, y3: 0 }, z, z, params, true);
    expect(d.carryBack.y1).toBeCloseTo(30_000 * 0.15, 2);
    // 20 000 de déficit restant reporté en avant sur Y2
    expect(d.is.y2).toBeCloseTo(20_000 * 0.15, 2);
  });

  it("dans les états : produit au compte de résultat, créance au bilan", () => {
    const data = scenario({
      chargesExceptionnelles: [{ id: "x", libelle: "Sinistre", hypothese: "COMMUNE", actif: true,
        montantN: 0, montantN1: 250_000, montantN2: 0, dateN1: "2027-06-15" }],
    });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    expect(fc.carryBack.y2).toBeGreaterThan(0);
    expect(fc.carryBack.y2).toBeLessThanOrEqual(fc.isParAnnee.y1 + 1e-6);
    const rows = buildBilanRows(fc.filteredData, fc).rows;
    const creance = rows.find((r) => r.key === "creance_carry_back")?.values.y2.amount ?? 0;
    expect(creance).toBeCloseTo(fc.creanceCarryBack.y2, 2);
    expect(fc.resNet.y2).toBeCloseTo(fc.resCourant.y2 + fc.resExcep.y2 - fc.isParAnnee.y2 + fc.carryBack.y2, 2);
  });
});

// ── Onglet Personnel : autres charges, remboursements, participation ─────────

describe("Autres charges de personnel, remboursements de frais et participation", () => {
  const ligne = (o: Record<string, unknown>) => ({ id: `lp-${Math.random()}`, libelle: "x", hypothese: "COMMUNE", actif: true,
    calcAuto: false, dateN: "", montantN: 0, dateN1: "", montantN1: 0, dateN2: "", montantN2: 0, ...o });
  const base = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);

  it("autres charges en charges de personnel, remboursements en charges externes", () => {
    const fc = buildFinCalc(scenario({
      lignesChargesPersonnel: [ligne({ type: "AUTRE", montantN: 3000 }), ligne({ type: "REMBOURSEMENT", montantN: 1200 })],
    }), DATE_DEMARRAGE);
    expect(fc.chargesPersonnel.total.y1 - base.chargesPersonnel.total.y1).toBeCloseTo(3000, 2);
    expect(fc.chargesExternes.y1 - base.chargesExternes.y1).toBeCloseTo(1200, 2);
  });

  it("participation : après le résultat exceptionnel, déductible l'exercice suivant, dette jusqu'au versement", () => {
    const data = scenario({
      lignesChargesPersonnel: [ligne({ type: "PARTICIPATION", montantN: 4000 })],
      deblocagesParticipation: [{ id: "d", libelle: "v", hypothese: "COMMUNE", actif: true, type: "DEBLOCAGE_PARTICIPATION",
        dateN: null, montantN: 0, dateN1: "2027-05-31", montantN1: 4000, dateN2: null, montantN2: 0 }],
    });
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    expect(fc.resCourant.y1).toBeCloseTo(base.resCourant.y1, 2);
    expect(fc.resNet.y1).toBeCloseTo(fc.resCourant.y1 + fc.resExcep.y1 - 4000 - fc.isParAnnee.y1, 2);
    expect(fc.isParAnnee.y1).toBeCloseTo(base.isParAnnee.y1, 2); // non déductible en N
    expect(fc.isParAnnee.y2).toBeLessThan(base.isParAnnee.y2); // déduite en N+1
    const v = (k: string, yk: "y1" | "y2") => buildBilanRows(fc.filteredData, fc).rows.find((r) => r.key === k)?.values[yk].amount ?? 0;
    expect(v("dette_participation", "y1")).toBeCloseTo(4000, 2);
    expect(v("dette_participation", "y2")).toBeCloseTo(0, 2);
  });
});
