import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthStatusResponse, AuthUser, LoginResponse } from '../shared/types';

interface BootstrapPayload {
  fullName: string;
  email: string;
  password: string;
  bootstrapPasscode?: string;
  createSampleAccounts?: boolean;
  samplePassword?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  authStatus: AuthStatusResponse | null;
  loadingStatus: boolean;
  statusError: string | null;
  refreshAuthStatus: () => Promise<void>;
  login: (email: string, password: string) => Promise<AuthUser>;
  bootstrapAdmin: (payload: BootstrapPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
  apiFetch: <T>(url: string, init?: RequestInit) => Promise<T>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export class ApiClientError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // Token stays strictly in React memory (never localStorage or sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState<boolean>(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const refreshAuthStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError(null);
    try {
      const res = await fetch('/api/auth/status');
      if (!res.ok) {
        throw new Error('Unable to reach ExamLock authentication service.');
      }
      const data = (await res.json()) as AuthStatusResponse;
      setAuthStatus(data);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Service connection error.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const apiFetch = useCallback(
    async <T,>(url: string, init: RequestInit = {}): Promise<T> => {
      const headers = new Headers(init.headers);
      if (init.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const res = await fetch(url, { ...init, headers });
      const data = (await res.json().catch(() => ({}))) as { error?: string } & T;

      if (!res.ok) {
        if (res.status === 401 && token) {
          setToken(null);
          setUser(null);
        }
        throw new ApiClientError(res.status, data.error || `Request failed (${res.status}).`);
      }

      return data;
    },
    [token]
  );

  const login = useCallback(async (email: string, password: string): Promise<AuthUser> => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<LoginResponse> & { error?: string };
    if (!res.ok || !data.token || !data.user) {
      throw new ApiClientError(res.status, data.error || 'Sign in failed.');
    }
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const bootstrapAdmin = useCallback(async (payload: BootstrapPayload): Promise<AuthUser> => {
    const res = await fetch('/api/auth/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<LoginResponse> & { error?: string };
    if (!res.ok || !data.token || !data.user) {
      throw new ApiClientError(res.status, data.error || 'Administrator setup failed.');
    }
    setToken(data.token);
    setUser(data.user);
    setAuthStatus((prev) => (prev ? { ...prev, initialized: true } : prev));
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
    setToken(null);
    setUser(null);
  }, [token]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        authStatus,
        loadingStatus,
        statusError,
        refreshAuthStatus,
        login,
        bootstrapAdmin,
        logout,
        apiFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
