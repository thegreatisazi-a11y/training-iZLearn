import { ReactNode } from 'react';
import { useAuthStore } from '@/store/authStore';
import { ForbiddenPage } from '@/pages/ForbiddenPage';

/** Allowed with `module:action`, or with any of `anyOf` (a page that serves two modules, e.g. JDs and JD Templates). */
export function PermissionRoute({ module, action = 'view', anyOf = [], children }: { module: string; action?: string; anyOf?: [string, string][]; children: ReactNode }) {
  const has = useAuthStore((s) => s.hasPermission(module, action) || anyOf.some(([m, a]) => s.hasPermission(m, a)));
  if (!has) return <ForbiddenPage />;
  return <>{children}</>;
}
