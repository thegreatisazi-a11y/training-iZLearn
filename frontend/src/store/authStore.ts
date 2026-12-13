import { create } from 'zustand';
import { AxiosError } from 'axios';
import type { PermissionMatrix, PublicSystemSettings } from '@izlearn/shared';
import { setDisplayTimezone } from '../lib/format';
import { api, tokenStore, setRequestRoleContext } from '../lib/axios';
import { queryClient } from '../lib/queryClient';

export interface AuthUser {
  id: string;
  windowsUsername: string;
  fullName: string;
  employeeId: string;
  email?: string | null;
  locationId?: string;
  departmentId?: string;
  sessionId: string;
  roleIds: string[];
  roleNames: string[];
  activeRoleId: string;
  activeRoleName: string;
  roleContext: string;
  availableRoles: Array<{ id: string; name: string }>;
  permissions: PermissionMatrix;
  /** Set when a new password must be chosen first ('reset' by an administrator, or 'expired'). */
  passwordChangeRequired?: 'reset' | 'expired' | null;
}

/** Used until GET /system-config/public answers (and if it cannot be reached). */
export const DEFAULT_PUBLIC_SETTINGS: PublicSystemSettings = {
  timezone: 'Asia/Kolkata', sessionTimeoutMinutes: 15, passwordMinLength: 8, defaultQuestionCount: 10, orgName: '',
};

/** Load the settings the browser must follow; dates switch to the configured zone at once. */
async function fetchPublicSettings(): Promise<PublicSystemSettings> {
  try {
    const settings = (await api.get('/system-config/public')).data.data as PublicSystemSettings;
    setDisplayTimezone(settings.timezone);
    return settings;
  } catch {
    return DEFAULT_PUBLIC_SETTINGS;
  }
}

/** Thrown when an active session already exists (single-session enforcement). */
export class SessionConflictError extends Error {
  constructor(public deviceInfo: string) {
    super('An active session already exists.');
  }
}

export class RoleSelectionRequiredError extends Error {
  constructor(public roles: Array<{ id: string; name: string }>) { super('Select a role to continue.'); }
}

interface AuthState {
  user: AuthUser | null;
  mustChangePassword: boolean;
  passwordChangeReason: 'reset' | 'expired' | null;
  /** System Configuration values every signed-in browser follows (time zone, screen lock, …). */
  settings: PublicSystemSettings;
  refreshSettings: () => Promise<void>;
  initializing: boolean;
  login: (windowsUsername: string, password: string, terminateExisting?: boolean, activeRoleId?: string) => Promise<void>;
  switchRole: (activeRoleId: string) => Promise<void>;
  logout: () => Promise<void>;
  loadMe: () => Promise<void>;
  setUser: (u: AuthUser | null) => void;
  hasPermission: (module: string, action: string) => boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  mustChangePassword: false,
  passwordChangeReason: null,
  settings: DEFAULT_PUBLIC_SETTINGS,
  async refreshSettings() {
    set({ settings: await fetchPublicSettings() });
  },
  initializing: true,

  async login(windowsUsername, password, terminateExisting = false, activeRoleId) {
    try {
      const res = await api.post('/auth/login', { windowsUsername, password, terminateExisting, activeRoleId, deviceInfo: navigator.userAgent });
      if (res.data.data.requiresRoleSelection) throw new RoleSelectionRequiredError(res.data.data.roles);
      const { accessToken, refreshToken, user, mustChangePassword, passwordChangeReason } = res.data.data;
      queryClient.clear();
      tokenStore.set(accessToken, refreshToken, user.roleContext);
      setRequestRoleContext(user.roleContext);
      const settings = await fetchPublicSettings();
      set({ user, mustChangePassword, passwordChangeReason: passwordChangeReason ?? null, settings });
    } catch (e) {
      const err = e as AxiosError<{ error?: { code?: string; details?: { deviceInfo?: string } } }>;
      if (err.response?.status === 409 && err.response.data?.error?.code === 'SESSION_EXISTS') {
        throw new SessionConflictError(err.response.data?.error?.details?.deviceInfo || 'another device');
      }
      throw e;
    }
  },

  async switchRole(activeRoleId) {
    if (queryClient.isMutating()) throw new Error('Finish the current save before switching roles.');
    const res = await api.post('/auth/switch-role', { activeRoleId });
    await queryClient.cancelQueries();
    queryClient.clear();
    const { user, accessToken } = res.data.data;
    tokenStore.set(accessToken, undefined, user.roleContext);
    setRequestRoleContext(user.roleContext);
    set({ user });
  },

  async logout() {
    try {
      await api.post('/auth/logout');
    } catch {
      /* ignore */
    }
    tokenStore.clear();
    queryClient.clear();
    set({ user: null, mustChangePassword: false, passwordChangeReason: null });
  },

  async loadMe() {
    if (!tokenStore.getAccess()) {
      set({ initializing: false });
      return;
    }
    try {
      let res;
      try { res = await api.get('/auth/me'); }
      catch (error) {
        const failure = error as AxiosError<{ error?: { code?: string } }>;
        if (![401, 409].includes(failure.response?.status ?? 0)) throw error;
        const refreshToken = tokenStore.getRefresh();
        if (!refreshToken) throw error;
        const refreshed = await api.post('/auth/refresh', { refreshToken });
        tokenStore.set(refreshed.data.data.accessToken, undefined, refreshed.data.data.roleContext);
        setRequestRoleContext(null);
        res = await api.get('/auth/me');
      }
      if (get().user?.roleContext !== res.data.data.roleContext) queryClient.clear();
      setRequestRoleContext(res.data.data.roleContext);
      const me = res.data.data as AuthUser;
      const settings = await fetchPublicSettings();
      // After a reload too: the server refuses everything else until the password is changed.
      set({
        user: me, settings, initializing: false,
        mustChangePassword: !!me.passwordChangeRequired, passwordChangeReason: me.passwordChangeRequired ?? null,
      });
      // Reloaded while the server holds the session locked: show the lock screen, keep the session.
      if ((res.data.data as { sessionLocked?: boolean }).sessionLocked) window.dispatchEvent(new CustomEvent('izlearn:locked'));
    } catch {
      tokenStore.clear();
      queryClient.clear();
      set({ user: null, initializing: false });
    }
  },

  setUser: (user) => {
    if (!user || get().user?.id !== user.id || get().user?.roleContext !== user.roleContext) queryClient.clear();
    setRequestRoleContext(user?.roleContext ?? null);
    set({ user });
  },

  hasPermission(module, action) {
    // Permission catalog v2: the EXACT toggle, nothing else — the same rule the API applies
    // (backend utils/permissions.ts). No fallback to the derived legacy read/write flags,
    // which used to show a button whose toggle was off.
    const perms = get().user?.permissions as Record<string, Record<string, boolean>> | undefined;
    return perms?.[module]?.[action] === true;
  },
}));

// The API answered PASSWORD_CHANGE_REQUIRED (e.g. the password expired during a session):
// ProtectedRoute then sends the user to Change Password.
if (typeof window !== 'undefined') {
  window.addEventListener('izlearn:password-change-required', (e) => {
    const reason = (e as CustomEvent<{ reason?: 'reset' | 'expired' }>).detail?.reason ?? 'reset';
    useAuthStore.setState({ mustChangePassword: true, passwordChangeReason: reason });
  });
}
