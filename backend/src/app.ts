import express, { Express } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env';
import { logger } from './config/logger';
import { requestContextMiddleware } from './middlewares/auditTrail.middleware';
import { globalRateLimiter } from './middlewares/rateLimit.middleware';
import { networkRestriction } from './middlewares/networkRestriction.middleware';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.middleware';
import { setupSwagger } from './config/swagger';
import { getList } from './services/systemConfig.service';
import apiRouter from './routes';
import { restoreMaintenanceGuard } from './services/restoreMaintenance.service';

/**
 * Build the Express application. Security hardening (Module 15): Helmet with a
 * strict CSP + HSTS, a CORS whitelist sourced from SystemConfig, JSON body
 * limits, the per-request audit context, and Swagger docs.
 */
export async function createApp(): Promise<Express> {
  const app = express();
  app.set('trust proxy', 1);

  // Gzip API/JSON responses (the large report/list payloads compress well). Kept before
  // the routes so every response passes through it. Blob/file streams are already
  // compressed formats (pdf/png/mp4) and compression skips them by content-type.
  // Gzip responses, but skip the file EXPORT/DOWNLOAD endpoints: compression strips
  // Content-Length (chunked), which prevents the client showing a download progress %
  // (L-S3). Their payloads are CSV/blobs the browser handles fine uncompressed.
  app.use(
    compression({
      filter: (req, res) => {
        if (/\/export$|\/download$|\/stream$/.test(req.path)) return false;
        return compression.filter(req, res);
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"], // unsafe-inline required by Swagger UI
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: env.isProd ? [] : null,
        },
      },
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  // CORS — whitelist only (security.allowed_origins) plus the configured frontend.
  // FRONTEND_ORIGIN supports a comma-separated list so multiple origins (e.g. localhost
  // and a LAN IP) can be allowed without changing the database config.
  // Normalise by stripping any trailing slash: browsers send the Origin header
  // without one (e.g. "https://app.vercel.app"), so a configured value like
  // "https://app.vercel.app/" would otherwise never match.
  const stripSlash = (o: string) => o.trim().replace(/\/+$/, '');
  const envOrigins = env.frontendOrigin.split(',').map(stripSlash).filter(Boolean);
  // Read on every cross-origin request (from the settings cache), so a change in System
  // Configuration applies at once — it used to be read once at startup.
  const configOrigins = async (): Promise<string[]> => {
    try { return (await getList('security.allowed_origins')).map(stripSlash); }
    catch { return []; } // DB may not be reachable yet during tests — the env origin still applies
  };
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || envOrigins.includes(origin)) return cb(null, true);
        configOrigins().then((list) => (list.includes(origin)
          ? cb(null, true)
          : cb(new Error('Origin not allowed by CORS policy'))));
      },
      credentials: true,
    }),
  );

  app.use(restoreMaintenanceGuard);
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Establish the audit context for every request (actor filled in by auth).
  app.use(requestContextMiddleware);

  // API docs (penetration-testing readiness, Module 15 §11).
  setupSwagger(app);

  app.use('/api', networkRestriction, globalRateLimiter, apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  logger.info(`CORS whitelist: ${envOrigins.join(', ')} (plus System Configuration → Allowed web addresses)`);
  return app;
}
