import { assessmentUnblockers } from '../services/notification.service';

// The "assessment blocked" alert must reach exactly the people who can unblock the learner
// (unblockAssignment: Assessments → approve, within view_all / view_others scope, never self).
const ROLES = [
  { id: 'r-orgwide', permissions: { assessments: { approve: true, view_all: true } } },
  { id: 'r-team', permissions: { assessments: { approve: true, view_others: true } } },
  { id: 'r-noscope', permissions: { assessments: { approve: true } } },
  { id: 'r-viewonly', permissions: { assessments: { view_all: true } } },
  { id: 'r-scheduler', permissions: { scheduling: { assign: true } } },
];
const USER_ROLES = [
  { userId: 'qa-head', roleId: 'r-orgwide' },
  { userId: 'supervisor', roleId: 'r-team' },
  { userId: 'other-supervisor', roleId: 'r-team' },
  { userId: 'no-scope', roleId: 'r-noscope' },
  { userId: 'auditor', roleId: 'r-viewonly' },
  { userId: 'scheduler', roleId: 'r-scheduler' },
  { userId: 'learner', roleId: 'r-orgwide' },
];
jest.mock('../config/prisma', () => ({ prisma: {
  user: {
    findFirst: jest.fn(async () => ({ supervisorId: 'supervisor' })),
    findMany: jest.fn(async ({ where }: any) => where.id.in.map((id: string) => ({ id, fullName: id, email: `${id}@example.test` }))),
  },
  role: { findMany: jest.fn(async () => ROLES) },
  userRole: { findMany: jest.fn(async ({ where }: any) => USER_ROLES.filter((ur) => where.roleId.in.includes(ur.roleId))) },
} }));
jest.mock('../config/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }));
jest.mock('../services/email.service', () => ({ queueEmail: jest.fn() }));
jest.mock('../services/systemConfig.service', () => ({ getConfig: jest.fn(async () => 'Test company') }));
jest.mock('../services/notificationSetting.service', () => ({ getSetting: jest.fn() }));

it('alerts org-wide unblockers and the learner\'s own supervisor, and nobody else', async () => {
  const ids = (await assessmentUnblockers('learner')).map((r) => r.id).sort();
  // Not: another team's supervisor, an approver with no scope, view-only users, Scheduling →
  // Assign holders (the old recipients), or the learner — who may not unblock themselves.
  expect(ids).toEqual(['qa-head', 'supervisor']);
});
