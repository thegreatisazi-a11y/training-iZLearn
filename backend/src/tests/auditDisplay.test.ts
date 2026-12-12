import { formatAuditChangeDetails, formatAuditRecordLabel } from '@izlearn/shared';

const roleId = '5fd35fd2-58b6-42ad-9020-c7ba0347fad6';
const signatureId = '6bfe4052-e80a-49fe-9259-00c3ff58acb';

describe('human-readable audit presentation', () => {
  it('resolves arrays of role IDs without changing the stored audit payload', () => {
    const entry = { action: 'PERMISSION_CHANGE', entityType: 'User', newValue: { roleIds: [roleId] } };
    expect(formatAuditChangeDetails(entry, { resolveId: (field, id) => field === 'roleId' && id === roleId ? 'Supervisor' : undefined }))
      .toBe('Roles: Supervisor');
    expect(entry.newValue.roleIds).toEqual([roleId]);
  });

  it('describes an e-signature without presenting its internal record ID as the signature', () => {
    expect(formatAuditChangeDetails({ action: 'ESIGN', entityType: 'User', newValue: { meaning: 'Approved', signatureId } }))
      .toBe('Meaning: Approved; Electronic Signature: Recorded');
  });

  it('uses readable fallbacks for missing references, including nested values', () => {
    const details = formatAuditChangeDetails({
      action: 'UPDATE', entityType: 'User', newValue: { roleIds: [roleId], metadata: { linkedId: signatureId } },
    });
    expect(details).toContain('Roles: Role unavailable');
    expect(details).toContain('Linked: Linked unavailable');
    expect(details).not.toContain(roleId);
    expect(details).not.toContain(signatureId);
    expect(formatAuditRecordLabel('Role', roleId, null)).toBe('Role record unavailable');
  });

  it('spells out empty values and preserves the actual status transition', () => {
    expect(formatAuditChangeDetails({
      action: 'UPDATE', entityType: 'TrainingAssignment',
      oldValue: { status: 'PENDING', notRequiredReason: null },
      newValue: { status: 'NOT_REQUIRED', notRequiredReason: 'Not in this role' },
    })).toBe('Status: Pending → Not Required; Not Required Reason: Not set → Not in this role');
  });
});
