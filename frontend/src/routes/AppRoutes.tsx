import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useParams } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { ProtectedRoute } from './ProtectedRoute';
import { PermissionRoute } from './PermissionRoute';
import { PageLoader } from '@/components/ui/spinner';

const LoginPage = lazy(() => import('@/pages/auth/LoginPage'));
const ChangePasswordPage = lazy(() => import('@/pages/auth/ChangePasswordPage'));
const DashboardPage = lazy(() => import('@/pages/dashboard/DashboardPage'));
const UsersPage = lazy(() => import('@/pages/users/UsersPage'));
const UserRequestsPage = lazy(() => import('@/pages/users/UserRequestsPage'));
const UserBulkUploadPage = lazy(() => import('@/pages/users/UserBulkUploadPage'));
const RolesPage = lazy(() => import('@/pages/roles/RolesPage'));
const MastersPage = lazy(() => import('@/pages/masters/MastersPage'));
const TopicsPage = lazy(() => import('@/pages/topics/TopicsPage'));
const TopicDetailPage = lazy(() => import('@/pages/topics/TopicDetailPage'));
const BundlesPage = lazy(() => import('@/pages/bundles/BundlesPage'));
const BundleDetailPage = lazy(() => import('@/pages/bundles/BundleDetailPage'));
const MaterialLibraryPage = lazy(() => import('@/pages/materials/MaterialLibraryPage'));
const MaterialViewerPage = lazy(() => import('@/pages/materials/MaterialViewerPage'));
const MyTrainingsPage = lazy(() => import('@/pages/training/MyTrainingsPage'));
const JDPage = lazy(() => import('@/pages/jd/JDPage'));
const JDTemplateEditorPage = lazy(() => import('@/pages/jd/JDTemplateEditorPage'));
const MyJobDescriptionPage = lazy(() => import('@/pages/jd/MyJobDescriptionPage'));
const MyCVPage = lazy(() => import('@/pages/cv/MyCVPage'));
const TeamCVsPage = lazy(() => import('@/pages/cv/TeamCVsPage'));
const MyTeamPage = lazy(() => import('@/pages/team/MyTeamPage'));
const TeamMemberPage = lazy(() => import('@/pages/team/TeamMemberPage'));
const TNIPage = lazy(() => import('@/pages/tni/TNIPage'));
const SchedulesPage = lazy(() => import('@/pages/schedules/SchedulesPage'));
const AttendancePage = lazy(() => import('@/pages/schedules/AttendancePage'));
const AssessmentsPage = lazy(() => import('@/pages/assessments/AssessmentsPage'));
const TakeAssessmentPage = lazy(() => import('@/pages/assessments/TakeAssessmentPage'));
const CertificatesPage = lazy(() => import('@/pages/certificates/CertificatesPage'));
const CertificateTemplatesPage = lazy(() => import('@/pages/admin/CertificateTemplatesPage'));
const FeedbackPage = lazy(() => import('@/pages/feedback/FeedbackPage'));
const AnnouncementsPage = lazy(() => import('@/pages/announcements/AnnouncementsPage'));
const ReportsPage = lazy(() => import('@/pages/reports/ReportsPage'));
const AuditTrailPage = lazy(() => import('@/pages/audit/AuditTrailPage'));
const SystemConfigPage = lazy(() => import('@/pages/system/SystemConfigPage'));
const BackupsPage = lazy(() => import('@/pages/system/BackupsPage'));
const ProfilePage = lazy(() => import('@/pages/profile/ProfilePage'));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage'));

/** Preserves the id and any query string when redirecting /topics/:id -> /courses/:id. */
function LegacyTopicRedirect() {
  const { id } = useParams();
  return <Navigate to={{ pathname: `/courses/${id}`, search: window.location.search }} replace />;
}

const gate = (module: string, action: string, el: JSX.Element) => (
  <PermissionRoute module={module} action={action}>
    {el}
  </PermissionRoute>
);

export function AppRoutes() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/change-password" element={<ChangePasswordPage />} />
          <Route element={<AppShell />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/users" element={gate('userManagement', 'view', <UsersPage />)} />
            <Route path="/users/requests" element={gate('userRequests', 'view', <UserRequestsPage />)} />
            <Route path="/users/bulk" element={gate('userManagement', 'bulk_upload', <UserBulkUploadPage />)} />
            <Route path="/roles" element={gate('roleManagement', 'view', <RolesPage />)} />
            <Route path="/masters" element={gate('masterSetup', 'view', <MastersPage />)} />
            <Route path="/courses" element={gate('courseManagement', 'view', <TopicsPage />)} />
            <Route path="/courses/:id" element={gate('courseManagement', 'view', <TopicDetailPage />)} />
            {/* Legacy /topics links (bookmarks, older emails, browser history) still resolve. */}
            <Route path="/topics" element={<Navigate to="/courses" replace />} />
            <Route path="/topics/:id" element={<LegacyTopicRedirect />} />
            <Route path="/bundles" element={gate('bundleManagement', 'view', <BundlesPage />)} />
            <Route path="/bundles/:id" element={gate('bundleManagement', 'view', <BundleDetailPage />)} />
            <Route path="/materials" element={gate('materialManagement', 'view', <MaterialLibraryPage />)} />
            <Route path="/materials/:id/view" element={gate('materialManagement', 'view', <MaterialViewerPage />)} />
            <Route path="/my-trainings" element={<MyTrainingsPage />} />
            <Route path="/team" element={gate('team', 'view', <MyTeamPage />)} />
            <Route path="/team/:userId" element={gate('team', 'view', <TeamMemberPage />)} />
            {/* One page, two modules: the JDs tab (Job Descriptions) and the Templates tab (JD Templates). */}
            <Route path="/job-descriptions" element={<PermissionRoute module="jobDescription" action="view" anyOf={[['jdTemplates', 'view']]}><JDPage /></PermissionRoute>} />
            <Route path="/job-descriptions/templates/new" element={gate('jdTemplates', 'create', <JDTemplateEditorPage />)} />
            <Route path="/job-descriptions/templates/:id" element={gate('jdTemplates', 'edit', <JDTemplateEditorPage />)} />
            <Route path="/my-jd" element={<MyJobDescriptionPage />} />
            <Route path="/my-cv" element={<MyCVPage />} />
            <Route path="/team-cvs" element={gate('cv', 'view', <TeamCVsPage />)} />
            <Route path="/tni" element={gate('tni', 'view', <TNIPage />)} />
            <Route path="/schedules" element={gate('scheduling', 'view', <SchedulesPage />)} />
            <Route path="/schedules/:id/attendance" element={gate('attendance', 'view', <AttendancePage />)} />
            <Route path="/assessments" element={gate('assessments', 'view', <AssessmentsPage />)} />
            {/* Taking assigned training is a personal action — any authenticated user
                can take training assigned to them (ownership enforced server-side). */}
            <Route path="/assessments/take/:topicId" element={<TakeAssessmentPage />} />
            <Route path="/certificates" element={gate('certificates', 'view', <CertificatesPage />)} />
            <Route path="/admin/certificate-templates" element={gate('certificateTemplates', 'view', <CertificateTemplatesPage />)} />
            <Route path="/feedback" element={gate('feedback', 'view', <FeedbackPage />)} />
            <Route path="/announcements" element={gate('announcements', 'view', <AnnouncementsPage />)} />
            <Route path="/reports" element={gate('reports', 'view', <ReportsPage />)} />
            <Route path="/audit-trail" element={gate('auditTrail', 'view', <AuditTrailPage />)} />
            <Route path="/system-config" element={gate('systemConfig', 'view', <SystemConfigPage />)} />
            <Route path="/backups" element={gate('backup', 'view', <BackupsPage />)} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
