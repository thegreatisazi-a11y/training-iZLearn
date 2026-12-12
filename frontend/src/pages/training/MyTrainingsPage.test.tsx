import React, { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MyTrainingsPage from './MyTrainingsPage';
import { svc } from '@/services';

vi.mock('@/services', () => ({ svc: { assignments: { mine: vi.fn() }, retake: { mine: vi.fn().mockResolvedValue([]), create: vi.fn() } } }));
let root: Root; let container: HTMLDivElement; let client: QueryClient;
afterEach(() => { act(() => root.unmount()); container.remove(); client.clear(); vi.clearAllMocks(); });

async function show(cached?: unknown[], url = '/my-trainings') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30000, gcTime: 0 } } });
  if (cached) client.setQueryData(['my-trainings'], cached);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[url]}><QueryClientProvider client={client}><MyTrainingsPage /></QueryClientProvider></MemoryRouter>);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

describe('personal assigned trainings', () => {
  const training = (status: string, title: string) => ({
    id: title, topicId: title, status, result: status === 'COMPLETED' ? { isPassed: true, score: 100, attempts: 1 } : null,
    topic: { id: title, title, topicCode: title, currentVersion: 1, trainingType: 'SOP', status: 'PUBLISHED' },
  });

  it('filters the table with summary cards and restores all rows with Assigned', async () => {
    vi.mocked(svc.assignments.mine).mockResolvedValue([
      training('PENDING', 'Pending course'), training('IN_PROGRESS', 'Started course'), training('COMPLETED', 'Completed course'),
      training('OVERDUE', 'Overdue course'), training('BLOCKED', 'Blocked course'),
    ] as never);
    await show();
    const titles = () => Array.from(container.querySelectorAll('tbody tr')).map((row) => row.querySelectorAll('td')[1]?.textContent);
    const select = async (label: string) => {
      await act(async () => { container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click(); });
      expect(container.querySelector(`[aria-label="${label}"]`)!.getAttribute('aria-pressed')).toBe('true');
    };
    expect(titles()).toHaveLength(5);
    await select('Show completed trainings'); expect(titles()).toEqual(['Completed course']);
    await select('Show in progress / pending trainings'); expect(titles()).toEqual(['Pending course', 'Started course']);
    await select('Show overdue trainings'); expect(titles()).toEqual(['Overdue course']);
    await select('Show blocked trainings'); expect(titles()).toEqual(['Blocked course']);
    await select('Show assigned trainings'); expect(titles()).toHaveLength(5);
  });

  it('retains dashboard status deep links and lets a selected empty card reset to Assigned', async () => {
    vi.mocked(svc.assignments.mine).mockResolvedValue([training('PENDING', 'Pending course')] as never);
    await show(undefined, '/my-trainings?filter=completed');
    expect(container.querySelector('[aria-label="Show completed trainings"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('table')).toBeNull();
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Show assigned trainings"]')!.click(); });
    expect(container.querySelector('tbody')?.textContent).toContain('Pending course');
  });

  it('refreshes a cached empty list when another user has assigned a course', async () => {
    vi.mocked(svc.assignments.mine).mockResolvedValue([{
      id: 'assignment', topicId: 'course', status: 'PENDING', result: null,
      topic: { id: 'course', title: 'Newly Assigned SOP', topicCode: 'SOP-1', currentVersion: 1, trainingType: 'SOP', status: 'PUBLISHED' },
    }] as never);
    await show([]);
    expect(svc.assignments.mine).toHaveBeenCalled();
    expect(container.textContent).toContain('Newly Assigned SOP');
    expect(container.textContent).toContain('Start Training');
  });

  it('shows a loading failure instead of claiming there are no assigned trainings', async () => {
    vi.mocked(svc.assignments.mine).mockRejectedValue(new Error('Server unavailable'));
    await show();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Unable to load your assigned trainings');
    expect(container.textContent).not.toContain('You have no assigned trainings.');
  });
});
