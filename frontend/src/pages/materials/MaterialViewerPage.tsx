import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download } from 'lucide-react';
import { InlineFileViewer } from '@/components/common/InlineFileViewer';
import { Button } from '@/components/ui/button';
import { svc } from '@/services';
import { apiError } from '@/lib/axios';
import { toast } from '@/store/uiStore';
import { useAuthStore } from '@/store/authStore';

/** Full-page, full-width in-app material viewer (Step 6 / UR full-window reading). */
export default function MaterialViewerPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // The in-app links carry the file's name and type. A bookmarked or hand-edited link may
  // not, and without the type the viewer cannot tell a video from a document: it would
  // fall back to downloading the whole file (gigabytes for a long video) instead of
  // streaming it. So when either is missing, read them from the material record first.
  const linkName = params.get('name');
  const linkType = params.get('type');
  const needsDetails = !linkName || !linkType;
  const details = useQuery({
    queryKey: ['material', id],
    queryFn: () => svc.materials.get(id),
    enabled: needsDetails && !!id,
    retry: false,
  });
  const name = linkName || details.data?.originalFileName || 'material';
  const type = linkType || details.data?.fileType || undefined;
  const ready = !needsDetails || details.isSuccess;
  // BUG-10: only users with material download permission see the Download button.
  const hasPermission = useAuthStore((s) => s.hasPermission);
// Downloading a file is for material/course managers — the same rule as the API
  // (canManageMaterials in trainingMaterial.controller.ts).
  const canDownload =
    ['create', 'edit', 'archive'].some((a) => hasPermission('materialManagement', a)) ||
    ['create', 'edit', 'clone', 'approve', 'archive'].some((a) => hasPermission('courseManagement', a));

  return (
    <div className="flex h-[calc(100vh-2rem)] flex-col">
      <div className="mb-3 flex items-center justify-between">
        <button className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700" onClick={() => navigate(-1)}>
          <ArrowLeft className="h-4 w-4" /> Back
        </button>
        <div className="truncate px-3 font-medium text-slate-800">{name}</div>
        {canDownload ? (
          <Button variant="outline" size="sm" onClick={() => svc.materials.download(id, name).catch((e) => toast.error(apiError(e)))}>
            <Download className="h-4 w-4" /> Download
          </Button>
        ) : (
          <span />
        )}
      </div>
      <div className="flex-1 overflow-hidden">
        {ready ? (
          <InlineFileViewer materialId={id} fileName={name} fileType={type} heightClass="h-full" />
        ) : details.isError ? (
          <div className="p-6 text-sm text-red-600">{apiError(details.error)}</div>
        ) : (
          <div className="p-6 text-sm text-slate-500">Loading…</div>
        )}
      </div>
    </div>
  );
}
