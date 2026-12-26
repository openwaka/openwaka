"use client";

import * as React from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Ellipsis } from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLocale } from "@/lib/i18n";

type SortDirection = "asc" | "desc";
export type SortState = { id: string; direction: SortDirection } | null;

export type DataTableColumn<T> = {
  id: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  /** Providing this makes the column sortable. Null values always sort last. */
  sortValue?: (row: T) => string | number | null;
  /** Direction on the first click. Times and counts usually start with the largest value. */
  firstDirection?: SortDirection;
  headClassName?: string;
  cellClassName?: string;
};

function compareValues(a: string | number | null, b: string | number | null, collator: Intl.Collator): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

export type SortableColumn<T> = Pick<DataTableColumn<T>, "id" | "sortValue" | "firstDirection">;

/**
 * Client-side sorting and pagination for DataTable and custom row lists such as scheduled tasks.
 * Pass all filtered rows. A change to resetKey (filters) or sorting returns to the first page.
 */
export function useSortedPage<T>({
  rows,
  columns,
  defaultSort = null,
  pageSize = 20,
  resetKey = "",
}: {
  rows: T[];
  columns: SortableColumn<T>[];
  defaultSort?: SortState;
  pageSize?: number;
  resetKey?: string;
}) {
  const { locale } = useLocale();
  const [sort, setSortState] = React.useState<SortState>(defaultSort);
  const [page, setPage] = React.useState(1);
  const [seenResetKey, setSeenResetKey] = React.useState(resetKey);
  if (seenResetKey !== resetKey) {
    setSeenResetKey(resetKey);
    setPage(1);
  }

  const sorted = React.useMemo(() => {
    const column = sort ? columns.find((item) => item.id === sort.id) : undefined;
    if (!sort || !column?.sortValue) return rows;
    const collator = new Intl.Collator(locale === "zh" ? "zh-CN" : locale === "pt-BR" ? "pt-BR" : locale === "de" ? "de-DE" : "en", { numeric: true, sensitivity: "base" });
    const value = column.sortValue;
    const sign = sort.direction === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      // Keep nulls last in both sort directions.
      if (va === null || vb === null) return compareValues(va, vb, collator);
      return sign * compareValues(va, vb, collator);
    });
  }, [rows, columns, sort, locale]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pageCount);
  const start = (current - 1) * pageSize;
  const visible = sorted.slice(start, start + pageSize);

  const setSort = (next: SortState) => {
    setSortState(next);
    setPage(1);
  };
  /** Start with the column's firstDirection, then reverse it on subsequent clicks. */
  const toggleSort = (column: SortableColumn<T>) => {
    setSortState((prev) => {
      if (prev?.id !== column.id) return { id: column.id, direction: column.firstDirection ?? "asc" };
      return { id: column.id, direction: prev.direction === "asc" ? "desc" : "asc" };
    });
    setPage(1);
  };

  return { sort, setSort, toggleSort, visible, start, total: sorted.length, page: current, pageCount, setPage };
}

/** Show the row range, total and previous/next controls below the list. Hide them for a single page. */
export function DataTablePagination({
  start,
  shown,
  total,
  page,
  pageCount,
  onPageChange,
}: {
  start: number;
  shown: number;
  total: number;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}) {
  const { t } = useLocale();
  if (pageCount <= 1) return null;
  return (
    <nav aria-label={t("dataTablePagination")} className="flex items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground tabular-nums">
        {t("dataTableRange", { from: start + 1, to: start + shown, total })}
      </p>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t("dataTablePrev")}
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft />
        </Button>
        <span className="min-w-12 text-center text-xs text-muted-foreground tabular-nums">
          {page} / {pageCount}
        </span>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t("dataTableNext")}
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </nav>
  );
}

/**
 * Client-side table with sorting, pagination and an empty state. Below lg, show caller-provided cards.
 * The caller supplies all rows matching its search and filters. Changing resetKey returns to the first page.
 * While the first load is pending, show skeleton rows under the same headers.
 */
export function DataTable<T>({
  label,
  rows,
  columns,
  getRowId,
  rowClassName,
  renderMobileRow,
  empty,
  defaultSort = null,
  pageSize = 20,
  resetKey = "",
  loading = false,
}: {
  label: string;
  rows: T[];
  columns: DataTableColumn<T>[];
  getRowId: (row: T) => string;
  rowClassName?: (row: T) => string | undefined;
  renderMobileRow: (row: T) => React.ReactNode;
  empty: React.ReactNode;
  defaultSort?: SortState;
  pageSize?: number;
  resetKey?: string;
  loading?: boolean;
}) {
  const { sort, toggleSort, visible, start, total, page, pageCount, setPage } = useSortedPage({
    rows,
    columns,
    defaultSort,
    pageSize,
    resetKey,
  });

  if (loading) return <DataTableSkeleton label={label} columns={columns} />;
  if (rows.length === 0) return <>{empty}</>;

  return (
    <div className="space-y-3">
      <ul
        aria-label={label}
        className="min-w-0 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-surface lg:hidden"
      >
        {visible.map((row) => (
          <li key={getRowId(row)} className="px-4 py-4">
            {renderMobileRow(row)}
          </li>
        ))}
      </ul>

      <div className="hidden min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-surface lg:block">
        <Table aria-label={label}>
          <TableHeader>
            <TableRow className="bg-muted/30 hover:bg-muted/30">
              {columns.map((column) => {
                const active = sort?.id === column.id ? sort.direction : null;
                return (
                  <TableHead
                    key={column.id}
                    aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
                    className={cn("h-9 px-3 text-xs font-medium text-muted-foreground", column.headClassName)}
                  >
                    {column.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(column)}
                        className={cn(
                          "-mx-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring",
                          active ? "text-foreground" : null,
                        )}
                      >
                        {column.header}
                        {active === "asc" ? (
                          <ArrowUp className="size-3.5" aria-hidden />
                        ) : active === "desc" ? (
                          <ArrowDown className="size-3.5" aria-hidden />
                        ) : (
                          <ChevronsUpDown className="size-3.5 opacity-50" aria-hidden />
                        )}
                      </button>
                    ) : (
                      column.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((row) => (
              <TableRow key={getRowId(row)} className={cn("hover:bg-muted/40", rowClassName?.(row))}>
                {columns.map((column) => (
                  <TableCell key={column.id} className={cn("px-3 py-2.5", column.cellClassName)}>
                    {column.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <DataTablePagination
        start={start}
        shown={visible.length}
        total={total}
        page={page}
        pageCount={pageCount}
        onPageChange={setPage}
      />
    </div>
  );
}

const SKELETON_ROWS = 6;

/** Initial loading placeholder with real headers on wide screens and cards on narrow screens. Each cell shows a gray bar. */
function DataTableSkeleton<T>({ label, columns }: { label: string; columns: DataTableColumn<T>[] }) {
  return (
    <div aria-busy="true" aria-label={label}>
      <ul aria-hidden className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-surface lg:hidden">
        {Array.from({ length: 4 }, (_, index) => (
          <li key={index} className="space-y-3 px-4 py-4">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-3/5" />
            <Skeleton className="h-3 w-1/4" />
          </li>
        ))}
      </ul>
      <div aria-hidden className="hidden overflow-hidden rounded-xl border border-border bg-card shadow-surface lg:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30 hover:bg-muted/30">
              {columns.map((column) => (
                <TableHead key={column.id} className={cn("h-9 px-3 text-xs font-medium text-muted-foreground", column.headClassName)}>
                  {column.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: SKELETON_ROWS }, (_, row) => (
              <TableRow key={row} className="hover:bg-transparent">
                {columns.map((column, index) => (
                  <TableCell key={column.id} className={cn("h-14 px-3", column.cellClassName)}>
                    <Skeleton className={cn("h-3.5", index === 0 ? "w-32" : "w-16")} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** Row actions menu. Callers use triggerRef to restore focus when a dialog opened from the menu closes. */
export function RowActionsMenu({
  label,
  triggerRef,
  disabled,
  children,
}: {
  label: string;
  triggerRef?: React.Ref<HTMLButtonElement>;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent>{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
