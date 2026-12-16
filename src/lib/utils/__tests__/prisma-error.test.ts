import { describe, expect, it } from "vitest";
import {
  ActionUserError,
  isPrismaError,
  toActionErrorMessage,
} from "@/lib/utils/prisma-error";

describe("toActionErrorMessage", () => {
  it("ne renvoie jamais le message technique d'une erreur quelconque", () => {
    const err = new Error('Invalid `prisma.activite.update()` invocation: column "x" does not exist');
    expect(toActionErrorMessage(err)).toBe("Erreur inattendue.");
    expect(toActionErrorMessage(err, "Échec de l'enregistrement.")).toBe("Échec de l'enregistrement.");
  });

  it("traduit P2025 (ligne absente ou hors du dossier)", () => {
    expect(toActionErrorMessage({ code: "P2025" })).toBe(
      "Élément introuvable ou n'appartenant pas à ce dossier.",
    );
  });

  it("traduit P2002 (contrainte d'unicité)", () => {
    expect(toActionErrorMessage({ code: "P2002" })).toBe("Cette valeur est déjà utilisée.");
  });

  it("transmet le message d'une ActionUserError", () => {
    expect(toActionErrorMessage(new ActionUserError("Montants de cession invalides."))).toBe(
      "Montants de cession invalides.",
    );
  });

  it("gère les valeurs non-objet", () => {
    expect(toActionErrorMessage(undefined)).toBe("Erreur inattendue.");
    expect(toActionErrorMessage("boom")).toBe("Erreur inattendue.");
  });
});

describe("isPrismaError", () => {
  it("compare le code", () => {
    expect(isPrismaError({ code: "P2025" }, "P2025")).toBe(true);
    expect(isPrismaError({ code: "P2002" }, "P2025")).toBe(false);
    expect(isPrismaError(null, "P2025")).toBe(false);
  });
});
