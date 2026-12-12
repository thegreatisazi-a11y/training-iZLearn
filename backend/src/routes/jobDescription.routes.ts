import { Router } from 'express';
import * as c from '../controllers/jobDescription.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { requireReasonForChange, captureReasonIfPresent } from '../middlewares/reasonForChange.middleware';
import { createJDSchema, updateJDSchema, jdTransitionSchema, jdTemplateSchema, updateJDTemplateSchema, assignFunctionalRoleSchema, assignJDFromTemplateSchema, acknowledgeJDSchema } from '@izlearn/shared';

const router = Router();
router.use(authenticate);

router.get('/', requirePermission('jobDescription', 'view'), c.list);
router.get('/form-lookups', c.formLookups);
router.get('/assignment-check', requirePermission('jobDescription', 'assign'), c.assignmentCheck);
// CR-50: a user's own JD + self-acknowledge are self-scoped (no module read needed).
router.get('/mine', c.mine);
// B1: the full list of the user's own (non-obsolete) assigned JDs.
router.get('/mine/list', c.mineList);
// Item A: the user's own JD version history (all versions, incl. obsolete). Self-scoped.
router.get('/mine/history', c.mineHistory);
router.post('/assign-functional-role', requirePermission('jobDescription', 'assign'), validate(assignFunctionalRoleSchema), c.assignFunctionalRole);
// I4/I5: assign a JD to a user from a template (editable copy), approved on create.
router.post('/assign-from-template', requirePermission('jobDescription', 'assign'), validate(assignJDFromTemplateSchema), c.assignFromTemplate);
router.get('/templates', requirePermission('jobDescription', 'view'), c.listTemplates);
// Must precede GET '/:id' so "templates" isn't captured as an id. (L-J9)
router.get('/templates/:id', requirePermission('jobDescription', 'view'), c.getTemplate);
router.get('/templates/:id/history', requirePermission('jobDescription', 'view'), c.templateHistory);
router.post('/templates', requirePermission('jobDescription', 'create'), validate(jdTemplateSchema), c.createTemplate);
router.patch('/templates/:id', requirePermission('jobDescription', 'edit'), requireReasonForChange, validate(updateJDTemplateSchema), c.updateTemplate);
router.get('/user/:userId/history', requirePermission('jobDescription', 'view'), c.history);
// Team JD view — gated on the team module ("View team"); owner/supervisor/admin
// scope is enforced in the service (mirrors the CV team-view rule).
router.get('/user/:userId', requirePermission('jobDescription', 'view'), c.userJDs);
router.post('/from-template', requirePermission('jobDescription', 'assign'), c.fromTemplate);
router.get('/:id', requirePermission('jobDescription', 'view'), c.get);
router.post('/', requirePermission('jobDescription', 'assign'), validate(createJDSchema), c.create);
router.patch('/:id', requirePermission('jobDescription', 'assign'), requireReasonForChange, validate(updateJDSchema), c.update);
router.post('/:id/revise-from-history', requirePermission('jobDescription', 'assign'), requireReasonForChange, validate(updateJDSchema), c.reviseFromHistory);
router.post('/:id/withdraw', requirePermission('jobDescription', 'assign'), requireReasonForChange, c.withdraw);
// Legacy transition entry point: assignment permission is required; the service
// only allows withdrawal and rejects retired approval/reactivation actions.
router.post('/:id/transition', requirePermission('jobDescription', 'assign'), captureReasonIfPresent, validate(jdTransitionSchema), c.transition);
// CR-50 / D-JD3: acknowledge own JD (ownership enforced in the service).
router.post('/:id/acknowledge', validate(acknowledgeJDSchema), c.acknowledge);

export default router;
