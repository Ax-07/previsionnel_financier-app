"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { Node as ProseMirrorNode } from "prosemirror-model";
import { Check, CloudOff, Loader2 } from "lucide-react";
import { createEditorState } from "./editorConfig";
import { PageNavigator } from "./PageNavigator";
import { Toolbar } from "./toolbar/Toolbar";
import type { PageFormatState } from "./toolbar/types";
import type { PaginationOptions } from "./pagination/paginationPlugin";
import { PAGE_SIZES } from "./pagination/constant";
import { schema } from "./schema";
import { createTemplateDoc } from "./templateContent";
import { fetchBusinessPlan, saveBusinessPlan } from "@/app/actions/business-plan";
import "prosemirror-view/style/prosemirror.css";

interface TextEditorProps {
  dossierId?: string;
}

type StatutSauvegarde = "enregistre" | "modifie" | "enregistrement" | "erreur";

/** Délai sans frappe avant l'enregistrement automatique. */
const DELAI_ENREGISTREMENT_MS = 1500;

const FORMAT_PAR_DEFAUT: PageFormatState = {
  format: "A4",
  orientation: "portrait",
  showPageNumbers: true,
  showTableOfContents: false,
};

/** Options de pagination correspondant à une mise en page. */
function optionsDepuisFormat(format: PageFormatState): Partial<PaginationOptions> {
  const baseSize = PAGE_SIZES[format.format as keyof typeof PAGE_SIZES] ?? PAGE_SIZES.A4;
  const orientedSize: Partial<PaginationOptions> =
    format.orientation === "landscape"
      ? { ...baseSize, pageWidth: baseSize.pageHeight, pageHeight: baseSize.pageWidth }
      : { ...baseSize };
  return {
    ...orientedSize,
    footerRight: format.showPageNumbers ? "{page}" : "",
    pageBackgroundImage: format.pageBackgroundImage,
    pageBackgroundImageOpacity: format.pageBackgroundImageOpacity,
    pageBackgroundImageSize: format.pageBackgroundImageSize,
    marginLeftImage: format.marginLeftImage,
    marginRightImage: format.marginRightImage,
    marginTopImages: format.marginTopImages ?? format.headerImages,
    marginBottomImages: format.marginBottomImages ?? format.footerImages,
    headerImages: format.headerImages,
    footerImages: format.footerImages,
    showTableOfContents: format.showTableOfContents,
  };
}

/** Document enregistré → document ProseMirror (modèle si absent ou illisible). */
function lireDocument(contenu: unknown): { doc: ProseMirrorNode; illisible: boolean } {
  if (!contenu) return { doc: createTemplateDoc(), illisible: false };
  try {
    const doc = ProseMirrorNode.fromJSON(schema, contenu);
    doc.check();
    return { doc, illisible: false };
  } catch {
    return { doc: createTemplateDoc(), illisible: true };
  }
}

export const TextEditor: React.FC<TextEditorProps> = ({ dossierId = "" }) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [viewVersion, setViewVersion] = useState(0);
  const [pageFormat, setPageFormat] = useState<PageFormatState>(FORMAT_PAR_DEFAUT);
  const [chargement, setChargement] = useState(true);
  const [statut, setStatut] = useState<StatutSauvegarde>("enregistre");
  const [messageErreur, setMessageErreur] = useState<string | null>(null);
  // Refs toujours synchronisés — évitent les stale closures dans les callbacks.
  const pageFormatRef = useRef<PageFormatState>(FORMAT_PAR_DEFAUT);
  const minuteurRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modifieRef = useRef(false);
  const enCoursRef = useRef<Promise<void> | null>(null);
  // Dernier document connu : reste disponible après la destruction de la view
  const docRef = useRef<ProseMirrorNode | null>(null);

  // ── Enregistrement automatique ────────────────────────────────────────────

  const enregistrer = useCallback(async () => {
    if (!docRef.current || !dossierId || !modifieRef.current) return;
    // Un enregistrement à la fois : on attend le précédent
    if (enCoursRef.current) await enCoursRef.current;
    modifieRef.current = false;
    setStatut("enregistrement");
    const tache = saveBusinessPlan(dossierId, docRef.current.toJSON(), pageFormatRef.current)
      .then((res) => {
        if (res.success) {
          setMessageErreur(null);
          setStatut(modifieRef.current ? "modifie" : "enregistre");
        } else {
          modifieRef.current = true;
          setMessageErreur(res.error);
          setStatut("erreur");
        }
      })
      .catch(() => {
        modifieRef.current = true;
        setMessageErreur("Connexion impossible : les modifications ne sont pas enregistrées.");
        setStatut("erreur");
      })
      .finally(() => {
        enCoursRef.current = null;
      });
    enCoursRef.current = tache;
    await tache;
  }, [dossierId]);

  const planifierEnregistrement = useCallback(() => {
    modifieRef.current = true;
    setStatut("modifie");
    if (minuteurRef.current) clearTimeout(minuteurRef.current);
    minuteurRef.current = setTimeout(() => {
      void enregistrer();
    }, DELAI_ENREGISTREMENT_MS);
  }, [enregistrer]);

  // dispatchTransaction stable : réutilisé à l'initialisation et lors d'un
  // changement de format (recréation de la view).
  const dispatchTransaction = useCallback(
    (tr: Parameters<ConstructorParameters<typeof EditorView>[1]["dispatchTransaction"] & {}>[0]) => {
      const newState = viewRef.current!.state.apply(tr);
      viewRef.current!.updateState(newState);
      setEditorState(newState);
      docRef.current = newState.doc;
      if (tr.docChanged) planifierEnregistrement();
    },
    [planifierEnregistrement],
  );

  // ── Chargement du document enregistré ─────────────────────────────────────

  useEffect(() => {
    let annule = false;
    (dossierId ? fetchBusinessPlan(dossierId) : Promise.resolve(null)).then((enregistre) => {
      if (annule) return;
      const { doc, illisible } = lireDocument(enregistre?.contenu);
      const format = {
        ...FORMAT_PAR_DEFAUT,
        ...(enregistre?.miseEnPage && typeof enregistre.miseEnPage === "object"
          ? (enregistre.miseEnPage as Partial<PageFormatState>)
          : {}),
      };
      if (illisible) {
        setMessageErreur("Le document enregistré n'a pas pu être lu : le modèle a été chargé à la place.");
        setStatut("erreur");
      }
      pageFormatRef.current = format;
      const state = createEditorState(optionsDepuisFormat(format), doc);
      docRef.current = state.doc;
      // La zone d'édition est toujours rendue (masquée pendant le chargement)
      viewRef.current?.destroy();
      if (editorRef.current) {
        viewRef.current = new EditorView(editorRef.current, { state, dispatchTransaction });
      }
      setPageFormat(format);
      setEditorState(state);
      setViewVersion((version) => version + 1);
      setChargement(false);
    });
    return () => {
      annule = true;
    };
  }, [dossierId, dispatchTransaction]);

  // ── Destruction de la view au démontage ───────────────────────────────────

  useEffect(() => () => {
    viewRef.current?.destroy();
    viewRef.current = null;
  }, []);

  // ── Enregistrer avant de quitter l'onglet ou la page ─────────────────────

  useEffect(() => {
    const avantDeQuitter = (event: BeforeUnloadEvent) => {
      if (!modifieRef.current && !enCoursRef.current) return;
      void enregistrer();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", avantDeQuitter);
    return () => {
      window.removeEventListener("beforeunload", avantDeQuitter);
      if (minuteurRef.current) clearTimeout(minuteurRef.current);
      // Démontage (changement d'onglet) : dernier enregistrement
      void enregistrer();
    };
  }, [enregistrer]);

  // ── Changement de mise en page ────────────────────────────────────────────

  const handlePageFormatChange = useCallback((changes: Partial<PageFormatState>) => {
    const newFormat = { ...pageFormatRef.current, ...changes };
    // Conserver le document courant (texte + structure).
    const doc = viewRef.current?.state.doc;
    const newEditorState = createEditorState(optionsDepuisFormat(newFormat), doc);

    // Détruire l'ancienne view pour nettoyer proprement les plugins, puis
    // recréer avec les nouveaux plugins (nouvelle taille de page).
    viewRef.current?.destroy();
    if (editorRef.current) {
      viewRef.current = new EditorView(editorRef.current, {
        state: newEditorState,
        dispatchTransaction,
      });
      setViewVersion((version) => version + 1);
    }

    pageFormatRef.current = newFormat;
    setPageFormat(newFormat);
    setEditorState(newEditorState);
    planifierEnregistrement();
  }, [dispatchTransaction, planifierEnregistrement]);

  const indicateur = (
    <span
      className="flex items-center gap-1.5 text-xs text-muted-foreground"
      title={messageErreur ?? undefined}
      aria-live="polite"
    >
      {statut === "enregistrement" && (<><Loader2 className="h-3.5 w-3.5 animate-spin" /> Enregistrement…</>)}
      {statut === "modifie" && "Modifications non enregistrées"}
      {statut === "enregistre" && (<><Check className="h-3.5 w-3.5" /> Enregistré</>)}
      {statut === "erreur" && (
        <span className="flex items-center gap-1.5 text-destructive">
          <CloudOff className="h-3.5 w-3.5" /> {messageErreur ?? "Erreur d'enregistrement"}
        </span>
      )}
    </span>
  );

  return (
    <div id="text-editor-wrapper" className="print:m-0 print:block print:h-auto print:p-0" data-print-root="business-plan-editor">
      <div className="sticky top-0 z-10 bg-background border-b print:hidden">
        <Toolbar
          editorState={editorState}
          viewRef={viewRef}
          pageFormat={pageFormat}
          onPageFormatChange={handlePageFormatChange}
          dossierId={dossierId}
          statutSauvegarde={indicateur}
        />
      </div>
      {chargement && (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Chargement du business plan…
        </div>
      )}
      <div className="bg-foreground/10 print:m-0 print:block print:bg-transparent print:p-0" hidden={chargement}>
        <div className="mx-auto grid max-w-345 grid-cols-[250px_minmax(0,1fr)] items-start gap-5 print:block print:max-w-none print:gap-0 max-[900px]:block">
          {editorState && <PageNavigator editorState={editorState} viewRef={viewRef} viewVersion={viewVersion} />}
          <div className="min-w-0 overflow-x-auto py-5 print:overflow-visible print:p-0">
            <div ref={editorRef} />
          </div>
        </div>
      </div>
    </div>
  );
};
