import type { PermissionMatrix } from '@izlearn/shared';
import { canDecideUserRequest, canGrantRolePermissions } from '../utils/roleGrant';

const m = (x: Record<string, Record<string, boolean>>) => x as unknown as PermissionMatrix;

describe('canGrantRolePermissions (exact catalog keys)', () => {
  it('allows granting toggles the actor holds', () => {
    expect(canGrantRolePermissions(m({ scheduling: { view: true, create: true } }), [m({ scheduling: { view: true } })])).toBe(true);
  });

  it('refuses a toggle the actor lacks', () => {
    expect(canGrantRolePermissions(m({ scheduling: { view: true } }), [m({ scheduling: { view: true, complete: true } })])).toBe(false);
  });

  it('does not let a broad legacy flag stand in for an exact toggle', () => {
    expect(canGrantRolePermissions(m({ userManagement: { write: true, read: true } }), [m({ userManagement: { reset_password: true } })])).toBe(false);
  });

  it('ignores legacy flags and unknown keys in the requested roles', () => {
    expect(canGrantRolePermissions(m({}), [m({ scheduling: { read: true, write: true, not_a_catalog_key: true }, retiredModule: { view: true } })])).toBe(true);
  });

  it('merges several requested roles', () => {
    const actor = m({ cv: { view: true }, jobDescription: { view: true } });
    expect(canGrantRolePermissions(actor, [m({ cv: { view: true } }), m({ jobDescription: { view: true } })])).toBe(true);
    expect(canGrantRolePermissions(actor, [m({ cv: { view: true } }), m({ jobDescription: { view_all: true } })])).toBe(false);
  });

  it('request decisions also need userRequests:approve', () => {
    const actor = m({ cv: { view: true }, userRequests: { approve: true } });
    expect(canDecideUserRequest(actor as PermissionMatrix, [m({ cv: { view: true } })])).toBe(true);
    expect(canDecideUserRequest(m({ cv: { view: true }, userRequests: { approve: false } }), [m({ cv: { view: true } })])).toBe(false);
  });
});
