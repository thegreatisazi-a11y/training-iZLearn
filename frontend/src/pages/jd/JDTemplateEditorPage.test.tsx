import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import JDTemplateEditorPage from './JDTemplateEditorPage';
import { svc } from '@/services';
import { useAuthStore } from '@/store/authStore';
import { toast } from '@/store/uiStore';

vi.mock('@/services', () => ({ svc: { jds: { formLookups: vi.fn(), getTemplate: vi.fn(), updateTemplate: vi.fn(), createTemplate: vi.fn() } } }));
vi.mock('@/store/uiStore', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/common/RichTextEditor', () => ({ RichTextEditor: ({ value, onChange }: any) => <textarea value={value} onChange={(e) => onChange(e.target.value)} />, importWordToHtml: vi.fn(), importExcelToHtml: vi.fn() }));
vi.mock('@/components/common/ESignatureModal', () => ({ ESignatureModal: ({ open, onConfirm }: any) => open ? <button onClick={() => void onConfirm({ windowsUsername: 'editor', signaturePassword: 'test', meaning: 'Approved' })}>Confirm signature</button> : null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const initial = useAuthStore.getState();
let root: Root | undefined; let container: HTMLDivElement; let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { permissions: { jobDescription: { view: true, assign: true }, jdTemplates: { view: true, edit: true } } } as any });
  vi.mocked(svc.jds.formLookups).mockResolvedValue({ departments: [], functionalRoles: [{ id: 'role', displayName: 'Operator' }] });
  vi.mocked(svc.jds.getTemplate).mockResolvedValue({ id: 'template', version: 3, functionalRoleId: 'role', title: 'Master JD', content: '<p>Responsibilities</p>' } as never);
  vi.mocked(svc.jds.updateTemplate).mockResolvedValue({ version: 4, issuedCount: 2, failedCount: 0, notificationFailedCount: 0, issuanceError: false } as never);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; container?.remove(); client.clear(); useAuthStore.setState(initial); });
async function until(check: () => void) {
  for (let n = 0; n < 100; n++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    try { check(); return; } catch (error) { if (n === 99) throw error; }
  }
}
function button(name: string) { const found = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.trim() === name); if (!found) throw new Error(`Button not found: ${name}`); return found; }
async function click(name: string) { await act(async () => { button(name).click(); }); }
async function show() {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  await act(async () => { root!.render(<MemoryRouter initialEntries={['/job-descriptions/templates/template']}><QueryClientProvider client={client}><Routes><Route path="/job-descriptions/templates/:id" element={<JDTemplateEditorPage />} /><Route path="/job-descriptions" element={<div>JD list</div>} /></Routes></QueryClientProvider></MemoryRouter>); });
  await until(() => expect(container.querySelector('input[placeholder="At least 5 characters"]')).not.toBeNull());
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[placeholder="At least 5 characters"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Update the responsibilities'); input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('saves only the template with its displayed expected version', async () => {
  await show(); await click('Save template only'); await click('Confirm signature');
  await until(() => expect(svc.jds.updateTemplate).toHaveBeenCalledWith('template', expect.objectContaining({ saveMode: 'TEMPLATE_ONLY', expectedVersion: 3, reasonForChange: 'Update the responsibilities' })));
  expect(toast.success).toHaveBeenCalledWith('Template v4 saved for future assignments.');
});

it('issues revisions only through the separate button and shows the exclusion/customisation note', async () => {
  await show(); expect(container.textContent).toContain('including employee-specific changes'); expect(container.textContent).toContain('current awaiting, acknowledged or returned JDs'); expect(container.textContent).toContain('Withdrawn and superseded JDs are excluded');
  await click('Save and issue revisions'); await click('Confirm signature');
  await until(() => expect(svc.jds.updateTemplate).toHaveBeenCalledWith('template', expect.objectContaining({ saveMode: 'ISSUE_REVISIONS' })));
  expect(toast.success).toHaveBeenCalledWith('Template v4 saved; 2 revisions issued for fresh acknowledgement.');
});

it('keeps template-only editing available without Assign permission', async () => {
  useAuthStore.setState({ user: { permissions: { jobDescription: { assign: false }, jdTemplates: { view: true, edit: true } } } as any });
  await show(); expect(button('Save template only').disabled).toBe(false);
  expect(Array.from(container.querySelectorAll('button')).some((el) => el.textContent === 'Save and issue revisions')).toBe(false);
});

it('reports partial issuance failures with ordinary feedback instead of claiming full success', async () => {
  vi.mocked(svc.jds.updateTemplate).mockResolvedValue({ version: 4, issuedCount: 1, failedCount: 2, notificationFailedCount: 0 } as never);
  await show(); await click('Save and issue revisions'); await click('Confirm signature');
  await until(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('2 could not be issued')));
  expect(toast.success).not.toHaveBeenCalled();
});

it('distinguishes a notification failure from successful revision issuance', async () => {
  vi.mocked(svc.jds.updateTemplate).mockResolvedValue({ version: 4, issuedCount: 2, failedCount: 0, notificationFailedCount: 1 } as never);
  await show(); await click('Save and issue revisions'); await click('Confirm signature');
  await until(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('2 revisions issued, but 1 notifications could not be queued')));
});
