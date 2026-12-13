# izLearn Permission Matrix v2

Status: APPROVED 11-Dec-2026 (recommendations accepted as proposed). Implemented on branch
`claude/izlearn-local-deployment-review-72ebde`. It defines what every toggle in Roles &
Access Control does.

Note: course **drafts** are visible to anyone holding View Courses, so course authors can
review each other's drafts before publishing. Learners only ever see published courses
assigned to them.

## Rules that apply to every module

1. **A toggle that is OFF never allows its action.** Every API route checks one exact toggle.
   The hidden `read` / `write` / `approve` flags stay in stored data, but nothing reads them.
2. **Your own records are always yours.** Every user can always view, edit, acknowledge and
   print their own CV, own JD, own assessment results, own certificates and own personal
   documents. The toggles below control **other people's** records only.
3. **Scope:**
   - `view` / `view_others` reach your **direct reports** — in every module, Users included.
     Users also has **View Department Users** (`view_department`): your own department plus
     your direct reports (13-Dec-2026; Users `view` used to mean the own department).
   - `view_all` reaches the **whole organisation**.
   - Within each module, the screen, print and export all use the same scope.
   - **Seeing is not changing** (13-Dec-2026) in Job Descriptions, CVs and Users. There,
     `view_all` widens only what you can see, print and export. Each changing action reaches
     your **direct reports**, and has its own "… All" toggle to reach everyone:
     `jobDescription:assign_all`, `cv:review_all`, and `userManagement:edit_all`,
     `assign_all`, `approve_all`, `reset_password_all`. Each Users action also has a
     "… Department Users" toggle (`<action>_department`) for your own department. The server marks each row with what
     you may do to it, so the screen shows only those buttons.
4. **Dependencies are shown and enforced.** "Requires" means the editor switches the required
   toggle on with it, and switches dependants off when it is turned off. The server rejects a
   role that breaks a dependency.
5. **Granting is limited to what you hold.** A role editor can grant only toggles they hold
   themselves, except while working in the built-in administrator role, which may grant any
   toggle. Only the built-in administrator role can edit the built-in administrator role.

Legend for the tables below:
- **Change:** NEW, CHANGED (same key, new meaning or now enforced), REMOVED.
- **Defaults:** SA = Super Admin, Sup = Supervisor, Trn = Trainer, Tee = Trainee.
  Super Admin holds every toggle.

---

## Dashboard
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| ~~View Dashboard~~ | Everyone always has their own dashboard | | REMOVED | | | |
| View Organisation Overview (`view_org`) | Organisation-wide dashboard section | | | | | |

## Users (`userManagement`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Team Users (`view`) | Users list and user detail, **direct reports** | | CHANGED 13-Dec-2026 (was: own department) | ✓ | | |
| **View Department Users** (`view_department`) | Also every user in **your own department** | view | NEW 13-Dec-2026 | | | |
| View All Users (`view_all`) | Same, **all users** | view | CHANGED | ✓ ¹ | | |
| Create / New User Request (`create`) | Raise a new-user request | view | | | | |
| Edit User (`edit`) | Name, email, department, other general fields — **direct reports** | view | CHANGED 13-Dec-2026 (was: anyone in your Users scope) | | | |
| **Edit Department Users** (`edit_department`) | Edit User for everyone in your own department | edit, view_department | NEW 13-Dec-2026 | | | |
| **Edit All Users** (`edit_all`) | Edit User for every user you can see | edit, view_all | NEW 13-Dec-2026 | | | |
| Assign Manager / Functional Role (`assign`) | Reporting manager and functional role — **direct reports** | view | CHANGED 13-Dec-2026 | | | |
| **Assign Manager / Role for Department Users** (`assign_department`) | The same for your own department | assign, view_department | NEW 13-Dec-2026 | | | |
| **Assign Manager / Role for All Users** (`assign_all`) | The same for every user you can see | assign, view_all | NEW 13-Dec-2026 | | | |
| Activate / Deactivate / Change Roles (`approve`) | Activate, deactivate, change roles, release stage (e-signed) — **direct reports** | view | CHANGED 13-Dec-2026 | | | |
| **Activate / Deactivate / Change Roles for Department Users** (`approve_department`) | The same for your own department | approve, view_department | NEW 13-Dec-2026 | | | |
| **Activate / Deactivate / Change Roles for All Users** (`approve_all`) | The same for every user you can see | approve, view_all | NEW 13-Dec-2026 | | | |
| Reset Password (`reset_password`) | Reset the password of a **direct report** you can see. A built-in administrator's password can be reset only from the built-in administrator role. | view | CHANGED 13-Dec-2026 | | | |
| **Reset Password for Department Users** (`reset_password_department`) | The same for your own department | reset_password, view_department | NEW 13-Dec-2026 | | | |
| **Reset Password for All Users** (`reset_password_all`) | The same for every user you can see | reset_password, view_all | NEW 13-Dec-2026 | | | |
| Bulk Upload Users (`bulk_upload`) | Excel import | | | | | |
| Print Users (`print`) | Print the users list (in scope) | view | | ✓ | | |
| Export Users (`export`) | CSV/Excel of the users list (in scope) | view | | ✓ | | |

¹ Today a Supervisor sees all users, so `view_all` is granted to keep that.

## User Requests (`userRequests`)
Unchanged: View, Approve / Reject (e-signed). Sup ✓ ✓.

## My Team (`team`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Assigned Team (`view`) | My Team for direct reports, and the retake-request list | | | ✓ | | |
| View / Act Organisation-Wide (`view_all`) | Same, for every employee. **No longer grants CV or JD access.** | view | CHANGED | | | |
| Add Team Member (`create`) | Raise a user request for your team | view | | ✓ | | |
| Edit Team Member (`edit`) | Edit a team member in scope | view | | ✓ | | |
| Deactivate Team Member (`deactivate`) | Deactivate a team member in scope | view | | ✓ | | |
| **Reset Team Password** (`reset_password`) | Reset the password of a team member in scope | view | NEW (replaces the hidden supervisor rule) | ✓ | | |
| Approve / Verify Team Training (`approve`) | Supervisor decision on assignments; approve or reject retake requests | view | | ✓ | | |
| Manage Not-Required Training (`mark_not_required`) | Mark or restore not-required (e-signed) | view | | ✓ | | |
| Print / Export Team Records | My Team print and export | view | | ✓ | | |

## Roles & Access Control (`roleManagement`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Roles (`view`) | Roles list and matrix | | | ✓ | | |
| Create Role (`create`) | New role | view | CHANGED (exact) | | | |
| Edit Role & Permission Matrix (`edit`) | Edit role; **Save as Default / Restore Default** (e-signed) | view | CHANGED (exact) | | | |
| Activate / Deactivate Role (`archive`) | Deactivate role | view | CHANGED (exact) | | | |
| Print / Export Permission Matrix | Existing print and export | view | | | | |

## Master Setup (`masterSetup`)
Departments, locations, training types, document types, functional roles.

| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View (`view`) | All master tabs | | CHANGED (exact) | ✓ | | |
| Create / Edit / Activate-Deactivate | Each enforced separately (was one `write`) | view | CHANGED | | | |
| Print (`print`) | **New print on each tab** | view | CHANGED (feature added) | | | |
| Export (`export`) | **New CSV/Excel on each tab** | view | CHANGED (feature added) | | | |

## Courses (`courseManagement`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Courses (`view`) | Courses screen, including drafts. Learners always see published courses assigned to them. | | | ✓ | ✓ | ✓ |
| Create Course (`create`) | New course | view | | | ✓ | |
| Edit Course (`edit`) | Edit; on a published course, edits are staged | view | | | ✓ | |
| **Clone Course** (`clone`) | Copy a course to a new DRAFT with a new code (e-signed) | view, create | NEW | | ✓ | |
| Publish (`approve`) | Publish, publish staged changes, unpublish (e-signed) | view | CHANGED (no longer reachable with Edit alone) | | ✓ | |
| Archive (`archive`) | Archive course | view | | | ✓ | |
| ~~Revise (New Version)~~ | Edit + Publish creates the version | | REMOVED | | | |
| ~~Assign Course~~ | Was never enforced | | REMOVED | | | |
| Print / Export | Existing course print and export | view | | | ✓ | |

## Material Library (`materialManagement`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View (`view`) | Material Library screen | | CHANGED (exact) | ✓ | ✓ | ✓ |
| Add / Upload (`create`) | Upload, bulk upload, attach to a course | view | CHANGED (exact) | | ✓ | |
| Edit / Replace (`edit`) | Rename, replace, set instruction file | view | CHANGED (exact) | | ✓ | |
| Archive (`archive`) | Archive, remove staged | view | CHANGED (exact) | | ✓ | |
| Print / Export | **New print and CSV/Excel of the material list** | view | CHANGED (feature added) | | | |

## Version History (`topicVersionHistory`)
View is unchanged (Sup ✓, Trn ✓, Tee ✓). Export (`export`, requires view) downloads a course's version history as CSV, Excel or PDF (Trn ✓).

## Question Bank (`questionBank`)
View / Create / Edit / Archive are each enforced exactly (today they share one `write`). Trn holds all four.

## Scheduling (`scheduling`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Own Scheduling (`view`) | Your own schedules, OJT and offline records | | CHANGED (exact; own only) | ✓ | ✓ | ✓ |
| View Team Scheduling (`view_team`) | Also your direct reports' | view | NEW | ✓ | ✓ | |
| View All Scheduling (`view_all`) | Everyone's (also needed for role-wide assignments) | view_team | NEW | | ✓ | |
| Create (`create`) | New classroom schedule | view | CHANGED (exact) | ✓ | ✓ | |
| Edit (`edit`) | Edit or cancel a schedule; edit an assignment (not its completion) | view | CHANGED (exact) | ✓ | ✓ | |
| Assign Trainees (`assign`) | Create or activate training assignments | view | CHANGED (exact) | ✓ | | |
| **Record Completion / Waive** (`complete`) | OJT record, offline record and attendance sheet, mark COMPLETED, waive (all e-signed) | view | NEW | ✓ ² | ✓ ² | |
| Print / Export | **New print and CSV/Excel/PDF of schedules, OJT and offline records**, within your Scheduling scope | view | CHANGED (feature added) | | | |

## Attendance (`attendance`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View (`view`) | Attendance for a schedule | | CHANGED (exact) | ✓ | ✓ | |
| Mark (`create`) | Mark attendance, Excel import | view | CHANGED (exact) | ✓ | ✓ | |
| Edit (`edit`) | Re-mark existing attendance (reason required) | view | CHANGED (exact) | ✓ | ✓ | |
| Export (`export`) | **New CSV/Excel of a schedule's attendance** | view | CHANGED (feature added) | | | |

## Training Needs (`tni`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View (`view`) | TNI records and requirement matrix | | CHANGED (exact) | ✓ | ✓ | ~~✓~~ removed |
| Create (`create`) | New TNI record | view | CHANGED (exact; was `write`) | ✓ | ✓ | |
| Edit (`edit`) | Edit a TNI record; edit the matrix | view | CHANGED (exact) | ✓ | ✓ | |
| Archive / Restore (`archive`) | Archive or restore a TNI record | view | NEW | ✓ | ✓ | |
| Assign (`assign`) | Apply the matrix as training | view | | ✓ | | |
| Approve (`approve`) | Approve or reject (e-signed), never your own | view | CHANGED (no self-approval) | ✓ | | |
| Print / Export | Existing | view | | ✓ | | |

## Job Descriptions (`jobDescription`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Team JDs (`view`) | Direct reports' JDs, the JD panel on a team member | | CHANGED 13-Dec-2026 (templates moved to JD Templates) | ✓ | ✓ | |
| **View All JDs** (`view_all`) | **See** every employee's JD (print / export follow). Does not widen any change. | view | CHANGED 13-Dec-2026 | | | |
| ~~Create Template / Edit Templates~~ | Moved to JD Templates | | MOVED 13-Dec-2026 | | | |
| Assign / Revise / Withdraw (`assign`) | Assign, revise, withdraw, transition, assign functional role — **direct reports**. Creating a JD checks scope and is e-signed. | view, team:view ³, jdTemplates:view | CHANGED 13-Dec-2026 | ✓ | | |
| **Assign / Revise / Withdraw All JDs** (`assign_all`) | The same for every employee, including when a template update is issued to employees | assign, view_all | NEW 13-Dec-2026 | | | |
| Print / Export | Others' JDs you can see. Own JD is always allowed. | view | CHANGED | ✓ | | |

³ The employee picker lists your team, so assigning needs My Team: View.

## JD Templates (`jdTemplates`) — NEW 13-Dec-2026
Split out of Job Descriptions. The Templates tab, template editor, version history and template
print / export check this module; the Job Descriptions page opens with either module.
| Toggle | Controls | Requires | Sup | Trn | Tee |
|---|---|---|---|---|---|
| View JD Templates (`view`) | Templates tab, a template, its history | | ✓ | ✓ | |
| Create JD Template (`create`) | New template | view | | | |
| Edit JD Templates (`edit`) | Versioned template changes (e-signed). Issuing them to employees also needs Assign / Revise / Withdraw JDs, within its scope. | view | | | |
| Print / Export JD Templates | A template or one of its earlier versions | view | ✓ | | |

## Curriculum Vitae (`cv`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View Team CVs (`view`) | Team CVs screen and a direct report's CV | | CHANGED (was labelled "View Own CV") | ✓ | | |
| View All CVs (`view_all`) | Same, organisation-wide. My Team org-wide no longer implies it. | view | CHANGED | | | |
| View All CVs: since 13-Dec-2026 it widens only what you can **see** (and print / export), not Review CV | | | CHANGED 13-Dec-2026 | | | |
| **Review CV** (`review`) | Approve or send back a **direct report's** CV, e-signed | view | CHANGED 13-Dec-2026 (was: any CV in scope) | ✓ | | |
| **Review All CVs** (`review_all`) | Review CV for every employee | review, view_all | NEW 13-Dec-2026 | | | |
| ~~Create / Edit Own CV~~ | Own CV is always allowed | | REMOVED | | | |
| Print / Export | Others' CVs in scope. Own CV is always allowed. | view | CHANGED | | | |

## Assessments (`assessments`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View (`view`) | Assessments screen (own attempts) | | | ✓ | ✓ | ✓ |
| View Team Attempts (`view_others`) | Direct reports' attempts | view | CHANGED (label) | ✓ | | |
| **View All Attempts** (`view_all`) | Everyone's attempts | view | NEW (replaces the hidden Users-based rule) | | see ⁴ | |
| Take (`take`) | see open item 1 | | | | | ✓ |
| Unblock / Grant Retake (`approve`) | Unblock a locked learner **in scope, never yourself** (e-signed) | view_others | CHANGED (was any "write"; Trainee could unblock self) | | ✓ ⁴ | |
| Print (`print`) | Print attempts in scope. Own result is always allowed. | | CHANGED | | | |
| Export (`export`) | **New CSV/Excel/PDF of other employees' attempts in scope** (your own are always exportable) | view_others | CHANGED (feature added) | | | |
| ~~Create, Edit, Archive~~ | Never enforced; questions live in Question Bank | | REMOVED | | | |

## Certificates (`certificates`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View (`view`) | Certificates screen (own certificates always shown) | | | ✓ | ✓ | ✓ |
| View Team Certificates (`view_others`) | Direct reports' certificates | view | CHANGED (scoped) | ✓ | | |
| View All Certificates (`view_all`) | Everyone's | view_others | CHANGED (scoped; Trainee could list all) | | | |
| Generate (`create`) | Manual issue for another employee's passed attempt, within Certificates scope; e-signed; never your own | view, view_others | CHANGED (scoped, e-signed) | | | |
| Print (`print`) | Download or print others' certificates in scope | view_others | CHANGED | ✓ | | ~~✓~~ ⁵ |
| Export (`export`) | **New CSV/Excel/PDF of the certificate list** (own plus others in scope) | view | CHANGED (feature added) | ✓ | | |

⁵ Trainee no longer needs it: their own certificate is always downloadable.

## Certificate Templates (`certificateTemplates`)
View / Create / Edit are each enforced exactly. Today Create does nothing: creating a template checks Edit. Duplicate needs Create.

## Reports (`reports`)
| Toggle | Controls | Requires | Change | Sup | Trn | Tee |
|---|---|---|---|---|---|---|
| View / Generate (`view`) | Reports, limited to direct reports | | CHANGED (scoped) | ✓ | ✓ | |
| **All Reports Data** (`view_all`) | Reports cover the whole organisation | view | NEW | ✓ ⁶ | ✓ ⁶ | |
| Print / Export | Print and export, each checked separately | view | CHANGED (exact) | ✓ | ✓ | |
| Audit Trail report | Also needs Audit Trail: View | | CHANGED | | | |

## Audit Trail (`auditTrail`)
View and Export are unchanged (Sup ✓ ✓). ~~Print~~ is REMOVED because Export already produces the PDF.

## Feedback / Announcements
View / Create / Edit / Archive are unchanged and already exact. Print and Export (each requires view) now print or download the form / announcement list.

## System Configuration / Backup
Unchanged; both are already exact.

## External Integrations (`integrations`)
~~View~~ is REMOVED. Run Integration Sync (`edit`) is unchanged.

## Not in Roles & Access Control
- **Personal documents:** owner only. Today any Users toggle can read or delete anyone's personal documents.
- **Bundles / Training Assignments:** stay hidden as today. The role editor will stop silently deleting stored bundle permissions when a role is saved.

---

## Migration of existing roles (runs once, own marker)

| Rule | Why |
|---|---|
| `team:reset_password` ← `team:view` | Keeps today's supervisor reset (now visible) |
| `userManagement:view_all` ← `userManagement:view` | Keeps today's "see all users" |
| `jobDescription:view_all`, `assessments:view_all` ← role had Users edit, approve or reset_password | That was today's hidden org-wide rule |
| `reports:view_all` ← `reports:view` | Today every report viewer sees the whole organisation |
| `cv:review` ← `cv:view` **and** `team:view`; `cv:view` removed where the role has no `team:view` | Old `cv:view` meant "own CV" (now always allowed) |
| `courseManagement:clone` ← `courseManagement:create` | Same trust level |
| `scheduling:complete` ← `scheduling:create` | Those roles record OJT and offline training today |
| `tni:archive` ← `tni:edit` | Archive used to sit under edit |
| Scheduling scope (`view` / `view_team` / `view_all`) | Applied first by its own marker, `migration.scheduling_visibility_scope_v1` |
| Removed toggles are deleted | |
| **Not carried forward:** Trainee self-unblock, Trainee listing all certificates, completion without signature | Bug-only access |
| An **action** (print, create, export, review …) whose required scope the role did not hold is **switched off**; a wider **scope** (`view_all`) gets the narrower scope it requires (`view_team`) | Granting a scope to satisfy an action widened access; a narrower scope under a wider one widens nothing |
| **See vs change** (13-Dec-2026, two markers). `migration.jd_templates_module_v1` copies each role's template rights from Job Descriptions into JD Templates before anything else. `migration.see_vs_change_scopes_v1` grants `jobDescription:assign_all`, `cv:review_all` and each `userManagement:<action>_all` to roles that held the action **and** `view_all` (they could already reach everyone), never overrides a saved "off", grants `jdTemplates:view` to an assigning role that lacks it, and removes the retired `jobDescription:create` / `edit`. A role with Users view but without View All Users gets **View Department Users** and, for each Users action it holds, the matching **… Department Users** toggle, so it keeps reaching its department. **One deliberate widening:** "Department" means your department *plus* your direct reports, so such a role now also reaches its direct reports who sit in another department (they were already visible to it in My Team where it holds My Team: View). A third marker, `migration.system_role_split_keys_v1`, switches on every new toggle (and what it requires) for the built-in administrator role, found by `isSystem`, so Super Admin holds all of them. A fourth, `migration.split_saved_defaults_v1`, converts each pre-split **Save as Default** snapshot the same way, so Restore Default keeps working; restore also drops retired keys rather than refusing them. | Nobody loses access; the only gain is a department-scoped role's own direct reports in other departments |
| **Correction** (`migration.permission_catalog_v2_closure_fix_v1`, 12-Dec-2026): removes the scope toggles the first run granted only to satisfy an action's requirement (live: Trainee `certificates:view_others`, `assessments:view_others`, `jobDescription:view`, `cv:view`; Training Coordinator `cv:view`), unless a person switched one on afterwards; then switches off any toggle whose requirement is unmet | The first run widened access, contrary to this sign-off |

---

## Open items for your decision

1. **Assessments → Take.** Start and submit are open to every user today, so this toggle does nothing.
   *Recommendation:* remove it, because taking your own assigned training is always allowed, like
   your own CV and JD. The alternative is to enforce it, but then any role without it (for example
   Supervisor today) could not take its own training.
2. **⁴ Trainer and Unblock.** Today a Trainer can unblock anyone. Under the scope rule, unblock
   reaches only direct reports unless the role holds `assessments:view_all`.
   *Recommendation:* give Trainer `view_all`, so it keeps org-wide unblock and can see the attempts it unblocks.
3. **² Record Completion / Waive defaults** for Supervisor and Trainer. *Recommendation:* yes for both,
   since they record OJT and offline training today. It is now e-signed.
4. **⁶ Supervisor reports.** Keep org-wide as today (recommended, so nobody loses data on upgrade),
   or limit to the team.
