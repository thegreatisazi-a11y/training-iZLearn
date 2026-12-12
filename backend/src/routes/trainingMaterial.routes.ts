import { Router } from 'express';
import * as c from '../controllers/trainingMaterial.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { authenticateVideoPlayback } from '../middlewares/videoPlayback.middleware';
import { requireAnyPermission, requirePermission } from '../middlewares/rbac.middleware';
import { requireReasonForChange, captureReasonIfPresent } from '../middlewares/reasonForChange.middleware';
import { uploadFile } from '../middlewares/upload.middleware';
import { attachStagedUploads } from '../middlewares/stagedUpload.middleware';

/**
 * @openapi
 * tags:
 *   - name: Training Materials
 *     description: Training content (Module 4) — uploaded course materials & library
 */
const router = Router();
// The native player makes its own requests, without Axios's Authorization header.
router.get('/:id/stream', authenticateVideoPlayback, c.streamVideo);
router.use(authenticate);

// Material-library / management read (managers only — controls the menu + library page).
router.get('/', requirePermission('materialManagement', 'view'), c.list);

// Resumable uploads: a large file is sent in pieces and survives a dropped connection.
// Staging stores nothing as a material; the upload routes below (which check their own
// toggle) take the finished upload as `uploadId`, so either toggle that can upload may stage.
// Declared before the '/:id' routes so 'uploads' is never read as a material id.
const canStageUpload = requireAnyPermission('materialManagement', ['create', 'edit']);
router.post('/uploads', canStageUpload, c.startResumableUpload);
router.get('/uploads/:uploadId', canStageUpload, c.resumableUploadStatus);
router.put('/uploads/:uploadId', canStageUpload, c.appendResumableChunk);
router.delete('/uploads/:uploadId', canStageUpload, c.cancelResumableUpload);

// --- Personal training-reading endpoints (ANY authenticated user) ---
// Reading/viewing material for one's OWN assigned training is a personal action (like
// taking the assessment), NOT a material-management action. A basic trainee role does
// not have materialManagement:read, so gating these on it wrongly hid all reading
// material during training. Ownership + current-version-only (UR-16) + the no-download
// lock are still enforced in the controllers.
// NOTE: '/reading-status' must precede '/:id' so it isn't captured as an id param.
router.get('/reading-status', c.readingStatus);
// Records that the read-and-understood declaration became visible (drives the reset rule).
router.post('/reading/ack-available', c.ackAvailable);
// Global training instruction shown before reading on Start Training. GET is available
// to any authenticated user (they must see it before training). These literal paths MUST
// precede '/:id' and '/:id/replace' so they aren't captured as an id param.
router.get('/instruction', c.instruction);
router.post(
  '/instruction/replace',
  requirePermission('materialManagement', 'edit'),
  uploadFile.single('file'),
  attachStagedUploads('file'),
  c.replaceInstruction,
);
router.get('/:id', requirePermission('materialManagement', 'view'), c.get);
router.get('/:id/download', c.download);
router.post('/:id/playback', c.createPlayback);
// Locked, view-only PDF for the in-app viewer (native PDFs pass through; Office docs are
// converted to PDF server-side and cached).
router.get('/:id/view-pdf', c.viewPdf);
router.post('/:id/view/start', c.startView);
router.post('/:id/view/complete', c.completeView);
// A4: auto-save reading progress so a session can resume where the user left off.
router.post('/:id/view/progress', c.saveViewProgress);
// Record that the trainee reached the last page of this material (gates the acknowledgement).
router.post('/:id/view/last-page', c.markLastPage);
// // Page-coverage control: credit the page currently on screen (server validates the dwell).
// router.post('/:id/view/page', c.recordPageView);
// Set per-material required reading time (course managers / material managers).
router.patch('/:id', requirePermission('materialManagement', 'edit'), c.setViewTime);
// Flag/unflag a library material as the global training instruction (managers).
router.patch('/:id/set-instruction', requirePermission('materialManagement', 'edit'), c.setInstruction);
// Trainee acknowledges the instruction before starting (personal action, any user).
router.post('/:id/acknowledge-instruction', c.acknowledgeInstruction);
// topicId is supplied in the multipart body alongside the file.
router.post('/', requirePermission('materialManagement', 'create'), uploadFile.single('file'), attachStagedUploads('file'), c.upload);
// CR-MAT2: bulk-upload multiple files (library-level when no topicId supplied).
router.post('/bulk', requirePermission('materialManagement', 'create'), uploadFile.array('files', 50), attachStagedUploads('files'), c.bulkUpload);
// 4.2: attach an existing library material to a course as the current version.
router.post('/attach', requirePermission('materialManagement', 'create'), captureReasonIfPresent, c.attachFromLibrary);
// 4.1: replace/update a specific material with a new uploaded version. On a published
// course this STAGES the change; the reason (+ e-sign) is captured once at "Publish
// changes", so no reason is required here.
router.post(
  '/:id/replace',
  requirePermission('materialManagement', 'edit'),
  uploadFile.single('file'),
  attachStagedUploads('file'),
  captureReasonIfPresent,
  c.replace,
);
// 4.1 (library variant): replace a specific material with an existing Material Library file.
router.post(
  '/:id/replace-from-library',
  requirePermission('materialManagement', 'edit'),
  captureReasonIfPresent,
  c.replaceFromLibrary,
);
router.delete(
  '/:id',
  requirePermission('materialManagement', 'archive'),
  requireReasonForChange,
  c.remove,
);
// Discard a staged (pending) file before it goes live — no reason required.
router.delete('/:id/staged', requirePermission('materialManagement', 'archive'), c.discardStaged);

export default router;
