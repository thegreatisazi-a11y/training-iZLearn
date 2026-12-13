import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SystemConfigPage, { NotificationSettingsTab } from './SystemConfigPage';
import { svc } from '@/services';

vi.mock('@/services', () => ({ svc: { systemConfig: {
  listNotifications: vi.fn().mockResolvedValue([]), updateNotification: vi.fn(),
  list: vi.fn(), update: vi.fn(), logo: vi.fn().mockResolvedValue({ dataUrl: '' }), updateLogo: vi.fn(),
} } }));
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: any) => select({
  hasPermission: () => () => true, refreshSettings: vi.fn(),
}) }));
vi.mock('@/components/common/RichTextEditor', () => ({ RichTextEditor: ({ value, onChange }: any) =>
  <textarea aria-label="Email body" value={value} onChange={(e) => onChange(e.target.value)} /> }));

let container: HTMLDivElement;
let root: Root;
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === label);
  expect(button).toBeTruthy();
  act(() => button!.click());
}

const setting = {
  type: 'accountCreated', module: 'userManagement', moduleLabel: 'Users', label: 'New User Account Created',
  description: 'Welcome message', enabled: true, subject: null, bodyHtml: null,
  defaultSubject: 'Welcome {{username}}', defaultBodyHtml: '<p>Hello {{username}}</p>', variables: ['username'],
};

function show(overrides = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['notif-settings'], [{ ...setting, ...overrides }]);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<QueryClientProvider client={client}><NotificationSettingsTab canWrite /></QueryClientProvider>));
  return client;
}

describe('template switches are signed configuration changes', () => {
  it('asks for a reason and an e-signature instead of saving at once', () => {
    const client = show();
    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => box.click());
    expect(svc.systemConfig.updateNotification).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Sign to turn off: New User Account Created');
    client.clear();
  });
});

describe('settings tab', () => {
  async function showSettings() {
    vi.mocked(svc.systemConfig.list).mockResolvedValue([
      { key: 'smtp.password', value: '', hasValue: true },
      { key: 'auth.max_failed_attempts', value: '5', hasValue: true },
      { key: 'ldap.enabled', value: 'false', hasValue: true },
      { key: 'ldap.url', value: 'ldaps://dc01:636', hasValue: true },
      { key: 'backup.auto_enabled', value: 'true', hasValue: true },
      { key: 'backup.cron_expression', value: '0 1 * * *', hasValue: true },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<QueryClientProvider client={client}><SystemConfigPage /></QueryClientProvider>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return client;
  }
  const saveButton = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Save All'))!;
  function type(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
  }

  it('never shows a stored password and shows each setting with its own control', async () => {
    const client = await showSettings();
    const secret = container.querySelector<HTMLInputElement>('#cfg-smtp\\.password')!;
    expect(secret.type).toBe('password');
    expect(secret.value).toBe('');
    expect(secret.placeholder).toContain('Saved');
    expect(container.querySelector('[role="switch"][aria-label="Sign in with Active Directory"]')).toBeTruthy();
    expect(container.textContent).toContain('1–20 attempts');
    client.clear();
  });

  it('shows the server’s rule as you type and will not save an invalid value', async () => {
    const client = await showSettings();
    type(container.querySelector<HTMLInputElement>('#cfg-auth\\.max_failed_attempts')!, '0');
    expect(container.textContent).toContain('enter a number from 1 to 20');
    expect(saveButton().disabled).toBe(true);
    type(container.querySelector<HTMLInputElement>('#cfg-auth\\.max_failed_attempts')!, '3');
    expect(saveButton().disabled).toBe(false);
    expect(saveButton().textContent).toContain('(1)');
    client.clear();
  });
});

describe('settings tab: dependencies and schedules', () => {
  async function showSettings() {
    vi.mocked(svc.systemConfig.list).mockResolvedValue([
      { key: 'ldap.enabled', value: 'false', hasValue: true },
      { key: 'ldap.url', value: 'ldaps://dc01:636', hasValue: true },
      { key: 'backup.auto_enabled', value: 'true', hasValue: true },
      { key: 'backup.cron_expression', value: '0 1 * * *', hasValue: true },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<QueryClientProvider client={client}><SystemConfigPage /></QueryClientProvider>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return client;
  }
  const sw = (label: string) => container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!;
  const time = () => container.querySelector<HTMLInputElement>('input[aria-label="Time"]')!;

  it('greys out a setting while its switch is off, and does not save an edit made before', async () => {
    const client = await showSettings();
    expect(container.querySelector<HTMLInputElement>('#cfg-ldap\\.url')!.disabled).toBe(true);
    expect(container.textContent).toContain('Turn on “Sign in with Active Directory” to change this.');
    act(() => sw('Sign in with Active Directory').click());
    expect(container.querySelector<HTMLInputElement>('#cfg-ldap\\.url')!.disabled).toBe(false);

    expect(time().disabled).toBe(false);
    act(() => sw('Automatic backups').click());
    expect(time().disabled).toBe(true);
    // Only the two switches count as changes.
    const save = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Save All'))!;
    expect(save.textContent).toContain('(2)');
    client.clear();
  });

  it('marks settings that cannot be left empty, and greys out reminder days while reminders are off', async () => {
    vi.mocked(svc.systemConfig.list).mockResolvedValue([
      { key: 'org.name', value: 'Acme', hasValue: true },
      { key: 'reminder.enabled', value: 'false', hasValue: true },
      { key: 'reminder.days_before_due', value: '7,3,1', hasValue: true },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<QueryClientProvider client={client}><SystemConfigPage /></QueryClientProvider>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container.querySelector('label[for="cfg-org.name"]')!.textContent).toBe('Organisation name*');
    expect(container.textContent).toContain('Required: these settings cannot be left empty.');
    expect(container.querySelector<HTMLInputElement>('#cfg-reminder\\.days_before_due')!.disabled).toBe(true);
    const name = container.querySelector<HTMLInputElement>('#cfg-org\\.name')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(name, ''); name.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(container.textContent).toContain('this setting is required and cannot be left empty.');
    client.clear();
  });

  it('shows a cron setting as a plain schedule', async () => {
    const client = await showSettings();
    expect(time().value).toBe('01:00');
    expect(container.textContent).toContain('Every day at 01:00 (Asia/Kolkata).');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(time(), '02:30'); time().dispatchEvent(new Event('input', { bubbles: true })); });
    expect(container.textContent).toContain('Every day at 02:30');
    client.clear();
  });
});

describe('email template viewing and editing', () => {
  it('shows the built-in content in preview and prefills the editor', () => {
    const client = show();
    click('View template');
    expect(container.textContent).toContain('Hello {{username}}');
    click('Close');
    click('Edit template');
    expect(container.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!.value).toBe('Welcome {{username}}');
    expect(container.querySelector('textarea')!.value).toBe(setting.defaultBodyHtml);
    client.clear();
  });

  it('opens saved custom content rather than the default', () => {
    const client = show({ subject: 'Saved subject', bodyHtml: '<p>Saved message</p>' });
    click('Edit template');
    expect(container.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!.value).toBe('Saved subject');
    expect(container.querySelector('textarea')!.value).toBe('<p>Saved message</p>');
    client.clear();
  });
});
