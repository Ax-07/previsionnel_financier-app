import type { YearKey } from "@/lib/finance/utils";
import type { FinCalcResult } from "@/lib/finance/calculs";
import type { CRNode } from "./types";
import type { DrilldownRows } from "./drilldown";
import { mkVal, pct, makeNodeBuilder, buildChildNodes } from "../helpers/shared-helpers";
import type { CRChildRow } from "./helpers";

// ── Helper : vrai si au moins un exercice est non nul ─────────────────────────
function nonZero(vals: Record<YearKey, number>): boolean {
  return vals.y1 !== 0 || vals.y2 !== 0 || vals.y3 !== 0;
}

// ── Agrégats dérivés (display-only ou dépendants de DrilldownRows) ─────────────
function deriveAggregates(fc: FinCalcResult, rows: DrilldownRows) {
  return {
    varStockDisplay: { y1: -fc.varStock.y1, y2: -fc.varStock.y2, y3: -fc.varStock.y3 },
    produitsExcep: {
      y1: rows.prodExcepRows.reduce((s, r) => s + r.montantN, 0),
      y2: rows.prodExcepRows.reduce((s, r) => s + r.montantN1, 0),
      y3: rows.prodExcepRows.reduce((s, r) => s + r.montantN2, 0),
    },
    chargesExcep: {
      y1: rows.chargesExcepRows.reduce((s, r) => s + r.montantN, 0),
      y2: rows.chargesExcepRows.reduce((s, r) => s + r.montantN1, 0),
      y3: rows.chargesExcepRows.reduce((s, r) => s + r.montantN2, 0),
    },
  };
}

// ── Libellés français par typeActivite (ordre PCG) ───────────────────────────
const CA_TYPE_ORDER = ["PRODUCTION_VENDUE", "PRESTATION_SERVICES", "VENTE_MARCHANDISES"] as const;
type CAType = (typeof CA_TYPE_ORDER)[number];

const CA_TYPE_LABELS: Record<CAType, string> = {
  PRODUCTION_VENDUE: "Production vendue",
  PRESTATION_SERVICES: "Prestations de services",
  VENTE_MARCHANDISES: "Ventes de marchandises",
};

// ── Groupement des lignes CA par type d'activité ──────────────────────────────
function groupCaByType(caRows: DrilldownRows["caRows"]) {
  const grouped = new Map<CAType, typeof caRows>();
  for (const type of CA_TYPE_ORDER) {
    grouped.set(type, []);
  }
  for (const row of caRows) {
    const rawType = (row.typeActivite ?? "PRESTATION_SERVICES") as string;
    const type: CAType = (CA_TYPE_ORDER as readonly string[]).includes(rawType)
      ? (rawType as CAType)
      : "PRESTATION_SERVICES";
    grouped.get(type)!.push(row);
  }
  return CA_TYPE_ORDER.map((type) => {
    const rows = grouped.get(type)!;
    const subtotal = {
      y1: rows.reduce((s, r) => s + r.montantN, 0),
      y2: rows.reduce((s, r) => s + r.montantN1, 0),
      y3: rows.reduce((s, r) => s + r.montantN2, 0),
    };
    return { type, label: CA_TYPE_LABELS[type], rows, subtotal };
  }).filter((g) => g.rows.length > 0);
}

// ── Constructeur de l'arbre de nœuds ─────────────────────────────────────────

/**
 * Construit l'arbre `CRNode[]` du compte de résultat à partir des agrégats
 * financiers (`fc`) et des lignes de drill-down (`rows`).
 * Fonction pure, testable indépendamment de la couche serveur.
 */
export function buildCRTree(
  fc: FinCalcResult,
  rows: DrilldownRows,
  isIS: boolean,
): CRNode[] {
  const ca = fc.ca;
  const node = makeNodeBuilder<CRNode>(ca);
  const childNodes = <TRow extends CRChildRow>(rows: TRow[], key: string) =>
    buildChildNodes<TRow, CRNode>(rows, key, ca, (r) => r.actif !== false);
  const agg = deriveAggregates(fc, rows);
  const caGroups = groupCaByType(rows.caRows);

  const {
    commissionRows,
    reprisesRows,
    achatsRows,
    fournituresRows,
    servicesRows,
    impotsRows,
    salaireRows,
    dirigeantRows,
    cotisationsRows,
    taxesSalairesRows,
    dotationsParImmoData,
    dotParNature,
    dotCorporel,
    dotIncorporel,
    dotFinancier,
    interetsParEmprunt,
    fraisDossierParEmprunt,
    autresChargesFinRows,
    provisionsRows,
    chargesGestionRows,
    prodFinRows,
    prodExcepRows,
    chargesExcepRows,
  } = rows;

  return [
    // ── PRODUITS D'EXPLOITATION ───────────────────────────────────────────
    node("prod_expl_header", "PRODUITS D'EXPLOITATION", fc.totalProduitsExpl, "section"),

    // ── CA groupé par type d'activité ─────────────────────────────────────
    ...caGroups.map((g) =>
      node(`ca_group_${g.type}`, g.label, g.subtotal, "normal",
        g.rows.map((r) => ({
          key: `ca_group_${g.type}_child_${r.id}`,
          label: r.libelle,
          values: {
            y1: mkVal(r.montantN, pct(r.montantN, ca.y1)),
            y2: mkVal(r.montantN1, pct(r.montantN1, ca.y2)),
            y3: mkVal(r.montantN2, pct(r.montantN2, ca.y3)),
          },
          style: "normal" as const,
          hideIfZero: true,
        })),
        caGroups.length === 1 && g.rows.length === 1,
      ),
    ),

    // Commissions HT : incluses dans le chiffre d'affaires
    ...(nonZero(fc.commissionsTotal)
      ? [node("commissions", "Commissions (ventes pour compte de tiers)", fc.commissionsTotal, "normal",
        commissionRows.map((r) => ({
          key: `commission_child_${r.id}`,
          label: r.libelle,
          values: {
            y1: mkVal(r.montantN, pct(r.montantN, ca.y1)),
            y2: mkVal(r.montantN1, pct(r.montantN1, ca.y2)),
            y3: mkVal(r.montantN2, pct(r.montantN2, ca.y3)),
          },
          style: "normal" as const,
          hideIfZero: true,
        })),
        true,
      ),
      ]
      : []),

    ...(nonZero(fc.regulCA) ? [node("regul_ca", "Produits constatés d'avance (variation)", fc.regulCA, "normal", undefined, true)] : []),
    node("ca", "Chiffre d'affaires", ca, "subtotal"),

    ...(nonZero(fc.prodImmo) ? [node("prod_immo", "Productions immobilisées", fc.prodImmo, "normal", undefined, true)] : []),
    ...(nonZero(fc.subventions)
      ? [node("subventions_expl", "Subventions d'exploitation", fc.subventions, "normal",
          nonZero(fc.aidesSubventions)
            ? [node("aides_subventions", "dont aides du plan de financement", fc.aidesSubventions, "normal")]
            : undefined,
          true)]
      : []),
    ...(nonZero(fc.reprises) ? [node("reprises", "Reprises sur provisions", fc.reprises, "normal", childNodes(reprisesRows, "reprises"), true)] : []),
    ...(nonZero(fc.transferts) ? [node("transferts", "Transferts de charges", fc.transferts, "normal", undefined, true)] : []),
    ...(nonZero(fc.autresProdGestion) ? [node("autres_prod_gestion", "Autres produits de gestion courante", fc.autresProdGestion, "normal", undefined, true)] : []),

    node("total_prod_expl", "Total des produits d'exploitation", fc.totalProduitsExpl, "total"),

    // ── CHARGES D'EXPLOITATION ────────────────────────────────────────────
    node("charges_expl_header", "CHARGES D'EXPLOITATION", fc.totalChargesExpl, "section"),

    ...(nonZero(fc.achatsEffectues)
      ? [node("achats", "Achats effectués de matières / marchandises", fc.achatsEffectues, "normal",
        [...childNodes(achatsRows, "achats")],
        true,
      )]
      : []),

    ...(nonZero(agg.varStockDisplay) ? [node("variation_stock", "Variation de stocks", agg.varStockDisplay, "normal", undefined, true)] : []),
    ...(nonZero(fc.fournitures) ? [node("fournitures", "Fournitures consommables", fc.fournitures, "normal", childNodes(fournituresRows, "fournitures"), true)] : []),
    ...(nonZero(fc.services) ? [node("services", "Services extérieurs", fc.services, "normal", childNodes(servicesRows, "services"), true)] : []),
    ...(nonZero(fc.creditBail) ? [node("credit_bail", "Redevances de crédit-bail", fc.creditBail, "normal", undefined, true)] : []),
    ...(nonZero(fc.assuranceEmprunts) ? [node("assurance_emprunts", "Assurance emprunteur", fc.assuranceEmprunts, "normal", undefined, true)] : []),
    ...(nonZero(fc.remboursementsFrais) ? [node("remboursements_frais", "Remboursements de frais au personnel", fc.remboursementsFrais, "normal", undefined, true)] : []),
    ...(nonZero(fc.regulChargesExt) ? [node("regul_charges_ext", "Charges constatées d'avance / à payer (variation)", fc.regulChargesExt, "normal", undefined, true)] : []),

    node("charges_ext", "Charges externes (Total)", fc.chargesExternes, "subtotal"),


    node("salaires_bruts", "Salaires bruts (Salariés)", fc.chargesPersonnel.salairesBruts, "normal", childNodes(salaireRows, "salaires"), true),
    node("charges_sociales", "Charges sociales (Salariés)", fc.chargesPersonnel.chargesPatronales, "normal", undefined, true),
    // À l'IR, la rémunération de l'exploitant est un prélèvement : pas de charge
    ...(isIS ? [node("remunerations_dir", "Rémunération du dirigeant", fc.chargesPersonnel.remuDirigeant, "normal", childNodes(dirigeantRows, "dirigeants"), true)] : []),
    node("cotisations_tns", "Cotisations TNS", fc.chargesPersonnel.cotisationsTNSTotal, "normal", childNodes(cotisationsRows, "cotisations_tns"), true),
    node("taxes_salaires", "Taxes assises sur les salaires", fc.chargesPersonnel.taxesSalairesTotal, "normal", childNodes(taxesSalairesRows, "taxes_sal"),
      taxesSalairesRows.length === 0,
    ),
    ...(nonZero(fc.autresChargesPersonnel) ? [node("autres_charges_personnel", "Autres charges de personnel (primes, indemnités…)", fc.autresChargesPersonnel, "normal", undefined, true)] : []),
    ...(nonZero(fc.regulPersonnel) ? [node("regul_personnel", "Charges de personnel à payer / d'avance (variation)", fc.regulPersonnel, "normal", undefined, true)] : []),
    node("charges_personnel", "Charges de personnel (Total)", fc.chargesPersonnel.total, "subtotal"),

    node("impots_taxes", "Impôts et taxes", fc.impotsTaxes, "normal", [
      ...(childNodes(impotsRows, "impots") ?? []),
      ...(nonZero(fc.regulImpots) ? [node("regul_impots", "Impôts à payer (variation)", fc.regulImpots, "normal")] : []),
    ], true),
    node("dotations_amort", "Dotations aux amortissements", fc.dotationsAmort, "normal", dotationsParImmoData.length > 0
        ? [
          ...(dotParNature.CORPOREL.length > 0
            ? [node("dot_amort_corp", "Immobilisations corporelles", dotCorporel, "normal",
              dotParNature.CORPOREL.map((d, i) =>
                node(`dot_amort_corp_c${i}`, d.immo.libelle, { y1: d.y1, y2: d.y2, y3: d.y3 }, "normal", undefined, true)
              ))]
            : []),
          ...(dotParNature.INCORPOREL.length > 0
            ? [node("dot_amort_incorp", "Immobilisations incorporelles", dotIncorporel, "normal",
              dotParNature.INCORPOREL.map((d, i) =>
                node(`dot_amort_incorp_c${i}`, d.immo.libelle, { y1: d.y1, y2: d.y2, y3: d.y3 }, "normal", undefined, true)
              ))]
            : []),
          ...(dotParNature.FINANCIER.length > 0
            ? [node("dot_amort_fin", "Immobilisations financières", dotFinancier, "normal",
              dotParNature.FINANCIER.map((d, i) =>
                node(`dot_amort_fin_c${i}`, d.immo.libelle, { y1: d.y1, y2: d.y2, y3: d.y3 }, "normal", undefined, true)
              ))]
            : []),
        ]
        : undefined,
      true,
    ),

    ...(nonZero(fc.dotationsProvisions) ? [node("dotations_provisions", "Dotations sur provisions", fc.dotationsProvisions, "normal", childNodes(provisionsRows, "provisions"), true)] : []),
    ...(nonZero(fc.autresChargesGestion) ? [node("autres_charges_gestion", "Autres charges de gestion courante", fc.autresChargesGestion, "normal", childNodes(chargesGestionRows, "charges_gestion"), true)] : []),

    node("total_charges_expl", "Total des charges d'exploitation", fc.totalChargesExpl, "total"),

    // ── RÉSULTAT D'EXPLOITATION ───────────────────────────────────────────
    node("res_expl", "Résultat d'exploitation", fc.resExpl, "result"),

    // ── RÉSULTAT FINANCIER ────────────────────────────────────────────────
    ...(nonZero(fc.produitsFinanciers)
      ? [node("produits_fin", "Produits financiers", fc.produitsFinanciers, "normal", [
          ...(childNodes(prodFinRows, "prod_fin") ?? []),
          ...(nonZero(fc.interetsPrets) ? [node("interets_prets", "Intérêts des prêts accordés", fc.interetsPrets, "normal")] : []),
        ], true)]
      : []),

    ...(nonZero(fc.chargesFinTotal)
      ? [
        node("charges_fin", "Charges financières (dont intérêts emprunts)", fc.chargesFinTotal, "normal",
          [
            ...(interetsParEmprunt.length > 0
              ? [
                node("charges_fin_interets", "Intérêts des emprunts",
                  { y1: fc.interetsEmprunts.y1, y2: fc.interetsEmprunts.y2, y3: fc.interetsEmprunts.y3 },
                  "normal",
                  interetsParEmprunt.map((e, i) => ({
                    key: `charges_fin_interets_c${i}`,
                    label: e.libelle,
                    values: {
                      y1: mkVal(e.y1, pct(e.y1, ca.y1)),
                      y2: mkVal(e.y2, pct(e.y2, ca.y2)),
                      y3: mkVal(e.y3, pct(e.y3, ca.y3)),
                    },
                    style: "normal" as const,
                    hideIfZero: true,
                  })),
                  false,
                ),
              ]
              : []),
            ...(fraisDossierParEmprunt.length > 0
              ? [
                node(
                  "charges_fin_frais_dossier",
                  "Frais de dossier emprunts",
                  { y1: fc.fraisDossierEmprunts.y1, y2: fc.fraisDossierEmprunts.y2, y3: fc.fraisDossierEmprunts.y3 },
                  "normal",
                  fraisDossierParEmprunt.map((e, i) => ({
                    key: `charges_fin_frais_dossier_c${i}`,
                    label: e.libelle,
                    values: {
                      y1: mkVal(e.y1, pct(e.y1, ca.y1)),
                      y2: mkVal(e.y2, pct(e.y2, ca.y2)),
                      y3: mkVal(e.y3, pct(e.y3, ca.y3)),
                    },
                    style: "normal" as const,
                    hideIfZero: true,
                  })),
                  false,
                ),
              ]
              : []),
            ...autresChargesFinRows.map((r, i) => ({
              key: `charges_fin_autre_${i}`,
              label: r.libelle,
              values: {
                y1: mkVal(r.montantN, pct(r.montantN, ca.y1)),
                y2: mkVal(r.montantN1, pct(r.montantN1, ca.y2)),
                y3: mkVal(r.montantN2, pct(r.montantN2, ca.y3)),
              },
              style: "normal" as const,
              hideIfZero: true,
            })),
          ],
          true,
        ),
      ]
      : []),

    node("res_fin", "Résultat financier", fc.resFin, "result"),

    // ── RÉSULTAT COURANT ──────────────────────────────────────────────────
    node("res_courant", "Résultat courant avant impôt", fc.resCourant, "result"),

    // ── RÉSULTAT EXCEPTIONNEL ─────────────────────────────────────────────
    ...(nonZero(agg.produitsExcep)
      ? [node("produits_excep", "Produits exceptionnels", agg.produitsExcep, "normal", childNodes(prodExcepRows, "prod_excep"), true)]
      : []),
    ...(nonZero(agg.chargesExcep)
      ? [node("charges_excep", "Charges exceptionnelles", agg.chargesExcep, "normal", childNodes(chargesExcepRows, "charges_excep"), true)]
      : []),
    ...(nonZero(fc.produitsCession)
      ? [node("produits_cession", "Produits de cession d'immobilisations", fc.produitsCession, "normal", undefined, true)]
      : []),
    ...(nonZero(fc.quotePartSubventions)
      ? [node("quote_part_subventions", "Quote-part des subventions d'investissement virée au résultat", fc.quotePartSubventions, "normal", undefined, true)]
      : []),
    ...(nonZero(fc.vncCession)
      ? [node("vnc_cession", "Valeur nette comptable des immobilisations cédées", fc.vncCession, "normal", undefined, true)]
      : []),
    ...(nonZero(fc.resExcep) ? [node("res_excep", "Résultat exceptionnel", fc.resExcep, "result", undefined, true)] : []),

    // ── PARTICIPATION ─────────────────────────────────────────────────────
    ...(nonZero(fc.participation)
      ? [node("participation", "Participation des salariés aux résultats", fc.participation, "normal", undefined, true)]
      : []),

    // ── IS ────────────────────────────────────────────────────────────────
    ...(isIS ? [node("is", "Impôt sur les bénéfices (IS)", fc.isParAnnee, "normal", undefined, true)] : []),
    ...(isIS && nonZero(fc.carryBack)
      ? [node("carry_back", "Produit de report en arrière des déficits", fc.carryBack, "normal", undefined, true)]
      : []),

    // ── RÉSULTAT NET ──────────────────────────────────────────────────────
    node("res_net", "Résultat de l'exercice", fc.resNet, "result"),
  ];
}
