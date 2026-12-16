/**
 * Cessions d'immobilisations (source unique pour le compte de résultat, la TVA,
 * la trésorerie, le bilan et le plan de financement).
 *
 * Une cession est rapprochée d'une immobilisation du prévisionnel lorsqu'elles ont
 * le même libellé (sans tenir compte de la casse ni des accents) et la même nature,
 * l'immobilisation ayant été acquise pendant le prévisionnel et avant la cession :
 *   - son amortissement s'arrête au mois de la cession ;
 *   - VNC = coût d'acquisition − amortissements pratiqués jusqu'à la cession.
 * Sinon, l'élément cédé est un actif antérieur au prévisionnel :
 *   - VNC = prix d'achat − amortissements déjà pratiqués (saisis) ;
 *   - il figure au bilan jusqu'à sa cession, en contrepartie de capitaux d'ouverture.
 *
 * Écritures (PCG) : produit exceptionnel = prix de vente HT (775) ; charge
 * exceptionnelle = VNC (675). Ces deux montants sont exclus de la CAF ; le prix de
 * vente est une ressource (encaissée TTC, TVA collectée si un taux est saisi).
 */

import type { ScenarioFinData } from "@/lib/finance/fetch-scenario";
import { n } from "@/lib/finance/utils";
import { amortCumuleAvant, coutAcquisitionImmo, grilleExercices } from "@/lib/finance/calculs/amortissements";

export interface CessionResolue {
  id: string;
  libelle: string;
  nature: string;
  date: Date;
  /** Mois absolu de la cession (année × 12 + mois 0-based). */
  moisAbsolu: number;
  prixVenteHT: number;
  tauxTVA: number;
  /** Valeur nette comptable de l'élément cédé. */
  vnc: number;
  /** Immobilisation du prévisionnel cédée, ou null pour un actif antérieur. */
  immoId: string | null;
  /** Actif antérieur : valeur brute et amortissements déjà pratiqués (saisis). */
  brutAnterieur: number;
  amortAnterieur: number;
}

function normaliser(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function resoudreCessions(
  data: Partial<Pick<ScenarioFinData, "cessionsImmobilisations">> & Pick<ScenarioFinData, "immobilisations">,
  dateDebut: Date,
  dureesMois?: { y1: number; y2: number; y3: number },
): CessionResolue[] {
  const grille = grilleExercices(dateDebut.getFullYear(), dateDebut.getMonth(), dureesMois);
  const dejaCedees = new Set<string>();
  const out: CessionResolue[] = [];
  for (const c of data.cessionsImmobilisations ?? []) {
    if (c.actif === false) continue;
    const date = new Date(String(c.dateCession instanceof Date ? c.dateCession.toISOString() : c.dateCession));
    if (isNaN(date.getTime())) continue;
    const moisAbsolu = date.getFullYear() * 12 + date.getMonth();
    const immo = data.immobilisations.find((i) => {
      if (i.actif === false || dejaCedees.has(i.id)) return false;
      if (i.nature !== c.nature || normaliser(i.libelle) !== normaliser(c.libelle)) return false;
      const dAcq = new Date(String(i.dateAcquisition));
      return dAcq >= dateDebut && dAcq <= date;
    });
    if (immo) dejaCedees.add(immo.id);
    const vnc = immo
      ? coutAcquisitionImmo(immo) - amortCumuleAvant(immo, moisAbsolu, grille)
      : Math.max(0, n(c.prixAchat) - n(c.dejaAmortie));
    out.push({
      id: c.id,
      libelle: c.libelle,
      nature: c.nature,
      date,
      moisAbsolu,
      prixVenteHT: n(c.prixVente),
      tauxTVA: n(c.tauxTVA),
      vnc,
      immoId: immo ? immo.id : null,
      brutAnterieur: immo ? 0 : n(c.prixAchat),
      amortAnterieur: immo ? 0 : Math.min(n(c.dejaAmortie), n(c.prixAchat)),
    });
  }
  return out;
}

/** Mois absolu de cession par immobilisation du prévisionnel cédée. */
export function moisCessionParImmo(cessions: readonly CessionResolue[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of cessions) if (c.immoId) m.set(c.immoId, c.moisAbsolu);
  return m;
}
