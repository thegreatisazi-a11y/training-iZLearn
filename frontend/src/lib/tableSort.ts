import type { TableSort } from '@/components/common/DataTable';

export type SortValue = string | number | boolean | Date | null | undefined;

const normalise = (v: SortValue): Exclude<SortValue, Date> => (v instanceof Date ? v.getTime() : v);

/** Sort a complete client-side collection before rendering; never use on one server page. */
export function sortTableRows<T>(rows: T[], sort: TableSort | null, value: (row: T, key: string) => SortValue): T[] {
  if (!sort) return rows;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return rows.map((row, index) => ({ row, index })).sort((a, b) => {
    const left = normalise(value(a.row, sort.key));
    const right = normalise(value(b.row, sort.key));
    if (left == null || left === '') return right == null || right === '' ? a.index - b.index : 1;
    if (right == null || right === '') return -1;
    const comparison = typeof left === 'number' && typeof right === 'number'
      ? left - right
      : typeof left === 'boolean' && typeof right === 'boolean'
        ? Number(left) - Number(right)
        : collator.compare(String(left), String(right));
    return (sort.direction === 'asc' ? comparison : -comparison) || a.index - b.index;
  }).map(({ row }) => row);
}
