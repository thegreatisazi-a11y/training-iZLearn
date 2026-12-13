import {
  Home, Users, Shield, MapPin, BookOpen, FolderOpen, FileText, ClipboardList,
  CalendarDays, CheckSquare, Award, MessageSquare, Megaphone, BarChart3, ScrollText, Settings, UserCircle, Stamp, GraduationCap, UserPlus, Database,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  module?: string;
  action?: string;
  /** Also shown with any of these toggles (a page that serves two modules). */
  anyOf?: [string, string][];
  group?: NavGroupId;
}

export type NavGroupId = 'myWork' | 'people' | 'training' | 'communication' | 'administration';

export const NAV_GROUPS: { id: NavGroupId; label: string; icon: LucideIcon }[] = [
  { id: 'myWork', label: 'My Documents', icon: UserCircle },
  { id: 'people', label: 'People & Team', icon: Users },
  { id: 'training', label: 'Training', icon: BookOpen },
  { id: 'communication', label: 'Communication', icon: MessageSquare },
  { id: 'administration', label: 'Administration & Oversight', icon: Shield },
];

/** Sidebar navigation. Items with a `module` are shown only if the user holds that exact toggle (catalog v2 — no legacy read/write). */
export const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: Home },
  { to: '/my-trainings', label: 'My Trainings', icon: GraduationCap },
  { to: '/my-jd', label: 'My Job Description', icon: FileText, group: 'myWork' },
  { to: '/my-cv', label: 'My CV', icon: UserCircle, group: 'myWork' },
  { to: '/team', label: 'My Team', icon: Users, module: 'team', action: 'view', group: 'people' },
  // Team CVs: supervisors review their reports' submitted CVs here (approve / send back).
  { to: '/team-cvs', label: 'Team CVs', icon: FileText, module: 'cv', action: 'view', group: 'people' },
  { to: '/users', label: 'Users', icon: Users, module: 'userManagement', action: 'view', group: 'people' },
  { to: '/users/requests', label: 'User Requests', icon: UserPlus, module: 'userRequests', action: 'view', group: 'people' },
  { to: '/roles', label: 'Roles & Access Control', icon: Shield, module: 'roleManagement', action: 'view', group: 'administration' },
  { to: '/masters', label: 'Master Setup', icon: MapPin, module: 'masterSetup', action: 'view', group: 'administration' },
  { to: '/courses', label: 'Courses', icon: BookOpen, module: 'courseManagement', action: 'view', group: 'training' },
  { to: '/materials', label: 'Material Library', icon: FolderOpen, module: 'materialManagement', action: 'view', group: 'training' },
  { to: '/job-descriptions', label: 'Job Descriptions', icon: FileText, module: 'jobDescription', action: 'view', anyOf: [['jdTemplates', 'view']], group: 'people' },
  { to: '/tni', label: 'Training Needs (TNI)', icon: ClipboardList, module: 'tni', action: 'view', group: 'training' },
  { to: '/schedules', label: 'Scheduling', icon: CalendarDays, module: 'scheduling', action: 'view', group: 'training' },
  { to: '/assessments', label: 'Assessments', icon: CheckSquare, module: 'assessments', action: 'view', group: 'training' },
  { to: '/certificates', label: 'Certificates', icon: Award, module: 'certificates', action: 'view', group: 'training' },
  { to: '/admin/certificate-templates', label: 'Certificate Templates', icon: Stamp, module: 'certificateTemplates', action: 'view', group: 'training' },
  { to: '/feedback', label: 'Feedback', icon: MessageSquare, module: 'feedback', action: 'view', group: 'communication' },
  { to: '/announcements', label: 'Announcements', icon: Megaphone, module: 'announcements', action: 'view', group: 'communication' },
  { to: '/reports', label: 'Reports', icon: BarChart3, module: 'reports', action: 'view', group: 'administration' },
  { to: '/audit-trail', label: 'Audit Trail', icon: ScrollText, module: 'auditTrail', action: 'view', group: 'administration' },
  { to: '/system-config', label: 'System Config', icon: Settings, module: 'systemConfig', action: 'view', group: 'administration' },
  { to: '/backups', label: 'Backup & Restore', icon: Database, module: 'backup', action: 'view', group: 'administration' },
  { to: '/profile', label: 'My Profile', icon: UserCircle },
];

export type NavSection = { kind: 'link'; item: NavItem } | { kind: 'group'; id: NavGroupId; label: string; icon: LucideIcon; items: NavItem[] };

/** Apply permissions first, then collapse groups with only one visible destination. */
export function sidebarSections(permissions?: Record<string, Record<string, boolean>>): NavSection[] {
  const visible = NAV.filter((item) => !item.module || permissions?.[item.module]?.[item.action ?? 'view'] === true
    || (item.anyOf ?? []).some(([m, a]) => permissions?.[m]?.[a] === true));
  const sections: NavSection[] = visible.filter((item) => !item.group && item.to !== '/profile').map((item) => ({ kind: 'link', item }));
  for (const group of NAV_GROUPS) {
    const items = visible.filter((item) => item.group === group.id);
    if (items.length === 1) sections.push({ kind: 'link', item: items[0] });
    else if (items.length > 1) sections.push({ kind: 'group', ...group, items });
  }
  const profile = visible.find((item) => item.to === '/profile');
  if (profile) sections.push({ kind: 'link', item: profile });
  return sections;
}
