import { ReactNode } from 'react';
import { useAuthStore } from '@/store/authStore';
import { ForbiddenPage } from '@/pages/ForbiddenPage';

export function PermissionRoute({ module, action = 'view', children }: { module: string; action?: string; children: ReactNode }) {
  const has = useAuthStore((s) => s.hasPermission(module, action));
  if (!has) return <ForbiddenPage />;
  return <>{children}</>;
}
