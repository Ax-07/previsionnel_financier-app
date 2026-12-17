/**
 * Éditeur du business plan : modèle de document, tableaux financiers
 * (insertion, lignes masquées, mise à jour).
 */
import { describe, it, expect } from "vitest";
import { EditorState, type Transaction } from "prosemirror-state";
import { Node as ProseMirrorNode } from "prosemirror-model";
import { schema } from "@/components/app/business-plan-editor/text-editor/schema";
import { createTemplateDoc } from "@/components/app/business-plan-editor/text-editor/templateContent";
import {
  buildFinancialTableNode,
  financialTableIds,
  insertFinancialTable,
  refreshFinancialTables,
  type NormalizedTable,
} from "@/components/app/business-plan-editor/text-editor/toolbar/commands";
import { bilanDataToTable } from "@/lib/editor/controle-to-prosemirror";
import { buildFinCalc } from "@/lib/finance/calculs";
import { buildBilanRows } from "@/lib/finance/aggregations/bilan";
import { DATE_DEMARRAGE, SCENARIO_CREATION } from "@/lib/finance/__tests__/fixtures/scenario-creation";

const table = (valeur: string): NormalizedTable => ({
  title: "Test",
  headers: ["Libellé", "N"],
  rows: [{ cells: ["Chiffre d'affaires", valeur], isSectionHeader: false }],
});

const texte = (doc: ProseMirrorNode) => doc.textContent;

describe("Modèle de business plan", () => {
  it("est un document valide et se relit après enregistrement (JSON)", () => {
    const doc = createTemplateDoc();
    expect(() => doc.check()).not.toThrow();
    const relu = ProseMirrorNode.fromJSON(schema, JSON.parse(JSON.stringify(doc.toJSON())));
    expect(relu.eq(doc)).toBe(true);
    expect(texte(doc)).toContain("Le prévisionnel financier");
  });
});

describe("Tableaux financiers", () => {
  it("le tableau inséré garde son identifiant, y compris après enregistrement", () => {
    let state = EditorState.create({ schema, doc: createTemplateDoc() });
    insertFinancialTable(table("100"), "cr")(state, (tr) => { state = state.apply(tr); });
    expect(financialTableIds(state.doc)).toEqual(["cr"]);
    const relu = ProseMirrorNode.fromJSON(schema, state.doc.toJSON());
    expect(financialTableIds(relu)).toEqual(["cr"]);
  });

  it("la mise à jour remplace les chiffres des seuls tableaux financiers", () => {
    let state = EditorState.create({ schema, doc: createTemplateDoc() });
    const apply = (tr: Transaction) => { state = state.apply(tr); };
    insertFinancialTable(table("100"), "cr")(state, apply);
    insertFinancialTable(table("ancien manuel"), null)(state, apply);
    expect(refreshFinancialTables({ cr: table("250") })(state, apply)).toBe(true);
    expect(texte(state.doc)).toContain("250");
    expect(texte(state.doc)).not.toContain("100");
    expect(texte(state.doc)).toContain("ancien manuel");
  });

  it("sans tableau financier dans le document, rien n'est fait", () => {
    const state = EditorState.create({ schema, doc: createTemplateDoc() });
    expect(refreshFinancialTables({ cr: table("1") })(state)).toBe(false);
  });

  it("buildFinancialTableNode crée une ligne d'en-tête et une ligne par donnée", () => {
    const node = buildFinancialTableNode(schema, table("1"), "bilan")!;
    expect(node.attrs.financialTable).toBe("bilan");
    expect(node.childCount).toBe(2);
  });
});

describe("Lignes masquées si nulles", () => {
  it("ne sont pas insérées dans le tableau du bilan", () => {
    const fc = buildFinCalc(SCENARIO_CREATION, DATE_DEMARRAGE);
    const bilan = buildBilanRows(fc.filteredData, fc);
    const masquees = bilan.rows.filter(
      (r) => r.hideIfZero && (["y1", "y2", "y3"] as const).every((k) => !r.values[k].amount),
    );
    expect(masquees.length).toBeGreaterThan(0);
    const tableau = bilanDataToTable({ ...bilan, yearLabels: { y1: "N", y2: "N+1", y3: "N+2" } } as never);
    const libelles = tableau.rows.map((r) => r.cells[0]);
    for (const r of masquees) expect(libelles).not.toContain(r.label);
  });
});
