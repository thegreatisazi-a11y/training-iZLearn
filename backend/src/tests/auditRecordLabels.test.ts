import { prisma } from '../config/prisma';
import { queryAuditTrail } from '../services/auditTrail.service';

jest.mock('../config/prisma', () => ({ prisma: {
  auditTrail: { findMany: jest.fn(), count: jest.fn() },
  userCreationRequest: { findMany: jest.fn() }, user: { findMany: jest.fn() },
} }));
const db = prisma as any;
beforeEach(() => { jest.clearAllMocks(); db.auditTrail.count.mockResolvedValue(1); db.user.findMany.mockResolvedValue([]); });

it('resolves a request e-signature label from the actual request instead of reporting it unavailable', async () => {
  db.auditTrail.findMany.mockResolvedValue([{ id: 'event', entityType: 'UserCreationRequest', entityId: 'request', action: 'ESIGN', newValue: { signatureId: 'signature' }, oldValue: null }]);
  db.userCreationRequest.findMany.mockResolvedValue([{ id: 'request', fullName: 'Darshit Shah', employeeId: 'EMP-10' }]);
  const result = await queryAuditTrail({});
  expect(result.data[0].entityLabel).toBe('Darshit Shah (EMP-10)');
});

it('does not add empty employee-ID brackets to the built-in administrator label', async () => {
  db.auditTrail.findMany.mockResolvedValue([{ id: 'event', entityType: 'User', entityId: 'admin', action: 'LOGIN', oldValue: null, newValue: null }]);
  db.user.findMany.mockResolvedValue([{ id: 'admin', fullName: 'System Administrator', employeeId: '' }]);
  const result = await queryAuditTrail({});
  expect(result.data[0].entityLabel).toBe('System Administrator');
});
