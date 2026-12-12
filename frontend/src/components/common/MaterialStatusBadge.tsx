import { MATERIAL_STATUS_LABELS, materialStatus, type MaterialStatus } from '@izlearn/shared';
import { Badge } from '@/components/ui/badge';

type Flags = { isCurrentVersion: boolean; isObsolete?: boolean; isStaged?: boolean };

const TONE: Record<MaterialStatus, string> = { live: 'APPROVED', pending: 'PENDING', archived: 'WAIVED' };
const HINT: Record<MaterialStatus, string> = {
  live: 'The version learners see.',
  pending: "Added to a published course. It goes live when the course's next version is published.",
  archived: 'Replaced by a newer version or archived. Kept for the record and hidden from learners.',
};

/** Sort rank: Live (2) > Awaiting publish (1) > Archived (0). */
export const materialStatusRank = (m: Flags) => ({ live: 2, pending: 1, archived: 0 })[statusOf(m)];

const statusOf = (m: Flags) => materialStatus({ ...m, isObsolete: !!m.isObsolete });

/** The one status a person reads for a material version (rule: materialStatus in @izlearn/shared). */
export function MaterialStatusBadge({ material }: { material: Flags }) {
  const s = statusOf(material);
  return <Badge tone={TONE[s]} title={HINT[s]} className="whitespace-nowrap">{MATERIAL_STATUS_LABELS[s]}</Badge>;
}
