import { Node } from "prosemirror-model";
import { schema } from "./schema";

/**
 * Modèle de business plan proposé à la création du document : la trame
 * habituelle d'un dossier présenté à une banque ou à un investisseur,
 * avec des consignes à remplacer par le contenu du projet.
 */

type Json = Record<string, unknown>;

const h = (level: number, text: string): Json => ({
  type: "heading",
  attrs: { level },
  content: [{ type: "text", text }],
});

const p = (text: string, italique = true): Json => ({
  type: "paragraph",
  content: [italique ? { type: "text", marks: [{ type: "em" }], text } : { type: "text", text }],
});

const liste = (items: string[]): Json => ({
  type: "bullet_list",
  attrs: { listStyleType: "disc" },
  content: items.map((text) => ({
    type: "list_item",
    content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "em" }], text }] }],
  })),
});

const sautDePage: Json = { type: "page_break" };

const TEMPLATE_DOC = {
  type: "doc",
  content: [
    h(1, "Business plan"),
    p("Nom de l'entreprise — activité — date"),
    p(
      "Remplacez les textes en italique par le contenu de votre projet. Les tableaux financiers "
        + "s'insèrent depuis la barre d'outils (« Insérer un tableau financier ») et se mettent à jour "
        + "avec le bouton « Mettre à jour les tableaux financiers » quand le prévisionnel change.",
    ),
    sautDePage,

    h(1, "1. Synthèse du projet"),
    p("En une page : l'activité, le besoin auquel elle répond, les clients visés, le montant du financement "
      + "demandé et son utilisation, les principaux chiffres (chiffre d'affaires, résultat, trésorerie)."),

    h(1, "2. Le porteur de projet et l'équipe"),
    liste([
      "Parcours, formation et expérience en lien avec le projet",
      "Rôle de chacun, temps consacré au projet, rémunération prévue",
      "Partenaires, conseils (expert-comptable, avocat, banque, réseau d'accompagnement)",
    ]),

    h(1, "3. L'offre"),
    liste([
      "Produits ou services proposés",
      "Ce qui les distingue de la concurrence",
      "Politique de prix",
    ]),

    h(1, "4. Le marché"),
    liste([
      "Taille et tendance du marché, sources utilisées",
      "Clientèle cible et ses besoins",
      "Concurrents directs et indirects, forces et faiblesses",
      "Fournisseurs et conditions d'approvisionnement",
    ]),

    h(1, "5. Stratégie commerciale et marketing"),
    liste([
      "Canaux de vente et de communication",
      "Plan d'action commercial de la première année",
      "Hypothèses de chiffre d'affaires et justification",
    ]),

    h(1, "6. Moyens de production et organisation"),
    liste([
      "Locaux, matériel, véhicules",
      "Recrutements prévus",
      "Organisation et calendrier de lancement",
    ]),

    h(1, "7. Statut juridique, fiscal et social"),
    liste([
      "Forme juridique et répartition du capital",
      "Régime fiscal (IS ou IR) et régime de TVA",
      "Statut social du dirigeant",
    ]),
    sautDePage,

    h(1, "8. Le prévisionnel financier"),
    p("Présentez les hypothèses retenues, puis insérez les tableaux : compte de résultat, plan de "
      + "financement, plan de trésorerie, bilan, seuil de rentabilité."),
    h(2, "8.1 Investissements et financement"),
    p("Plan de financement initial : besoins (investissements, BFR) et ressources (apports, emprunts, aides)."),
    h(2, "8.2 Compte de résultat prévisionnel"),
    p("Évolution du chiffre d'affaires, des marges et du résultat sur trois ans."),
    h(2, "8.3 Trésorerie et besoin en fonds de roulement"),
    p("Points bas de trésorerie, délais clients et fournisseurs, stocks."),
    h(2, "8.4 Seuil de rentabilité et ratios"),
    p("Chiffre d'affaires minimum, date à laquelle il est atteint, ratios clés."),

    h(1, "9. Le financement demandé"),
    p("Montant, nature (prêt, prêt d'honneur, subvention, levée de fonds), durée, garanties proposées."),

    h(1, "10. Annexes"),
    liste([
      "CV des porteurs de projet",
      "Devis, études de marché, lettres d'intention",
      "Statuts, bail, autorisations",
    ]),
  ],
};

/** Document initial d'un nouveau business plan. */
export const createTemplateDoc = (): Node => Node.fromJSON(schema, TEMPLATE_DOC);
