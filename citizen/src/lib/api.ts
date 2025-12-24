// Simple API client for the backend with JWT auth support
// Prefer runtime-configurable URL via window.__ENV__.VITE_API_URL, then build-time VITE_API_URL.
const API_URL: string = (typeof window !== 'undefined' && (window as any).__ENV__ && (window as any).__ENV__.VITE_API_URL)
  ? (window as any).__ENV__.VITE_API_URL as string
  : (import.meta as any).env?.VITE_API_URL || '';

const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';
const AUTH_USER_KEY = 'auth_user';

export type AuthUser = {
  id: string;
  name?: string;
  email?: string;
  role?: string;
};

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}
export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}
export function setTokens(access: string, refresh?: string) {
  localStorage.setItem(ACCESS_TOKEN_KEY, access);
  if (refresh) localStorage.setItem(REFRESH_TOKEN_KEY, refresh);
}
export function clearTokens() {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}
export function setStoredUser(user: AuthUser | null) {
  if (user) localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(AUTH_USER_KEY);
}
export function getStoredUser(): AuthUser | null {
  const raw = localStorage.getItem(AUTH_USER_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw) as AuthUser; } catch { return null; }
}


if (!API_URL) {
  // eslint-disable-next-line no-console
  console.warn('VITE_API_URL not set; falling back to same-origin requests (expect reverse proxy at /api).');
}

async function rawRequest(path: string, init: RequestInit = {}) {
  const base = API_URL || '';
  const isAbsolute = /^https?:\/\//i.test(path);
  const url = isAbsolute ? path : `${base}${path}`;
  try {
    return await fetch(url, init);
  } catch (e: any) {
    const m = e?.message || 'Network error';
    throw new Error(`Network error contacting API at ${isAbsolute ? '' : (base || '(same-origin)')}${path}: ${m}`);
  }
}


async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const token = getAccessToken();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  // Only set Content-Type when we send a non-FormData body
  const hasBody = typeof (init as any).body !== 'undefined' && (init as any).body !== null;
  const isFormData = hasBody && typeof FormData !== 'undefined' && (init as any).body instanceof FormData;
  if (hasBody && !isFormData && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await rawRequest(path, { ...init, headers });

  if (res.status === 401 && retry) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return request<T>(path, init, false);
    }
  }

  if (!res.ok) {
    let message = res.statusText || '';
    try {
      const data = await res.json();
      message = (data && (data.message || data.error)) || message;
    } catch {
      try {
        // attempt to read plain text body
        const text = await res.text();
        if (text) message = text;
      } catch {}
    }
    const details = message ? `: ${message}` : '';
    throw new Error(`HTTP ${res.status} ${res.statusText} at ${API_URL}${path}${details}`);
  }
  // No content
  if (res.status === 204) return undefined as unknown as T;
  return res.json() as Promise<T>;
}

async function tryRefreshToken(): Promise<boolean> {
  const rt = getRefreshToken();
  if (!rt) return false;
  try {
    const res = await rawRequest('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: rt }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    const access = data?.access_token as string | undefined;
    if (!access) return false;
    setTokens(access);
    return true;
  } catch {
    return false;
  }
}

export const AuthAPI = {
  ping: async () => {
    // Use an open endpoint to verify connectivity
    await request<any>('/api/v1/seed', { method: 'GET' }, false);
    return true;
  },
  login: async (email: string, password: string) => {
    const resp = await request<{
      accessToken: string;
      refreshToken: string;
      user: AuthUser;
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }, false);
    setTokens(resp.accessToken, resp.refreshToken);
    setStoredUser(resp.user);
    return resp.user;
  },
  register: async (name: string, email: string, password: string) => {
    try {
      const resp = await request<{
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
      }>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
      }, false);
      setTokens(resp.accessToken, resp.refreshToken);
      setStoredUser(resp.user);
      return resp.user;
    } catch (e: any) {
      // Fallback to public alias if /auth/register is blocked by an upstream
      const resp = await request<{
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
      }>('/api/v1/public/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password }),
      }, false);
      setTokens(resp.accessToken, resp.refreshToken);
      setStoredUser(resp.user);
      return resp.user;
    }
  },
  logout: async () => {
    clearTokens();
    setStoredUser(null);
  },
};

export type Incident = {
  id: string;           // backend UUID (internal)
  incidentNumber?: number; // human-friendly number
  title: string;
  type: string;
  severity: string;
  status: string;
  assignedTo?: string | null;
  location?: string;
  reportedAt: string;
  data?: string;
};

export type Page<T> = {
  content: T[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
};

export const AlertsAPI = {
  list: async (params?: { page?: number; size?: number }) => {
    const page = params?.page ?? 0;
    const size = params?.size ?? 10;
    return request<Page<{ id: string; type: string; title: string; message: string; severity: string; zone?: string; createdAt: string }>>(`/api/v1/alerts?page=${page}&size=${size}`);
  },
  create: async (payload: { type: string; title: string; message: string; severity: string; zone?: string }) =>
    request(`/api/v1/alerts`, { method: 'POST', body: JSON.stringify(payload) }),
  read: async (id: string) => request<void>(`/api/v1/alerts/${id}/read`, { method: 'POST' }),
};

export const UsersAPI = {
  listOperators: async () => request<Array<{ id: string; name: string; email: string; role: string }>>('/api/v1/users/operators'),
  createOperator: async (payload: { name: string; email: string; password: string }) =>
    request<{ id: string; name: string; email: string; role: string }>(
      '/api/v1/users/operators',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  deleteOperator: async (id: string) => request<void>(`/api/v1/users/operators/${id}`, { method: 'DELETE' }),
};

export const AiAPI = {
  getModels: async () => request<Array<{ name: string; version: string }>>('/api/v1/ai/models'),
  predictFlood: async (features: Record<string, any>, model?: string) => {
    const qs = model ? `?model=${encodeURIComponent(model)}` : '';
    return request<any>(`/api/v1/ai/predict/flood${qs}`, {
      method: 'POST',
      body: JSON.stringify(features),
    });
  },
  predictAqi: async (features: Record<string, any>) =>
    request<any>(`/api/v1/ai/predict/aqi`, { method: 'POST', body: JSON.stringify(features) }),
};

// Helper for multipart/form-data (e.g., image upload)
async function requestForm<T>(path: string, form: FormData): Promise<T> {
  const token = getAccessToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await rawRequest(path, { method: 'POST', headers, body: form });
  if (!res.ok) {
    let message = res.statusText || '';
    try { const data = await res.json(); message = (data?.message || data?.error) || message; } catch {
      try { const text = await res.text(); if (text) message = text; } catch {}
    }
    const details = message ? `: ${message}` : '';
    throw new Error(`HTTP ${res.status} ${res.statusText} at ${API_URL}${path}${details}`);
  }
  if (res.status === 204) return undefined as unknown as T;
  return res.json() as Promise<T>;
}

// CityAssist (Python) services (use separate base URL)
const CITYASSIST_URL: string = (typeof window !== 'undefined' && (window as any).__ENV__ && (window as any).__ENV__.CITYASSIST_API_URL)
  ? (window as any).__ENV__.CITYASSIST_API_URL as string
  : (import.meta as any).env?.CITYASSIST_API_URL || 'http://127.0.0.1:8000';

export const CityAssistRoutes = {
  predict: async (params: { location: string; time_of_day: string }) => {
    const qs = new URLSearchParams({
      location: params.location,
      time_of_day: params.time_of_day,
    }).toString();
    return request<any>(`${CITYASSIST_URL}/api/routes/predict?${qs}`);
  },
};

export const CityAssistOutage = {
  predict: async (payload: { area: string; weather: string; load: string }) =>
    request<any>(`${CITYASSIST_URL}/api/outage/predict`, { method: 'POST', body: JSON.stringify(payload) }),
};

export const CityAssistImage = {
  classify: async (file: File) => {
    const form = new FormData();
    form.append('image', file);
    return requestForm<any>(`${CITYASSIST_URL}/api/image/predict`, form);
  },
};

export const CityAssistAlerts = {
  predict: async (payload: { age: number; aqi: number; health_flag: string }) =>
    request<any>(`${CITYASSIST_URL}/api/alerts/predict`, { method: 'POST', body: JSON.stringify(payload) }),
};

export const SensorsAPI = {
  list: async () => request<Array<{ id: string; type: string; label: string; zone?: string; lat?: number; lon?: number; status?: string; lastReportedAt?: string }>>('/api/v1/sensors'),
  timeseries: async (id: string, params: { from: string; to: string; interval?: string }) =>
    request<Array<{ id: string; time: string; data: any }>>(`/api/v1/sensors/${id}/timeseries?from=${encodeURIComponent(params.from)}&to=${encodeURIComponent(params.to)}${params.interval ? `&interval=${encodeURIComponent(params.interval)}` : ''}`),
};

// AQI by city (client). Tries backend first, falls back to static values for top Indian metros.
export type CityAQI = { city: string; aqi: number; category: 'Good'|'Satisfactory'|'Moderate'|'Poor'|'Very Poor'|'Severe' };

export const AqiAPI = {
  listCities: (): string[] => ['Mumbai','Pune','Hyderabad','Delhi','Kolkata'],
  getCityAqi: async (city: string): Promise<CityAQI> => {
    try {
      return await request<CityAQI>(`/api/v1/aqi/city?name=${encodeURIComponent(city)}`);
    } catch {
      const aqi = FALLBACK_AQI[city] ?? 100;
      return { city, aqi, category: categorizeAqi(aqi) };
    }
  },
  getBulk: async (cities?: string[]): Promise<CityAQI[]> => {
    const list = cities && cities.length ? cities : AqiAPI.listCities();
    try {
      const qs = new URLSearchParams();
      list.forEach(c => qs.append('city', c));
      return await request<CityAQI[]>(`/api/v1/aqi/cities?${qs.toString()}`);
    } catch {
      return list.map(city => ({ city, aqi: FALLBACK_AQI[city] ?? 100, category: categorizeAqi(FALLBACK_AQI[city] ?? 100) }));
    }
  },
};

const FALLBACK_AQI: Record<string, number> = {
  Mumbai: 110,
  Pune: 85,
  Hyderabad: 95,
  Delhi: 210,
  Kolkata: 130,
};

export function categorizeAqi(aqi: number): CityAQI['category'] {
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Satisfactory';
  if (aqi <= 200) return 'Moderate';
  if (aqi <= 300) return 'Poor';
  if (aqi <= 400) return 'Very Poor';
  return 'Severe';
}

export const IncidentsAPI = {
  create: async (payload: {
    title: string;
    type: string;
    severity: string;
    status: string;
    location?: string;
    data?: string;
  }) => request<Incident>('/api/v1/incidents', { method: 'POST', body: JSON.stringify(payload) }),
  list: async (params?: { page?: number; size?: number; status?: string; severity?: string; zone?: string; from?: string }) => {
    const page = params?.page ?? 0;
    const size = params?.size ?? 5;
    const qs = new URLSearchParams({ page: String(page), size: String(size) });
    if (params?.status) qs.set('status', params.status);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.zone) qs.set('zone', params.zone);
    if (params?.from) qs.set('from', params.from);
    return request<Page<Incident>>(`/api/v1/incidents?${qs.toString()}`);
  },
  get: async (num: number) => request<Incident>(`/api/v1/incidents/number/${num}`),
  getById: async (id: string) => request<Incident>(`/api/v1/incidents/${id}`),
  timeline: async (num: number) => request<Array<{ id: string; time: string; actor: string; text: string }>>(`/api/v1/incidents/number/${num}/timeline`),
  timelineById: async (id: string) => request<Array<{ id: string; time: string; actor: string; text: string }>>(`/api/v1/incidents/${id}/timeline`),
  addTimeline: async (num: number, note: { actor: string; text: string }) =>
    request(`/api/v1/incidents/number/${num}/timeline`, { method: 'POST', body: JSON.stringify(note) }),
  addTimelineById: async (id: string, note: { actor: string; text: string }) =>
    request(`/api/v1/incidents/${id}/timeline`, { method: 'POST', body: JSON.stringify(note) }),
  updateStatus: async (num: number, payload: { status: string; text?: string }) =>
    request<Incident>(`/api/v1/incidents/number/${num}/status`, { method: 'POST', body: JSON.stringify(payload) }),
  updateStatusById: async (id: string, payload: { status: string; text?: string }) =>
    request<Incident>(`/api/v1/incidents/${id}/status`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSeverity: async (num: number, payload: { severity: string; text?: string }) =>
    request<Incident>(`/api/v1/incidents/number/${num}/severity`, { method: 'POST', body: JSON.stringify(payload) }),
  updateSeverityById: async (id: string, payload: { severity: string; text?: string }) =>
    request<Incident>(`/api/v1/incidents/${id}/severity`, { method: 'POST', body: JSON.stringify(payload) }),
  assign: async (num: number, assignedTo: string) =>
    request<Incident>(`/api/v1/incidents/number/${num}/assign`, { method: 'POST', body: JSON.stringify({ assignedTo }) }),
  assignById: async (id: string, assignedTo: string) =>
    request<Incident>(`/api/v1/incidents/${id}/assign`, { method: 'POST', body: JSON.stringify({ assignedTo }) }),
};
