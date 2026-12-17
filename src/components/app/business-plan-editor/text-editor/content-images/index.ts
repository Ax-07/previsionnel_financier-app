export { insertContentImage, isSafeContentImageSrc } from "./contentImageCommands";
export type { ContentImageAttrs } from "./contentImageCommands";

/** Taille maximale d'une image insérée (le document est enregistré avec ses images). */
export const TAILLE_MAX_IMAGE = 2 * 1024 * 1024;
