import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type RowData,
  type VisibilityState,
} from "@tanstack/react-table";
import type { MouseEvent } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

// Shared read-only `DataTable` (`ui.data-table`, TASK-044): TanStack Table v8
// over the ported `table` primitive. White surface, 40 px header, 14 px cells;
// a row may open a detail (peek) on click. Sorting, selection and paging stay
// with the caller, which owns the data source.

declare module "@tanstack/react-table" {
  // Type parameters must match the library's declaration to merge.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /** Classes of the column's `<th>` (for example a fixed width). */
    headClassName?: string;
    /** Accessible label of `<th>` when the visible header is shortened. */
    headerAriaLabel?: string;
    /** Classes of each `<td>` of the column. */
    cellClassName?: string;
  }
}

export interface DataTableProps<Row> {
  // Columns mix value types; TanStack's own examples type them this way.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<Row, any>[];
  data: Row[];
  getRowId: (row: Row) => string;
  /** Accessible name of the table. */
  label: string;
  /** Hidden columns by column id (priority columns on narrow widths). */
  columnVisibility?: VisibilityState;
  /** Row id shown as selected (`data-state="selected"`), e.g. the open peek. */
  selectedRowId?: string | null;
  /** Called when a row is clicked; keyboard users activate a control inside the row. */
  onRowClick?: (row: Row, rowElement: HTMLTableRowElement) => void;
  className?: string;
}

export function DataTable<Row>({
  columns,
  data,
  getRowId,
  label,
  columnVisibility,
  selectedRowId,
  onRowClick,
  className,
}: DataTableProps<Row>) {
  const table = useReactTable({
    data,
    columns,
    getRowId: (row) => getRowId(row),
    getCoreRowModel: getCoreRowModel(),
    state: { columnVisibility: columnVisibility ?? {} },
  });

  function handleRowClick(row: Row, event: MouseEvent<HTMLTableRowElement>) {
    onRowClick?.(row, event.currentTarget);
  }

  return (
    <div
      data-slot="data-table"
      className={cn("w-full overflow-hidden rounded-lg border border-border bg-background", className)}
    >
      <Table aria-label={label} className="table-fixed">
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id} className="hover:bg-transparent">
              {headerGroup.headers.map((header) => (
                <TableHead
                  key={header.id}
                  scope="col"
                  aria-label={header.column.columnDef.meta?.headerAriaLabel}
                  className={cn(
                    "px-3 text-xs font-medium text-text-secondary",
                    header.column.columnDef.meta?.headClassName,
                  )}
                >
                  {header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow
              key={row.id}
              data-row-id={row.id}
              data-state={row.id === selectedRowId ? "selected" : undefined}
              className={onRowClick ? "cursor-pointer" : undefined}
              onClick={onRowClick ? (event) => handleRowClick(row.original, event) : undefined}
            >
              {row.getVisibleCells().map((cell) => (
                <TableCell
                  key={cell.id}
                  className={cn(
                    "min-w-0 px-3 py-2.5 text-sm text-foreground",
                    cell.column.columnDef.meta?.cellClassName,
                  )}
                >
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
