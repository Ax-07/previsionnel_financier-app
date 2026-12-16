/**
 * Vérifie si une erreur est une erreur Prisma avec un code donné (duck-typing).
 *
 * @example
 * ```ts
 * if (isPrismaError(err, "P2025")) return { success: false, error: "Introuvable." };
 * ```
 */
export function isPrismaError(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === code
  );
}

/**
 * Erreur dont le message est destiné à l'utilisateur (validation métier).
 * C'est le seul type d'erreur dont `toActionErrorMessage` renvoie le texte.
 */
export class ActionUserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionUserError";
  }
}

/**
 * Message d'erreur sûr à renvoyer au client depuis une server action.
 * Le détail technique (message Prisma, requête, contraintes) reste dans les
 * logs serveur ; le client ne reçoit qu'un libellé générique.
 */
export function toActionErrorMessage(
  err: unknown,
  fallback = "Erreur inattendue.",
): string {
  if (err instanceof ActionUserError) return err.message;
  if (isPrismaError(err, "P2025")) {
    return "Élément introuvable ou n'appartenant pas à ce dossier.";
  }
  if (isPrismaError(err, "P2002")) {
    return "Cette valeur est déjà utilisée.";
  }
  return fallback;
}
