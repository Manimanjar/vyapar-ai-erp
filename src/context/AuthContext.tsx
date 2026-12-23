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
import {
  getPinConfig,
  getPinLastActiveAt,
  isPinLockedPersisted,
  markPinActive,
  PIN_LOCK_STORAGE_KEY,
  setPinLockedPersisted,
  verifyPinLock,
} from "@/lib/auth/pinLock";
import { offlineDb } from "@/lib/offline/db";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase/client";
import type { Shop, UserRoleAssignment } from "@/types/database";

interface AuthContextValue {
  user: User | null;
  accessToken: string | null;
  roleAssignment: UserRoleAssignment | null;
  memberships: UserRoleAssignment[];
  shop: Shop | null;
  isLoading: boolean;
  contextError: string | null;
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
  switchShop: (shopId: string) => Promise<boolean>;
  signOutAndWipe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const THEME_KEY = "vyapar_theme";
const ACTIVE_SHOP_KEY = "vyapar_active_shop_id";
const AUTH_SNAPSHOT_KEY = "vyapar_auth_snapshot";

interface AuthSnapshot {
  user: User;
  accessToken: string | null;
  roleAssignment: UserRoleAssignment | null;
  memberships: UserRoleAssignment[];
  shop: Shop | null;
}

function readAuthSnapshot(): AuthSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSnapshot>;
    if (!parsed.user || typeof parsed.user.id !== "string") return null;
    return {
      user: parsed.user as User,
      accessToken:
        typeof parsed.accessToken === "string" ? parsed.accessToken : null,
      roleAssignment:
        (parsed.roleAssignment as UserRoleAssignment | null) ?? null,
      memberships: Array.isArray(parsed.memberships)
        ? (parsed.memberships as UserRoleAssignment[])
        : [],
      shop: (parsed.shop as Shop | null) ?? null,
    };
  } catch {
    return null;
  }
}

function writeAuthSnapshot(snapshot: AuthSnapshot | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!snapshot) {
      window.localStorage.removeItem(AUTH_SNAPSHOT_KEY);
      return;
    }
    window.localStorage.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage may be full or unavailable; offline cache is best-effort.
  }
}

function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [roleAssignment, setRoleAssignment] =
    useState<UserRoleAssignment | null>(null);
  const [memberships, setMemberships] = useState<UserRoleAssignment[]>([]);
  const [shop, setShop] = useState<Shop | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [contextError, setContextError] = useState<string | null>(null);
  const [isDark, setIsDark] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [idleMinutes, setIdleMinutes] = useState(5);

  const lastActivityRef = useRef<number>(Date.now());
  const lastActivityWriteRef = useRef<number>(0);
  const accessTokenStateRef = useRef<string | null>(null);
  const requestTokenRef = useRef(0);
  const currentUserRef = useRef<User | null>(null);
  const contextRef = useRef<{
    roleAssignment: UserRoleAssignment | null;
    memberships: UserRoleAssignment[];
    shop: Shop | null;
  }>({ roleAssignment: null, memberships: [], shop: null });
  const configured = isSupabaseConfigured();

  currentUserRef.current = user;
  accessTokenStateRef.current = accessToken;
  contextRef.current = { roleAssignment, memberships, shop };

  const persistSnapshot = useCallback(
    (
      nextUser: User | null,
      nextToken: string | null,
      nextRole: UserRoleAssignment | null,
      nextMemberships: UserRoleAssignment[],
      nextShop: Shop | null
    ) => {
      if (!nextUser) {
        writeAuthSnapshot(null);
        return;
      }
      writeAuthSnapshot({
        user: nextUser,
        accessToken: nextToken,
        roleAssignment: nextRole,
        memberships: nextMemberships,
        shop: nextShop,
      });
    },
    []
  );

  const refreshPinConfig = useCallback(() => {
    const cfg = getPinConfig();
    setPinEnabled(cfg.enabled);
    setIdleMinutes(cfg.idleMinutes);
    if (!cfg.enabled) {
      setIsLocked(false);
      return;
    }
    const persistedLocked = isPinLockedPersisted(cfg.idleMinutes);
    const lastActive = getPinLastActiveAt();
    if (lastActive > 0) lastActivityRef.current = lastActive;
    if (persistedLocked) {
      setPinLockedPersisted(true);
      setIsLocked(true);
    } else {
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

  const applyRoleAndShop = useCallback(
    async (
      userId: string,
      token: number,
      nextUser: User,
      nextAccessToken: string | null
    ): Promise<boolean> => {
      const supabase = getSupabaseClient();
      if (!supabase) return false;

      const { data: roleRows, error: roleError } = await supabase
        .from("users_roles")
        .select("*")
        .eq("user_id", userId)
        .eq("is_active", true)
        .order("created_at", { ascending: true });

      if (token !== requestTokenRef.current) return false;
      if (roleError) {
        // Membership lookup failures must never look like "no role": restore
        // the last known good snapshot for this user when available and keep
        // the error visible so guards do not bounce to onboarding.
        const cached = readAuthSnapshot();
        if (cached && cached.user.id === userId) {
          setRoleAssignment(cached.roleAssignment);
          setMemberships(cached.memberships);
          setShop(cached.shop);
        }
        setContextError(
          "Could not load your shop membership. Check your connection and retry."
        );
        return false;
      }

      const roles = (roleRows as UserRoleAssignment[] | null) ?? [];
      if (roles.length === 0) {
        if (token !== requestTokenRef.current) return false;
        setContextError(null);
        setRoleAssignment(null);
        setMemberships([]);
        setShop(null);
        persistSnapshot(nextUser, nextAccessToken, null, [], null);
        return true;
      }

      let storedShopId: string | null = null;
      try {
        storedShopId = window.localStorage.getItem(ACTIVE_SHOP_KEY);
      } catch {
        storedShopId = null;
      }
      const chosen =
        roles.find((r) => r.shop_id === storedShopId) ?? roles[0];

      const { data: shopData, error: shopError } = await supabase
        .from("shops")
        .select("*")
        .eq("id", chosen.shop_id)
        .maybeSingle();

      if (token !== requestTokenRef.current) return false;
      if (shopError) {
        const cachedShop = readAuthSnapshot();
        if (cachedShop && cachedShop.user.id === userId) {
          setRoleAssignment(chosen);
          setMemberships(roles);
          setShop(cachedShop.shop);
        }
        setContextError(
          "Could not load your shop profile. Check your connection and retry."
        );
        return false;
      }

      const nextShop = (shopData as Shop | null) ?? null;
      setContextError(null);
      setRoleAssignment(chosen);
      setMemberships(roles);
      setShop(nextShop);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(ACTIVE_SHOP_KEY, chosen.shop_id);
        } catch {
          // Ignore storage failures.
        }
      }
      persistSnapshot(nextUser, nextAccessToken, chosen, roles, nextShop);
      return true;
    },
    [persistSnapshot]
  );

  const refreshContext = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setIsLoading(false);
      return;
    }
    const token = ++requestTokenRef.current;
    setIsLoading(true);
    try {
      let session: Awaited<
        ReturnType<typeof supabase.auth.getSession>
      >["data"]["session"] = null;
      let sessionError: unknown = null;
      try {
        const result = await supabase.auth.getSession();
        session = result.data.session;
        sessionError = result.error;
      } catch (err) {
        sessionError = err;
      }
      if (token !== requestTokenRef.current) return;

      if (!session?.user) {
        const cached = readAuthSnapshot();
        if (cached && (isBrowserOffline() || sessionError)) {
          // Offline cold start with an expired/refresh-failed token: keep the
          // cached local session instead of logging the user out.
          setUser(cached.user);
          setAccessToken(cached.accessToken);
          setRoleAssignment(cached.roleAssignment);
          setMemberships(cached.memberships);
          setShop(cached.shop);
          return;
        }
        setContextError(null);
        setUser(null);
        setAccessToken(null);
        setRoleAssignment(null);
        setMemberships([]);
        setShop(null);
        persistSnapshot(null, null, null, [], null);
        return;
      }

      setUser(session.user);
      setAccessToken(session.access_token);
      await applyRoleAndShop(
        session.user.id,
        token,
        session.user,
        session.access_token
      );
    } finally {
      if (token === requestTokenRef.current) {
        setIsLoading(false);
      }
    }
  }, [applyRoleAndShop, persistSnapshot]);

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
      const token = ++requestTokenRef.current;
      if (!session?.user) {
        const cached = readAuthSnapshot();
        if (cached && isBrowserOffline()) {
          // Refresh failed due to lost connectivity, not an explicit sign-out.
          setUser(cached.user);
          setAccessToken(cached.accessToken);
          setRoleAssignment(cached.roleAssignment);
          setMemberships(cached.memberships);
          setShop(cached.shop);
          setIsLoading(false);
          return;
        }
        setContextError(null);
        setUser(null);
        setAccessToken(null);
        setRoleAssignment(null);
        setMemberships([]);
        setShop(null);
        persistSnapshot(null, null, null, [], null);
        setIsLoading(false);
        return;
      }

      setUser(session.user);
      setAccessToken(session.access_token);
      setIsLoading(true);
      void applyRoleAndShop(
        session.user.id,
        token,
        session.user,
        session.access_token
      ).finally(() => {
        if (token === requestTokenRef.current) {
          setIsLoading(false);
        }
      });
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [applyRoleAndShop, persistSnapshot, refreshContext]);

  // Keep lock state in sync across tabs/windows and prevent bypass via reload.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== PIN_LOCK_STORAGE_KEY) return;
      const cfg = getPinConfig();
      if (!cfg.enabled) return;
      if (event.newValue === "1") {
        setIsLocked(true);
      } else if (event.newValue === null) {
        lastActivityRef.current = Date.now();
        setIsLocked(false);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Idle auto-lock timer
  useEffect(() => {
    if (!pinEnabled || !user) return;

    const markActive = () => {
      if (isLocked) return;
      const now = Date.now();
      lastActivityRef.current = now;
      if (now - lastActivityWriteRef.current > 5000) {
        lastActivityWriteRef.current = now;
        markPinActive(now);
      }
    };

    window.addEventListener("mousemove", markActive);
    window.addEventListener("keydown", markActive);
    window.addEventListener("touchstart", markActive);
    window.addEventListener("click", markActive);

    const timer = window.setInterval(() => {
      const elapsedMs = Date.now() - lastActivityRef.current;
      if (elapsedMs >= idleMinutes * 60 * 1000) {
        setPinLockedPersisted(true);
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
  }, [pinEnabled, idleMinutes, user, isLocked]);

  const lockApp = useCallback(() => {
    if (pinEnabled) {
      setPinLockedPersisted(true);
      setIsLocked(true);
    }
  }, [pinEnabled]);

  const unlockApp = useCallback(async (pin: string): Promise<boolean> => {
    const valid = await verifyPinLock(pin);
    if (valid) {
      lastActivityRef.current = Date.now();
      lastActivityWriteRef.current = Date.now();
      markPinActive();
      setPinLockedPersisted(false);
      setIsLocked(false);
    }
    return valid;
  }, []);

  const switchShop = useCallback(
    async (shopId: string): Promise<boolean> => {
      const currentUser = currentUserRef.current;
      const active = contextRef.current.memberships.find(
        (m) => m.shop_id === shopId
      );
      if (!currentUser || !active) return false;
      const supabase = getSupabaseClient();
      if (!supabase) return false;
      const token = ++requestTokenRef.current;
      try {
        const { data: shopData, error } = await supabase
          .from("shops")
          .select("*")
          .eq("id", shopId)
          .maybeSingle();
        if (error || !shopData || token !== requestTokenRef.current) {
          return false;
        }
        const nextShop = shopData as Shop;
        setRoleAssignment(active);
        setShop(nextShop);
        try {
          window.localStorage.setItem(ACTIVE_SHOP_KEY, shopId);
        } catch {
          // Ignore storage failures.
        }
        persistSnapshot(
          currentUser,
          accessTokenStateRef.current,
          active,
          contextRef.current.memberships,
          nextShop
        );
        return true;
      } catch {
        return false;
      }
    },
    [persistSnapshot]
  );

  const signOutAndWipe = useCallback(async () => {
    const supabase = getSupabaseClient();
    try {
      if (supabase) {
        await supabase.auth.signOut({ scope: "global" });
      }
    } catch {
      // Even if network sign-out fails, local session and data must be wiped.
    } finally {
      try {
        await offlineDb.delete();
      } catch {
        // Ignore IndexedDB deletion errors during wipe
      }
      if (typeof window !== "undefined") {
        try {
          window.localStorage.clear();
          window.sessionStorage.clear();
        } catch {
          // Ignore storage errors.
        }
      }
      requestTokenRef.current += 1;
      setUser(null);
      setAccessToken(null);
      setRoleAssignment(null);
      setMemberships([]);
      setShop(null);
      setContextError(null);
      setIsLoading(false);
      setIsLocked(false);
      setPinEnabled(false);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        accessToken,
        roleAssignment,
        memberships,
        shop,
        isLoading,
        contextError,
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
        switchShop,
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
