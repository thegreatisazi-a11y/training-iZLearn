import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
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
  const name = params.get('name') || 'material';
  const type = params.get('type') || undefined;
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
        <InlineFileViewer materialId={id} fileName={name} fileType={type} heightClass="h-full" />
      </div>
    </div>
  );
}
