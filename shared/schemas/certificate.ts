import { z } from 'zod';
import { uuid, reasonForChange } from './common';

/**
 * Manually issuing a certificate attests that someone completed training, so it is a
 * controlled act: a reason and an e-signature (`signature`, preserved by `validate`)
 * are required, and the attempt must belong to someone in the issuer's scope.
 */
export const issueCertificateSchema = z.object({
  attemptId: uuid,
  reasonForChange,
});
export type IssueCertificateInput = z.infer<typeof issueCertificateSchema>;

export interface CertificateView {
  id: string;
  certificateNumber: string;
  userId: string;
  userFullName: string;
  employeeId: string;
  topicId: string;
  topicTitle: string;
  topicCode: string;
  score: number | null;
  certificateType: string;
  issuedAt: string;
}
