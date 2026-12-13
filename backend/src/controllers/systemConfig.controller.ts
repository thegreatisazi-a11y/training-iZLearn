import { Request, Response } from 'express';
import { asyncHandler, sendSuccess, AppError } from '../utils/response';
import * as svc from '../services/systemConfig.service';
import * as notifSvc from '../services/notificationSetting.service';
import { storeLogo } from '../services/branding.service';
import { isNotificationType } from '@izlearn/shared';
import { signFromRequest } from '../services/eSignature.service';

export const list = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await svc.listConfig());
});

/** Settings every signed-in browser needs (time zone, screen-lock timeout, …). */
export const publicSettings = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await svc.getPublicSettings());
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  // Two-component e-signature is required to change system configuration.
  await signFromRequest(req, 'SystemConfig', 'config', 'Approved');
  const result = await svc.updateConfig(req.body.items, req.user!.id, { requesterIp: req.ip });
  sendSuccess(res, result, 'System configuration updated');
});

/** The logo as renderers get it, for the settings page preview. */
export const logo = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, { dataUrl: (await svc.getOrgInfo()).logoPath });
});

/** Upload (or remove, with an empty `dataUrl`) the organisation logo. E-signed and audited. */
export const updateLogo = asyncHandler(async (req: Request, res: Response) => {
  const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
  await signFromRequest(req, 'SystemConfig', 'config', 'Approved');
  const value = dataUrl ? await storeLogo(dataUrl) : '';
  const result = await svc.updateConfig([{ key: 'org.logo_path', value }], req.user!.id);
  sendSuccess(res, result, value ? 'Logo updated' : 'Logo removed');
});

// Module 10: notification & email-template settings (per the notification catalog).
export const listNotifications = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await notifSvc.listSettings());
});

export const updateNotification = asyncHandler(async (req: Request, res: Response) => {
  const { type } = req.params;
  if (!isNotificationType(type)) throw AppError.badRequest('Unknown notification type.');
  // Same controls as every other configuration change: reason (middleware), e-signature, audit.
  notifSvc.assertTemplateVariables(type, req.body);
  await signFromRequest(req, 'NotificationSetting', type, 'Approved');
  sendSuccess(res, await notifSvc.updateSetting(type, req.body, req.user!.id), 'Notification settings updated');
});
