/**
 * CSG-CRDS des travailleurs indépendants : réforme de l'assiette unique (2026).
 * Même assiette que les cotisations : revenu brut − abattement de 26 % (borné),
 * sans réintégration des cotisations.
 */
import { describe, it, expect } from "vitest";
import { calculerMontantsTNS, PASS_2026 } from "@/lib/calcul/taux-tns";

const lignes = (brut: number) =>
  calculerMontantsTNS(brut, 0, 0, "commerce", false, 360, 360, 360, "DEFINITIF").map((l) => l.montantN);

describe("CSG-CRDS TNS — assiette unique", () => {
  it.each([30_000, 50_000, 80_000])("revenu brut %i € : 9,7 % de (brut − 26 %)", (brut) => {
    const assiette = brut * 0.74;
    const l = lignes(brut);
    // ligne 5 : CSG non déductible + CRDS (2,9 %)
    expect(l[5]).toBeCloseTo(assiette * 0.029, 0);
    // ligne 4 : CSG déductible (6,8 %) + CFP ; la CFP ne dépend pas du revenu
    const cfp = lignes(brut)[4]! - assiette * 0.068;
    expect(l[4]! + l[5]! - cfp).toBeCloseTo(assiette * 0.097, 0);
  });

  it("la CFP est indépendante du revenu (aucune CSG cachée dans la ligne 4)", () => {
    const cfp = (brut: number) => lignes(brut)[4]! - brut * 0.74 * 0.068;
    expect(cfp(30_000)).toBeCloseTo(cfp(80_000), 0);
  });

  it("abattement plafonné à 130 % du PASS pour les hauts revenus", () => {
    const brut = 400_000;
    const assiette = brut - 1.3 * PASS_2026;
    expect(lignes(brut)[5]).toBeCloseTo(assiette * 0.029, 0);
  });
});

// ── Moteur : montants automatiques recalculés, jamais les montants enregistrés ──

import { buildFinCalc } from "@/lib/finance/calculs";
import { montantsAutoTNS } from "@/lib/calcul/taux-tns";
import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { DATE_DEMARRAGE, SCENARIO_CREATION } from "../fixtures/scenario-creation";

describe("Cotisations TNS en calcul automatique dans le moteur", () => {
  it("les montants périmés enregistrés sont remplacés par le calcul aux règles 2026", () => {
    const dirigeant = { id: "d", libelle: "Gérant", hypothese: "COMMUNE", actif: true, montantN: 40_000, montantN1: 40_000,
      montantN2: 40_000, tauxFixe: 100, exonerationTNS: null };
    const ligne = (libelle: string) => ({ id: libelle, libelle, hypothese: "COMMUNE", actif: true, calcAuto: true,
      montantN: 99_999, montantN1: 99_999, montantN2: 99_999 });
    const libelles = ["Allocations familiales", "Maladie-maternité", "Indemnités journalières (IJ)",
      "Retraite (base + compl) + invalidité-décès", "CSG/CRDS", "CFP (forfait PASS)"];
    const data = { ...SCENARIO_CREATION, dirigeants: [dirigeant], cotisationsTNS: libelles.map(ligne) } as unknown as ScenarioFinData;
    const fc = buildFinCalc(data, DATE_DEMARRAGE);
    const auto = montantsAutoTNS([{ ...dirigeant, exonerationTNS: undefined }], "commerce").lignes;
    const attendu = [0, 1, 2, 3, 6, 7].reduce((s, i) => s + auto[i]!.montantN, 0);
    expect(fc.chargesPersonnel.cotisationsTNSTotal.y1).toBeCloseTo(attendu, 0);
    // CSG-CRDS = 9,7 % du revenu brut abattu de 26 %
    expect(auto[6]!.montantN).toBeCloseTo(montantsAutoTNS([{ ...dirigeant, exonerationTNS: undefined }], "commerce").bruts.brutN * 0.74 * 0.097, 0);
  });
});

// ── Dividendes du gérant majoritaire soumis à cotisations (règle des 10 %) ─────

describe("Dividendes du gérant majoritaire de SARL", () => {
  const dirigeant = { id: "d", libelle: "Gérant", hypothese: "COMMUNE", actif: true, montantN: 30_000, montantN1: 30_000,
    montantN2: 30_000, tauxFixe: 100, exonerationTNS: null };
  const libelles = ["Allocations familiales", "Maladie-maternité", "Indemnités journalières (IJ)",
    "Retraite (base + compl) + invalidité-décès", "CSG/CRDS", "CFP (forfait PASS)"];
  const lignesTNS = libelles.map((libelle) => ({ id: libelle, libelle, hypothese: "COMMUNE", actif: true, calcAuto: true,
    montantN: 0, montantN1: 0, montantN2: 0 }));
  const dividendes = [{ id: "div", libelle: "Dividendes", hypothese: "COMMUNE", actif: true, type: "DIVIDENDE",
    dateN: null, montantN: 0, dateN1: "2027-06-30", montantN1: 10_000, dateN2: null, montantN2: 0 }];
  const apports = [{ id: "a", libelle: "Capital", type: "CAPITAL", montant: 5_000, dateApport: "2026-01-01", hypothese: "COMMUNE" }];
  const build = (forme: string, part = 100) => buildFinCalc({
    ...SCENARIO_CREATION,
    scenario: { ...SCENARIO_CREATION.scenario, parametres: { ...SCENARIO_CREATION.scenario.parametres, formeJuridique: forme, tnsPartCapitalGerants: part } },
    dirigeants: [dirigeant], cotisationsTNS: lignesTNS, dividendes, apports,
  } as unknown as ScenarioFinData, DATE_DEMARRAGE);
  const total = (D: number) => {
    const l = montantsAutoTNS([{ ...dirigeant, exonerationTNS: undefined }], "commerce", { N: 0, N1: D, N2: 0 }).lignes;
    return [0, 1, 2, 3, 6, 7].reduce((s, i) => s + l[i]!.montantN1, 0);
  };

  it("SARL : la part des dividendes au-delà de 10 % du capital entre dans le revenu", () => {
    // 10 000 − 10 % × 5 000 = 9 500 € soumis
    expect(build("SARL").chargesPersonnel.cotisationsTNSTotal.y2).toBeCloseTo(total(9_500), 0);
    expect(total(9_500)).toBeGreaterThan(total(0));
  });

  it("gérant détenant 60 % : 60 % des dividendes, seuil sur 60 % du capital", () => {
    expect(build("SARL", 60).chargesPersonnel.cotisationsTNSTotal.y2).toBeCloseTo(total(6_000 - 300), 0);
  });

  it("SAS : pas de cotisations sur les dividendes", () => {
    expect(build("SAS").chargesPersonnel.cotisationsTNSTotal.y2).toBeCloseTo(total(0), 0);
  });
});

// ── Entreprise individuelle à l'IR ────────────────────────────────────────────

describe("Entreprise individuelle à l'IR", () => {
  const libelles = ["Allocations familiales", "Maladie-maternité", "Indemnités journalières (IJ)",
    "Retraite (base + compl) + invalidité-décès", "CSG/CRDS", "CFP (forfait PASS)"];
  const data = {
    ...SCENARIO_CREATION,
    isIS: false,
    scenario: { ...SCENARIO_CREATION.scenario, parametres: { ...SCENARIO_CREATION.scenario.parametres, regimeFiscal: "IR", formeJuridique: "EI" } },
    dirigeants: [{ id: "x", libelle: "Exploitant", hypothese: "COMMUNE", actif: true, montantN: 24_000, montantN1: 24_000,
      montantN2: 24_000, tauxFixe: 100, exonerationTNS: null }],
    cotisationsTNS: libelles.map((libelle) => ({ id: libelle, libelle, hypothese: "COMMUNE", actif: true, calcAuto: true,
      montantN: 0, montantN1: 0, montantN2: 0 })),
  } as unknown as ScenarioFinData;
  const fc = buildFinCalc(data, DATE_DEMARRAGE);

  it("la rémunération de l'exploitant n'est pas une charge : ce sont des prélèvements", () => {
    expect(fc.chargesPersonnel.remuDirigeant.y1).toBe(0);
    expect(fc.prelevementsExploitant.y1).toBeCloseTo(24_000, 2);
  });

  it("cotisations calculées sur le bénéfice avant cotisations (revenu brut), abattu de 26 %", () => {
    const brut = fc.filteredData.tnsRevenuBrut!.N;
    // revenu brut = résultat + cotisations TNS de l'exercice
    expect(brut).toBeCloseTo(fc.resCourant.y1 + fc.resExcep.y1 + fc.chargesPersonnel.cotisationsTNSTotal.y1, 0);
    const csg = fc.filteredData.cotisationsTNS.find((r) => r.libelle === "CSG/CRDS")!;
    expect(Number(csg.montantN)).toBeCloseTo(brut * 0.74 * 0.097, 0);
  });
});
