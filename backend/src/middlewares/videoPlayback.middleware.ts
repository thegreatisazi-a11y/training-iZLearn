import { Request, Response, NextFunction } from 'express';
import { buildAuthUser } from './auth.middleware';
import { checkSessionActivity, isSessionActive } from '../services/session.service';
import { auditContext } from '../utils/auditContext';
import { AppError, asyncHandler } from '../utils/response';
import { verifyVideoTicket, videoCookieName } from '../utils/videoPlayback';

/**
 * The ticket for this material: the scoped HttpOnly cookie when the site and API share an
 * origin, otherwise the `t` query parameter (a cross-origin player cannot send the cookie).
 * Either way it is bound to one material, one user, one session and the active role.
 */
export function playbackTicketFrom(req: Pick<Request, 'cookies' | 'query' | 'params'>): string | undefined {
  const cookie = req.cookies?.[videoCookieName(req.params.id)];
  if (typeof cookie === 'string' && cookie) return cookie;
  return typeof req.query?.t === 'string' && req.query.t ? req.query.t : undefined;
}

/** Native video requests cannot send the Axios bearer header; use a scoped playback ticket. */
export const authenticateVideoPlayback = asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
  const token = playbackTicketFrom(req);
  if (typeof token !== 'string') throw AppError.unauthorized('Video access has expired. Reload the material.');
  let userId: string;
  let sessionId: string;
  let roleContext: string | undefined;
  try {
    ({ userId, sessionId, roleContext } = verifyVideoTicket(token, req.params.id));
  } catch {
    throw AppError.unauthorized('Video access has expired. Reload the material.');
  }
  if (!(await isSessionActive(userId, sessionId))) throw AppError.unauthorized('Your session has ended.');
  // Watching counts as activity, so a long video never locks the screen mid-way.
  if ((await checkSessionActivity(userId, sessionId)) === 'locked') throw new AppError(423, 'LOCKED', 'Session is locked.');
  const user = await buildAuthUser(userId, sessionId);
  if (!user) throw AppError.unauthorized('Account is inactive or no longer exists.');
  if (user.passwordChangeRequired) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose a new password to continue.');
  if (!roleContext || roleContext !== user.roleContext) throw AppError.unauthorized('Your active role changed. Reopen the video under your current role.');
  req.user = user;
  auditContext.setActor({ userId: user.id, userFullName: user.fullName, userUsername: user.windowsUsername, sessionId, activeRoleId: user.activeRoleId, activeRoleName: user.activeRoleName });
  auditContext.setRequestMeta({ sessionId });
  next();
});
