import { z } from 'zod';
import { optionalString } from './common';

/** CV (Curriculum Vitae) — one live CV per user; history via the audit trail (D-CV1). */

const qualification = z.object({
  year: optionalString,
  degree: optionalString,
  specialization: optionalString,
  institute: optionalString,
});

const experienceItem = z.object({
  organisation: optionalString,
  role: optionalString,
  tenureFrom: optionalString,
  tenureTo: optionalString,
  responsibilities: optionalString,
});

const numberedItem = z.object({
  srNo: z.union([z.string(), z.number()]).optional(),
  detail: optionalString,
});

/** #4: a structured known-language entry. */
const languageItem = z.object({
  language: optionalString,
  read: z.boolean().optional(),
  write: z.boolean().optional(),
  understand: z.boolean().optional(),
});

const cvContentSchema = z.object({
  languagesKnown: optionalString,
  languages: z.array(languageItem).optional(),
  qualifications: z.array(qualification).optional(),
  currentRole: optionalString,
  currentTenureFrom: optionalString,
  currentTenureTo: optionalString,
  currentResponsibilities: optionalString,
  experience: z.array(experienceItem).optional(),
  trainings: z.array(numberedItem).optional(),
  publications: z.array(numberedItem).optional(),
  // S3: sections a user can explicitly mark "Not Applicable" instead of filling in.
  experienceNotApplicable: z.coerce.boolean().optional(),
  trainingsNotApplicable: z.coerce.boolean().optional(),
  publicationsNotApplicable: z.coerce.boolean().optional(),
  // Draft = work-in-progress; Submitted = copy sent to the supervisor for review.
  status: z.enum(['DRAFT', 'SUBMITTED']).optional(),
});
type CvContent = z.infer<typeof cvContentSchema>;

/** The same section checks are used by the form and the submission API. */
export function missingCvSections(cv: CvContent): string[] {
  const text = (value?: string) => !!value?.trim();
  const missing: string[] = [];
  if (!cv.languages?.some((row) => text(row.language)) && !text(cv.languagesKnown)) missing.push('Language(s) Known');
  if (!cv.qualifications?.some((row) => [row.year, row.degree, row.specialization, row.institute].some(text))) missing.push('Educational Qualifications');
  if (!text(cv.currentRole)) missing.push('Current Role');
  if (!cv.experienceNotApplicable && !cv.experience?.some((row) => [row.organisation, row.role, row.responsibilities].some(text))) missing.push('Previous Positions');
  if (!cv.trainingsNotApplicable && !cv.trainings?.some((row) => text(row.detail))) missing.push('Trainings / Seminars / Workshops');
  if (!cv.publicationsNotApplicable && !cv.publications?.some((row) => text(row.detail))) missing.push('Publications / Memberships');
  return missing;
}

export const upsertCvSchema = cvContentSchema.superRefine((cv, ctx) => {
  if (cv.status !== 'SUBMITTED') return;
  const missing = missingCvSections(cv);
  if (missing.length) ctx.addIssue({ code: 'custom', message: `Complete all sections before submitting: ${missing.join(', ')}.`, path: ['status'] });
});
export type UpsertCvInput = z.infer<typeof upsertCvSchema>;

/** Drafts do not claim a new submitted version, including in printed documents. */
export function cvVersionLabel(cv?: { version?: number | null; status?: string | null } | null): string {
  if (!cv || cv.version === 0) return 'Not submitted yet';
  return cv.status === 'DRAFT' ? `Draft (last version: v${cv.version ?? 1})` : `v${cv.version ?? 1}`;
}

/** Supervisor's review decision on a submitted CV. A rejection requires a comment. */
export const reviewCvSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    comment: optionalString,
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'REJECT' && !(v.comment ?? '').trim()) {
      ctx.addIssue({ code: 'custom', message: 'A comment is required when rejecting a CV.', path: ['comment'] });
    }
  });
export type ReviewCvInput = z.infer<typeof reviewCvSchema>;
