"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { User } from "@supabase/supabase-js";
import { getPinConfig, verifyPinLock } from "@/lib/auth/pinLock";
import { offlineDb } from "@/lib/offline/db";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { Shop, UserRoleAssignment } from "@/types/database";

interface AuthContextValue {
  user: User | null;
  accessToken: string | null;
  roleAssignment: UserRoleAssignment | null;
  shop: Shop | null;
  isLoading: boolean;
  isConfigured: boolean;
  isDark: boolean;
  toggleDark: () => void;
  isLocked: boolean;
  pinEnabled: boolean;
  idleMinutes: number;
  lockApp: () => void;
  unlockApp: (pin: string) => Promise<boolean>;
  refreshPinConfig: () => void;
  refreshContext: () => Promise<void>;
  signOutAndWipe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const THEME_KEY = "vyapar_theme";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [roleAssignment, setRoleAssignment] =
    useState<UserRoleAssignment | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isDark, setIsDark] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [idleMinutes, setIdleMinutes] = useState(5);

  const lastActivityRef = useRef<number>(Date.now());
  const configured = isSupabaseConfigured();

  const refreshPinConfig = useCallback(() => {
    const cfg = getPinConfig();
    setPinEnabled(cfg.enabled);
    setIdleMinutes(cfg.idleMinutes);
    if (!cfg.enabled) {
      setIsLocked(false);
    }
  }, []);

  useEffect(() => {
    refreshPinConfig();
    if (typeof window !== "undefined") {
      const savedTheme = window.localStorage.getItem(THEME_KEY);
      const dark = savedTheme !== "light";
      setIsDark(dark);
      document.documentElement.classList.toggle("dark", dark);
    }
  }, [refreshPinConfig]);

  const toggleDark = useCallback(() => {
    setIsDark((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        window.localStorage.setItem(THEME_KEY, next ? "dark" : "light");
        document.documentElement.classList.toggle("dark", next);
      }
      return next;
    });
  }, []);

  const fetchUserShopContext = useCallback(async (userId: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const { data: roleData } = await supabase
      .from("users_roles")
      .select("*")
      .eq("user_id", userId)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();

    if (!roleData) {
      setRoleAssignment(null);
      setShop(null);
      return;
    }

    const typedRole = roleData as UserRoleAssignment;
    setRoleAssignment(typedRole);

    const { data: shopData } = await supabase
      .from("shops")
      .select("*")
      .eq("id", typedRole.shop_id)
      .maybeSingle();

    setShop((shopData as Shop | null) ?? null);
  }, []);

  const refreshContext = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      setUser(session?.user ?? null);
      setAccessToken(session?.access_token ?? null);
      if (session?.user) {
        await fetchUserShopContext(session.user.id);
      } else {
        setRoleAssignment(null);
        setShop(null);
      }
    } finally {
      setIsLoading(false);
    }
  }, [fetchUserShopContext]);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setIsLoading(false);
      return;
    }

    void refreshContext();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setAccessToken(session?.access_token ?? null);
      if (session?.user) {
        void fetchUserShopContext(session.user.id);
      } else {
        setRoleAssignment(null);
        setShop(null);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [fetchUserShopContext, refreshContext]);

  // Idle auto-lock timer
  useEffect(() => {
    if (!pinEnabled || !user) return;

    const markActive = () => {
      lastActivityRef.current = Date.now();
    };

    window.addEventListener("mousemove", markActive);
    window.addEventListener("keydown", markActive);
    window.addEventListener("touchstart", markActive);
    window.addEventListener("click", markActive);

    const timer = window.setInterval(() => {
      const elapsedMs = Date.now() - lastActivityRef.current;
      if (elapsedMs >= idleMinutes * 60 * 1000) {
        setIsLocked(true);
      }
    }, 15_000);

    return () => {
      window.removeEventListener("mousemove", markActive);
      window.removeEventListener("keydown", markActive);
      window.removeEventListener("touchstart", markActive);
      window.removeEventListener("click", markActive);
      window.clearInterval(timer);
    };
  }, [pinEnabled, idleMinutes, user]);

  const lockApp = useCallback(() => {
    if (pinEnabled) {
      setIsLocked(true);
    }
  }, [pinEnabled]);

  const unlockApp = useCallback(async (pin: string): Promise<boolean> => {
    const valid = await verifyPinLock(pin);
    if (valid) {
      lastActivityRef.current = Date.now();
      setIsLocked(false);
    }
    return valid;
  }, []);

  const signOutAndWipe = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    try {
      await offlineDb.delete();
    } catch {
      // Ignore IndexedDB deletion errors during wipe
    }
    if (typeof window !== "undefined") {
      window.localStorage.clear();
      window.sessionStorage.clear();
    }
    setUser(null);
    setAccessToken(null);
    setRoleAssignment(null);
    setShop(null);
    setIsLocked(false);
    setPinEnabled(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        accessToken,
        roleAssignment,
        shop,
        isLoading,
        isConfigured: configured,
        isDark,
        toggleDark,
        isLocked,
        pinEnabled,
        idleMinutes,
        lockApp,
        unlockApp,
        refreshPinConfig,
        refreshContext,
        signOutAndWipe,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
