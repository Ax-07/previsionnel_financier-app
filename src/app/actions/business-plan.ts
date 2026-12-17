"use server";

import { prisma, Prisma } from "@/lib/prisma";
import { getOrCreateDefaultScenario } from "@/lib/db/scenario";
import type { ActionResult } from "@/app/actions/types";

/** Taille maximale du document enregistré (texte et images compris). */
const TAILLE_MAX_BUSINESS_PLAN = 15 * 1024 * 1024;

export interface BusinessPlanEnregistre {
  contenu: unknown;
  miseEnPage: unknown;
  updatedAt: string;
}

/** Document du business plan du scénario par défaut, ou null s'il n'existe pas encore. */
export async function fetchBusinessPlan(dossierId: string): Promise<BusinessPlanEnregistre | null> {
  try {
    const scenario = await prisma.scenario.findFirst({
      where: { dossierId, isDefault: true },
      select: { id: true },
    });
    if (!scenario) return null;
    const doc = await prisma.businessPlanDocument.findUnique({ where: { scenarioId: scenario.id } });
    if (!doc) return null;
    return { contenu: doc.contenu, miseEnPage: doc.miseEnPage, updatedAt: doc.updatedAt.toISOString() };
  } catch (err) {
    console.error("[fetchBusinessPlan]", err);
    return null;
  }
}

export async function saveBusinessPlan(
  dossierId: string,
  contenu: unknown,
  miseEnPage: unknown,
): Promise<ActionResult & { updatedAt?: string }> {
  if (!contenu || typeof contenu !== "object" || (contenu as { type?: unknown }).type !== "doc") {
    return { success: false, error: "Document invalide." };
  }
  if (!miseEnPage || typeof miseEnPage !== "object") {
    return { success: false, error: "Mise en page invalide." };
  }
  const taille = JSON.stringify(contenu).length + JSON.stringify(miseEnPage).length;
  if (taille > TAILLE_MAX_BUSINESS_PLAN) {
    return { success: false, error: "Document trop volumineux (15 Mo maximum) : réduisez la taille ou le nombre d'images." };
  }

  try {
    const scenarioId = await getOrCreateDefaultScenario(dossierId);
    const data = {
      contenu: contenu as Prisma.InputJsonValue,
      miseEnPage: miseEnPage as Prisma.InputJsonValue,
    };
    const doc = await prisma.businessPlanDocument.upsert({
      where: { scenarioId },
      create: { scenarioId, ...data },
      update: data,
      select: { updatedAt: true },
    });
    return { success: true, message: "Business plan enregistré.", updatedAt: doc.updatedAt.toISOString() };
  } catch (err) {
    console.error("[saveBusinessPlan]", err);
    return { success: false, error: "Erreur lors de l'enregistrement du business plan." };
  }
}
