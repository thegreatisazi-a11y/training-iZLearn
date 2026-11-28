import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MyCVPage from './MyCVPage';
import { svc } from '@/services';

vi.mock('@/services', () => ({ svc: { cv: { mine: vi.fn(), save: vi.fn(), mineHistory: vi.fn(async () => ({ versions: [] })) } } }));
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: any) => select({ hasPermission: () => false }) }));
vi.mock('@/lib/printDocument', () => ({ printDocument: vi.fn(), downloadDocumentPdf: vi.fn() }));
const complete = () => ({
  version: 0, status: 'DRAFT', languages: [{ language: 'English' }], qualifications: [{ degree: 'BSc' }], currentRole: 'Operator',
  experienceNotApplicable: true, trainingsNotApplicable: true, publicationsNotApplicable: true,
});
let cv: any; let client: QueryClient; let root: Root | undefined; let container: HTMLDivElement;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const matches = (text: string, match: string | RegExp) => typeof match === 'string' ? text === match : match.test(text);
function getText(match: string | RegExp): HTMLElement {
  const element = Array.from(container.querySelectorAll<HTMLElement>('*')).find((el) => matches(el.textContent ?? '', match) && !Array.from(el.children).some((child) => matches(child.textContent ?? '', match)));
  if (!element) throw new Error(`Text not found: ${match}`);
  return element;
}
function buttons(match: string | RegExp) { return Array.from(container.querySelectorAll('button')).filter((el) => matches(el.textContent?.trim() ?? '', match)); }
async function waitFor(check: () => void) {
  for (let attempt = 0; attempt < 100; attempt++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    try { check(); return; } catch (error) { if (attempt === 99) throw error; }
  }
}
const screen = {
  getByText: getText,
  async findByText(match: string | RegExp) { await waitFor(() => { getText(match); }); return getText(match); },
  getByPlaceholderText(value: string) { const el = Array.from(container.querySelectorAll('input')).find((input) => input.placeholder === value); if (!el) throw new Error(`Input not found: ${value}`); return el; },
  getByRole(_role: 'button', options: { name: string | RegExp }) { const el = buttons(options.name)[0]; if (!el) throw new Error(`Button not found: ${options.name}`); return el; },
  queryByRole(_role: 'button', options: { name: string | RegExp }) { return buttons(options.name)[0] ?? null; },
  getAllByRole(_role: 'button', options: { name: string | RegExp }) { return buttons(options.name); },
};
const fireEvent = {
  click(element: HTMLElement) { act(() => element.click()); },
  change(element: HTMLInputElement, event: { target: { value: string } }) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, event.target.value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
  },
};
const header = { employeeName: 'Employee', employeeCode: 'E1', supervisorName: 'Priya Shah' };
beforeEach(() => {
  vi.clearAllMocks(); cv = complete();
  vi.mocked(svc.cv.mine).mockImplementation(async () => ({ header, cv }) as never);
  vi.mocked(svc.cv.save).mockImplementation(async (body: any) => {
    cv = { ...cv, ...body, version: body.status === 'SUBMITTED' ? (cv?.version ?? 0) + 1 : cv?.version ?? 0, submittedAt: '2026-11-28T06:00:00Z' };
    return cv;
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; container?.remove(); client.clear(); });
async function show() {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  await act(async () => { root!.render(<QueryClientProvider client={client}><MyCVPage /></QueryClientProvider>); });
  await screen.findByText('Employee');
}

it('submits a saved complete draft directly from the main screen and refreshes history', async () => {
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await show();
  expect(screen.getByPlaceholderText('Language (e.g. English)').matches(':disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
  await waitFor(() => expect(svc.cv.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'SUBMITTED', currentRole: 'Operator' })));
  await screen.findByText('Awaiting supervisor review');
  expect(screen.getByText('Reviewer: Priya Shah')).toBeTruthy();
  expect(screen.getByText(/Submitted:/)).toBeTruthy();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['my-cv-history'] });
});

it('shows missing sections and opens an incomplete CV with Complete CV', async () => {
  cv = { version: 0, status: 'DRAFT', currentRole: 'Operator' };
  await show();
  expect(screen.getByText(/Language\(s\) Known, Educational Qualifications/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Complete CV' }));
  expect((screen.getByRole('button', { name: 'Submit for review' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByPlaceholderText('Language (e.g. English)').matches(':disabled')).toBe(false);
});

it('disables draft saves when entering Edit and when edits are reverted', async () => {
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const save = screen.getByRole('button', { name: 'Save as Draft' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  const language = screen.getByPlaceholderText('Language (e.g. English)');
  fireEvent.change(language, { target: { value: 'French' } }); expect(save.disabled).toBe(false);
  fireEvent.change(language, { target: { value: 'English' } }); expect(save.disabled).toBe(true);
  expect(svc.cv.save).not.toHaveBeenCalled();
});

it('does not treat blank rows or an unchanged default No as meaningful edits', async () => {
  await show(); fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.click(screen.getAllByRole('button', { name: /Add row/ })[0]);
  expect((screen.getByRole('button', { name: 'Save as Draft' }) as HTMLButtonElement).disabled).toBe(true);
});

it('lets a returned CV be resubmitted without requiring another edit', async () => {
  cv = { ...complete(), status: 'REJECTED', version: 2, reviewComment: 'Please confirm', reviewedByName: 'Review Supervisor', reviewedAt: '2026-11-28T06:00:00Z' };
  await show();
  expect(screen.getByText('Returned for correction')).toBeTruthy();
  expect(screen.getByText(/Reviewed by: Review Supervisor/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
  await waitFor(() => expect(svc.cv.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'SUBMITTED' })));
});

it('saves changed content as a draft without showing a new submitted version', async () => {
  cv = { ...complete(), status: 'APPROVED', version: 3 };
  await show(); fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByPlaceholderText('Language (e.g. English)'), { target: { value: 'French' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save as Draft' }));
  await screen.findByText('Draft (last version: v3)');
  expect(svc.cv.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'DRAFT', languages: [{ language: 'French', read: false, write: false, understand: false }] }));
});

it('offers completion for a new CV and labels it as not submitted', async () => {
  cv = null; await show();
  expect(screen.getByText('Not submitted yet')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Complete CV' })).toBeTruthy();
});

it('does not offer duplicate submission for an unchanged CV awaiting review', async () => {
  cv = { ...complete(), status: 'SUBMITTED', version: 1 };
  await show();
  expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect((screen.getByRole('button', { name: 'Submit for review' }) as HTMLButtonElement).disabled).toBe(true);
});

it('explains when a submitted CV has no assigned reviewer', async () => {
  cv = { ...complete(), status: 'SUBMITTED', version: 1 };
  vi.mocked(svc.cv.mine).mockResolvedValue({ header: { employeeName: 'Employee', employeeCode: 'E1', supervisorName: null }, cv } as never);
  await show(); expect(screen.getByText('Reviewer not assigned — contact administrator.')).toBeTruthy();
});
