/**
 * Crédit-bail (source unique pour le compte de résultat, la TVA, la trésorerie,
 * le bilan et le plan de financement).
 *
 * - Durée saisie en mois ; échéances à terme à échoir, la 1re à la date de début.
 * - Le « 1er loyer » (majoré), s'il est saisi, remplace la 1re échéance.
 * - Loyer HT : celui saisi, sinon calculé pour amortir le montant financé au taux
 *   saisi, valeur résiduelle déduite.
 * - Loyers = charges externes (redevances de crédit-bail, compte 612), TVA déductible,
 *   payés TTC à chaque échéance (pas de retraitement en immobilisation, PCG).
 * - Levée d'option : la valeur résiduelle devient une immobilisation corporelle
 *   (non amortie) à la fin du contrat, payée TTC, TVA récupérable.
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import type { YearKey } from "@/lib/finance/types/series";
import { n } from "@/lib/finance/utils";
import type { SlotFn } from "@/lib/finance/calculs/autres-flux";

type CreditBail = NonNullable<ScenarioFinData["creditsBaux"]>[number];

const MOIS_PAR_PERIODE: Record<string, number> = {
  MENSUEL: 1,
  TRIMESTRIEL: 3,
  SEMESTRIEL: 6,
  ANNUEL: 12,
};

function addMois(d: Date, mois: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + mois, d.getDate());
}

function toDate(v: unknown): Date {
  return v instanceof Date ? v : new Date(String(v));
}

/** Loyer HT périodique (saisi, ou calculé). */
export function loyerCreditBail(cb: CreditBail): number {
  const saisi = n(cb.loyerHT);
  if (saisi > 0) return saisi;
  const mpp = MOIS_PAR_PERIODE[cb.periodicite] ?? 1;
  const nb = Math.max(1, Math.ceil(n(cb.duree) / mpp));
  const premier = n(cb.premierLoyer);
  const vr = n(cb.valeurResiduelle);
  const t = (n(cb.taux) / 100) * (mpp / 12);
  // Avec 1er loyer majoré : nb − 1 loyers à terme échu ; sinon nb loyers à terme à échoir.
  const m = premier > 0 ? nb - 1 : nb;
  if (m <= 0) return 0;
  const finance = n(cb.montantHT) - premier;
  if (t === 0) return Math.max(0, (finance - vr) / m);
  const actualiseVR = vr / Math.pow(1 + t, m);
  const annuite = ((finance - actualiseVR) * t) / (1 - Math.pow(1 + t, -m));
  return Math.max(0, premier > 0 ? annuite : annuite / (1 + t));
}

export interface EcheancierCreditBail {
  echeances: { date: Date; montantHT: number }[];
  /** Levée d'option en fin de contrat (null si pas de valeur résiduelle). */
  levee: { date: Date; montantHT: number } | null;
}

export function echeancierCreditBail(cb: CreditBail): EcheancierCreditBail {
  const debut = toDate(cb.dateDebut);
  if (isNaN(debut.getTime())) return { echeances: [], levee: null };
  const mpp = MOIS_PAR_PERIODE[cb.periodicite] ?? 1;
  const nb = Math.max(1, Math.ceil(n(cb.duree) / mpp));
  const loyer = loyerCreditBail(cb);
  const premier = n(cb.premierLoyer);
  const echeances: { date: Date; montantHT: number }[] = [];
  for (let k = 0; k < nb; k++) {
    const montant = k === 0 && premier > 0 ? premier : loyer;
    if (montant > 0) echeances.push({ date: addMois(debut, k * mpp), montantHT: montant });
  }
  const vr = n(cb.valeurResiduelle);
  const finSaisie = cb.dateEcheance ? toDate(cb.dateEcheance) : null;
  const fin = finSaisie && !isNaN(finSaisie.getTime()) ? finSaisie : addMois(debut, nb * mpp);
  return { echeances, levee: vr > 0 ? { date: fin, montantHT: vr } : null };
}

/** Loyers HT / TVA / TTC par mois d'exercice (lignes inactives ignorées). */
export function seriesCreditBail(
  rows: readonly CreditBail[] | null | undefined,
  nMois: Record<YearKey, number>,
  slot: SlotFn,
  isFranchise: boolean,
): { ht: Record<YearKey, number[]>; tva: Record<YearKey, number[]>; ttc: Record<YearKey, number[]> } {
  const zero = () => ({
    y1: Array<number>(nMois.y1).fill(0),
    y2: Array<number>(nMois.y2).fill(0),
    y3: Array<number>(nMois.y3).fill(0),
  });
  const out = { ht: zero(), tva: zero(), ttc: zero() };
  for (const cb of rows ?? []) {
    if (cb.actif === false) continue;
    const t = isFranchise ? 0 : n(cb.tauxTVA) / 100;
    for (const e of echeancierCreditBail(cb).echeances) {
      const { yk, mi } = slot(e.date);
      if (!yk || mi < 0 || mi >= nMois[yk]) continue;
      out.ht[yk][mi]! += e.montantHT;
      out.tva[yk][mi]! += e.montantHT * t;
      out.ttc[yk][mi]! += e.montantHT * (1 + t);
    }
  }
  return out;
}

/** Immobilisations issues des levées d'option (à ajouter aux immobilisations du scénario). */
export function immosLeveesOption(rows: readonly CreditBail[] | null | undefined) {
  const out: ScenarioFinData["immobilisations"] = [];
  for (const cb of rows ?? []) {
    if (cb.actif === false) continue;
    const { levee } = echeancierCreditBail(cb);
    if (!levee) continue;
    out.push({
      id: `levee-option-${cb.id}`,
      libelle: `Levée d'option – ${cb.libelle}`,
      nature: "CORPOREL",
      montantHT: levee.montantHT,
      tauxTVA: cb.tauxTVA,
      typeTva: "RECUPERABLE",
      dateAcquisition: levee.date,
      dureeAmortissement: 0,
      modeAmortissement: "AUCUN",
      actif: true,
      hypothese: "COMMUNE",
      lignesAmortissement: [],
    } as unknown as ScenarioFinData["immobilisations"][number]);
  }
  return out;
}
