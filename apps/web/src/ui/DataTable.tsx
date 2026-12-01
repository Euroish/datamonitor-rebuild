import {
  createSortedRowModel,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useState } from "react";

const editorialFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns,
});

export type EditorialColumnDef<TData extends RowData> = ColumnDef<
  typeof editorialFeatures,
  TData,
  unknown
>;

interface DataTableProps<TData extends RowData> {
  data: readonly TData[];
  columns: EditorialColumnDef<TData>[];
  getRowId?: (row: TData) => string;
  activeRowId?: string | null;
  onRowActivate?: (row: TData) => void;
  ariaLabel: string;
}

/**
 * Reusable TanStack Table v9 sortable editorial data table (tree-shaken `rowSortingFeature`).
 * Powers Monitors' accessible Chart <-> Table toggle and upcoming R6 mention-matrix views.
 */
export function DataTable<TData extends RowData>({
  data,
  columns,
  getRowId,
  activeRowId = null,
  onRowActivate,
  ariaLabel,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([]);

  const table = useTable<typeof editorialFeatures, TData>({
    features: editorialFeatures,
    data: data as TData[],
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: getRowId ? (row) => getRowId(row) : undefined,
  });

  return (
    <div
      data-slot="editorial-data-table"
      className="overflow-x-auto rounded-[12px] bg-[var(--color-canvas)] ring-1 ring-[var(--color-border-subtle)]"
    >
      <table
        aria-label={ariaLabel}
        className="w-full border-collapse text-left text-[13px] tabular-nums"
      >
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr
              key={headerGroup.id}
              className="border-b border-[var(--color-border-subtle)] text-[var(--color-ink-muted)]"
            >
              {headerGroup.headers.map((header) => {
                const canSort = header.column.getCanSort();
                const sorted = header.column.getIsSorted();
                const alignRight =
                  (header.column.columnDef.meta as { align?: "left" | "right" } | undefined)
                    ?.align === "right";
                return (
                  <th
                    key={header.id}
                    className={`px-4 py-2.5 font-medium ${alignRight ? "text-right" : "text-left"}`}
                  >
                    {header.isPlaceholder ? null : canSort ? (
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className={`inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-[var(--color-ink)] ${
                          alignRight ? "flex-row-reverse" : ""
                        }`}
                      >
                        <table.FlexRender header={header} />
                        {sorted === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : sorted === "desc" ? (
                          <ArrowDown className="size-3" />
                        ) : (
                          <ArrowUpDown className="size-3 opacity-45" />
                        )}
                      </button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>

        <tbody className="divide-y divide-[var(--color-border-subtle)] bg-[var(--color-surface)]">
          {table.getRowModel().rows.map((row) => {
            const isActive = activeRowId !== null && row.id === activeRowId;
            return (
              <tr
                key={row.id}
                tabIndex={onRowActivate ? 0 : undefined}
                onClick={onRowActivate ? () => onRowActivate(row.original) : undefined}
                onKeyDown={
                  onRowActivate
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onRowActivate(row.original);
                        }
                      }
                    : undefined
                }
                className={`transition-colors ${
                  onRowActivate ? "cursor-pointer hover:bg-[var(--color-canvas)]" : ""
                } ${isActive ? "bg-[var(--color-inset)] font-medium" : ""}`}
              >
                {row.getAllCells().map((cell) => {
                  const alignRight =
                    (cell.column.columnDef.meta as { align?: "left" | "right" } | undefined)
                      ?.align === "right";
                  return (
                    <td
                      key={cell.id}
                      className={`px-4 py-2.5 ${alignRight ? "text-right" : "text-left"}`}
                    >
                      <table.FlexRender cell={cell} />
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
