import type { Request } from 'express';
import { requireVisibleCertificate } from '../controllers/certificate.controller';
import * as certificates from '../services/certificate.service';

jest.mock('../services/certificate.service', () => ({
  getCertificate: jest.fn(), certificateViewerScope: jest.fn(),
}));
jest.mock('../services/auditTrail.service', () => ({ recordEvent: jest.fn() }));
jest.mock('../utils/fileDownload', () => ({ streamDownload: jest.fn() }));

const request = (id: string, viewOthers: boolean): Request => ({
  params: { id: 'certificate-1' },
  user: { id, permissions: { certificates: { view_others: viewOthers } }, roleNames: [] },
} as unknown as Request);

describe('certificate visibility', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(certificates.getCertificate).mockResolvedValue({ id: 'certificate-1', userId: 'owner' } as never);
  });

  it('allows the owner without a manager permission', async () => {
    await expect(requireVisibleCertificate(request('owner', false))).resolves.toMatchObject({ userId: 'owner' });
    expect(certificates.certificateViewerScope).not.toHaveBeenCalled();
  });

  it('blocks another user when View Others is off', async () => {
    await expect(requireVisibleCertificate(request('trainee', false))).rejects.toMatchObject({ statusCode: 403 });
  });

  it('blocks a user outside the manager’s team', async () => {
    jest.mocked(certificates.certificateViewerScope).mockResolvedValue({ canSeeAll: false, teamUserIds: ['someone-else'] });
    await expect(requireVisibleCertificate(request('manager', true))).rejects.toMatchObject({ statusCode: 403 });
  });

  it('allows a manager whose scope includes the owner', async () => {
    jest.mocked(certificates.certificateViewerScope).mockResolvedValue({ canSeeAll: false, teamUserIds: ['owner'] });
    await expect(requireVisibleCertificate(request('manager', true))).resolves.toMatchObject({ userId: 'owner' });
  });
});
