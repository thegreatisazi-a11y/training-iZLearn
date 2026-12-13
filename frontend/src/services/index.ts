import { api } from '@/lib/axios';
import { forgetStaged, needsResumable, stageFiles } from '@/lib/resumableUpload';
import { createCrud, ListParams } from './crud';

/** Shapes returned by the /lookups routes (pickers and name maps). */
export interface LookupPerson { id: string; fullName: string; employeeId: string; department: string | null; isActive: boolean }
export interface LookupCourse { id: string; title: string; code: string; status: string }
export interface LookupNamed { id: string; name: string; isActive: boolean }
export interface LookupOrg { departments: LookupNamed[]; locations: LookupNamed[]; designations: LookupNamed[]; roles: LookupNamed[] }

const data = <T>(p: Promise<{ data: { data: T } }>) => p.then((r) => r.data.data);

/** Axios config that reports upload progress as a 0–100 percentage, for file uploads. */
function upCfg(onProgress?: (pct: number) => void) {
  if (!onProgress) return {};
  return {
    onUploadProgress: (e: { loaded: number; total?: number }) => {
      if (e.total) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    },
  };
}

/**
 * Axios config for authed blob downloads/exports that reports download progress as a
 * 0–100 percentage. The percentage is only available when the server sends a
 * Content-Length header; for chunked/streamed responses `e.total` is undefined and no
 * update fires (the caller should show an indeterminate state until completion).
 */
function downCfg(onProgress?: (pct: number) => void) {
  const cfg: Record<string, unknown> = { responseType: 'blob' };
  if (onProgress)
    cfg.onDownloadProgress = (e: { loaded: number; total?: number }) => {
      if (e.total) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
  return cfg;
}

/** Build a `?a=b&c=d` query suffix from a params object (skips empty values). */
function qs(params?: Record<string, unknown>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * Download a protected file through axios so the JWT Authorization header is sent
 * (a plain <a>/window.open would hit the API unauthenticated → 401). The filename
 * is taken from the Content-Disposition header when present.
 */
async function downloadAuthed(url: string, fallbackName: string, onProgress?: (pct: number) => void): Promise<void> {
  const res = await api.get(url, downCfg(onProgress));
  downloadBlob(res.data as Blob, filenameFromResponse(res, fallbackName));
}

/**
 * The filename the SERVER chose, from Content-Disposition.
 *
 * Exported because a blob download sets `a.download`, which overrides the header entirely —
 * so a page that builds its own name silently discards the standardised
 * `izlearn_<subject>_<stamp>.<ext>`. Audit Trail, Reports and Users each did exactly that.
 * Always run a downloaded blob's name through here.
 */
export function filenameFromResponse(
  res: { headers: Record<string, unknown> },
  fallbackName: string,
): string {
  const cd = (res.headers['content-disposition'] as string | undefined) ?? '';
  const match = /filename\*?=(?:UTF-8'')?"?([^"";]+)"?/i.exec(cd);
  return match ? decodeURIComponent(match[1]) : fallbackName;
}

/** Central API facade. Pages call e.g. svc.users.list(params), svc.assessments.start(...). */
export const svc = {
  tableExport: (type: string, params: Record<string, unknown> = {}, format: 'csv' | 'xlsx' = 'csv') =>
    downloadAuthed(`/table-export/${type}${qs({ ...params, format })}`, `${type}.${format}`),
  auth: {
    me: () => data(api.get('/auth/me')),
    changePassword: (body: unknown) => api.post('/auth/change-password', body),
    setSignaturePassword: (body: unknown) => api.post('/auth/set-signature-password', body),
    terminatePrevious: () => api.delete('/auth/sessions/previous'),
  },

  dashboard: {
    get: () => data(api.get('/dashboard')),
    savePreferences: (prefs: { order: string[]; hidden: string[] }) => data(api.put('/dashboard/preferences', prefs)),
  },

  users: {
    ...createCrud('/users'),
    /** The logged-in user's own full profile (all details captured at creation). */
    myProfile: () => data(api.get('/users/me')),
    listRequests: (params?: ListParams) => api.get('/users/requests', { params }).then((r) => r.data),
    getRequest: (id: string) => data(api.get(`/users/requests/${id}`)),
    createRequest: (body: unknown) => data(api.post('/users/requests', body)),
    /** Item D: raise a new-user request from My Team (gated on team:create). */
    createTeamMember: (body: unknown) => data(api.post('/users/team-member', body)),
    /** S5: edit / deactivate a team member from My Team (hierarchy-scoped server-side). */
    getTeamMember: (id: string) => data(api.get(`/users/team-member/${id}`)),
    updateTeamMember: (id: string, body: unknown) => data(api.patch(`/users/team-member/${id}`, body)),
    deactivateTeamMember: (id: string, body: unknown) => data(api.post(`/users/team-member/${id}/deactivate`, body)),
    checkRequestDecision: (id: string, decision: 'APPROVE' | 'REJECT') => data(api.post(`/users/requests/${id}/decision-check`, { decision })),
    decideRequest: (id: string, body: unknown) => data(api.post(`/users/requests/${id}/decision`, body)),
    activate: (id: string, body: unknown) => data(api.post(`/users/${id}/activate`, body)),
    deactivate: (id: string, body: unknown) => data(api.post(`/users/${id}/deactivate`, body)),
    resetPassword: (id: string, body: unknown) => data(api.post(`/users/${id}/reset-password`, body)),
    changeRoles: (id: string, body: unknown) => data(api.post(`/users/${id}/roles`, body)),
    bulkPreview: (file: File, onProgress?: (pct: number) => void) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.post('/users/bulk/preview', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    bulkCommit: (rows: unknown, onProgress?: (pct: number) => void) =>
      api.post('/users/bulk/commit', { rows }, upCfg(onProgress)).then((r) => r.data.data),
    lifecycle: (id: string) => data(api.get(`/users/${id}/lifecycle`)),
    setReleaseStage: (id: string, body: unknown) => data(api.post(`/users/${id}/release-stage`, body)),
    team: (params?: ListParams) => api.get('/users/team', { params }).then((r) => r.data),
    teamHistory: (userId: string) => data(api.get(`/users/team/${userId}/history`)),
  },

  roles: {
    ...createCrud('/roles'),
    // Roles & Access Control → Save as Default / Restore Default (both e-signed).
    saveDefault: (id: string, body: unknown) => data(api.post(`/roles/${id}/save-default`, body)),
    restoreDefault: (id: string, body: unknown) => data(api.post(`/roles/${id}/restore-default`, body)),
  },
  locations: createCrud('/locations'),
  departments: createCrud('/departments'),

  topics: {
    formLookups: () => data<{
      functionalRoles: { id: string; displayName: string }[];
      trainingTypes: { code: string; displayName: string }[];
      signatories: { id: string; fullName: string; employeeId: string }[];
    }>(api.get('/topics/form-lookups')),
    ...createCrud('/topics'),
    // Retired with the /revise route (permission catalog v2) — Clone replaces copying.
    // revise: (id: string, body: unknown) => data(api.post(`/topics/${id}/revise`, body)),
    clone: (id: string, body: unknown) => data(api.post(`/topics/${id}/clone`, body)),
    publishDraft: (id: string, body: unknown) => data(api.post(`/topics/${id}/publish-draft`, body)),
    updateStatus: (id: string, body: unknown) => data(api.patch(`/topics/${id}/status`, body)),
    history: (id: string, params?: ListParams) => api.get(`/topics/${id}/history`, { params }).then((r) => r.data),
    // format: 'csv' | 'xlsx' — PDF comes from the print-document registry instead.
    exportTable: (params?: { status?: string; search?: string; format?: string }) =>
      downloadAuthed(`/topics/export${qs(params)}`, `courses.${params?.format ?? 'csv'}`),
  },

  materials: {
    list: (params?: ListParams) => api.get('/materials', { params }).then((r) => r.data),
    get: (id: string) => data<{ id: string; originalFileName: string; fileType: string }>(api.get(`/materials/${id}`)),
    upload: async (file: File, topicId: string, onProgress?: (pct: number) => void) => {
      if (needsResumable([file])) {
        // Large file: sent in pieces that survive a dropped connection (lib/resumableUpload).
        const [uploadId] = await stageFiles([file], onProgress);
        const result = await api.post('/materials', { uploadId, topicId }).then((r) => r.data.data);
        forgetStaged([file]);
        onProgress?.(100);
        return result;
      }
      const fd = new FormData();
      fd.append('file', file);
      fd.append('topicId', topicId);
      return api.post('/materials', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    /**
     * Upload several files to a course in one request. The server adds each as its own
     * current material (no file supersedes another) and returns an
     * { uploaded, failed, errors[] } summary; partial success is HTTP 200.
     * Without a topicId the files become Material Library files.
     */
    bulkUpload: async (files: File[], topicId?: string, onProgress?: (pct: number) => void) => {
      if (needsResumable(files)) {
        const uploadIds = await stageFiles(files, onProgress);
        const result = await api.post('/materials/bulk', { uploadIds, topicId }).then((r) => r.data.data);
        // Files the server refused keep their staged bytes for a retry; the rest are done.
        const failed = new Set(((result?.errors ?? []) as { fileName: string }[]).map((e) => e.fileName));
        forgetStaged(files.filter((f) => !failed.has(f.name)));
        onProgress?.(100);
        return result;
      }
      const fd = new FormData();
      files.forEach((f) => fd.append('files', f));
      if (topicId) fd.append('topicId', topicId);
      return api.post('/materials/bulk', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    replace: async (id: string, file: File, reasonForChange?: string, onProgress?: (pct: number) => void) => {
      if (needsResumable([file])) {
        const [uploadId] = await stageFiles([file], onProgress);
        const result = await api.post(`/materials/${id}/replace`, { uploadId, reasonForChange }).then((r) => r.data.data);
        forgetStaged([file]);
        onProgress?.(100);
        return result;
      }
      const fd = new FormData();
      fd.append('file', file);
      if (reasonForChange) fd.append('reasonForChange', reasonForChange);
      return api.post(`/materials/${id}/replace`, fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    attachFromLibrary: (materialId: string, topicId: string, reasonForChange?: string) =>
      data(api.post('/materials/attach', { materialId, topicId, reasonForChange })),
    // Global "training instruction" file shown before reading on Start Training.
    instruction: () => data(api.get('/materials/instruction')),
    setInstruction: (id: string, on: boolean) => data(api.patch(`/materials/${id}/set-instruction`, { on })),
    replaceInstruction: async (file: File, onProgress?: (pct: number) => void) => {
      if (needsResumable([file])) {
        const [uploadId] = await stageFiles([file], onProgress);
        const result = await api.post('/materials/instruction/replace', { uploadId }).then((r) => r.data.data);
        forgetStaged([file]);
        onProgress?.(100);
        return result;
      }
      const fd = new FormData();
      fd.append('file', file);
      return api.post('/materials/instruction/replace', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    acknowledgeInstruction: (id: string) => data(api.post(`/materials/${id}/acknowledge-instruction`)),
    /** Replace a specific material with an existing Material Library file. */
    replaceFromLibrary: (id: string, sourceMaterialId: string, reasonForChange?: string) =>
      data(api.post(`/materials/${id}/replace-from-library`, { sourceMaterialId, reasonForChange })),
    setViewTime: (id: string, requiredViewSeconds: number, applyToAll = false) => data(api.patch(`/materials/${id}`, { requiredViewSeconds, applyToAll })),
    startView: (id: string) => data(api.post(`/materials/${id}/view/start`, {})),
    // The elapsed seconds this completion is claimed on: the server validates the required
    // reading time against accumulated seconds, not wall-clock since the file was first opened.
    completeView: (id: string, elapsedSeconds?: number) => data(api.post(`/materials/${id}/view/complete`, { elapsedSeconds })),
    // A4: auto-save accumulated reading seconds so the session can resume.
    saveProgress: (id: string, elapsedSeconds: number) => data(api.post(`/materials/${id}/view/progress`, { elapsedSeconds })),
    /** Record that the trainee reached the last page of this material (gates the acknowledgement). */
    markLastPage: (id: string) => data(api.post(`/materials/${id}/view/last-page`, {})),
    /** Record that the read-and-understood declaration became visible for this course. */
    markAckAvailable: (topicId: string) => data(api.post('/materials/reading/ack-available', { topicId })),
    readingStatus: (topicId: string) => data(api.get('/materials/reading-status', { params: { topicId } })),
    // /** Report the page on screen; the server decides whether it has been dwelled on long enough. */
    // recordPage: (id: string, page: number) => data(api.post(`/materials/${id}/view/page`, { page })),
    downloadUrl: (id: string) => `/api/materials/${id}/download`,
    // BUG-10: ?download=1 marks an explicit save (blocked server-side for view-only users);
    // the inline viewer fetches the same route WITHOUT the flag and stays available to all.
    download: (id: string, name = 'material') => downloadAuthed(`/materials/${id}/download?download=1`, name),
    remove: (id: string, reasonForChange: string) => api.delete(`/materials/${id}`, { data: { reasonForChange } }),
    /** Discard a staged (pending) file before it goes live — no reason required. */
    discardStaged: (id: string) => api.delete(`/materials/${id}/staged`).then((r) => r.data.data),
  },

  bundles: {
    ...createCrud('/bundles'),
    detail: (id: string) => data(api.get(`/bundles/${id}/detail`)),
    addTopicToBundles: (topicId: string, bundleIds: string[]) => data(api.post(`/bundles/topics/${topicId}`, { bundleIds })),
    assign: (id: string, body: unknown) => data(api.post(`/bundles/${id}/assign`, body)),
    setActive: (id: string, isActive: boolean, reasonForChange: string) => data(api.patch(`/bundles/${id}/active`, { isActive, reasonForChange })),
    exportTable: (params?: { search?: string; format?: string }) =>
      downloadAuthed(`/bundles/export${qs(params)}`, `bundles.${params?.format ?? 'csv'}`),
    /** One bundle's course list, built server-side from the stored bundle. */
    exportDetail: (id: string, format: 'csv' | 'xlsx' = 'csv') =>
      downloadAuthed(`/bundles/${id}/export?format=${format}`, `bundle.${format}`),
  },

  questions: createCrud('/questions'),

  schedules: {
    ...createCrud('/schedules'),
    createOjt: (body: unknown) => data(api.post('/schedules/ojt', body)),
    listOjt: (params?: ListParams) => api.get('/schedules/ojt/list', { params }).then((r) => r.data),
    createOffline: (body: unknown) => data(api.post('/schedules/offline', body)),
    listOffline: (params?: ListParams) => api.get('/schedules/offline/list', { params }).then((r) => r.data),
    cancel: (id: string, reasonForChange: string) => data(api.post(`/schedules/${id}/cancel`, { reasonForChange })),
  },

  assignments: {
    ...createCrud('/assignments'),
    mine: () => data(api.get('/assignments/mine')),
    waive: (id: string, body: unknown) => data(api.post(`/assignments/${id}/waive`, body)),
    markNotRequired: (id: string, body: unknown) => data(api.post(`/assignments/${id}/not-required`, body)),
    restoreRequired: (id: string, body: unknown) => data(api.post(`/assignments/${id}/restore-required`, body)),
    activate: (id: string) => data(api.post(`/assignments/${id}/activate`, {})),
    supervisorDecision: (id: string, body: unknown) => data(api.post(`/assignments/${id}/supervisor-decision`, body)),
  },

  attendance: {
    list: (scheduleId: string) => data(api.get(`/attendance/schedule/${scheduleId}`)),
    mark: (body: unknown) => data(api.post('/attendance', body)),
    uploadPreview: (file: File, onProgress?: (pct: number) => void) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.post('/attendance/upload/preview', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    uploadCommit: (file: File, scheduleId: string, onProgress?: (pct: number) => void) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('scheduleId', scheduleId);
      return api.post('/attendance/upload/commit', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
  },

  assessments: {
    start: (body: unknown) => data(api.post('/assessments/start', body)),
    submit: (body: unknown) => data(api.post('/assessments/submit', body)),
    acknowledgeRead: (body: unknown) => data(api.post('/assessments/acknowledge-read', body)),
    // /** Read-and-understood declaration required before the assessment unlocks. */
    // acknowledgementStatus: (topicId: string) => data(api.get('/assessments/acknowledgement', { params: { topicId } })),
    // acknowledgeTopic: (topicId: string) => data(api.post('/assessments/acknowledgement', { topicId })),
    listMine: (params?: ListParams) => data(api.get('/assessments/mine', { params })),
    listBlocked: (params?: ListParams) => api.get('/assessments/blocked', { params }).then((r) => r.data),
    list: (params?: ListParams) => data(api.get('/assessments', { params })),
    /** Item 3: completed attempts of others the requester may view/download (team/all). */
    listManaged: (params?: ListParams) => data(api.get('/assessments/managed', { params })),
    get: (id: string) => data(api.get(`/assessments/${id}`)),
    /** Full question-by-question review of a COMPLETED attempt (same as the post-submit screen). */
    review: (id: string) => data(api.get(`/assessments/${id}/review`)),
    unblock: (assignmentId: string, body: unknown) => data(api.post(`/assessments/assignments/${assignmentId}/unblock`, body)),
  },

  certificates: {
    listMine: () => data(api.get('/certificates/mine')),
    list: (params?: ListParams) => data(api.get('/certificates', { params })),
    /** R3: certificates of others the requester may view (team/all, scoped server-side). */
    listOthers: () => data(api.get('/certificates/others')),
    get: (id: string) => data(api.get(`/certificates/${id}`)),
    downloadUrl: (id: string) => `/api/certificates/${id}/download`,
    download: (id: string, name = `certificate-${id}.pdf`) => downloadAuthed(`/certificates/${id}/download`, name),
    /** Fetch the certificate PDF (authed) as a Blob so it can be viewed inline / in a new tab. */
    blob: (id: string) => api.get(`/certificates/${id}/download`, { responseType: 'blob' }).then((r) => r.data as Blob),
    /** Manual issue for someone in your Certificates scope: body carries attemptId, reasonForChange and signature. */
    issue: (body: { attemptId: string; reasonForChange: string; signature: unknown }) => data(api.post('/certificates/issue', body)),
  },

  jds: {
    ...createCrud('/job-descriptions'),
    transition: (id: string, body: unknown) => data(api.post(`/job-descriptions/${id}/transition`, body)),
    reviseFromHistory: (id: string, body: unknown) => data(api.post(`/job-descriptions/${id}/revise-from-history`, body)),
    withdraw: (id: string, body: unknown) => data(api.post(`/job-descriptions/${id}/withdraw`, body)),
    formLookups: () => data(api.get('/job-descriptions/form-lookups')) as Promise<{ departments: Array<{ id: string; name: string }>; functionalRoles: Array<{ id: string; displayName: string }> }>,
    assignmentCheck: (userId: string, templateId: string) => data(api.get('/job-descriptions/assignment-check', { params: { userId, templateId } })),
    templateHistory: (id: string) => data(api.get(`/job-descriptions/templates/${id}/history`)),
    history: (userId: string) => data(api.get(`/job-descriptions/user/${userId}/history`)),
    /** Supervisor/admin: a team member's (non-obsolete) JDs — owner/supervisor/admin only. */
    user: (userId: string) => data(api.get(`/job-descriptions/user/${userId}`)),
    listTemplates: (params?: ListParams) => api.get('/job-descriptions/templates', { params }).then((r) => r.data),
    getTemplate: (id: string) => data(api.get(`/job-descriptions/templates/${id}`)),
    createTemplate: (body: unknown) => data(api.post('/job-descriptions/templates', body)),
    updateTemplate: (id: string, body: unknown) => data(api.patch(`/job-descriptions/templates/${id}`, body)),
    fromTemplate: (body: unknown) => data(api.post('/job-descriptions/from-template', body)),
    mine: () => data(api.get('/job-descriptions/mine')),
    mineList: () => data(api.get('/job-descriptions/mine/list')),
    /** Item A: the user's own JD version history (all versions, incl. obsolete). */
    mineHistory: () => data(api.get('/job-descriptions/mine/history')),
    acknowledge: (id: string, body: unknown) => data(api.post(`/job-descriptions/${id}/acknowledge`, body)),
    assignFunctionalRole: (body: unknown) => data(api.post('/job-descriptions/assign-functional-role', body)),
    assignFromTemplate: (body: unknown) => data(api.post('/job-descriptions/assign-from-template', body)),
  },

  cv: {
    mine: () => data(api.get('/cv/mine')),
    /** Item A: the user's own CV version history (reconstructed from the audit trail). */
    mineHistory: () => data(api.get('/cv/mine/history')),
    save: (body: unknown) => data(api.post('/cv/mine', body)),
    // cv/team is sent via sendSuccess ({success,data:payload}) — unlike other list
    // endpoints that use sendPaginated — so unwrap the extra level to the paginated
    // payload, letting the page read data.data as the rows array (matches createCrud).
    team: (params?: ListParams) => api.get('/cv/team', { params }).then((r) => r.data.data),
    user: (userId: string) => data(api.get(`/cv/user/${userId}`)),
    review: (userId: string, body: unknown) => data(api.post(`/cv/user/${userId}/review`, body)),
  },

  /** Form pick-lists guarded by the form's own toggle (backend routes/lookup.routes.ts). */
  // Each form reads its pickers through a route guarded by ITS OWN toggle, never by the
  // module that owns the data (backend routes/lookup.routes.ts explains why).
  lookups: {
    people: (form: 'tni' | 'scheduling') => data(api.get(`/lookups/${form}/people`)) as Promise<LookupPerson[]>,
    courses: (form: 'tni') => data(api.get(`/lookups/${form}/courses`)) as Promise<LookupCourse[]>,
    reportFilters: () => data(api.get('/lookups/reports/filters')) as Promise<{ people: LookupPerson[]; courses: LookupCourse[]; departments: LookupNamed[]; locations: LookupNamed[]; designations: LookupNamed[] }>,
    auditNames: () => data(api.get('/lookups/audit/names')) as Promise<{ people: Array<{ id: string; fullName: string; employeeId: string; windowsUsername: string; isActive: boolean }>; courses: LookupCourse[] } & LookupOrg>,
    announcementRoles: () => data(api.get('/lookups/announcements/roles')) as Promise<LookupNamed[]>,
    org: (form: 'team' | 'users') => data(api.get(`/lookups/${form}/org`)) as Promise<LookupOrg>,
    managers: () => data(api.get('/lookups/users/managers')) as Promise<LookupPerson[]>,
    peopleNames: (via: 'courses' | 'version-history') => data(api.get(`/lookups/${via}/people-names`)) as Promise<LookupPerson[]>,
  },
  tni: {
    ...createCrud('/tni'),
    restore: (id: string) => data(api.post(`/tni/${id}/restore`, {})),
    decide: (id: string, body: unknown) => data(api.post(`/tni/${id}/decision`, body)),
    exportTable: (params?: { status?: string; search?: string; format?: string }) =>
      downloadAuthed(`/tni/export${qs(params)}`, `tni.${params?.format ?? 'csv'}`),
    matrix: () => data(api.get('/tni/requirements/matrix')),
    setRequirement: (body: unknown) => data(api.post('/tni/requirements', body)),
    applyMatrix: (body: unknown) => data(api.post('/tni/requirements/apply', body)),
  },

  retake: {
    /** Trainee: request to retake a blocked assessment. */
    create: (body: unknown) => data(api.post('/retake-requests', body)),
    /** Trainee: their own retake requests (with status). */
    mine: () => data(api.get('/retake-requests/mine')),
    /** Supervisor: retake requests routed to them. */
    list: (params?: ListParams) => api.get('/retake-requests', { params }).then((r) => r.data),
    /** Supervisor: approve / reject a retake request (e-signed). */
    decide: (id: string, body: unknown) => data(api.post(`/retake-requests/${id}/decision`, body)),
  },

  feedback: {
    listForms: (params?: ListParams) => api.get('/feedback/forms', { params }).then((r) => r.data),
    getForm: (id: string) => data(api.get(`/feedback/forms/${id}`)),
    createForm: (body: unknown) => data(api.post('/feedback/forms', body)),
    updateForm: (id: string, body: unknown) => data(api.patch(`/feedback/forms/${id}`, body)),
    submit: (body: unknown) => data(api.post('/feedback/submit', body)),
    analysis: (id: string) => data(api.get(`/feedback/forms/${id}/analysis`)),
  },

  announcements: {
    ...createCrud('/announcements'),
    feed: () => data(api.get('/announcements/feed')),
  },

  signatures: {
    list: (recordType: string, recordId: string) => data(api.get('/signatures', { params: { recordType, recordId } })),
    sign: (body: unknown) => data(api.post('/signatures', body)),
  },

  audit: {
    list: (params?: ListParams) => api.get('/audit-trail', { params }).then((r) => r.data),
    export: (format: string, body: unknown, onProgress?: (pct: number) => void) =>
      api.post('/audit-trail/export', { format, ...(body as object) }, downCfg(onProgress)),
  },

  rolesExport: {
    /** Roles list as CSV/Excel. */
    list: (params?: { search?: string; status?: string; format?: string }) =>
      downloadAuthed(`/roles/export${qs(params)}`, `roles.${params?.format ?? 'csv'}`),
    /** One role's FULL permission matrix (granted + not granted) as CSV/Excel. */
    matrix: (id: string, format: 'csv' | 'xlsx' = 'csv') =>
      downloadAuthed(`/roles/${id}/export?format=${format}`, `role-permissions.${format}`),
  },

  team: {
    /** My Team as CSV/Excel — same scope the list applies, all rows not just the page. */
    exportTable: (params?: { search?: string; format?: string }) =>
      downloadAuthed(`/users/team/export${qs(params)}`, `my-team.${params?.format ?? 'csv'}`),
  },

  systemConfig: {
    list: () => data(api.get('/system-config')),
    update: (body: unknown) => data(api.patch('/system-config', body)),
    /** The organisation logo as a data: URI (for the preview), or '' when none is set. */
    logo: () => data(api.get('/system-config/logo')),
    /** Upload (`dataUrl` of a PNG/JPEG) or remove (`dataUrl: ''`) the logo; e-signed with a reason. */
    updateLogo: (body: unknown) => data(api.put('/system-config/logo', body)),
    // Module 10: notification & email-template settings.
    listNotifications: () => data(api.get('/system-config/notifications')),
    updateNotification: (type: string, body: unknown) => data(api.patch(`/system-config/notifications/${type}`, body)),
  },

  reports: {
    types: () => data(api.get('/reports')),
    get: (type: string, params?: ListParams) => data(api.get(`/reports/${type}`, { params })),
    export: (type: string, params: Record<string, unknown>, onProgress?: (pct: number) => void) =>
      api.post(`/reports/${type}/export`, params, { ...downCfg(onProgress), params }),
  },

  personalDocs: {
    mine: () => data(api.get('/personal-documents/me')),
    byUser: (userId: string) => data(api.get(`/personal-documents/user/${userId}`)),
    upload: (file: File, documentType: string, title: string, userId?: string, onProgress?: (pct: number) => void) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('documentType', documentType);
      fd.append('title', title);
      if (userId) fd.append('userId', userId);
      return api.post('/personal-documents', fd, upCfg(onProgress)).then((r) => r.data.data);
    },
    downloadUrl: (id: string) => `/api/personal-documents/${id}/download`,
    download: (id: string, name = 'document') => downloadAuthed(`/personal-documents/${id}/download`, name),
    remove: (id: string, reasonForChange: string) => api.delete(`/personal-documents/${id}`, { data: { reasonForChange } }),
  },

  admin: {
    triggerBackup: (signature: unknown) => data(api.post('/admin/backup/trigger', { signature })),
    backups: () => data(api.get('/admin/backups')),
    verifyBackup: (file: string) => data(api.post('/admin/backup/verify', { file })),
    restoreBackup: (file: string, signature: unknown, confirmation: string) => data(api.post('/admin/backup/restore', { file, signature, confirmation })),
    inspectBackup: (file: string) => data(api.post('/admin/backup/inspect', { file })),
    uploadBackup: (file: File, onProgress?: (pct: number) => void) => {
      const form = new FormData();
      form.append('file', file);
      return api.post('/admin/backup/upload', form, upCfg(onProgress)).then((r) => r.data.data);
    },
    downloadBackup: (file: string) => downloadAuthed(`/admin/backup/download/${encodeURIComponent(file)}`, file),
  },

  master: {
    listTrainingTypes: (params?: ListParams) => api.get('/master/training-types', { params }).then((r) => r.data),
    createTrainingType: (body: unknown) => data(api.post('/master/training-types', body)),
    updateTrainingType: (id: string, body: unknown) => data(api.patch(`/master/training-types/${id}`, body)),
    deleteTrainingType: (id: string, reasonForChange: string) => data(api.delete(`/master/training-types/${id}`, { data: { reasonForChange } })),
    listDocumentTypes: (params?: ListParams) => api.get('/master/document-types', { params }).then((r) => r.data),
    createDocumentType: (body: unknown) => data(api.post('/master/document-types', body)),
    updateDocumentType: (id: string, body: unknown) => data(api.patch(`/master/document-types/${id}`, body)),
    deleteDocumentType: (id: string, reasonForChange: string) => data(api.delete(`/master/document-types/${id}`, { data: { reasonForChange } })),
    listDesignations: (params?: ListParams) => api.get('/master/designations', { params }).then((r) => r.data),
    createDesignation: (body: unknown) => data(api.post('/master/designations', body)),
    updateDesignation: (id: string, body: unknown) => data(api.patch(`/master/designations/${id}`, body)),
    deleteDesignation: (id: string, reasonForChange: string) =>
      data(api.delete(`/master/designations/${id}`, { data: { reasonForChange } })),
  },

  certificateTemplates: {
    list: (params?: { certificateType?: string; includeInactive?: boolean }) =>
      data(api.get('/admin/certificate-templates', { params })),
    get: (id: string) => data(api.get(`/admin/certificate-templates/${id}`)),
    create: (body: unknown) => data(api.post('/admin/certificate-templates', body)),
    update: (id: string, body: unknown) => data(api.put(`/admin/certificate-templates/${id}`, body)),
    remove: (id: string) => data(api.delete(`/admin/certificate-templates/${id}`)),
    setDefault: (id: string) => data(api.post(`/admin/certificate-templates/${id}/set-default`, {})),
    duplicate: (id: string) => data(api.post(`/admin/certificate-templates/${id}/duplicate`, {})),
    /** Open the server-rendered preview PDF in a new tab (authenticated). */
    previewPdf: async (id: string) => {
      const res = await api.post(`/admin/certificate-templates/${id}/preview`, {}, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  },
};

/** Trigger a browser download from a Blob response. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
