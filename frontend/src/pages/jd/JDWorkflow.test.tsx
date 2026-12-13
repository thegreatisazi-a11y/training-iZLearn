import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import JDPage from './JDPage';
import MyJobDescriptionPage from './MyJobDescriptionPage';
import { svc } from '@/services';
import { useAuthStore } from '@/store/authStore';
import { printDocument, downloadDocumentPdf } from '@/lib/printDocument';

vi.mock('@/services', () => {
  const list = vi.fn(async () => ({ data: [] }));
  return { svc: {
    users: { list, team: vi.fn() }, departments: { list }, master: { listDesignations: list }, signatures: { list: vi.fn(async () => []) },
    jds: { list: vi.fn(), listTemplates: vi.fn(), formLookups: vi.fn(), assignmentCheck: vi.fn(), templateHistory: vi.fn(), mineList: vi.fn(), mineHistory: vi.fn(async () => []), update: vi.fn(async () => ({})), reviseFromHistory: vi.fn(async () => ({})), withdraw: vi.fn(async () => ({})), transition: vi.fn(async () => ({})), acknowledge: vi.fn(async () => ({})) },
  } };
});
vi.mock('@/components/common/RichTextEditor', () => ({ RichTextEditor: ({ value, onChange }: any) => <textarea aria-label="JD content" value={value} onChange={(e) => onChange(e.target.value)} /> }));
vi.mock('@/components/common/SearchableSelect', () => ({ SearchableSelect: ({ value, onChange, options }: any) => <select aria-label="JD template" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Select</option>{options.map((option: any) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> }));
vi.mock('@/components/common/ESignatureModal', () => ({ ESignatureModal: ({ open, onConfirm }: any) => open ? <button onClick={() => void onConfirm({ windowsUsername: 'manager', signaturePassword: 'test', meaning: 'Approved', reason: 'Restore prior responsibilities' })}>Confirm signature</button> : null }));
vi.mock('@/lib/printDocument', () => ({ printDocument: vi.fn(), downloadDocumentPdf: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const initial = useAuthStore.getState();
let root: Root | undefined; let container: HTMLDivElement; let client: QueryClient;
const base = { version: 1, userId: 'employee', userFullName: 'Employee', employeeName: 'Employee', employeeCode: 'E1', content: '<p>Responsibilities</p>', assignedByName: 'Manager' };
const rows: any[] = [
  { ...base, id: 'pending', title: 'Pending JD', status: 'APPROVED', workflowStatus: 'AWAITING_ACKNOWLEDGEMENT' },
  { ...base, id: 'ack', title: 'Acknowledged JD', status: 'APPROVED', workflowStatus: 'ACKNOWLEDGED', acknowledgedAt: '2026-11-28T06:00:00Z' },
  { ...base, id: 'returned', title: 'Returned JD', status: 'REJECTED', workflowStatus: 'RETURNED', acknowledgementComment: 'Please correct my responsibilities' },
  { ...base, id: 'old', title: 'Historical JD', status: 'OBSOLETE', workflowStatus: 'SUPERSEDED' },
];
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 'manager', permissions: { jobDescription: { view: true, assign: true }, jdTemplates: { view: true } } } as any });
  vi.mocked(svc.jds.list).mockImplementation(async (params: any) => ({
    data: rows.filter((row) => params.status === 'history' ? row.status === 'OBSOLETE' : params.status === 'returned' ? row.status === 'REJECTED' : params.status === 'acknowledged' ? !!row.acknowledgedAt : params.status === 'awaiting' ? row.id === 'pending' : row.status !== 'OBSOLETE'),
    counts: { awaiting: 51, acknowledged: 1, returned: 1, history: 1 }, page: 1, pageSize: 50, total: 3,
  }) as never);
  vi.mocked(svc.jds.mineList).mockResolvedValue([rows[2]] as never);
  vi.mocked(svc.jds.formLookups).mockResolvedValue({ departments: [], functionalRoles: [] });
  vi.mocked(svc.users.team).mockResolvedValue({ data: [{ id: 'employee', fullName: 'Employee', employeeId: 'E1' }] } as never);
  vi.mocked(svc.jds.listTemplates).mockResolvedValue({ data: [{ id: 'template', version: 3, title: 'Master JD', content: '<p>Master wording</p>' }] } as never);
  vi.mocked(svc.jds.assignmentCheck).mockResolvedValue({ existing: null } as never);
  vi.mocked(svc.jds.templateHistory).mockResolvedValue([{ id: 'template', version: 1, title: 'Original master', content: '<p>Original content</p>' }] as never);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; container?.remove(); client.clear(); useAuthStore.setState(initial); });
async function until(check: () => void) {
  for (let n = 0; n < 100; n++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    try { check(); return; } catch (error) { if (n === 99) throw error; }
  }
}
function button(name: string) {
  const found = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name);
  if (!found) throw new Error(`Button not found: ${name}`); return found;
}
async function click(name: string) { await act(async () => { button(name).click(); }); }
async function show(personal = false, waitFor: string | null = personal ? 'Returned for correction' : 'Returned JD') {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  await act(async () => { root!.render(<MemoryRouter><QueryClientProvider client={client}>{personal ? <MyJobDescriptionPage /> : <JDPage />}</QueryClientProvider></MemoryRouter>); });
  if (waitFor) await until(() => expect(container.textContent).toContain(waitFor));
}

it('uses one workflow status column and four clickable cards with server totals', async () => {
  await show();
  const headers = Array.from(container.querySelectorAll('th')).map((el) => el.textContent);
  expect(headers).toContain('Workflow Status');
  expect(headers).not.toContain('Active'); expect(headers).not.toContain('Status'); expect(headers).not.toContain('Acknowledged');
  expect(button('Show awaiting acknowledgement').textContent).toContain('51');
  for (const [label, status] of [['Show returned for correction', 'returned'], ['Show acknowledged', 'acknowledged'], ['Show awaiting acknowledgement', 'awaiting'], ['Show history', 'history']]) {
    await click(label);
    await until(() => expect(svc.jds.list).toHaveBeenLastCalledWith(expect.objectContaining({ status, page: 1 })));
    expect(button(label).getAttribute('aria-pressed')).toBe('true');
  }
  await click('Show all current JDs');
  await until(() => expect(container.querySelector('tbody')?.textContent).toContain('Returned JD'));
});

it('lets assigners revise a returned JD with its comment visible even without template-edit permission', async () => {
  await show(); await click('Revise and reissue');
  expect(container.textContent).toContain('Employee return comment: Please correct my responsibilities');
  await click('Issue revision & Sign…'); await click('Confirm signature');
  await until(() => expect(svc.jds.update).toHaveBeenCalledWith('returned', expect.objectContaining({ reasonForChange: 'Restore prior responsibilities' })));
});

it('offers a new revision from history instead of Activate or Reactivate', async () => {
  await show(); await click('Show history');
  await until(() => expect(container.querySelector('tbody')?.textContent).toContain('Historical JD'));
  expect(Array.from(container.querySelectorAll('button')).some((el) => ['Activate', 'Reactivate'].includes(el.textContent?.trim() ?? ''))).toBe(false);
  await click('Create revision from this version');
  expect(container.textContent).toContain('This historical version will stay unchanged');
  await click('Issue revision & Sign…'); await click('Confirm signature');
  await until(() => expect(svc.jds.reviseFromHistory).toHaveBeenCalledWith('old', expect.objectContaining({ reasonForChange: 'Restore prior responsibilities' })));
});

it('shows only viewing controls when Assign is explicitly disabled, even with template-edit permission', async () => {
  useAuthStore.setState({ user: { id: 'viewer', permissions: { jobDescription: { view: true, assign: false }, jdTemplates: { view: true, create: true, edit: true } } } as any });
  await show();
  const labels = Array.from(container.querySelectorAll('button')).map((el) => el.textContent?.trim());
  for (const name of ['Assign JD', 'Revise', 'Revise and reissue', 'Withdraw']) expect(labels).not.toContain(name);
  await click('Show history'); await until(() => expect(container.textContent).toContain('Historical JD'));
  expect(container.textContent).not.toContain('Create revision from this version');
});

it('shows acknowledgement details inside the view rather than as a separate table status', async () => {
  await show(); await click('Show acknowledged'); await until(() => expect(container.querySelector('tbody')?.textContent).toContain('Acknowledged JD'));
  await click('View'); expect(container.textContent).toContain('Acknowledged on / by');
  const acknowledgement = Array.from(container.querySelectorAll('dt')).find((el) => el.textContent === 'Acknowledged on / by');
  expect(acknowledgement?.nextElementSibling?.textContent).toContain('Employee');
});

it('keeps returned personal JDs read-only until reissue', async () => {
  await show(true);
  expect(container.textContent).toContain('Please correct my responsibilities');
  expect(Array.from(container.querySelectorAll('button')).some((el) => el.textContent?.trim() === 'Submit')).toBe(false);
  expect(container.querySelector('select')).toBeNull();
});

it('lets an employee print their OWN JD even without the Print JDs toggle (catalog v2)', async () => {
  useAuthStore.setState({ user: { id: 'employee', permissions: { jobDescription: { view: false, print: false } } } as any });
  await show(true); await click('Print');
  expect(printDocument).toHaveBeenCalledWith('job-description', { id: 'returned' });
});

it('allows personal JD printing without management-module access when Print is granted', async () => {
  useAuthStore.setState({ user: { id: 'employee', permissions: { jobDescription: { view: false, print: true } } } as any });
  await show(true); await click('Print');
  expect(printDocument).toHaveBeenCalledWith('job-description', { id: 'returned' });
});

it('offers an inline revision instead of duplicate assignment, loading employee-specific wording', async () => {
  vi.mocked(svc.jds.assignmentCheck).mockResolvedValue({ existing: { ...rows[1], version: 2, content: '<p>Employee-specific wording</p>' } } as never);
  await show(); await click('Assign JD');
  await until(() => expect(svc.users.team).toHaveBeenCalled());
  await click('Select a team member…');
  await until(() => expect(container.textContent).toContain('Employee (E1)'));
  await click('Employee (E1)');
  await until(() => expect(container.querySelector('select[aria-label="JD template"] option[value="template"]')).not.toBeNull());
  await act(async () => { const template = container.querySelector<HTMLSelectElement>('select[aria-label="JD template"]')!; template.value = 'template'; template.dispatchEvent(new Event('change', { bubbles: true })); });
  await until(() => expect(container.textContent).toContain('already has this JD: v2'));
  expect(Array.from(container.querySelectorAll('button')).some((el) => el.textContent?.trim() === 'Assign & Sign…')).toBe(false);
  await click('Revise existing assignment');
  expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="JD content"]')?.value).toBe('<p>Employee-specific wording</p>');
  expect(container.textContent).toContain('will create v3');
  expect(svc.jds.assignmentCheck).toHaveBeenCalledWith('employee', 'template');
});

it('hides Revise and Withdraw on a JD the server marks outside the user\'s change scope', async () => {
  // View All JDs shows other teams' JDs; only direct reports' JDs can be changed.
  vi.mocked(svc.jds.list).mockResolvedValue({ data: [{ ...rows[0], canManage: false }, { ...rows[1], id: 'mine', title: 'Team JD', canManage: true }], counts: {}, page: 1, pageSize: 50, total: 2 } as never);
  await show(false, 'Team JD');
  await until(() => expect(container.querySelector('tbody')?.textContent).toContain('Team JD'));
  const rowsEls = Array.from(container.querySelectorAll('tbody tr'));
  const labelsIn = (text: string) => Array.from(rowsEls.find((tr) => tr.textContent?.includes(text))!.querySelectorAll('button')).map((b) => b.textContent?.trim());
  expect(labelsIn('Pending JD')).not.toContain('Revise');
  expect(labelsIn('Pending JD')).not.toContain('Withdraw');
  expect(labelsIn('Team JD')).toContain('Revise');
});

it('shows only the Templates tab to a user who holds JD Templates but not Job Descriptions', async () => {
  useAuthStore.setState({ user: { id: 'author', permissions: { jdTemplates: { view: true, create: true } } } as any });
  await show(false, 'Master JD');
  await until(() => expect(container.querySelector('tbody')?.textContent).toContain('Master JD'));
  const labels = Array.from(container.querySelectorAll('button')).map((el) => el.textContent?.trim());
  expect(labels).not.toContain('Job Descriptions');
  expect(labels).toContain('New JD Template');
  expect(svc.jds.list).not.toHaveBeenCalled();
});

it('prints and exports the chosen current and historical template versions', async () => {
  useAuthStore.setState({ user: { id: 'viewer', permissions: { jobDescription: { view: true }, jdTemplates: { view: true, print: true, export: true } } } as any });
  await show(); await click('Templates');
  await until(() => expect(container.querySelector('tbody')?.textContent).toContain('Master JD'));
  await click('Print'); expect(printDocument).toHaveBeenCalledWith('jd-template', { id: 'template', version: '3' });
  await click('Export PDF'); expect(downloadDocumentPdf).toHaveBeenCalledWith('jd-template-export', { id: 'template', version: '3' });
  await click('History'); await until(() => expect(container.textContent).toContain('Original master'));
  const history = Array.from(container.querySelectorAll('div')).find((el) => el.classList.contains('p-3') && el.textContent?.includes('Original master'))!;
  await act(async () => { Array.from(history.querySelectorAll('button')).find((el) => el.textContent === 'Print')!.click(); });
  expect(printDocument).toHaveBeenLastCalledWith('jd-template', { id: 'template', version: '1' });
});
