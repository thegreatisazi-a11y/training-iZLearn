import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import router from '../routes/lookup.routes';
import { errorHandler } from '../middlewares/errorHandler.middleware';
import { prisma } from '../config/prisma';
import { teamScope } from '../utils/dataScope';
import { recordEvent } from '../services/auditTrail.service';

/**
 * Form pick-lists are guarded by the FORM's own toggle, not by the module that owns the
 * data. A TNI creator without Users → View saw an empty "Select user" list (12-Dec-2026);
 * Scheduling, Reports, Audit Trail, Announcements, My Team, the Users form and the course
 * page had the same borrowed dependency on Users, Master Setup or Roles.
 */
jest.mock('../middlewares/auth.middleware', () => ({ authenticate: (req: any, _res: any, next: any) => {
  req.user = { id: 'me', roleNames: [], permissions: JSON.parse(String(req.headers['x-perms'] ?? '{}')) };
  next();
} }));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
jest.mock('../utils/dataScope', () => ({ ...jest.requireActual('../utils/dataScope'), teamScope: jest.fn() }));
jest.mock('../config/prisma', () => {
  const list = () => ({ findMany: jest.fn().mockResolvedValue([]) });
  return { prisma: { user: list(), department: list(), location: list(), designationMaster: list(), role: list(), trainingTopic: list() } };
});

const db = prisma as any;
const app = express(); app.use(express.json()); app.use('/lookups', router); app.use(errorHandler);
const as = (perms: Record<string, Record<string, boolean>>) => (p: string) => request(app).get(p).set('x-perms', JSON.stringify(perms));

beforeEach(() => {
  jest.clearAllMocks();
  (teamScope as jest.Mock).mockResolvedValue({ all: true });
});

// [route, a toggle that opens it, the module whose list the form used to borrow]
const ROUTES: Array<[string, [string, string], string]> = [
  ['/lookups/tni/people', ['tni', 'create'], 'userManagement'],
  ['/lookups/tni/courses', ['tni', 'create'], 'courseManagement'],
  ['/lookups/scheduling/people', ['scheduling', 'create'], 'userManagement'],
  ['/lookups/scheduling/people', ['scheduling', 'complete'], 'userManagement'],
  ['/lookups/reports/filters', ['reports', 'view'], 'userManagement'],
  ['/lookups/audit/names', ['auditTrail', 'view'], 'userManagement'],
  ['/lookups/announcements/roles', ['announcements', 'create'], 'roleManagement'],
  ['/lookups/announcements/roles', ['announcements', 'edit'], 'roleManagement'],
  ['/lookups/team/org', ['team', 'view'], 'masterSetup'],
  ['/lookups/users/org', ['userManagement', 'view'], 'masterSetup'],
  ['/lookups/users/managers', ['userManagement', 'create'], 'userManagement'],
  ['/lookups/users/managers', ['userManagement', 'assign'], 'userManagement'],
  ['/lookups/courses/people-names', ['courseManagement', 'view'], 'userManagement'],
  ['/lookups/version-history/people-names', ['topicVersionHistory', 'view'], 'userManagement'],
];

describe.each(ROUTES)('%s', (route, [module, action], borrowed) => {
  it(`opens with ${module}:${action} alone — no ${borrowed} access needed`, async () => {
    expect((await as({ [module]: { [action]: true } })(route)).status).toBe(200);
  });
  it('is refused without the form\'s own toggle, even with the data module\'s toggles', async () => {
    expect((await as({ [borrowed]: { view: true, view_all: true }, [module]: { [action]: false } })(route)).status).toBe(403);
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'ACCESS_DENIED', entityId: module }));
  });
});

it('a TNI-only user cannot use another form\'s lookup', async () => {
  const tniOnly = as({ tni: { view: true, create: true } });
  for (const r of ['/lookups/reports/filters', '/lookups/audit/names', '/lookups/users/managers', '/lookups/team/org']) {
    expect((await tniOnly(r)).status).toBe(403);
  }
});

it('returns only picker fields for people — never email, credentials or account state', async () => {
  db.user.findMany.mockResolvedValue([{ id: 'u1', fullName: 'Asha Rao', employeeId: 'E1', departmentId: 'd1', isActive: true }]);
  db.department.findMany.mockResolvedValue([{ id: 'd1', name: 'Quality Assurance' }]);
  const res = await as({ tni: { create: true } })('/lookups/tni/people');
  expect(res.body.data).toEqual([{ id: 'u1', fullName: 'Asha Rao', employeeId: 'E1', department: 'Quality Assurance', isActive: true }]);
  const { select } = db.user.findMany.mock.calls[0][0];
  expect(Object.keys(select).sort()).toEqual(['departmentId', 'employeeId', 'fullName', 'id', 'isActive']);
});

it('pickers offer active people only; TNI offers published courses only', async () => {
  await as({ tni: { create: true } })('/lookups/tni/people');
  expect(db.user.findMany.mock.calls[0][0].where).toMatchObject({ isDeleted: false, isActive: true });
  await as({ tni: { create: true } })('/lookups/tni/courses');
  expect(db.trainingTopic.findMany.mock.calls[0][0].where).toEqual({ isDeleted: false, status: 'PUBLISHED' });
});

it('Reports people follow the Reports scope: View = direct reports only', async () => {
  (teamScope as jest.Mock).mockResolvedValue({ all: false, userIds: ['r1', 'r2'] });
  expect((await as({ reports: { view: true } })('/lookups/reports/filters')).status).toBe(200);
  expect(teamScope).toHaveBeenCalledWith(expect.objectContaining({ id: 'me' }), 'reports', 'view');
  expect(db.user.findMany.mock.calls[0][0].where.id).toEqual({ in: ['r1', 'r2'] });
});

it('Reports with View All offers everyone', async () => {
  await as({ reports: { view: true, view_all: true } })('/lookups/reports/filters');
  expect(db.user.findMany.mock.calls[0][0].where.id).toBeUndefined();
});

it('Audit Trail names include retired and deleted records, so old rows still read', async () => {
  await as({ auditTrail: { view: true } })('/lookups/audit/names');
  expect(db.department.findMany.mock.calls[0][0].where).toEqual({});
  expect(db.trainingTopic.findMany.mock.calls[0][0].where).toEqual({});
});

it('every lookup route names a guard (none is reachable by authentication alone)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../routes/lookup.routes.ts'), 'utf8');
  const gets = src.split(/\r?\n/).filter((l) => /^router\.get\(/.test(l.trim()));
  expect(gets.length).toBeGreaterThanOrEqual(11);
  for (const l of gets) expect(l).toMatch(/requireAnyPermission\('/);
});
