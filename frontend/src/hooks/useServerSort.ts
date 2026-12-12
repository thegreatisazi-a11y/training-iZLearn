import { useState } from 'react';
import type { TableSort } from '@/components/common/DataTable';

/**
 * Column sorting for a server-paged list: the sort travels to the API as sortBy/sortDir
 * (each list accepts only its own sortable columns) and changing it returns to page 1.
 */
export function useServerSort(setPage?: (page: number) => void) {
  const [sort, setSort] = useState<TableSort | null>(null);
  return {
    sort,
    sortParams: sort ? { sortBy: sort.key, sortDir: sort.direction } : {},
    onSortChange: (next: TableSort) => {
      setSort(next);
      setPage?.(1);
    },
  };
}
