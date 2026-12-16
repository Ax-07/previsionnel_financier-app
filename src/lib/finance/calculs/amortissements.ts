import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n, sumBy, type YearAcc } from "@/lib/finance/utils";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers internes
// ─────────────────────────────────────────────────────────────────────────────

type LigneRow = { annee: number; dotationAnnuelle: unknown };

/**
 * Coût d'acquisition (base amortissable et valeur brute au bilan).
 * La TVA non récupérable fait partie du coût de l'immobilisation (PCG art. 213-8) ;
 * la TVA récupérable n'en fait pas partie.
 */
export function coutAcquisitionImmo(immo: {
  montantHT: unknown;
  tauxTVA?: unknown;
  typeTva?: string | null;
}): number {
  const ht = n(immo.montantHT);
  return immo.typeTva === "NON_RECUPERABLE" ? ht * (1 + n(immo.tauxTVA) / 100) : ht;
}

/** Rapport coût d'acquisition / montant HT (pour ajuster les lignes dégressives calculées sur le HT). */
export function facteurCoutImmo(immo: { montantHT: unknown; tauxTVA?: unknown; typeTva?: string | null }): number {
  const ht = n(immo.montantHT);
  return ht > 0 ? coutAcquisitionImmo(immo) / ht : 1;
}

/**
 * Immobilisations entrées à l'actif sans décaissement :
 * - production immobilisée (la contrepartie est un produit, déjà dans la CAF) ;
 * - apport en nature (la contrepartie est le capital).
 * Elles sont classées en immobilisations corporelles et ne sont pas amorties
 * (ni durée ni mode d'amortissement saisis).
 */
export function immosSansDecaissement(
  data: Pick<ScenarioFinData, "productionsImmobilisees" | "apports">,
  dateDefaut: Date,
): { id: string; libelle: string; montant: number; date: Date }[] {
  const out: { id: string; libelle: string; montant: number; date: Date }[] = [];
  for (const p of data.productionsImmobilisees ?? []) {
    if (p.actif === false) continue;
    const m = n(p.montant);
    if (m === 0) continue;
    const d = p.date ? new Date(p.date as unknown as string | Date) : dateDefaut;
    out.push({ id: `prod-immo-${p.id}`, libelle: p.libelle ?? "Production immobilisée", montant: m, date: isNaN(d.getTime()) ? dateDefaut : d });
  }
  for (const a of data.apports ?? []) {
    if (a.type !== "APPORT_NATURE") continue;
    const m = n(a.montant);
    if (m === 0) continue;
    out.push({ id: `apport-nature-${a.id}`, libelle: a.libelle ?? "Apport en nature", montant: m, date: new Date(a.dateApport) });
  }
  return out;
}

export type ImmoAmortInput = {
  modeAmortissement: string;
  montantHT: unknown;
  tauxTVA?: unknown;
  typeTva?: string | null;
  dureeAmortissement: unknown;
  dateAcquisition: unknown;
  /** Plan stocké en base (affichage du formulaire) : non utilisé par le moteur. */
  lignesAmortissement?: readonly LigneRow[];
};

// ── Plan d'amortissement mensuel (source unique) ─────────────────────────────

/**
 * Grille des exercices : début de l'exercice N (mois absolu = année × 12 + mois
 * 0-based) et durées en mois des exercices N, N+1, N+2. Avant N et après N+2,
 * les exercices sont supposés de 12 mois.
 */
export interface GrilleExercices {
  debut: number;
  durees: readonly number[];
}

export function grilleExercices(
  anneeDebut: number,
  moisDebut: number,
  nMois?: { y1: number; y2: number; y3: number },
): GrilleExercices {
  const d = nMois ?? { y1: 12, y2: 12, y3: 12 };
  return { debut: anneeDebut * 12 + moisDebut, durees: [d.y1, d.y2, d.y3] };
}

/** Exercice (début en mois absolu, durée en mois) qui contient le mois `abs`. */
function exerciceContenant(abs: number, g: GrilleExercices): { start: number; len: number } {
  let s = g.debut;
  if (abs < s) {
    const k = Math.ceil((s - abs) / 12);
    return { start: s - 12 * k, len: 12 };
  }
  for (const len of g.durees) {
    if (abs < s + len) return { start: s, len };
    s += len;
  }
  return { start: s + 12 * Math.floor((abs - s) / 12), len: 12 };
}

/**
 * Coefficient du dégressif fiscal (CGI art. 39 A) : 1,25 pour 3 et 4 ans,
 * 1,75 pour 5 et 6 ans, 2,25 au-delà. Les biens de moins de 3 ans ne sont pas
 * éligibles (renvoie 0 : amortissement linéaire).
 */
export function coefficientDegressifFiscal(dureeAns: number): number {
  if (dureeAns < 3) return 0;
  if (dureeAns <= 4) return 1.25;
  if (dureeAns <= 6) return 1.75;
  return 2.25;
}

/**
 * Dotations mensuelles d'une immobilisation (mois absolu → dotation), sur toute
 * sa durée, sur la base du coût d'acquisition (TVA non récupérable incluse).
 *
 * - **Linéaire** : prorata temporis en jours (convention de 30 jours par mois,
 *   360 par an) à partir de la date d'acquisition, jour inclus. Le reliquat du
 *   1er mois est amorti le mois suivant la fin de la durée.
 * - **Dégressif** : calculé par exercice. 1er exercice : prorata en mois à
 *   partir du 1er jour du mois d'acquisition. Exercices suivants : VNC × taux,
 *   proportionnel à la durée de l'exercice, avec bascule en linéaire quand
 *   VNC / durée restante devient supérieure. Le plan se termine à la fin de la
 *   durée d'usage (le 1er exercice compte pour sa durée entière). Dotation de
 *   l'exercice répartie uniformément sur ses mois. Durée < 3 ans → linéaire.
 * - **Aucun** ou durée nulle : aucune dotation.
 */
export function planAmortMensuel(immo: ImmoAmortInput, grille: GrilleExercices): Map<number, number> {
  const plan = new Map<number, number>();
  if (immo.modeAmortissement === "AUCUN") return plan;
  const dur = n(immo.dureeAmortissement);
  const montant = coutAcquisitionImmo(immo);
  if (dur <= 0 || montant <= 0) return plan;
  const dAcq = new Date(String(immo.dateAcquisition));
  if (isNaN(dAcq.getTime())) return plan;
  const acq = dAcq.getFullYear() * 12 + dAcq.getMonth();
  const add = (m: number, v: number) => { if (v !== 0) plan.set(m, (plan.get(m) ?? 0) + v); };

  const coef = immo.modeAmortissement === "DEGRESSIF" ? coefficientDegressifFiscal(dur) : 0;
  if (coef === 0) {
    const totalMois = Math.round(dur * 12);
    const dm = montant / totalMois;
    const f1 = (30 - Math.min(dAcq.getDate(), 30) + 1) / 30;
    add(acq, dm * f1);
    for (let k = 1; k < totalMois; k++) add(acq + k, dm);
    if (f1 < 1) add(acq + totalMois, dm * (1 - f1));
    return plan;
  }

  const taux = coef / dur;
  let vnc = montant;
  let restant = dur; // années d'usage restantes au début de l'exercice
  let ex = exerciceContenant(acq, grille);
  let premier = true;
  for (let garde = 0; garde < 200 && vnc > 1e-6; garde++) {
    const debut = premier ? acq : ex.start;
    const moisActifs = ex.start + ex.len - debut;
    let dot: number;
    let nbMois = moisActifs;
    if (!premier && restant <= ex.len / 12 + 1e-9) {
      dot = vnc;
      nbMois = Math.max(1, Math.min(ex.len, Math.ceil(restant * 12 - 1e-9)));
    } else {
      const tauxAnnuel = premier ? taux : Math.max(taux, 1 / restant);
      dot = Math.min(vnc, vnc * tauxAnnuel * moisActifs / 12);
    }
    for (let k = 0; k < nbMois; k++) add(debut + k, dot / nbMois);
    vnc -= dot;
    restant -= ex.len / 12;
    premier = false;
    ex = { start: ex.start + ex.len, len: exerciceContenant(ex.start + ex.len, grille).len };
  }
  return plan;
}

/**
 * Dotations d'amortissement d'une immobilisation par exercice (y1/y2/y3),
 * à partir de `planAmortMensuel`.
 */
export function distribuerAmortParExercice(
  immo: ImmoAmortInput,
  anneeDebut: number,
  moisDebut: number,
  nMoisCtx?: { y1: number; y2: number; y3: number },
): YearAcc {
  const g = grilleExercices(anneeDebut, moisDebut, nMoisCtx);
  const acc: YearAcc = { y1: 0, y2: 0, y3: 0 };
  const keys = ["y1", "y2", "y3"] as const;
  for (const [m, v] of planAmortMensuel(immo, g)) {
    let s = g.debut;
    for (let e = 0; e < 3; e++) {
      const len = g.durees[e]!;
      if (m >= s && m < s + len) { acc[keys[e]!] += v; break; }
      s += len;
    }
  }
  return acc;
}

// ── Dotations aux provisions ─────────────────────────────────────────────────

export function calcDotationsProvisions(
  data: Pick<ScenarioFinData, "provisions">,
): YearAcc {
  const rows = data.provisions.filter((p) => p.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

// ── Reprises sur provisions ──────────────────────────────────────────────────

export function calcReprises(
  data: Pick<ScenarioFinData, "reprisesProduits">,
): YearAcc {
  const rows = data.reprisesProduits.filter((r) => r.actif !== false);
  return {
    y1: sumBy(rows, (r) => n(r.montantN)),
    y2: sumBy(rows, (r) => n(r.montantN1)),
    y3: sumBy(rows, (r) => n(r.montantN2)),
  };
}

/**
 * Amortissements cumulés d'une immobilisation depuis son acquisition jusqu'au mois
 * `avantMoisAbsolu` exclu (mois absolu = année × 12 + mois 0-based), selon le même
 * plan mensuel que le compte de résultat. Utilisé pour la valeur nette d'une
 * immobilisation cédée.
 */
export function amortCumuleAvant(
  immo: ImmoAmortInput,
  avantMoisAbsolu: number,
  grille: GrilleExercices = { debut: avantMoisAbsolu, durees: [12, 12, 12] },
): number {
  let cumul = 0;
  for (const [m, v] of planAmortMensuel(immo, grille)) if (m < avantMoisAbsolu) cumul += v;
  return Math.min(cumul, coutAcquisitionImmo(immo));
}
