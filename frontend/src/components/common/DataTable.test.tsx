import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { DataTable, type TableSort } from './DataTable';

describe('sortable data table headers', () => {
  it('toggles ascending and descending with an accessible sort state', () => {
    function Example() {
      const [sort, setSort] = useState<TableSort | null>(null);
      return <DataTable columns={[{ key: 'name', header: 'Name', sortKey: 'name' }]} rows={[{ id: '1', name: 'Alpha' }]} sort={sort} onSortChange={setSort} />;
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      act(() => root.render(<Example />));
      const button = host.querySelector('th button') as HTMLButtonElement;
      expect(button.textContent).toContain('Name');
      act(() => button.click());
      expect(host.querySelector('th')?.getAttribute('aria-sort')).toBe('ascending');
      act(() => button.click());
      expect(host.querySelector('th')?.getAttribute('aria-sort')).toBe('descending');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  const mount = (ui: JSX.Element) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(ui));
    const names = () => Array.from(host.querySelectorAll('tbody tr')).map((tr) => tr.textContent);
    const click = () => act(() => (host.querySelector('th button') as HTMLButtonElement).click());
    return { host, names, click, done: () => { act(() => root.unmount()); host.remove(); } };
  };
  const rows = [{ id: '1', name: 'beta' }, { id: '2', name: 'Alpha' }, { id: '3', name: 'gamma' }];

  it('sorts a fully loaded table in the browser, case-insensitively', () => {
    const t = mount(<DataTable columns={[{ key: 'name', header: 'Name', sortKey: 'name' }]} rows={rows} />);
    try {
      expect(t.names()).toEqual(['beta', 'Alpha', 'gamma']);
      t.click();
      expect(t.names()).toEqual(['Alpha', 'beta', 'gamma']);
      t.click();
      expect(t.names()).toEqual(['gamma', 'beta', 'Alpha']);
    } finally {
      t.done();
    }
  });

  it('does not sort one page of a server-paged table in the browser', () => {
    // 3 rows shown out of 10: a local sort would order only this page, so the header stays plain.
    const t = mount(<DataTable columns={[{ key: 'name', header: 'Name', sortKey: 'name' }]} rows={rows} page={1} pageSize={3} total={10} onPageChange={() => {}} />);
    try {
      expect(t.host.querySelector('th button')).toBeNull();
      expect(t.names()).toEqual(['beta', 'Alpha', 'gamma']);
    } finally {
      t.done();
    }
  });
});
