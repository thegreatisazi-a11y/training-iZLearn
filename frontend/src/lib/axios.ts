import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';

// Build the API base as "<origin>/api". We extract only the first origin
// (protocol + host) from VITE_API_URL, so the value is robust to common
// misconfigurations: a missing or duplicated "/api", a trailing slash, or the
// whole URL accidentally pasted twice. When VITE_API_URL is unset, fall back to
// the relative "/api" (Vite dev proxy in dev / same-origin behind a proxy).
const RAW_API = (import.meta.env.VITE_API_URL as string)?.trim() || '';
const ORIGIN = RAW_API.match(/^https?:\/\/[^/\s]+/)?.[0];
const API_BASE = ORIGIN ? `${ORIGIN}/api` : '/api';

const ACCESS_KEY = 'izlearn_access';
const REFRESH_KEY = 'izlearn_refresh';
export const ROLE_CONTEXT_KEY = 'izlearn_role_context';
let requestRoleContext: string | null = null;
export function setRequestRoleContext(value: string | null) { requestRoleContext = value; }

export const tokenStore = {
  getAccess: () => localStorage.getItem(ACCESS_KEY),
  getRefresh: () => localStorage.getItem(REFRESH_KEY),
  set(access: string, refresh?: string, roleContext?: string) {
    localStorage.setItem(ACCESS_KEY, access);
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
    if (roleContext) localStorage.setItem(ROLE_CONTEXT_KEY, roleContext);
  },
  clear() {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    localStorage.removeItem(ROLE_CONTEXT_KEY);
    requestRoleContext = null;
  },
};

export const api = axios.create({ baseURL: API_BASE });

api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = tokenStore.getAccess();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Preserve the original screen's context across automatic token-refresh retries.
  if (requestRoleContext && !config.headers['X-Role-Context']) config.headers['X-Role-Context'] = requestRoleContext;
  return config;
});

let refreshing: Promise<string | 'LOCKED' | null> | null = null;

async function doRefresh(): Promise<string | 'LOCKED' | null> {
  const refreshToken = tokenStore.getRefresh();
  if (!refreshToken) return null;
  try {
    const res = await axios.post(`${API_BASE}/auth/refresh`, { refreshToken });
    const access = res.data?.data?.accessToken as string;
    if (access) {
      tokenStore.set(access);
      return access;
    }
    return null;
  } catch (error) {
    if ((error as AxiosError).response?.status === 423) return 'LOCKED';
    tokenStore.clear();
    return null;
  }
}

// /**
 // * Requests made with `responseType: 'blob'` (the file viewer, downloads, exports) receive the
 // * server's JSON *error* body as a Blob too, so `response.data.error.message` is unreachable
 // * and every failure collapses to Axios's generic "Request failed with status code N". That
 // * hides the actual reason — e.g. exactly WHY a material is 403 — from the user and from logs.
 // * Re-parse the blob into the JSON shape the rest of the app expects before rejecting.
 // */
// async function unwrapBlobError(error: AxiosError): Promise<void> {
  // const data = error.response?.data as unknown;
  // if (!(data instanceof Blob)) return;
  // // Non-JSON error bodies (an HTML proxy page, say) are left alone.
  // if (data.type && !data.type.includes('json') && !data.type.includes('text')) return;
  // try {
    // const text = await data.text();
    // if (text) (error.response as { data: unknown }).data = JSON.parse(text);
  // } catch {
    // /* not JSON after all — keep the original blob */
  // }
// }
//
api.interceptors.response.use(
  (r) => r,
  async (error: AxiosError) => {
    // await unwrapBlobError(error);
    const original = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const status = error.response?.status;
    if ((error.response?.data as { error?: { code?: string } })?.error?.code === 'ROLE_CHANGED') {
      if (original?.url !== '/auth/me') window.dispatchEvent(new CustomEvent('izlearn:role-changed'));
      return Promise.reject(error);
    }

    // The password must be changed first (administrator reset, or expired).
    const errorBody = (error.response?.data as { error?: { code?: string; message?: string } })?.error;
    if (status === 403 && errorBody?.code === 'PASSWORD_CHANGE_REQUIRED') {
      const reason = /expired/i.test(errorBody.message ?? '') ? 'expired' : 'reset';
      window.dispatchEvent(new CustomEvent('izlearn:password-change-required', { detail: { reason } }));
      return Promise.reject(error);
    }

    // Inactivity lock — surfaced to the lock overlay.
    if (status === 423) {
      window.dispatchEvent(new CustomEvent('izlearn:locked'));
      return Promise.reject(error);
    }

    const canRefresh = original?.url === '/auth/switch-role' || !original?.url?.includes('/auth/');
    if (status === 401 && original && !original._retry && canRefresh) {
      original._retry = true;
      refreshing = refreshing ?? doRefresh();
      const access = await refreshing;
      refreshing = null;
      if (access === 'LOCKED') {
        window.dispatchEvent(new CustomEvent('izlearn:locked'));
        return Promise.reject(error);
      }
      if (access) {
        original.headers.Authorization = `Bearer ${access}`;
        return api(original);
      }
      window.dispatchEvent(new CustomEvent('izlearn:unauthorized'));
    }
    return Promise.reject(error);
  },
);

/**
 * Extract a human-readable message from an Axios error. When the backend returns
 * field-level `details` (Zod validation errors, or any AppError with a details
 * array), surface the specific message(s) — e.g. "New signature and confirm
 * password must match" — instead of the generic top-level message. Falls back to
 * the generic message, then the Axios message, then a constant.
 */
export function apiError(e: unknown): string {
  const err = e as AxiosError<{
    error?: { message?: string; details?: Array<{ message?: string } | string> | unknown };
  }>;
  const data = err?.response?.data?.error;
  const details = data?.details;
  if (Array.isArray(details) && details.length) {
    const messages = details
      .map((d) => (typeof d === 'string' ? d : d?.message))
      .filter((m): m is string => typeof m === 'string' && m.length > 0);
    if (messages.length) return messages.join('; ');
  }
  return data?.message || err?.message || 'Request failed';
}
