import { Router } from 'express';
import * as c from '../controllers/cv.controller';
import { authenticate } from '../middlewares/auth.middleware';
import { requirePermission } from '../middlewares/rbac.middleware';
import { validate } from '../middlewares/validate.middleware';
import { upsertCvSchema } from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: CV
 *     description: Curriculum Vitae (CR-52) — one live CV per user; visibility enforced server-side
 */
const router = Router();
router.use(authenticate);

// A user's OWN CV is a personal record (the "My CV" menu item is ungated) and is also a
// prerequisite gate for starting training — so viewing/editing it must NOT require the
// cv management permission. Ownership is implicit (always the caller's own CV).
router.get('/mine', c.mine);
// Item A: the user's own CV version history (self-scoped, reconstructed from audit trail).
router.get('/mine/history', c.mineHistory);
router.post('/mine', validate(upsertCvSchema), c.upsertMine);
// Other people's CVs: "View Team CVs" (cv:view) on the route; the service limits it to
// direct reports, or everyone with "View All CVs".
router.get('/team', requirePermission('cv', 'view'), c.team);
router.get('/user/:userId', requirePermission('cv', 'view'), c.getUser);
// Review of a submitted CV — "Review CV" (cv:review), e-signed; the service enforces the
// CV scope and refuses your own CV.
router.post('/user/:userId/review', requirePermission('cv', 'review'), c.reviewUser);

export default router;
