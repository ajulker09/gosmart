import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  getCurrentUser,
  login as loginRequest,
  logout as logoutRequest,
  register as registerRequest,
  type AuthUser,
  type LoginRequest,
  type RegisterRequest,
} from "../../api/auth";

export type AuthenticationStatus =
  | "checking"
  | "authenticated"
  | "unauthenticated";

export interface AuthContextValue {
  user: AuthUser | null;
  status: AuthenticationStatus;
  isLoading: boolean;
  login: (request: LoginRequest) => Promise<void>;
  register: (request: RegisterRequest) => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | undefined>(
  undefined,
);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [status, setStatus] = useState<AuthenticationStatus>("checking");

  useEffect(() => {
    let active = true;

    async function restoreAuthentication() {
      try {
        const restoredUser = await getCurrentUser();
        if (active) {
          setUser(restoredUser);
          setStatus(restoredUser ? "authenticated" : "unauthenticated");
        }
      } catch {
        if (active) {
          setUser(null);
          setStatus("unauthenticated");
        }
      }
    }

    void restoreAuthentication();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (request: LoginRequest) => {
    const authenticatedUser = await loginRequest(request);
    setUser(authenticatedUser);
    setStatus("authenticated");
  }, []);

  const register = useCallback(async (request: RegisterRequest) => {
    const authenticatedUser = await registerRequest(request);
    setUser(authenticatedUser);
    setStatus("authenticated");
  }, []);

  const logout = useCallback(async () => {
    await logoutRequest();
    setUser(null);
    setStatus("unauthenticated");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status,
      isLoading: status === "checking",
      login,
      register,
      logout,
    }),
    [user, status, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
