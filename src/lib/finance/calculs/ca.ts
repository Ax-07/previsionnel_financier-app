import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, sumBy, type YearAcc } from "@/lib/finance/utils";

// ── CA par type ──────────────────────────────────────────────────────────────

export function calcCA(data: Pick<ScenarioFinData, "activites">): YearAcc {
  const rows = data.activites.filter((a) => a.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

export function calcCAByType(
  data: Pick<ScenarioFinData, "activites">,
  type: string,
): YearAcc {
  const rows = data.activites.filter(
    (a) => a.actif !== false && a.typeActivite === type,
  );
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

// ── Charges externes ─────────────────────────────────────────────────────────

export function calcChargesExternes(
  data: Pick<ScenarioFinData, "fournitures" | "services">,
): { fournitures: YearAcc; services: YearAcc; total: YearAcc } {
  const f: YearAcc = {
    y1: sumBy(data.fournitures.filter((r) => r.actif !== false), (r) => n(r.montantN)),
    y2: sumBy(data.fournitures.filter((r) => r.actif !== false), (r) => n(r.montantN1)),
    y3: sumBy(data.fournitures.filter((r) => r.actif !== false), (r) => n(r.montantN2)),
  };
  const s: YearAcc = {
    y1: sumBy(data.services.filter((r) => r.actif !== false), (r) => n(r.montantN)),
    y2: sumBy(data.services.filter((r) => r.actif !== false), (r) => n(r.montantN1)),
    y3: sumBy(data.services.filter((r) => r.actif !== false), (r) => n(r.montantN2)),
  };
  return {
    fournitures: f,
    services: s,
    total: { y1: f.y1 + s.y1, y2: f.y2 + s.y2, y3: f.y3 + s.y3 },
  };
}

// ── Subventions d'exploitation ────────────────────────────────────────────────

export function calcSubventions(
  data: Pick<ScenarioFinData, "subventionsExploitation">,
): YearAcc {
  const rows = data.subventionsExploitation.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

// ── Impôts et taxes ───────────────────────────────────────────────────────────

export function calcImpotsTaxes(
  data: Pick<ScenarioFinData, "impotsTaxes">,
): YearAcc {
  const rows = data.impotsTaxes.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN ?? 0)),
    y2: sumBy(rows, (r) => n(r.montantN1 ?? 0)),
    y3: sumBy(rows, (r) => n(r.montantN2 ?? 0)),
  };
}

// ── Commissions d'activité ────────────────────────────────────────────────────

/** Champs d'une activité commissionnée utilisés par le moteur. */
export interface CommissionRowInput {
  montantN: unknown;
  montantN1: unknown;
  montantN2: unknown;
  calculCommission?: string | null;
  tauxCommission?: unknown;
  tvaCommission?: unknown;
  reglementFournisseurs?: number | null;
  actif?: boolean | null;
}

/** Flux annuels d'une activité commissionnée pour un exercice. */
export interface CommissionFlux {
  /** Ventes réalisées pour le compte du commettant (montant saisi), HT. */
  ventesHT: number;
  /** Ventes encaissées auprès des clients, TTC. */
  ventesTTC: number;
  /** Commission acquise, HT — seul montant inscrit au chiffre d'affaires (706). */
  commissionHT: number;
  /** TVA collectée sur la commission. */
  tvaCommission: number;
  /** Montant reversé au commettant : ventes TTC − commission TTC. */
  reversementTTC: number;
}

/**
 * Activité commissionnée (dépôt-vente, mandat) : le montant saisi est le volume
 * de ventes réalisées pour le compte d'un tiers, HT.
 *
 * - Commission HT = base × « % Comm. », la base étant les ventes HT (mode « HT »)
 *   ou TTC (mode « TTC »).
 * - Seule la commission entre au chiffre d'affaires.
 * - Les ventes sont encaissées TTC, puis reversées au commettant déduction faite
 *   de la commission TTC, selon le délai « Règl. fo. ».
 * - Le taux « TVA Comm. » sert à la fois pour la TVA des ventes et celle de la
 *   commission. En franchise de TVA, aucune TVA n'est appliquée.
 */
export function calcCommissionFlux(
  row: CommissionRowInput,
  montantVentesHT: number,
  isFranchise = false,
): CommissionFlux {
  const taux = n(row.tauxCommission) / 100;
  const t = n(row.tvaCommission ?? 20) / 100;
  const ventesHT = montantVentesHT;
  const base = row.calculCommission === "TTC" ? ventesHT * (1 + t) : ventesHT;
  const commissionHT = base * taux;
  const tTreso = isFranchise ? 0 : t;
  const ventesTTC = ventesHT * (1 + tTreso);
  const tvaCommission = commissionHT * tTreso;
  return {
    ventesHT,
    ventesTTC,
    commissionHT,
    tvaCommission,
    reversementTTC: ventesTTC - commissionHT - tvaCommission,
  };
}

/** Commission HT annuelle d'une ligne pour un exercice. */
export function commissionHT(row: CommissionRowInput, yearKey: "N" | "N1" | "N2"): number {
  const montant = yearKey === "N" ? row.montantN : yearKey === "N1" ? row.montantN1 : row.montantN2;
  return calcCommissionFlux(row, n(montant)).commissionHT;
}

export function calcCommissions(
  data: Pick<ScenarioFinData, "activiteCommissions">,
): YearAcc {
  const rows = data.activiteCommissions.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => commissionHT(r, "N")),
    y2: sumBy(rows, (r) => commissionHT(r, "N1")),
    y3: sumBy(rows, (r) => commissionHT(r, "N2")),
  };
}

// ── Productions immobilisées ──────────────────────────────────────────────────

export function calcProdImmo(
  data: Pick<ScenarioFinData, "productionsImmobilisees">,
  toExerciceKey: (date: Date | string) => "y1" | "y2" | "y3" | null,
): YearAcc {
  const acc: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const p of data.productionsImmobilisees) {
    if (p.actif === false) continue;
    const yk = toExerciceKey(p.date);
    if (yk) acc[yk] += n(p.montant);
  }
  return acc;
}

// ── Transferts de charges (produits) ─────────────────────────────────────────

export function calcTransferts(
  data: Pick<ScenarioFinData, "transfertsProduits">,
): YearAcc {
  const rows = data.transfertsProduits.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

// ── Autres produits de gestion courante ──────────────────────────────────────

export function calcAutresProdGestion(
  data: Pick<ScenarioFinData, "gestionCouranteProduits">,
): YearAcc {
  const rows = data.gestionCouranteProduits.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

// ── Autres charges de gestion courante ───────────────────────────────────────

export function calcAutresChargesGestion(
  data: Pick<ScenarioFinData, "chargesGestionCourante">,
): YearAcc {
  const rows = data.chargesGestionCourante.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}
