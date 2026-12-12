import { Router } from 'express';
import * as c from '../controllers/trainingTopic.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission, requireAnyPermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange, captureReasonIfPresent } from '../middlewares/reasonForChange.middleware';
import {
  createTopicSchema,
  updateTopicSchema,
  updateTopicStatusSchema,
  // reviseTopicSchema, — the /revise route is retired (catalog v2)
  cloneTopicSchema,
} from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Training Courses
 *     description: Training content (Module 4) — versioned course definitions
 */
const router = Router();
router.use(authenticate);

// Browsing published courses is a personal action a trainee needs (to see and start
// their assigned training and populate the "Start Assessment" list), so the catalogue
// list + single-course read are open to any authenticated user. The controller scopes the
// result: managers (courseManagement:write) see drafts/all statuses; everyone else sees
// only PUBLISHED, current content. Export + version history stay manager-only.
// (/export and /reading-style paths precede /:id so they aren't captured as an id.)
router.get('/', c.list);
router.get('/form-lookups', c.formLookups);
router.get('/export', requirePermission('courseManagement', 'export'), c.exportCsv);
router.get('/:id', c.get);
// Course version history is gated on its OWN permission (the "Version History" module in
// Roles & Access Control) so it can be granted/restricted independently of course view.
router.get('/:id/history', requirePermission('topicVersionHistory', 'view'), c.history);
router.post('/', requirePermission('courseManagement', 'create'), validate(createTopicSchema), c.create);
// The controller checks the specific action for the requested target status.
router.patch(
  '/:id/status',
  requireAnyPermission('courseManagement', ['approve', 'archive']),
  requireReasonForChange,
  validate(updateTopicStatusSchema),
  c.updateStatus,
);
// Editing course details on a published course STAGES the change; the reason (+ e-sign)
// is collected once at "Publish changes", so no reason is required here.
router.patch(
  '/:id',
  requirePermission('courseManagement', 'edit'),
  captureReasonIfPresent,
  validate(updateTopicSchema),
  c.update,
);
// G4: publish a published course's staged draft edits to the live record (e-signed).
router.post(
  '/:id/publish-draft',
  requirePermission('courseManagement', 'approve'),
  requireReasonForChange,
  c.publishDraftChanges,
);
// Removed in permission catalog v2 (Edit + Publish already creates a new version; Clone
// covers copying). Kept commented, per repo convention.
// router.post(
//   '/:id/revise',
//   requirePermission('courseManagement', 'revise'),
//   requireReasonForChange,
//   validate(reviseTopicSchema),
//   c.revise,
// );
// Clone into a new DRAFT course with its own code (e-signed in the service).
router.post(
  '/:id/clone',
  requirePermission('courseManagement', 'clone'),
  requireReasonForChange,
  validate(cloneTopicSchema),
  c.clone,
);
router.delete(
  '/:id',
  requirePermission('courseManagement', 'archive'),
  requireReasonForChange,
  c.remove,
);

export default router;
