import { ReactNode, useMemo, useState } from 'react';
import { Table, THead, TBody, TR, TH, TD } from '../ui/table';
import { PageLoader } from '../ui/spinner';
import { EmptyState } from './EmptyState';
import { Button } from '../ui/button';
import { sortTableRows, type SortValue } from '@/lib/tableSort';

export interface Column<T> {
  key: string;
  header: string;
  render?: (row: T) => ReactNode;
  className?: string;
  /**
   * Makes the column sortable. A server-paged table sends it to the API as `sortBy`, so it
   * must be a field the API accepts; a table whose rows are all on screen sorts them here.
   */
  sortKey?: string;
  /** Client-side sort value when the cell shows something other than `row[sortKey]`. */
  sortValue?: (row: T) => SortValue;
}

export interface TableSort { key: string; direction: 'asc' | 'desc' }

export function DataTable<T extends { id?: string }>({
  columns,
  rows,
  loading,
  page = 1,
  pageSize = 50,
  total = 0,
  onPageChange,
  emptyText,
  onRowClick,
  selectable,
  selectedIds,
  onToggleRow,
  onToggleAll,
  sort,
  onSortChange,
  tableClassName,
}: {
  columns: Column<T>[];
  rows: T[];
  loading?: boolean;
  page?: number;
  pageSize?: number;
  total?: number;
  onPageChange?: (p: number) => void;
  emptyText?: string;
  /** Drill-down: when set, rows become clickable and call this with the row. */
  onRowClick?: (row: T) => void;
  /** Bulk operations: render a leading checkbox column and manage selection. */
  selectable?: boolean;
  selectedIds?: Set<string>;
  onToggleRow?: (id: string) => void;
  onToggleAll?: (ids: string[], checked: boolean) => void;
  sort?: TableSort | null;
  onSortChange?: (sort: TableSort) => void;
  tableClassName?: string;
}) {
  // Server sorting when the page handles it. Otherwise sort here, but only when every row is
  // on screen: sorting one server page would silently reorder a fraction of the list.
  const [localSort, setLocalSort] = useState<TableSort | null>(null);
  const serverSorted = !!onSortChange;
  const localSortable = !serverSorted && (!onPageChange || total <= rows.length);
  const activeSort = serverSorted ? sort ?? null : localSortable ? localSort : null;
  const changeSort = serverSorted ? onSortChange : localSortable ? setLocalSort : undefined;
  const shownRows = useMemo(() => {
    if (!localSortable || !localSort) return rows;
    const column = columns.find((c) => c.sortKey === localSort.key);
    return sortTableRows(rows, localSort, (row, key) =>
      column?.sortValue ? column.sortValue(row) : ((row as Record<string, unknown>)[key] as SortValue));
  }, [rows, columns, localSort, localSortable]);

  if (loading) return <PageLoader />;
  if (!rows.length) return <EmptyState message={emptyText} />;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rowIds = rows.map((r) => r.id).filter((id): id is string => !!id);
  const allSelected = selectable && rowIds.length > 0 && rowIds.every((id) => selectedIds?.has(id));

  return (
    <div className="iz-card overflow-hidden">
      <Table className={tableClassName}>
        <THead>
          <TR>
            {selectable && (
              <TH className="w-10">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={!!allSelected}
                  onChange={(e) => onToggleAll?.(rowIds, e.target.checked)}
                />
              </TH>
            )}
            {columns.map((c) => (
              <TH key={c.key} className={c.className} aria-sort={c.sortKey && activeSort?.key === c.sortKey ? (activeSort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                {c.sortKey && changeSort ? (
                  <button type="button" className="inline-flex items-center gap-1 text-left uppercase hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => changeSort({ key: c.sortKey!, direction: activeSort?.key === c.sortKey && activeSort?.direction === 'asc' ? 'desc' : 'asc' })}>
                    {c.header}<span aria-hidden="true" className={activeSort?.key === c.sortKey ? 'text-primary' : 'text-slate-300'}>{activeSort?.key === c.sortKey ? (activeSort?.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
                  </button>
                ) : c.header}
              </TH>
            ))}
          </TR>
        </THead>
        <TBody>
          {shownRows.map((r, i) => (
            <TR
              key={r.id ?? i}
              className={onRowClick ? 'cursor-pointer' : undefined}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
            >
              {selectable && (
                <TD className="w-10" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label="Select row"
                    checked={!!(r.id && selectedIds?.has(r.id))}
                    onChange={() => r.id && onToggleRow?.(r.id)}
                  />
                </TD>
              )}
              {columns.map((c) => (
                <TD key={c.key} className={c.className}>
                  {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '—')}
                </TD>
              ))}
            </TR>
          ))}
        </TBody>
      </Table>
      {onPageChange && total > pageSize && (
        <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2 text-sm text-slate-600">
          <span>
            Page {page} of {totalPages} · {total} records
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
              Prev
            </Button>
            <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
