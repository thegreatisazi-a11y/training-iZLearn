import { Request, Response, NextFunction } from 'express';
import { getList, ipAllowed, normalizeIp } from '../services/systemConfig.service';
import { recordEvent } from '../services/auditTrail.service';
import { logger } from '../config/logger';

/**
 * Network / domain access restriction (UR-80): restrict access to the application
 * to clients on the organisation's network. Allowed source IPs are configured in
 * SystemConfig under `security.allowed_ip_ranges` as a comma-separated list of exact
 * addresses, IPv4 CIDR networks and prefixes ending in "." or ":"
 * (e.g. "10.0.0.0/16,192.168.1.,203.0.113.7"). See ipAllowed: an entry without "/", "."
 * or ":" at its end is exact — "192.168.1.1" no longer admits 192.168.1.10–199.
 *
 * Behaviour:
 *  - When the list is EMPTY the check is disabled (default — never blocks).
 *  - Loopback addresses are always permitted so local/admin access is never lost.
 *  - If the list cannot be read, requests are refused (503) rather than let through.
 *  - A blocked request is recorded in the audit trail as ACCESS_DENIED and gets 403.
 */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);


export async function networkRestriction(req: Request, res: Response, next: NextFunction): Promise<void> {
  let ranges: string[] = [];
  try {
    ranges = (await getList('security.allowed_ip_ranges')).map((r) => r.trim()).filter(Boolean);
  } catch {
    // Fail closed: an allow-list that cannot be read must not become "allow everyone".
    res.status(503).json({ success: false, error: { code: 'CONFIG_UNAVAILABLE', message: 'The service is temporarily unavailable.' } });
    return;
  }
  if (ranges.length === 0) return next();

  const ip = normalizeIp(req.ip ?? '');
  if (LOOPBACK.has(req.ip ?? '') || LOOPBACK.has(ip)) return next();

  const allowed = ipAllowed(ip, ranges);
  if (allowed) return next();

  logger.warn(`Network restriction blocked request from ${ip} (${req.method} ${req.originalUrl})`);
  await recordEvent({
    action: 'ACCESS_DENIED',
    entityType: 'Network',
    entityId: ip,
    newValue: { reason: 'outside_allowed_network', path: req.originalUrl, method: req.method },
  }).catch(() => undefined);

  res.status(403).json({
    success: false,
    error: { code: 'NETWORK_NOT_ALLOWED', message: 'Access is restricted to the organisation network.' },
  });
}
