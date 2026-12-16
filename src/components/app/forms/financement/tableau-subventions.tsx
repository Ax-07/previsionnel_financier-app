"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useReloadScenarioData } from "@/hooks/use-reload-scenario-data";
import { formatNumber } from "@/lib/format";
import { HYPOTHESE_TYPE_OPTIONS } from "@/lib/schemas/hypothese";
import { TYPES_SUBVENTION, type SubventionRow } from "@/lib/schemas/financement";
import type { ImmobilisationRow } from "@/lib/schemas/investissement";
import { cn } from "@/lib/utils";
import { saveSubventions } from "@/app/actions/financement";
import { cellInput, cellSelect } from "../helpers/cell-styles";
import { RowActions } from "../helpers/row-actions";
import { SectionHeader } from "../helpers/section-header";
import { Td, Th, NumericCellInput } from "../helpers/table-helpers";

type LocalSubvention = SubventionRow & { id: string; _dirty?: boolean };

const AIDE: Record<SubventionRow["type"], string> = {
  SUBVENTION_INVESTISSEMENT:
    "Capitaux propres, puis virée au résultat au rythme de l'amortissement du bien financé (imposition étalée d'autant).",
  AIDE_DEMARRAGE: "Subvention d'exploitation : produit de l'exercice d'obtention, comprise dans l'EBE.",
  SUBVENTION_EXPLOITATION: "Produit de l'exercice d'obtention, compris dans l'EBE.",
  PRET_HONNEUR: "Prêt personnel au dirigeant, apporté à la société en compte courant.",
  AUTRE: "Traitée comme une subvention d'exploitation.",
};

export interface TableauSubventionsProps {
  dossierId: string;
  initialData: SubventionRow[];
  immobilisations: ImmobilisationRow[];
  dateDebutExerciceN?: string;
}

export function TableauSubventions({
  dossierId,
  initialData,
  immobilisations,
  dateDebutExerciceN,
}: TableauSubventionsProps) {
  const [rows, setRows] = useState<LocalSubvention[]>(() =>
    initialData.map((r, i) => ({ ...r, id: r.id ?? `__new__${i}` })),
  );
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const [isPending, startTransition] = useTransition();
  const reloadScenario = useReloadScenarioData();
  const isDirty = rows.some((r) => r._dirty) || deletedIds.length > 0;
  const immosAmortissables = immobilisations.filter((i) => i.id && i.modeAmortissement !== "AUCUN");

  const update = (id: string, patch: Partial<SubventionRow>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch, _dirty: true } : r)));

  const add = () =>
    setRows((prev) => [
      ...prev,
      {
        id: `__new__${Date.now()}`,
        libelle: "",
        type: "SUBVENTION_INVESTISSEMENT",
        montant: 0,
        hypothese: "COMMUNE",
        dateObtention: dateDebutExerciceN?.slice(0, 10) ?? null,
        dateEncaissement: null,
        immobilisationId: null,
        actif: true,
        _dirty: true,
      },
    ]);

  const remove = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
    if (!id.startsWith("__new__")) setDeletedIds((prev) => [...prev, id]);
  };

  const duplicate = (id: string) =>
    setRows((prev) => {
      const src = prev.find((r) => r.id === id);
      return src ? [...prev, { ...src, id: `__new__${Date.now()}`, _dirty: true }] : prev;
    });

  const save = () =>
    startTransition(async () => {
      const dirty = rows.filter((r) => r._dirty).map(({ _dirty: _, ...r }) => r);
      const res = await saveSubventions(dossierId, dirty, deletedIds);
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      const map = res.idMap ?? {};
      setRows((prev) => prev.map((r) => ({ ...r, id: map[r.id] ?? r.id, _dirty: false })));
      setDeletedIds([]);
      toast.success("Subventions et aides enregistrées.");
      reloadScenario(dossierId);
    });

  const total = rows.filter((r) => r.actif !== false).reduce((s, r) => s + (r.montant ?? 0), 0);

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Subventions, aides et prêts d'honneur"
        description="Comptabilisés à la date d'obtention, encaissés à la date d'encaissement (subvention à recevoir entre les deux)."
        isDirty={isDirty}
        isSaving={isPending}
        onAdd={add}
        onSave={save}
      />
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <Th className="w-8 text-center">Actif</Th>
              <Th className="min-w-48">Libellé</Th>
              <Th className="w-28">Hypothèse</Th>
              <Th className="w-56">Type</Th>
              <Th className="w-32">Obtention</Th>
              <Th className="w-32">Encaissement</Th>
              <Th className="w-28">Montant (€)</Th>
              <Th className="min-w-44">Bien financé</Th>
              <Th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-6 text-center text-xs text-muted-foreground">
                  Aucune subvention ni aide. Cliquez sur « Ajouter » pour commencer.
                </td>
              </tr>
            )}
            {rows.map((row) => (
              <tr
                key={row.id}
                title={AIDE[row.type]}
                className={cn(
                  "border-t border-border bg-background hover:bg-muted/30 transition-colors",
                  row._dirty && "bg-amber-50/40 dark:bg-amber-900/10",
                  row.actif === false && "opacity-50",
                )}
              >
                <Td className="text-center px-1">
                  <input
                    type="checkbox"
                    checked={row.actif ?? true}
                    onChange={(e) => update(row.id, { actif: e.target.checked })}
                    className="h-3.5 w-3.5 cursor-pointer accent-primary"
                  />
                </Td>
                <Td>
                  <input
                    className={cellInput}
                    value={row.libelle}
                    placeholder="Libellé"
                    onChange={(e) => update(row.id, { libelle: e.target.value })}
                  />
                </Td>
                <Td>
                  <select
                    className={cellSelect}
                    value={row.hypothese}
                    onChange={(e) => update(row.id, { hypothese: e.target.value as SubventionRow["hypothese"] })}
                  >
                    {HYPOTHESE_TYPE_OPTIONS.map((h) => (
                      <option key={h.value} value={h.value} className="bg-background text-foreground">
                        {h.label}
                      </option>
                    ))}
                  </select>
                </Td>
                <Td>
                  <select
                    className={cellSelect}
                    value={row.type}
                    onChange={(e) => update(row.id, { type: e.target.value as SubventionRow["type"] })}
                  >
                    {TYPES_SUBVENTION.map((t) => (
                      <option key={t.value} value={t.value} className="bg-background text-foreground">
                        {t.label}
                      </option>
                    ))}
                  </select>
                </Td>
                <Td>
                  <input
                    type="date"
                    className={cellInput}
                    value={row.dateObtention ?? ""}
                    onChange={(e) => update(row.id, { dateObtention: e.target.value || null })}
                  />
                </Td>
                <Td>
                  <input
                    type="date"
                    className={cellInput}
                    value={row.dateEncaissement ?? ""}
                    onChange={(e) => update(row.id, { dateEncaissement: e.target.value || null })}
                  />
                </Td>
                <Td>
                  <NumericCellInput
                    value={row.montant}
                    onChange={(v) => update(row.id, { montant: v })}
                    min={0}
                    step={0.01}
                  />
                </Td>
                <Td>
                  <select
                    className={cellSelect}
                    value={row.immobilisationId ?? ""}
                    disabled={row.type !== "SUBVENTION_INVESTISSEMENT"}
                    onChange={(e) => update(row.id, { immobilisationId: e.target.value || null })}
                    title="Sans bien désigné, la quote-part suit l'amortissement de l'ensemble des immobilisations."
                  >
                    <option value="" className="bg-background text-foreground">
                      {row.type === "SUBVENTION_INVESTISSEMENT" ? "Toutes les immobilisations" : "—"}
                    </option>
                    {immosAmortissables.map((i) => (
                      <option key={i.id} value={i.id} className="bg-background text-foreground">
                        {i.libelle}
                      </option>
                    ))}
                  </select>
                </Td>
                <Td className="text-center">
                  <RowActions
                    onDuplicate={() => duplicate(row.id)}
                    onDelete={() => remove(row.id)}
                    isPending={isPending}
                  />
                </Td>
              </tr>
            ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot className="border-t-2 border-border bg-muted/30">
              <tr>
                <td colSpan={6} className="px-2 py-1.5 text-xs font-semibold text-right text-muted-foreground">
                  Total (actifs)
                </td>
                <td className="px-2 py-1.5 pr-4.5 text-[13px] font-semibold text-right tabular-nums">
                  {formatNumber(total)}
                </td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
