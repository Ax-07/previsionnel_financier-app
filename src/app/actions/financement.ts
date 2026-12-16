"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getOrCreateDefaultScenario } from "@/lib/db/scenario";
import {
  apportSchema,
  empruntSchema,
  subventionSchema,
  type ApportRow,
  type SubventionRow,
  type EmpruntRow,
  type LigneEcheancier,
  type EmpruntWithEcheancier,
} from "@/lib/schemas/financement";
import { calculerEcheancier } from "@/lib/calcul/echeancier";
import type { ActionResult } from "@/app/actions/types";
import { isPrismaError } from "@/lib/utils/prisma-error";
import { validateRows } from "@/lib/utils/validate-rows";

// ── Helpers internes ─────────────────────────────────────────────────────────

function buildLignesEcheancier(empruntId: string, data: EmpruntRow) {
  const lignes: LigneEcheancier[] = calculerEcheancier({
    montant:               data.montant,
    tauxAnnuel:            data.tauxAnnuel,
    tauxAssurance:         data.tauxAssurance,
    dureeEnMois:           data.dureeEnMois,
    periodicite:           data.periodicite,
    dateDéblocage:         data.dateDéblocage,
    typeDiffere:           data.typeDiffere,
    dureeDiffereEnMois:    data.dureeDiffereEnMois,
    fraisDossier:          data.fraisDossier,
    typeEmprunt:           data.typeEmprunt,
    modaliteRemboursement: data.modaliteRemboursement,
    modeAssurance:         data.modeAssurance,
  });

  return lignes.map((l) => ({
    empruntId,
    moisNumero:           l.moisNumero,
    dateEcheance:         new Date(l.dateEcheance),
    capitalRestantDebut:  l.capitalRestantDebut,
    interesMois:          l.interesMois,
    assuranceMois:        l.assuranceMois,
    capitalRembourse:     l.capitalRembourse,
    mensualiteTotale:     l.mensualiteTotale,
    capitalRestantFin:    l.capitalRestantFin,
  }));
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// APPORTS EN CAPITAL
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export async function fetchApports(dossierId: string): Promise<ApportRow[]> {
  try {
    const scenario = await prisma.scenario.findFirst({
      where: { dossierId, isDefault: true },
      select: { id: true },
    });
    if (!scenario) return [];

    const items = await prisma.apport.findMany({
      where: { scenarioId: scenario.id },
      orderBy: { createdAt: "asc" },
    });

    return items.map((item, idx) => ({
      id:           item.id,
      libelle:      item.libelle,
      type:         item.type as ApportRow["type"],
      montant:      Number(item.montant),
      hypothese:    item.hypothese,
      dateApport:   item.dateApport.toISOString().slice(0, 10),
      remboursable: item.remboursable,
      actif:        true,
      ordre:        idx,
    }));
  } catch (err) {
    console.error("[fetchApports]", err);
    return [];
  }
}

export async function upsertApport(
  dossierId: string,
  rawData: ApportRow
): Promise<ActionResult> {
  const parsed = apportSchema.safeParse(rawData);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Données invalides" };
  }
  const data = parsed.data;

  try {
    const scenarioId = await getOrCreateDefaultScenario(dossierId);
    const payload = {
      libelle:      data.libelle,
      type:         data.type,
      montant:      data.montant,
      hypothese:    data.hypothese,
      dateApport:   new Date(data.dateApport),
      remboursable: data.remboursable ?? false,
      scenarioId,
    };

    let id = data.id;
    if (id) {
      await prisma.apport.update({ where: { id }, data: payload });
    } else {
      const created = await prisma.apport.create({ data: payload });
      id = created.id;
    }

    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: data.id ? "Apport mis à jour." : "Apport créé.", id };
  } catch (err) {
    console.error("[upsertApport]", err);
    if (isPrismaError(err, "P2025")) return { success: false, error: "Apport introuvable." };
    return { success: false, error: err instanceof Error ? err.message : "Erreur inattendue." };
  }
}

export async function deleteApport(id: string, dossierId: string): Promise<ActionResult> {
  try {
    // Vérifier que l'apport appartient bien au dossier (IDOR)
    const apport = await prisma.apport.findFirst({
      where: { id, scenario: { dossierId } },
      select: { id: true },
    });
    if (!apport) return { success: false, error: "Apport introuvable." };

    await prisma.apport.delete({ where: { id } });
    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: "Apport supprimé." };
  } catch (err) {
    console.error("[deleteApport]", err);
    if (isPrismaError(err, "P2025")) return { success: false, error: "Apport introuvable." };
    return { success: false, error: err instanceof Error ? err.message : "Erreur inattendue." };
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// EMPRUNTS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export async function fetchEmprunts(dossierId: string): Promise<EmpruntWithEcheancier[]> {
  try {
    const scenario = await prisma.scenario.findFirst({
      where: { dossierId, isDefault: true },
      select: { id: true },
    });
    if (!scenario) return [];

    const items = await prisma.emprunt.findMany({
      where: { scenarioId: scenario.id },
      orderBy: { createdAt: "asc" },
      include: { lignesEcheancier: { orderBy: { moisNumero: "asc" } } },
    });

    return items.map((item, idx) => ({
      id:                    item.id,
      libelle:               item.libelle,
      montant:               Number(item.montant),
      tauxAnnuel:            Number(item.tauxAnnuel),
      tauxAssurance:         Number(item.tauxAssurance),
      dureeEnMois:           item.dureeEnMois,
      periodicite:           item.periodicite as EmpruntRow["periodicite"],
      dateDéblocage:         item.dateDéblocage.toISOString().slice(0, 10),
      typeDiffere:           item.typeDiffere as EmpruntRow["typeDiffere"],
      dureeDiffereEnMois:    item.dureeDiffereEnMois,
      fraisDossier:          Number(item.fraisDossier),
      typeEmprunt:           item.typeEmprunt as EmpruntRow["typeEmprunt"],
      modaliteRemboursement: item.modaliteRemboursement as EmpruntRow["modaliteRemboursement"],
      hypothese:             item.hypothese,
      modeAssurance:         item.modeAssurance as EmpruntRow["modeAssurance"],
      actif:                 true,
      ordre:                 idx,
      lignesEcheancier:   item.lignesEcheancier.map((l) => ({
        moisNumero:           l.moisNumero,
        dateEcheance:         l.dateEcheance.toISOString().slice(0, 10),
        capitalRestantDebut:  Number(l.capitalRestantDebut),
        interesMois:          Number(l.interesMois),
        assuranceMois:        Number(l.assuranceMois),
        capitalRembourse:     Number(l.capitalRembourse),
        mensualiteTotale:     Number(l.mensualiteTotale),
        capitalRestantFin:    Number(l.capitalRestantFin),
      })),
    }));
  } catch (err) {
    console.error("[fetchEmprunts]", err);
    return [];
  }
}

export async function upsertEmprunt(
  dossierId: string,
  rawData: EmpruntRow
): Promise<ActionResult> {
  const parsed = empruntSchema.safeParse(rawData);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Données invalides" };
  }
  const data = parsed.data;

  try {
    const scenarioId = await getOrCreateDefaultScenario(dossierId);
    const payload = {
      libelle:               data.libelle,
      montant:               data.montant,
      hypothese:             data.hypothese,
      tauxAnnuel:            data.tauxAnnuel,
      tauxAssurance:         data.tauxAssurance,
      dureeEnMois:           data.dureeEnMois,
      periodicite:           data.periodicite,
      dateDéblocage:         new Date(data.dateDéblocage),
      typeDiffere:           data.typeDiffere,
      dureeDiffereEnMois:    data.dureeDiffereEnMois,
      fraisDossier:          data.fraisDossier,
      typeEmprunt:           data.typeEmprunt,
      modaliteRemboursement: data.modaliteRemboursement,
      modeAssurance:         data.modeAssurance,
      scenarioId,
    };

    const isUpdate = !!data.id;

    const id = await prisma.$transaction(async (tx) => {
      let empruntId = data.id;
      if (empruntId) {
        await tx.emprunt.update({ where: { id: empruntId }, data: payload });
      } else {
        const created = await tx.emprunt.create({ data: payload });
        empruntId = created.id;
      }

      const lignes = buildLignesEcheancier(empruntId, data);
      await tx.ligneEcheancier.deleteMany({ where: { empruntId } });
      if (lignes.length > 0) {
        await tx.ligneEcheancier.createMany({ data: lignes });
      }

      return empruntId;
    });

    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: isUpdate ? "Emprunt mis à jour." : "Emprunt créé.", id };
  } catch (err) {
    console.error("[upsertEmprunt]", err);
    if (isPrismaError(err, "P2025")) return { success: false, error: "Emprunt introuvable." };
    return { success: false, error: err instanceof Error ? err.message : "Erreur inattendue." };
  }
}

export async function deleteEmprunt(id: string, dossierId: string): Promise<ActionResult> {
  try {
    // Vérifier que l'emprunt appartient bien au dossier (IDOR)
    const emprunt = await prisma.emprunt.findFirst({
      where: { id, scenario: { dossierId } },
      select: { id: true },
    });
    if (!emprunt) return { success: false, error: "Emprunt introuvable." };

    await prisma.emprunt.delete({ where: { id } });
    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: "Emprunt supprimé." };
  } catch (err) {
    console.error("[deleteEmprunt]", err);
    if (isPrismaError(err, "P2025")) return { success: false, error: "Emprunt introuvable." };
    return { success: false, error: err instanceof Error ? err.message : "Erreur inattendue." };
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// BULK SAVE
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export async function saveApports(
  dossierId: string,
  dirtyRows: ApportRow[],
  deletedIds: string[]
): Promise<ActionResult & { idMap?: Record<string, string> }> {
  
  try {
    const err = validateRows(dirtyRows, apportSchema);
    if (err) return { success: false, error: err };

    const scenarioId = await getOrCreateDefaultScenario(dossierId);
    const idMap: Record<string, string> = {};

    await prisma.$transaction(async (tx) => {
      if (deletedIds.length > 0) {
        await tx.apport.deleteMany({
          where: { id: { in: deletedIds }, scenarioId },
        });
      }

      for (const row of dirtyRows) {
        const payload = {
          libelle:      row.libelle,
          type:         row.type,
          montant:      row.montant,
          hypothese:    row.hypothese,
          dateApport:   new Date(row.dateApport),
          remboursable: row.remboursable ?? false,
          scenarioId,
        };

        if (row.id && !row.id.startsWith("__new__")) {
          await tx.apport.update({ where: { id: row.id }, data: payload });
          idMap[row.id] = row.id;
        } else {
          const created = await tx.apport.create({ data: payload });
          if (row.id) idMap[row.id] = created.id;
        }
      }
    });

    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: "Apports sauvegardés.", idMap };
  } catch (err) {
    console.error("[saveApports]", err);
    return { success: false, error: err instanceof Error ? err.message : "Erreur inattendue." };
  }
}

export async function saveEmprunts(
  dossierId: string,
  dirtyRows: EmpruntRow[],
  deletedIds: string[]
): Promise<ActionResult & { idMap?: Record<string, string> }> {
  const err = validateRows(dirtyRows, empruntSchema);
  if (err) return { success: false, error: err };

  try {
    const scenarioId = await getOrCreateDefaultScenario(dossierId);
    const idMap: Record<string, string> = {};

    await prisma.$transaction(async (tx) => {
      if (deletedIds.length > 0) {
        const toDelete = await tx.emprunt.findMany({
          where: { id: { in: deletedIds }, scenarioId },
          select: { id: true },
        });
        const safeIds = toDelete.map((e) => e.id);
        if (safeIds.length > 0) {
          await tx.ligneEcheancier.deleteMany({ where: { empruntId: { in: safeIds } } });
          await tx.emprunt.deleteMany({ where: { id: { in: safeIds } } });
        }
      }

      for (const row of dirtyRows) {
        const payload = {
          libelle:               row.libelle,
          montant:               row.montant,
          hypothese:             row.hypothese,
          tauxAnnuel:            row.tauxAnnuel,
          tauxAssurance:         row.tauxAssurance,
          dureeEnMois:           row.dureeEnMois,
          periodicite:           row.periodicite,
          dateDéblocage:         new Date(row.dateDéblocage),
          typeDiffere:           row.typeDiffere,
          dureeDiffereEnMois:    row.dureeDiffereEnMois,
          fraisDossier:          row.fraisDossier,
          typeEmprunt:           row.typeEmprunt,
          modaliteRemboursement: row.modaliteRemboursement,
          modeAssurance:         row.modeAssurance,
          scenarioId,
        };

        let empruntId: string;
        if (row.id && !row.id.startsWith("__new__")) {
          await tx.emprunt.update({ where: { id: row.id }, data: payload });
          empruntId = row.id;
          idMap[row.id] = row.id;
        } else {
          const created = await tx.emprunt.create({ data: payload });
          empruntId = created.id;
          if (row.id) idMap[row.id] = created.id;
        }

        const lignes = buildLignesEcheancier(empruntId, row);
        await tx.ligneEcheancier.deleteMany({ where: { empruntId } });
        if (lignes.length > 0) {
          await tx.ligneEcheancier.createMany({ data: lignes });
        }
      }
    });

    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: "Emprunts sauvegardés.", idMap };
  } catch (err) {
    console.error("[saveEmprunts]", err);
    return { success: false, error: err instanceof Error ? err.message : "Erreur inattendue." };
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SUBVENTIONS, AIDES ET PRÊTS D'HONNEUR
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Erreur dont le message peut être montré à l'utilisateur. */
class SubventionIntrouvable extends Error {}

const toIsoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export async function fetchSubventions(dossierId: string): Promise<SubventionRow[]> {
  try {
    const scenario = await prisma.scenario.findFirst({
      where: { dossierId, isDefault: true },
      select: { id: true },
    });
    if (!scenario) return [];
    const items = await prisma.subvention.findMany({
      where: { scenarioId: scenario.id },
      orderBy: { createdAt: "asc" },
    });
    return items.map((item) => ({
      id:               item.id,
      libelle:          item.libelle,
      type:             item.type as SubventionRow["type"],
      montant:          Number(item.montant),
      hypothese:        item.hypothese,
      dateObtention:    toIsoDay(item.dateObtention),
      dateEncaissement: toIsoDay(item.dateEncaissement),
      immobilisationId: item.immobilisationId,
      actif:            item.actif,
    }));
  } catch (err) {
    console.error("[fetchSubventions]", err);
    return [];
  }
}

export async function saveSubventions(
  dossierId: string,
  dirtyRows: SubventionRow[],
  deletedIds: string[],
): Promise<ActionResult & { idMap?: Record<string, string> }> {
  const err = validateRows(dirtyRows, subventionSchema);
  if (err) return { success: false, error: err };

  try {
    const scenarioId = await getOrCreateDefaultScenario(dossierId);
    // L'immobilisation liée doit appartenir au même scénario (IDOR)
    const immoIds = new Set(
      (await prisma.immobilisation.findMany({ where: { scenarioId }, select: { id: true } })).map((i) => i.id),
    );
    const idMap: Record<string, string> = {};

    await prisma.$transaction(async (tx) => {
      if (deletedIds.length > 0) {
        await tx.subvention.deleteMany({ where: { id: { in: deletedIds }, scenarioId } });
      }
      for (const row of dirtyRows) {
        const lie = row.type === "SUBVENTION_INVESTISSEMENT" && row.immobilisationId && immoIds.has(row.immobilisationId)
          ? row.immobilisationId
          : null;
        const payload = {
          libelle:          row.libelle,
          type:             row.type,
          montant:          row.montant,
          hypothese:        row.hypothese,
          dateObtention:    row.dateObtention ? new Date(row.dateObtention) : null,
          dateEncaissement: row.dateEncaissement ? new Date(row.dateEncaissement) : null,
          immobilisationId: lie,
          actif:            row.actif ?? true,
          scenarioId,
        };
        if (row.id && !row.id.startsWith("__new__")) {
          const res = await tx.subvention.updateMany({ where: { id: row.id, scenarioId }, data: payload });
          if (res.count === 0) throw new SubventionIntrouvable("Subvention introuvable.");
          idMap[row.id] = row.id;
        } else {
          const created = await tx.subvention.create({ data: payload });
          if (row.id) idMap[row.id] = created.id;
        }
      }
    });

    revalidatePath(`/previsionnel/dossier/${dossierId}`);
    return { success: true, message: "Subventions et aides enregistrées.", idMap };
  } catch (err) {
    console.error("[saveSubventions]", err);
    return { success: false, error: err instanceof SubventionIntrouvable ? err.message : "Erreur lors de l'enregistrement." };
  }
}
