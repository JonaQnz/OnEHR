import { createContext, useContext } from 'react';

export type AuthState = { loading: boolean; authenticated: boolean; mode: 'local' | 'platform' | 'disabled-development-only'; user?: { id: string; displayName: string; authSource: string; email?: string }; roles: string[]; permissions: string[]; /** Only true in the isolated demo. */ demo?: boolean; reload: () => Promise<void> };
export const AuthStateContext = createContext<AuthState | null>(null);
export function useAuth(): AuthState {
  const state = useContext(AuthStateContext);
  if (!state) throw new Error('Auth state unavailable');
  return state;
}
