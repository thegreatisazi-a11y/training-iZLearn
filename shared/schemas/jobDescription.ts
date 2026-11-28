import { z } from 'zod';
import { nonEmptyString, optionalString, uuid, reasonForChange } from './common';

export const createJDSchema = z.object({
  userId: uuid,
  departmentId: uuid,
  roleId: uuid,
  title: nonEmptyString,
  /** Rich-text HTML; sanitised with DOMPurify before render. */
  content: nonEmptyString,
});
export type CreateJDInput = z.infer<typeof createJDSchema>;

export const updateJDSchema = z.object({
  title: nonEmptyString.optional(),
  content: nonEmptyString.optional(),
  departmentId: uuid.optional(),
  functionalRoleId: uuid.optional(),
  reasonForChange,
});
export type UpdateJDInput = z.infer<typeof updateJDSchema>;

export const JD_WORKFLOW_LABELS = {
  AWAITING_ACKNOWLEDGEMENT: 'Awaiting acknowledgement', ACKNOWLEDGED: 'Acknowledged',
  RETURNED: 'Returned for correction', SUPERSEDED: 'Superseded', WITHDRAWN: 'Withdrawn',
  DRAFT: 'Draft', UNDER_REVIEW: 'Awaiting approval',
} as const;
export type JdWorkflowStatus = keyof typeof JD_WORKFLOW_LABELS;
export function jdWorkflowStatus(jd: { status: string; acknowledgedAt?: unknown; superseded?: boolean }): JdWorkflowStatus {
  if (jd.superseded) return 'SUPERSEDED';
  if (jd.status === 'OBSOLETE') return 'WITHDRAWN';
  if (jd.status === 'REJECTED') return 'RETURNED';
  if (jd.status === 'DRAFT') return 'DRAFT';
  if (jd.status === 'UNDER_REVIEW') return 'UNDER_REVIEW';
  return jd.acknowledgedAt ? 'ACKNOWLEDGED' : 'AWAITING_ACKNOWLEDGEMENT';
}
export const jdWorkflowFilterSchema = z.enum(['current', 'awaiting', 'acknowledged', 'returned', 'history', 'all', 'active', 'inactive']);
export type JdWorkflowFilter = z.infer<typeof jdWorkflowFilterSchema>;

/** Legacy action names remain parseable for a helpful rejection; only withdrawal is supported here. */
export const jdTransitionSchema = z.object({
  action: z.enum(['SUBMIT_FOR_REVIEW', 'APPROVE', 'REJECT', 'OBSOLETE', 'REACTIVATE']),
  remarks: z.string().optional(),
  reasonForChange: reasonForChange.optional(),
});
export type JDTransitionInput = z.infer<typeof jdTransitionSchema>;

/** Master JD template keyed by Functional Role (+ optional department) — D-JD1. */
export const jdTemplateSchema = z.object({
  functionalRoleId: uuid,
  departmentId: uuid.optional(),
  title: nonEmptyString,
  content: nonEmptyString,
});
export type JDTemplateInput = z.infer<typeof jdTemplateSchema>;
export const updateJDTemplateSchema = jdTemplateSchema.extend({
  saveMode: z.enum(['TEMPLATE_ONLY', 'ISSUE_REVISIONS']).default('TEMPLATE_ONLY'),
  expectedVersion: z.number().int().positive().optional(),
  reasonForChange,
});
export type UpdateJDTemplateInput = z.infer<typeof updateJDTemplateSchema>;

/** CR-50 / D-JD1: assign a Functional Role to a user → auto-assigns the JD template. */
export const assignFunctionalRoleSchema = z.object({
  userId: uuid,
  functionalRoleId: uuid,
});
export type AssignFunctionalRoleInput = z.infer<typeof assignFunctionalRoleSchema>;

/**
 * I4/I5: assign a JD to a user by picking a template (by title). The title/content/
 * department are pre-filled from the template but editable — the edited copy applies
 * only to this assignment and never mutates the template. Assigned directly as APPROVED.
 */
export const assignJDFromTemplateSchema = z.object({
  userId: uuid,
  templateId: uuid,
  title: nonEmptyString,
  content: nonEmptyString,
  departmentId: uuid.optional(),
});
export type AssignJDFromTemplateInput = z.infer<typeof assignJDFromTemplateSchema>;

/** The exact sentence a user must type to acknowledge their JD (D-JD3). */
export const JD_ACK_SENTENCE = 'I acknowledge/accept the assigned responsibilities.';

/**
 * CR-50 / D-JD3: respond to an assigned JD — the owner either APPROVES (ticks the
 * acknowledgement) or REJECTS with a comment sent back to the assigner. A secondary-
 * password electronic signature is captured on Submit either way.
 */
export const acknowledgeJDSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']).default('APPROVE'),
  acknowledgementText: optionalString,
  comment: optionalString,
});
export type AcknowledgeJDInput = z.infer<typeof acknowledgeJDSchema>;
