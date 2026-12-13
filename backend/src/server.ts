import http from 'http';
import { env } from './config/env';
import { logger, critical } from './config/logger';
import { connectPrisma, disconnectPrisma, prisma } from './config/prisma';
import { verifyAuditTrigger } from './middlewares/auditTrail.middleware';
import { ensureDir } from './utils/fileUtils';
import { createApp } from './app';
import { startJobs, stopJobs } from './jobs';
import { startResumableCleanup } from './services/resumableUpload.service';
import { getBool, getList } from './services/systemConfig.service';

function ensureStorageDirs() {
  Object.values(env.storage).forEach((dir) => ensureDir(dir));
}

async function main() {
  await connectPrisma();

  // Setup is an explicit deployment step. Never accept traffic when the schema,
  // bootstrap administrator, or release permissions are incomplete.
  const release = await prisma.systemConfig.findUnique({ where: { key: 'migration.release_2026_10_bootstrap_split_v1' } });
  if (!release) throw new Error('Release setup is incomplete. Run schema sync, one-time bootstrap if needed, then setup:release before starting the API.');
  const permissionReleaseKeys = [
    'migration.assessment_take_neutral_v1',
    'migration.scheduling_visibility_scope_v1',
    'migration.tni_archive_permission_v1',
  ];
  const completedPermissionReleases = await prisma.systemConfig.count({ where: { key: { in: permissionReleaseKeys } } });
  if (completedPermissionReleases !== permissionReleaseKeys.length) {
    throw new Error('Permission release setup is incomplete. Run setup:release before starting the API.');
  }
  const systemRoles = await prisma.role.findMany({ where: { isSystem: true, isActive: true, isDeleted: false }, select: { id: true } });
  if (systemRoles.length !== 1) throw new Error('Expected exactly one active system role. Run setup:audit and reconcile roles before starting.');
  const adminLink = await prisma.userRole.findFirst({ where: { roleId: systemRoles[0].id, isActive: true }, select: { userId: true } });
  const admin = adminLink && await prisma.user.findFirst({ where: { id: adminLink.userId, isActive: true, isDeleted: false }, select: { id: true } });
  if (!admin) throw new Error('No active administrator holds the system role. Run setup:audit and repair the bootstrap account if appropriate.');

  // 21 CFR Part 11 §11.10(e): never run unprotected. Verify immutability triggers.
  const triggersOk = await verifyAuditTrigger(prisma);
  if (!triggersOk && env.isProd) {
    critical('Audit immutability triggers missing — refusing to start in production.');
    process.exit(1);
  }

  ensureStorageDirs();

  // UR-76/77: Warn if Active Directory integration is disabled.
  // In production, LDAP must be enabled to enforce AD-only user creation.
  try {
    const ldapEnabled = await getBool('ldap.enabled');
    if (!ldapEnabled) {
      logger.warn('UR-76/77: LDAP/Active Directory integration is DISABLED. Users can be created without AD validation. Enable ldap.enabled in System Config for production use.');
    }
  } catch { /* systemConfig not yet seeded — non-fatal */ }

  // UR-80: Warn if network restriction (allowed_ip_ranges) is not configured.
  // Without an IP allowlist the application is reachable from any network.
  try {
    const ipRanges = await getList('security.allowed_ip_ranges');
    if (!ipRanges.length) {
      logger.warn('UR-80: Network restriction is NOT configured (security.allowed_ip_ranges is empty). All IP addresses can access the application. Configure the allowlist in System Config for production use.');
    }
  } catch { /* systemConfig not yet seeded — non-fatal */ }

  const app = await createApp();
  const server = http.createServer(app);
  // Allow large recovery bundles to upload over slow intranet connections.
  server.requestTimeout = 60 * 60 * 1000;

  server.listen(env.port, () => {
    logger.info(`izLearn API listening on http://localhost:${env.port}`);
    logger.info(`Swagger UI:  http://localhost:${env.port}/api-docs`);
    logger.info(`Health:      http://localhost:${env.port}/api/health`);
  });

  await startJobs();
  // Hourly sweep of abandoned resumable uploads (in-process, so it works without Redis).
  startResumableCleanup();

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received — shutting down gracefully.`);
    server.close();
    await stopJobs().catch(() => undefined);
    await disconnectPrisma().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  critical('Fatal startup error', { err: (err as Error).message, stack: (err as Error).stack });
  process.exit(1);
});
