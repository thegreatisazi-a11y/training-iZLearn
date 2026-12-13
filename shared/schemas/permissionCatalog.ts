/**
 * Permission catalog — the single source of truth for the Roles & Permissions UI.
 *
 * Each module lists ONLY the actions that actually exist for it (no uniform verb
 * grid), grouped into business categories. Every action listed here is enforced by at
 * least one EXACT route guard (`requirePermission(module, action)`), and nothing else
 * grants it: the legacy read/write/approve flags (see deriveLegacyFlags) are still stored
 * for older readers but no guard consults them. See docs/PERMISSIONS_V2.md.
 *
 * Scope convention: `view` / `view_others` reach your direct reports (Users: your own
 * department); `view_all` reaches the whole organisation. Your OWN records (CV, JD,
 * assessment results, certificates, personal documents) are always available to you and
 * are never governed by these toggles.
 *
 * `requires` lists the actions an action depends on — same module ("view") or another
 * module ("team:view"). The role editor switches them on together, and role.service
 * rejects a matrix that breaks a dependency (see unmetDependencies).
 *
 * Every action carries a plain-language `description` — surfaced as an ⓘ tooltip in
 * Roles & Access Control — so anyone configuring a role understands exactly what the
 * permission grants.
 */

export interface PermAction {
  /** Stored permission key (e.g. "view", "approve", "reset_password"). */
  key: string;
  /** Business-friendly display name. */
  label: string;
  /** Plain-language explanation of what granting this permission allows. */
  description: string;
  /** Actions this one depends on: "view" (same module) or "team:view" (other module). */
  requires?: string[];
}

export interface PermModuleDef {
  /** Module/permission key (matches the stored permissions object + route guards). */
  module: string;
  /** Friendly module name. */
  label: string;
  /** Business category this module belongs to. */
  category: string;
  actions: PermAction[];
}

/** Ordered categories for the grouped, collapsible UI. */
export const PERMISSION_CATEGORIES: { key: string; label: string }[] = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'userAccess', label: 'User & Access' },
  { key: 'training', label: 'Training Management' },
  { key: 'tniJdCv', label: 'TNI / JD / CV' },
  { key: 'assessmentCert', label: 'Assessment & Certificates' },
  { key: 'reportsAudit', label: 'Reports & Audit' },
  { key: 'masterSetup', label: 'Master Setup' },
  { key: 'system', label: 'System Configuration' },
];

// Action builder: key, friendly label, a plain-language description (ⓘ tooltip) and the
// actions it depends on.
const A = (key: string, label: string, description: string, requires?: string[]): PermAction =>
  requires ? { key, label, description, requires } : { key, label, description };

export const PERMISSION_CATALOG: PermModuleDef[] = [
  // ----- Dashboard -----
  // Every user always has their own dashboard; only the organisation-wide section is a toggle.
  {
    module: 'dashboard',
    label: 'Dashboard',
    category: 'dashboard',
    actions: [
      A(
        'view_org',
        'View Organisation Overview',
        'Show the ORGANISATION-WIDE dashboard section (totals across all users, courses, requests, TNI, JDs, etc.). Without it, the dashboard shows only your own and your team’s numbers.',
      ),
    ],
  },

  // ----- User & Access -----
  {
    module: 'userManagement',
    label: 'Users',
    category: 'userAccess',
    actions: [
      // Seeing and acting are scoped separately. View / View All decide whom you can SEE
      // (direct reports / own department + direct reports / everyone; print and export follow). Each action reaches only your
      // DIRECT REPORTS; its "… Department Users" toggle adds the own department, its
      // "… All Users" toggle reaches everyone — so a supervisor can see every user yet edit
      // only their own team.
      A('view', 'View Team Users', 'See your DIRECT REPORTS in the Users list and user details. Print and export follow the same scope.'),
      A('view_department', 'View Department Users', 'Also see every user in YOUR OWN DEPARTMENT. It does not widen any action below.', ['view']),
      A('view_all', 'View All Users', 'See (and, with Print / Export, print or export) ALL users in the organisation. It does not widen any action below.', ['view']),
      A('create', 'Create / New User Request', 'Raise a new-user request, which goes to the User Requests queue for approval.', ['view']),
      A('edit', 'Edit User', "Edit the general details (name, email, department, location) of your direct reports. Requires a reason for change.", ['view']),
      A('edit_department', 'Edit Department Users', 'Extend Edit User to every user in YOUR OWN DEPARTMENT.', ['edit', 'view_department']),
      A('edit_all', 'Edit All Users', 'Extend Edit User to EVERY user you can see, not only your direct reports.', ['edit', 'view_all']),
      A('assign', 'Assign Reporting Manager / Functional Role', "Change the reporting manager and functional role of your direct reports.", ['view']),
      A('assign_department', 'Assign Manager / Role for Department Users', 'Extend Assign Reporting Manager / Functional Role to every user in YOUR OWN DEPARTMENT.', ['assign', 'view_department']),
      A('assign_all', 'Assign Manager / Role for All Users', 'Extend Assign Reporting Manager / Functional Role to EVERY user you can see.', ['assign', 'view_all']),
      A('approve', 'Activate / Deactivate / Change Roles', 'Activate or deactivate your direct reports, change their assigned roles and release stage (e-signed).', ['view']),
      A('approve_department', 'Activate / Deactivate / Change Roles for Department Users', 'Extend Activate / Deactivate / Change Roles to every user in YOUR OWN DEPARTMENT.', ['approve', 'view_department']),
      A('approve_all', 'Activate / Deactivate / Change Roles for All Users', 'Extend Activate / Deactivate / Change Roles to EVERY user you can see.', ['approve', 'view_all']),
      A('reset_password', 'Reset Password', "Reset the login and signature password of your direct reports (e-signed). A built-in administrator's password can only be reset while working in the built-in administrator role.", ['view']),
      A('reset_password_department', 'Reset Password for Department Users', 'Extend Reset Password to every user in YOUR OWN DEPARTMENT.', ['reset_password', 'view_department']),
      A('reset_password_all', 'Reset Password for All Users', 'Extend Reset Password to EVERY user you can see.', ['reset_password', 'view_all']),
      A('bulk_upload', 'Bulk Upload Users', 'Import many users at once from an Excel file.'),
      A('print', 'Print Users', 'Print the users list (within your Users scope).', ['view']),
      A('export', 'Export Users', 'Download the users list as CSV or Excel (within your Users scope).', ['view']),
    ],
  },
  {
    module: 'userRequests',
    label: 'User Requests',
    category: 'userAccess',
    actions: [
      A('view', 'View User Requests', 'Open the queue of pending new-user requests.'),
      A('approve', 'Approve / Reject User Request', 'Approve or reject a pending new-user request (e-signed). Both decisions require the requested roles to stay within your own permissions.', ['view']),
    ],
  },
  {
    module: 'team',
    label: 'My Team',
    category: 'userAccess',
    actions: [
      A('view', 'View Assigned Team', 'See your direct reports in My Team, their training history and their retake requests.'),
      A(
        'view_all',
        'View / Act Organisation-Wide',
        'Extend My Team (and every My Team action below) to EVERY employee, not only your direct reports. Does not grant access to CVs or JDs — those have their own toggles.',
        ['view'],
      ),
      A('create', 'Add Team Member', 'Add a new team member (raises a user request for your team).', ['view']),
      A('edit', 'Edit Team Member', 'Edit a team member within your My Team scope (e-signed, reason required).', ['view']),
      A('deactivate', 'Deactivate Team Member', 'Deactivate a team member within your My Team scope (e-signed, reason required).', ['view']),
      A('reset_password', 'Reset Team Password', "Reset a team member's login and signature password within your My Team scope (e-signed).", ['view']),
      A('approve', 'Approve / Verify Team Training', "Approve or verify your team's training records and decide their retake requests.", ['view']),
      A('mark_not_required', 'Manage Not-Required Training', 'Mark an assigned course not required for a team member, or restore it (e-signed, reason required), within your My Team scope.', ['view']),
      A('print', 'Print Team Records', 'Print team training records.', ['view']),
      A('export', 'Export Team Records', 'Download team records as CSV or Excel.', ['view']),
    ],
  },
  {
    module: 'roleManagement',
    label: 'Roles & Access Control',
    category: 'userAccess',
    actions: [
      A('view', 'View Roles', 'Open Roles & Access Control and view roles and their permission matrices.'),
      A('create', 'Create Role', 'Create a new role. You can only grant permissions you hold yourself.', ['view']),
      A('edit', 'Edit Role & Permission Matrix', 'Edit a role, toggle its permissions, Save as Default and Restore Default (e-signed). You can only grant permissions you hold yourself.', ['view']),
      A('archive', 'Activate / Deactivate Role', 'Activate or deactivate a role.', ['view']),
      A('print', 'Print Permission Matrix', 'Print the permission matrix.', ['view']),
      A('export', 'Export Permission Matrix', 'Download the permission matrix.', ['view']),
    ],
  },

  // ----- Master Setup -----
  {
    module: 'masterSetup',
    label: 'Master Setup & Functional Roles',
    category: 'masterSetup',
    actions: [
      A('view', 'View Master Data', 'View master data — departments, locations, training types, document types, and functional roles.'),
      A('create', 'Create Master Entry', 'Add a new master-data entry.', ['view']),
      A('edit', 'Edit Master Entry', 'Edit an existing master-data entry.', ['view']),
      A('archive', 'Activate / Deactivate Entry', 'Activate or deactivate a master-data entry.', ['view']),
      A('print', 'Print Master Data', 'Print a master-data list.', ['view']),
      A('export', 'Export Master Data', 'Download a master-data list as CSV or Excel.', ['view']),
    ],
  },

  // ----- Training Management -----
  {
    module: 'courseManagement',
    label: 'Courses',
    category: 'training',
    actions: [
      A('view', 'View Courses', 'Open the Courses screen, including draft and archived courses. Learners always see the published courses assigned to them.'),
      A('create', 'Create Course', 'Create a new training course.', ['view']),
      A('edit', 'Edit Course', 'Edit a course. On a published course, edits are staged until they are published.', ['view']),
      A('clone', 'Clone Course', 'Copy a course into a new DRAFT course with a new course code (settings, functional roles, active questions and materials). Assignments, attempts and certificates are never copied. E-signed.', ['view', 'create']),
      A('approve', 'Publish (e-signed)', 'Publish a course or its staged changes, or unpublish it — requires an electronic signature. Editing alone cannot publish.', ['view']),
      A('archive', 'Archive Course', 'Archive a course.', ['view']),
      A('print', 'Print Course', 'Print a course.', ['view']),
      A('export', 'Export Courses', 'Export the course list.', ['view']),
    ],
  },
  {
    module: 'materialManagement',
    label: 'Material Library',
    category: 'training',
    actions: [
      A('view', 'View Materials', 'Open the Material Library. (Learners can always open the materials of training assigned to them.)'),
      A('create', 'Add / Upload Material', 'Upload or bulk-upload material, or attach it to a course.', ['view']),
      A('edit', 'Edit / Replace Material', 'Rename or replace material (creates a new material version), or set the instruction file.', ['view']),
      A('archive', 'Archive Material', 'Archive a material file or remove a staged change.', ['view']),
      A('print', 'Print Material List', 'Print the material list.', ['view']),
      A('export', 'Export Material List', 'Download the material list as CSV or Excel.', ['view']),
    ],
  },
  {
    module: 'topicVersionHistory',
    label: 'Version History',
    category: 'training',
    actions: [
      A('view', 'View Version History', "View a course's version history."),
      A('export', 'Export Version History', "Download a course's version history as CSV, Excel or PDF.", ['view']),
    ],
  },
  {
    module: 'questionBank',
    label: 'Question Bank',
    category: 'training',
    actions: [
      A('view', 'View Questions', "View a course's assessment questions."),
      A('create', 'Create Question', 'Add a new question to a course.', ['view']),
      A('edit', 'Edit Question', 'Edit an existing question.', ['view']),
      A('archive', 'Archive Question', 'Archive a question.', ['view']),
    ],
  },
  // Hidden from the Roles & Access Control UI for now (commented out, not removed, so
  // they can be restored later) — see PARKED_PERMISSION_MODULES below, which keeps their
  // stored flags intact while parked. (Original note follows.)
  // Hidden from the Roles & Access Control UI for now (commented out, not removed, so
  // they can be restored later). Existing stored permissions and route guards are
  // unaffected — this only controls what the permission editor renders.
  // {
  //   module: 'bundleManagement',
  //   label: 'Bundles',
  //   category: 'training',
  //   actions: [ ... ],
  // },
  // {
  //   module: 'trainingAssignment',
  //   label: 'Training Assignments',
  //   category: 'training',
  //   actions: [ ... ],
  // },
  {
    module: 'scheduling',
    label: 'Scheduling',
    category: 'training',
    actions: [
      A('view', 'View Own Scheduling', 'See your own schedules, OJT records and offline training records.'),
      A('view_team', 'View Team Scheduling', 'Also see schedules, OJT records and offline records of your direct reports.', ['view']),
      A('view_all', 'View All Scheduling', 'See schedules, OJT records and offline records for everyone in the organisation.', ['view_team']),
      A('create', 'Create Schedule', 'Create a classroom training schedule.', ['view']),
      A('edit', 'Edit Schedule', 'Edit or cancel a schedule, and edit a training assignment (not its completion).', ['view']),
      A('assign', 'Assign Trainees', 'Create or re-activate training assignments.', ['view']),
      A('complete', 'Record Completion / Waive', 'Record OJT and offline training, upload an offline attendance sheet, mark an assignment completed, or waive it — all e-signed, within your Scheduling scope.', ['view']),
      A('print', 'Print Schedules', 'Print the schedule list (within your Scheduling scope).', ['view']),
      A('export', 'Export Schedules', 'Download the schedule list as CSV or Excel (within your Scheduling scope).', ['view']),
    ],
  },
  {
    module: 'attendance',
    label: 'Attendance',
    category: 'training',
    actions: [
      A('view', 'View Attendance', 'View attendance for a schedule.'),
      A('create', 'Mark Attendance', 'Mark attendance manually or by Excel import.', ['view']),
      A('edit', 'Edit Attendance', 'Correct or re-mark existing attendance — requires a reason for change.', ['view']),
      A('export', 'Export Attendance', "Download a schedule's attendance as CSV or Excel.", ['view']),
    ],
  },

  // ----- TNI / JD / CV -----
  {
    module: 'tni',
    label: 'Training Needs (TNI)',
    category: 'tniJdCv',
    actions: [
      A('view', 'View TNI', 'View Training Needs Identification records and the requirement matrix.'),
      A('create', 'Create TNI', 'Create a TNI record.', ['view']),
      A('edit', 'Edit TNI', 'Edit a TNI record and the requirement matrix.', ['view']),
      A('archive', 'Archive / Restore TNI', 'Archive or restore a TNI record.', ['view']),
      A('assign', 'Assign Training from TNI', 'Apply the TNI requirement matrix as training assignments.', ['view']),
      A('approve', 'Approve TNI', 'Approve or reject a TNI (e-signed). You cannot approve a TNI you raised.', ['view']),
      A('print', 'Print TNI', 'Print TNI.', ['view']),
      A('export', 'Export TNI', 'Export TNI.', ['view']),
    ],
  },
  {
    module: 'jobDescription',
    label: 'Job Descriptions',
    category: 'tniJdCv',
    actions: [
      // Seeing and changing are scoped separately: View All JDs widens what you can SEE
      // (and print/export); only Assign / Revise / Withdraw All JDs widens what you can
      // CHANGE. A supervisor can read every JD yet change only their own team's.
      A('view', 'View Team JDs', "View your direct reports' assigned JDs. (Your own JD is always available to you.)"),
      A('view_all', 'View All JDs', "See (and, with Print / Export, print or export) EVERY employee's JD, not only your direct reports'. It does not widen Assign / Revise / Withdraw.", ['view']),
      A('assign', 'Assign / Revise / Withdraw JDs', "Assign or revise your direct reports' JDs, restore historical content as a new revision, withdraw JDs, or assign a functional role (e-signed).", ['view', 'team:view', 'jdTemplates:view']),
      A('assign_all', 'Assign / Revise / Withdraw All JDs', "Extend Assign / Revise / Withdraw to EVERY employee's JD, including when a template update is issued to employees.", ['assign', 'view_all']),
      A('print', 'Print JDs', "Print other employees' JDs you can see. (Printing your own JD is always allowed.)", ['view']),
      A('export', 'Export JDs', "Export other employees' JDs you can see as PDF.", ['view']),
    ],
  },
  {
    module: 'jdTemplates',
    label: 'JD Templates',
    category: 'tniJdCv',
    actions: [
      A('view', 'View JD Templates', 'Open the Templates tab, a template and its version history.'),
      A('create', 'Create JD Template', 'Create a JD template.', ['view']),
      A('edit', 'Edit JD Templates', 'Save versioned template changes for future assignments (e-signed). Issuing the change to employees also requires Job Descriptions: Assign / Revise / Withdraw JDs.', ['view']),
      A('print', 'Print JD Templates', 'Print a JD template or one of its earlier versions.', ['view']),
      A('export', 'Export JD Templates', 'Export a JD template or one of its earlier versions as PDF.', ['view']),
    ],
  },
  {
    module: 'cv',
    label: 'Curriculum Vitae',
    category: 'tniJdCv',
    actions: [
      // As with JDs, seeing and reviewing are scoped separately: View All CVs widens what
      // you can SEE (and print/export); only Review All CVs widens whom you can review.
      A('view', 'View Team CVs', "View your direct reports' CVs on Team CVs and My Team. (Your own CV is always available to you.)"),
      A('view_all', 'View All CVs', "See (and, with Print / Export, print or export) EVERY employee's CV, not only your direct reports'. It does not widen Review CV.", ['view']),
      A('review', 'Review CV', "Approve or send back your direct reports' submitted CVs (e-signed). You cannot review your own CV.", ['view']),
      A('review_all', 'Review All CVs', "Extend Review CV to EVERY employee's submitted CV.", ['review', 'view_all']),
      A('print', 'Print CVs', "Print other employees' CVs you can see. (Printing your own CV is always allowed.)", ['view']),
      A('export', 'Export CVs', "Export other employees' CVs you can see as PDF.", ['view']),
    ],
  },

  // ----- Assessment & Certificates -----
  // Taking your own assigned training is always allowed, like your own CV and JD.
  {
    module: 'assessments',
    label: 'Assessments',
    category: 'assessmentCert',
    actions: [
      A('view', 'View Assessments', 'Open the Assessments screen with your own attempts and results.'),
      A('view_others', 'View Team Attempts', "View your direct reports' assessment attempts."),
      A('view_all', 'View All Attempts', "Extend Assessments (and Unblock, Print, Export) to EVERY employee's attempts.", ['view_others']),
      A('approve', 'Unblock / Grant Retake', 'Unblock a learner who has used all their attempts, within your Assessments scope (e-signed). You cannot unblock yourself.', ['view_others']),
      A('print', 'Print Results', "Print other employees' results within your Assessments scope. (Printing your own result is always allowed.)", ['view_others']),
      A('export', 'Export Attempts', 'Download your own attempts plus, within your Assessments scope, other employees’ attempts as CSV, Excel or PDF.', ['view']),
    ],
  },
  {
    module: 'certificates',
    label: 'Certificates',
    category: 'assessmentCert',
    actions: [
      A('view', 'View Certificates', 'Open the Certificates screen. (Your own certificates are always available to you.)'),
      A('view_others', 'View Team Certificates', "View your direct reports' certificates."),
      A('view_all', 'View All Certificates', "Extend Certificates (and Print) to EVERY employee's certificates.", ['view_others']),
      A('create', 'Generate Certificate', "Issue a certificate manually for another employee's passed attempt, within your Certificates scope (e-signed). You cannot issue your own.", ['view', 'view_others']),
      A('print', 'Print Certificates', "Download or print other employees' certificates within your Certificates scope.", ['view_others']),
      A('export', 'Export Certificate List', 'Download the certificate list (your own, plus others within your Certificates scope) as CSV, Excel or PDF.', ['view']),
    ],
  },
  {
    module: 'certificateTemplates',
    label: 'Certificate Templates',
    category: 'assessmentCert',
    actions: [
      A('view', 'View Templates', 'View and preview certificate templates.'),
      A('create', 'Create Template', 'Create or duplicate a certificate template.', ['view']),
      A('edit', 'Edit Template', 'Edit or delete a certificate template, or set the default.', ['view']),
    ],
  },

  // ----- Reports & Audit -----
  {
    module: 'reports',
    label: 'Reports',
    category: 'reportsAudit',
    actions: [
      A('view', 'View / Generate Reports', 'Generate and view reports covering your direct reports. The Audit Trail report also requires Audit Trail: View.'),
      A('view_all', 'All Reports Data', 'Reports cover the WHOLE organisation instead of your direct reports.', ['view']),
      A('print', 'Print Reports', 'Print reports.', ['view']),
      A('export', 'Export Reports', 'Export reports as CSV, Excel, or PDF.', ['view']),
    ],
  },
  {
    module: 'auditTrail',
    label: 'Audit Trail',
    category: 'reportsAudit',
    actions: [
      A('view', 'View Audit Trail', 'View the system audit trail.'),
      A('export', 'Export Audit Trail', 'Export the audit trail as CSV, Excel, or PDF.', ['view']),
    ],
  },
  {
    module: 'feedback',
    label: 'Feedback',
    category: 'reportsAudit',
    actions: [
      A('view', 'View Feedback', 'View feedback forms and their analysis.'),
      A('create', 'Create Feedback Form', 'Create a feedback form. (Submitting a response needs no permission — any user can.)', ['view']),
      A('edit', 'Edit Feedback Form', 'Edit an existing feedback form.', ['view']),
      A('archive', 'Archive Feedback', 'Archive/deactivate a feedback form.', ['view']),
      A('print', 'Print Feedback Forms', 'Print the feedback form list.', ['view']),
      A('export', 'Export Feedback Forms', 'Download the feedback form list as CSV, Excel or PDF.', ['view']),
    ],
  },
  {
    module: 'announcements',
    label: 'Announcements',
    category: 'reportsAudit',
    actions: [
      A('view', 'View Announcements', 'View announcements in the management list. (Every user sees their own targeted feed regardless.)'),
      A('create', 'Create Announcement', 'Create an announcement targeted at chosen roles.', ['view']),
      A('edit', 'Edit Announcement', 'Edit an existing announcement.', ['view']),
      A('archive', 'Archive Announcement', 'Archive/deactivate an announcement.', ['view']),
      A('print', 'Print Announcements', 'Print the announcement list.', ['view']),
      A('export', 'Export Announcements', 'Download the announcement list as CSV, Excel or PDF.', ['view']),
    ],
  },

  // ----- System Configuration -----
  {
    module: 'systemConfig',
    label: 'System Configuration',
    category: 'system',
    actions: [
      A('view', 'View Configuration', 'View system configuration.'),
      A('edit', 'Edit Configuration', 'Edit system configuration — policies, notifications, and security settings.', ['view']),
    ],
  },
  {
    module: 'integrations',
    label: 'External Integrations',
    category: 'system',
    actions: [
      A('edit', 'Run Integration Sync', 'Trigger an external integration sync — DMS, HR user-sync, or an instrument qualification training trigger.'),
    ],
  },
  {
    module: 'backup',
    label: 'Backup & Restore',
    category: 'system',
    actions: [
      A('view', 'View Backups', 'View the list of backups.'),
      A('create', 'Trigger Backup', 'Trigger a new backup.', ['view']),
      A('approve', 'Download / Upload / Restore', 'Download or import complete backup bundles and restore website data. Restore requires typed confirmation and an electronic signature, and temporarily blocks the website.', ['view']),
    ],
  },
];

/** Map of module key → its definition. */
export const CATALOG_BY_MODULE: Record<string, PermModuleDef> = Object.fromEntries(
  PERMISSION_CATALOG.map((m) => [m.module, m]),
);

/** The real action keys for a module (empty if the module isn't in the catalog). */
export function actionsForModule(module: string): string[] {
  return CATALOG_BY_MODULE[module]?.actions.map((a) => a.key) ?? [];
}

/** "view" in module "cv" → { module: "cv", action: "view" }; "team:view" → the other module. */
export function parsePermRef(ref: string, module: string): { module: string; action: string } {
  const i = ref.indexOf(':');
  return i < 0 ? { module, action: ref } : { module: ref.slice(0, i), action: ref.slice(i + 1) };
}

/** The direct dependencies of one action, as "module:action" strings. */
export function requiresOf(module: string, action: string): string[] {
  const a = CATALOG_BY_MODULE[module]?.actions.find((x) => x.key === action);
  return (a?.requires ?? []).map((r) => {
    const p = parsePermRef(r, module);
    return `${p.module}:${p.action}`;
  });
}

/** Every action that (directly) depends on module:action, as "module:action" strings. */
export function dependantsOf(module: string, action: string): string[] {
  const target = `${module}:${action}`;
  const out: string[] = [];
  for (const def of PERMISSION_CATALOG) {
    for (const a of def.actions) {
      if (requiresOf(def.module, a.key).includes(target)) out.push(`${def.module}:${a.key}`);
    }
  }
  return out;
}

/**
 * Granted actions whose dependencies are not granted, e.g.
 * [{ action: "jobDescription:edit", missing: ["jobDescription:view"] }]. Empty = consistent.
 */
export function unmetDependencies(
  matrix: Record<string, Record<string, boolean> | undefined>,
): { action: string; missing: string[] }[] {
  const out: { action: string; missing: string[] }[] = [];
  for (const def of PERMISSION_CATALOG) {
    for (const a of def.actions) {
      if (matrix[def.module]?.[a.key] !== true) continue;
      const missing = requiresOf(def.module, a.key).filter((ref) => {
        const [m, act] = ref.split(':');
        return matrix[m]?.[act] !== true;
      });
      if (missing.length) out.push({ action: `${def.module}:${a.key}`, missing });
    }
  }
  return out;
}

/** "jobDescription:view" → "Job Descriptions: View Team JDs & Templates" (for messages and tooltips). */
export function permissionLabel(ref: string): string {
  const [m, act] = ref.split(':');
  const def = CATALOG_BY_MODULE[m];
  const a = def?.actions.find((x) => x.key === act);
  return def && a ? `${def.label}: ${a.label}` : ref;
}

/**
 * Modules whose features are parked: not in the catalog (so not editable in Roles &
 * Access Control) but their routes still exist and their stored flags are KEPT verbatim
 * when a role is saved or migrated, so un-parking a feature does not find its
 * permissions wiped.
 */
export const PARKED_PERMISSION_MODULES: readonly string[] = ['bundleManagement', 'trainingAssignment'];
