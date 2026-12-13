import { prisma } from '../config/prisma';
import { NOTIFICATION_CATALOG, type UpdateNotificationSettingInput } from '@izlearn/shared';
import { renderEmail } from '../utils/emailTemplates';
import { AppError } from '../utils/response';

/**
 * Module 10: per-notification settings (enable/disable + subject/body overrides).
 * The catalog defines every notification; a NotificationSetting row overrides the
 * default. listSettings merges the two so the UI always shows the full catalogue.
 */

export interface ResolvedNotificationSetting {
  type: string;
  module: string;
  moduleLabel: string;
  label: string;
  description: string;
  defaultSubject: string;
  defaultBodyHtml: string;
  variables: string[];
  enabled: boolean;
  subject: string | null;
  bodyHtml: string | null;
  updatedAt?: Date | null;
}

/** Full catalogue merged with any stored overrides (defaults: enabled, no override). */
export async function listSettings(): Promise<ResolvedNotificationSetting[]> {
  const rows = await prisma.notificationSetting.findMany();
  const byType = new Map(rows.map((r) => [r.emailType, r]));
  return NOTIFICATION_CATALOG.map((def) => {
    const row = byType.get(def.type);
    return {
      type: def.type,
      module: def.module,
      moduleLabel: def.moduleLabel,
      label: def.label,
      description: def.description,
      defaultSubject: renderEmail(def.type, '{{orgName}}', Object.fromEntries(def.variables.map((v) => [v, `{{${v}}}`])), true).subject,
      defaultBodyHtml: renderEmail(def.type, '{{orgName}}', Object.fromEntries(def.variables.map((v) => [v, `{{${v}}}`])), true).html,
      variables: def.variables,
      enabled: row?.enabled ?? true,
      subject: row?.subject ?? null,
      bodyHtml: row?.bodyHtml ?? null,
      updatedAt: row?.updatedAt ?? null,
    };
  });
}

/**
 * Refuse a template that uses a placeholder this email does not have. Unknown placeholders
 * used to be replaced with nothing at send time, so a typo ({{username}} for
 * {{userName}}) silently sent emails with a blank where the name should be.
 */
export function assertTemplateVariables(emailType: string, input: UpdateNotificationSettingInput): void {
  const def = NOTIFICATION_CATALOG.find((d) => d.type === emailType);
  if (!def) throw AppError.badRequest('Unknown notification type.');
  const allowed = new Set([...def.variables, 'orgName', 'userName']) // the sender always fills these two;
  for (const [field, text] of [['Subject', input.subject], ['Body', input.bodyHtml]] as const) {
    for (const m of (text ?? '').matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) {
      if (!allowed.has(m[1])) {
        throw AppError.badRequest(`${field}: {{${m[1]}}} is not available in this email. Use one of: ${[...allowed].map((v) => `{{${v}}}`).join(', ')}.`);
      }
    }
  }
}

/** Upsert one notification's settings. */
export async function updateSetting(emailType: string, input: UpdateNotificationSettingInput, updatedBy: string) {
  const data = {
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.subject !== undefined ? { subject: input.subject?.trim() || null } : {}),
    ...(input.bodyHtml !== undefined ? { bodyHtml: input.bodyHtml?.trim() || null } : {}),
    updatedBy,
  };
  return prisma.notificationSetting.upsert({
    where: { emailType },
    update: data,
    create: { emailType, enabled: input.enabled ?? true, subject: input.subject?.trim() || null, bodyHtml: input.bodyHtml?.trim() || null, updatedBy },
  });
}

/** Lightweight lookup used by the notification dispatcher (null = system default). */
export async function getSetting(emailType: string) {
  return prisma.notificationSetting.findUnique({ where: { emailType } });
}
