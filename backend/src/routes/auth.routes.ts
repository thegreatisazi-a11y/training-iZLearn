import { Router } from 'express';
import * as c from '../controllers/auth.controller';
import { authenticate, authenticateForPasswordChange, authenticateSelf } from '../middlewares/auth.middleware';
import { authRateLimiter } from '../middlewares/rateLimit.middleware';
import { validate } from '../middlewares/validate.middleware';
import {
  loginSchema,
  refreshSchema,
  unlockSchema,
  changePasswordSchema,
  setSignaturePasswordSchema,
  switchRoleSchema,
} from '@izlearn/shared';

/**
 * @openapi
 * tags:
 *   - name: Auth
 *     description: Authentication, sessions and credential management (Module 1)
 */
const router = Router();

// Module 15 §2 — every /auth endpoint is rate-limited (10 req/min/IP).
router.use(authRateLimiter);

// Public endpoints.
router.post('/login', validate(loginSchema), c.login);
router.post('/refresh', validate(refreshSchema), c.refresh);

// Authenticated endpoints.
router.post('/logout', authenticateForPasswordChange, c.logout);
router.post('/lock', authenticateForPasswordChange, c.lock);
router.post('/unlock', validate(unlockSchema), c.unlock);
router.delete('/sessions/previous', authenticate, c.terminatePreviousSessions);
router.post('/change-password', authenticateForPasswordChange, validate(changePasswordSchema), c.changePassword);
router.post('/set-signature-password', authenticate, validate(setSignaturePasswordSchema), c.setSignaturePassword);
router.get('/me', authenticateSelf, c.me);
router.post('/switch-role', authenticate, validate(switchRoleSchema), c.switchRole);

export default router;
