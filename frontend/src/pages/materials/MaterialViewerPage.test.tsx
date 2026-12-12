import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import MaterialViewerPage from './MaterialViewerPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const viewer = vi.fn();
vi.mock('@/components/common/InlineFileViewer', () => ({
  InlineFileViewer: (props: { fileName: string; fileType?: string }) => { viewer(props); return <div data-testid="viewer" />; },
}));
const get = vi.fn(async (_id: string) => ({ id: 'm1', originalFileName: 'Induction.mp4', fileType: 'MP4' }));
vi.mock('@/services', () => ({ svc: { materials: { get: (id: string) => get(id), download: vi.fn() } } }));

let cleanup = () => {};
beforeEach(() => { viewer.mockClear(); get.mockClear(); });
afterEach(() => cleanup());

async function open(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element);
  cleanup = () => { act(() => root.unmount()); element.remove(); client.clear(); };
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}><Routes>
      <Route path="/materials/:id/view" element={<MaterialViewerPage />} />
    </Routes></MemoryRouter></QueryClientProvider>);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return element;
}

it('a bookmarked link without the file type reads it from the record before opening the viewer', async () => {
  const el = await open('/materials/m1/view');
  expect(get).toHaveBeenCalledWith('m1');
  // The viewer is never mounted with an unknown type (that would download the whole file).
  expect(viewer.mock.calls.every(([p]) => p.fileType === 'MP4')).toBe(true);
  expect(viewer).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'Induction.mp4', fileType: 'MP4' }));
  expect(el.textContent).toContain('Induction.mp4');
});

it('a link from the app that carries the name and type opens straight away', async () => {
  await open('/materials/m1/view?name=Induction.mp4&type=MP4');
  expect(get).not.toHaveBeenCalled();
  expect(viewer).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'Induction.mp4', fileType: 'MP4' }));
});
