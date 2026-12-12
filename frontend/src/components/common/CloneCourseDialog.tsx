import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { ESignatureModal } from '@/components/common/ESignatureModal';
import { svc } from '@/services';
import { toast } from '@/store/uiStore';

/**
 * Clone Course (courseManagement:clone) — copies a course into a NEW draft with its own
 * course code. Settings, functional roles, current materials and active questions are
 * copied; assignments, attempts, certificates and history are not. E-signed, with a reason.
 * On success the new draft opens.
 */
export function CloneCourseDialog({
  course,
  onClose,
}: {
  course: { id: string; title: string; topicCode?: string | null } | null;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [signing, setSigning] = useState(false);

  useEffect(() => {
    if (course) setTitle(`Copy of ${course.title}`);
  }, [course]);

  return (
    <>
      <Dialog
        open={!!course && !signing}
        onClose={onClose}
        title={`Clone course${course?.topicCode ? ` — ${course.topicCode}` : ''}`}
        footer={
          <>
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button disabled={!title.trim()} onClick={() => setSigning(true)}>Sign &amp; Clone…</Button>
          </>
        }
      >
        <p className="mb-3 text-sm text-slate-600">
          The copy is a new <strong>draft</strong> course with its own course code. Its settings, functional roles,
          current materials and active questions are copied. Assignments, attempts, certificates and version
          history are not. The original course is not changed.
        </p>
        <Field label="Title of the new course" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
        </Field>
      </Dialog>
      <ESignatureModal
        open={!!course && signing}
        onClose={() => setSigning(false)}
        title="Sign to clone this course"
        defaultMeaning="Approved"
        requireReason
        onConfirm={async (sig) => {
          if (!course) return;
          const { reason, ...signature } = sig;
          const created = (await svc.topics.clone(course.id, {
            title: title.trim(),
            reasonForChange: (reason ?? '').trim(),
            signature,
          })) as { id: string; topicCode?: string };
          await qc.invalidateQueries({ queryKey: ['topics'] });
          toast.success(`Course cloned as ${created.topicCode ?? 'a new draft'}.`);
          setSigning(false);
          onClose();
          navigate(`/courses/${created.id}`);
        }}
      />
    </>
  );
}
