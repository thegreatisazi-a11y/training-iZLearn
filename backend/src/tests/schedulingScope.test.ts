import type { PermissionMatrix } from '@izlearn/shared';
import { directReportIds } from '../utils/accessScope';
import { requireSchedulingUsers, schedulingScope } from '../utils/schedulingScope';

jest.mock('../utils/accessScope', () => ({ directReportIds: jest.fn() }));

const user = (flags: Record<string, boolean>) => ({
  id: 'supervisor-1',
  permissions: { scheduling: flags } as unknown as PermissionMatrix,
});

describe('scheduling visibility', () => {
  beforeEach(() => jest.clearAllMocks());

  it('limits the base view to the signed-in user', async () => {
    const scope = await schedulingScope(user({ view: true }));
    expect(scope).toEqual({ all: false, userIds: ['supervisor-1'] });
    expect(directReportIds).not.toHaveBeenCalled();
    expect(() => requireSchedulingUsers(scope, ['someone-else'])).toThrow();
  });

  it('adds direct reports only with the team permission', async () => {
    jest.mocked(directReportIds).mockResolvedValue(['report-1', 'report-2']);
    const scope = await schedulingScope(user({ view: true, view_team: true }));
    expect(scope).toEqual({ all: false, userIds: ['supervisor-1', 'report-1', 'report-2'] });
    expect(() => requireSchedulingUsers(scope, ['report-1'])).not.toThrow();
    expect(() => requireSchedulingUsers(scope, ['outside-team'])).toThrow();
  });

  it('allows all records only with the all-record permission', async () => {
    const scope = await schedulingScope(user({ view: true, view_all: true }));
    expect(scope).toEqual({ all: true });
    expect(directReportIds).not.toHaveBeenCalled();
    expect(() => requireSchedulingUsers(scope, ['outside-team'])).not.toThrow();
  });
});
