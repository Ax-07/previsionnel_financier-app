/**
 * Subventions et aides du module « Financement » (table `subvention`).
 *
 * Dates : la subvention est comptabilisée à son obtention (décision d'attribution)
 * et encaissée à sa date d'encaissement ; entre les deux, elle figure en
 * « Subventions à recevoir » à l'actif (BFR). Une seule date saisie vaut pour les deux.
 *
 * - PRET_HONNEUR : prêt personnel au dirigeant, apporté à la société ; traité
 *   avec les comptes courants (quasi-fonds propres).
 * - SUBVENTION_INVESTISSEMENT : capitaux propres (PCG 131), puis virée au
 *   résultat (PCG 777) au rythme de l'amortissement du bien financé. Le solde
 *   restant est viré en totalité à la cession du bien. Sans bien désigné, la
 *   quote-part suit l'ensemble des immobilisations amortissables. Cet étalement
 *   est aussi celui de l'imposition (CGI art. 42 septies). La quote-part n'est pas
 *   encaissée et sort de la CAF.
 * - AIDE_DEMARRAGE, SUBVENTION_EXPLOITATION, AUTRE : subvention d'exploitation
 *   (PCG 74), au compte de résultat à la date d'obtention, dans l'EBE.
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, type YearAcc } from "@/lib/finance/utils";
import {
  planAmortMensuel,
  type GrilleExercices,
  type ImmoAmortInput,
} from "@/lib/finance/calculs/amortissements";

type SubventionRow = ScenarioFinData["subventions"][number] & {
  immobilisationId?: string | null;
  actif?: boolean | null;
};

function parseDate(raw: unknown): Date | null {
  if (!raw) return null;
  const d = new Date(String(raw instanceof Date ? raw.toISOString() : raw));
  return isNaN(d.getTime()) ? null : d;
}

/** Date de comptabilisation : obtention, à défaut encaissement. */
export function dateComptableSubvention(s: Pick<SubventionRow, "dateEncaissement" | "dateObtention">): Date | null {
  return parseDate(s.dateObtention) ?? parseDate(s.dateEncaissement);
}

/** Date d'encaissement : encaissement, à défaut obtention. */
export function dateEncaissementSubvention(s: Pick<SubventionRow, "dateEncaissement" | "dateObtention">): Date | null {
  return parseDate(s.dateEncaissement) ?? parseDate(s.dateObtention);
}

export function estSubventionInvestissement(s: Pick<SubventionRow, "type">): boolean {
  return s.type === "SUBVENTION_INVESTISSEMENT";
}

/** Aides comptabilisées en subventions d'exploitation (hors investissement et prêt d'honneur). */
export function estAideExploitation(s: Pick<SubventionRow, "type">): boolean {
  return s.type !== "SUBVENTION_INVESTISSEMENT" && s.type !== "PRET_HONNEUR";
}

/** Subventions actives (le champ `actif` n'existe que sur les données récentes). */
export function subventionsActives<T extends SubventionRow>(rows: readonly T[] | undefined): T[] {
  return (rows ?? []).filter((s) => s.actif !== false && n(s.montant) > 0);
}

/**
 * Quote-part des subventions d'investissement virée au résultat,
 * par mois absolu (année × 12 + mois 0-based).
 *
 * @param moisCession – mois absolu de cession par immobilisation (solde viré ce mois-là)
 */
export function quotePartSubventionsMensuelle(
  subventions: readonly SubventionRow[],
  immobilisations: readonly (ImmoAmortInput & { id: string; actif?: boolean | null })[],
  grille: GrilleExercices,
  moisCession: ReadonlyMap<string, number> = new Map(),
): Map<number, number> {
  const out = new Map<number, number>();
  const add = (m: number, v: number) => out.set(m, (out.get(m) ?? 0) + v);
  const immos = immobilisations.filter((i) => i.actif !== false);
  const plans = new Map(immos.map((i) => [i.id, planAmortMensuel(i, grille)]));

  for (const s of subventionsActives(subventions)) {
    if (!estSubventionInvestissement(s)) continue;
    const d = dateComptableSubvention(s);
    if (!d) continue;
    const debut = d.getFullYear() * 12 + d.getMonth();
    const lie = s.immobilisationId ? immos.find((i) => i.id === s.immobilisationId) : undefined;
    const cibles = lie ? [lie] : immos;

    // Dotations restant à pratiquer à partir de la date de la subvention
    const dotations = new Map<number, number>();
    for (const immo of cibles) {
      for (const [m, v] of plans.get(immo.id) ?? []) {
        if (m >= debut) dotations.set(m, (dotations.get(m) ?? 0) + v);
      }
    }
    const restant = [...dotations.values()].reduce((a, v) => a + v, 0);
    if (restant <= 0) continue;
    const montant = n(s.montant);
    const cession = lie ? moisCession.get(lie.id) : undefined;
    let vire = 0;
    for (const m of [...dotations.keys()].sort((a, b) => a - b)) {
      if (cession !== undefined && m >= cession) break;
      const qp = (montant * dotations.get(m)!) / restant;
      add(m, qp);
      vire += qp;
    }
    // Bien financé cédé : le solde de la subvention est viré au résultat
    if (cession !== undefined && montant - vire > 1e-9) add(cession, montant - vire);
  }
  return out;
}

/**
 * Soldes de fin d'exercice :
 * - `subventionsInvest` : subventions d'investissement obtenues, nettes des
 *   quotes-parts virées au résultat (capitaux propres) ;
 * - `aRecevoir` : subventions et aides obtenues mais pas encore encaissées (actif).
 */
export function subventionsAuBilan(
  subventions: readonly SubventionRow[],
  quotePartParExercice: YearAcc,
  bornes: { y1: Date; y2: Date; y3: Date },
): { subventionsInvest: YearAcc; aRecevoir: YearAcc } {
  const subventionsInvest: YearAcc = { y1: 0, y2: 0, y3: 0 };
  const aRecevoir: YearAcc = { y1: 0, y2: 0, y3: 0 };
  for (const s of subventionsActives(subventions)) {
    if (s.type === "PRET_HONNEUR") continue;
    const dc = dateComptableSubvention(s);
    const de = dateEncaissementSubvention(s);
    if (!dc || !de) continue;
    for (const yk of ["y1", "y2", "y3"] as const) {
      if (estSubventionInvestissement(s) && dc < bornes[yk]) subventionsInvest[yk] += n(s.montant);
      if (dc < bornes[yk] && de >= bornes[yk]) aRecevoir[yk] += n(s.montant);
    }
  }
  subventionsInvest.y1 -= quotePartParExercice.y1;
  subventionsInvest.y2 -= quotePartParExercice.y1 + quotePartParExercice.y2;
  subventionsInvest.y3 -= quotePartParExercice.y1 + quotePartParExercice.y2 + quotePartParExercice.y3;
  return { subventionsInvest, aRecevoir };
}
