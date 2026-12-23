"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Lock,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Sun,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { Badge, Button } from "@/components/ui";
import { APP_NAME, DEVELOPER_NAME } from "@/config/brand";
import { NAV_ITEMS } from "@/config/navigation";
import { useAuth } from "@/context/AuthContext";
import { executeSyncItemWithSupabase } from "@/lib/offline/supabaseExecutor";
import { syncEngine } from "@/lib/offline/syncEngine";

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    shop,
    roleAssignment,
    isDark,
    toggleDark,
    pinEnabled,
    lockApp,
    signOutAndWipe,
  } = useAuth();

  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [conflictCount, setConflictCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const attentionCount = conflictCount + failedCount;

  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(window.navigator.onLine);
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void syncEngine.getCounts().then((counts) => {
      if (!active) return;
      setPendingCount(counts.pendingCount);
      setConflictCount(counts.conflictCount);
      setFailedCount(counts.failedCount);
    });
    const unsubscribe = syncEngine.subscribe((summary) => {
      setPendingCount(summary.pendingCount);
      setConflictCount(summary.conflictCount);
      setFailedCount(summary.failedCount);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleSyncNow = useCallback(async () => {
    if (!isOnline || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const summary = await syncEngine.processQueue(executeSyncItemWithSupabase);
      setPendingCount(summary.pendingCount);
      setConflictCount(summary.conflictCount);
      setFailedCount(summary.failedCount);
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [isOnline]);

  // Auto-drain the offline queue when the app opens online, connectivity
  // returns, or new work is queued while online. Transient network failures
  // stop the pass without consuming retries, so this cannot loop.
  useEffect(() => {
    if (!isOnline || !shop) return;
    let cancelled = false;

    const maybeSync = async () => {
      if (syncingRef.current || !navigator.onLine) return;
      try {
        const counts = await syncEngine.getCounts();
        if (cancelled || counts.pendingCount === 0) return;
        await handleSyncNow();
      } catch {
        // Queue counts unavailable (IndexedDB blocked); manual sync still works.
      }
    };

    void maybeSync();
    const onEnqueued = () => {
      void maybeSync();
    };
    const onOnline = () => {
      void maybeSync();
    };
    window.addEventListener("vyapar:sync-enqueued", onEnqueued);
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("vyapar:sync-enqueued", onEnqueued);
      window.removeEventListener("online", onOnline);
    };
  }, [isOnline, shop, handleSyncNow]);

  const allowedNav = useMemo(() => {
    const role = roleAssignment?.role ?? "owner";
    return NAV_ITEMS.filter((item) => item.roles.includes(role));
  }, [roleAssignment]);

  const bottomNavItems = allowedNav.slice(0, 4);

  const handleLogout = async () => {
    await signOutAndWipe();
    router.replace("/login/");
  };

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden flex-col border-r border-slate-200 bg-white transition-all md:flex dark:border-slate-800 dark:bg-slate-900 ${
          collapsed ? "w-16" : "w-60"
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-3 dark:border-slate-800">
          {!collapsed ? (
            <div className="truncate">
              <p className="truncate text-sm font-bold text-indigo-600 dark:text-indigo-400">
                {shop?.name ?? APP_NAME}
              </p>
              <p className="truncate text-[10px] text-slate-500">
                {roleAssignment?.role.toUpperCase() ?? "ERP"}
              </p>
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => setCollapsed((p) => !p)}
            aria-label="Toggle sidebar"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-2">
          {allowedNav.map((item) => {
            const Icon = item.icon;
            const isActive =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href.replace(/\/$/, ""));
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
                  isActive
                    ? "bg-indigo-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  {!collapsed ? <span>{item.label}</span> : null}
                </span>
                {!collapsed &&
                item.href === "/sync-conflicts/" &&
                attentionCount > 0 ? (
                  <Badge tone="rose">{attentionCount}</Badge>
                ) : null}
              </Link>
            );
          })}
        </nav>

        <div className="space-y-1 border-t border-slate-200 p-2 dark:border-slate-800">
          {pinEnabled ? (
            <button
              type="button"
              onClick={lockApp}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Lock className="h-4 w-4 shrink-0" />
              {!collapsed ? <span>Lock App</span> : null}
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed ? <span>Logout &amp; Wipe</span> : null}
          </button>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
        {/* Top Status Bar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold md:hidden">
              {shop?.name ?? APP_NAME}
            </span>
            <Badge tone={isOnline ? "emerald" : "amber"}>
              {isOnline ? (
                <Wifi className="h-3 w-3" />
              ) : (
                <WifiOff className="h-3 w-3" />
              )}
              <span>{isOnline ? "Online" : "Offline"}</span>
            </Badge>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={syncing}
              disabled={!isOnline}
              onClick={handleSyncNow}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Sync Now</span>
              {pendingCount > 0 ? (
                <span className="rounded-full bg-indigo-600 px-1.5 py-0.2 text-[10px] text-white">
                  {pendingCount}
                </span>
              ) : null}
            </Button>
            {attentionCount > 0 ? (
              <Link href="/sync-conflicts/">
                <Badge tone="rose">
                  <AlertTriangle className="h-3 w-3" />
                  {attentionCount} Sync Issues
                </Badge>
              </Link>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleDark}
              aria-label="Toggle color theme"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {isDark ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">{children}</main>

        <footer className="hidden border-t border-slate-200 px-6 py-3 text-xs text-slate-500 md:block dark:border-slate-800">
          {APP_NAME} • Developed by {DEVELOPER_NAME}
        </footer>
      </div>

      {/* Mobile Thumb-Friendly Bottom Nav */}
      <nav className="fixed right-0 bottom-0 left-0 z-40 flex h-16 items-center justify-around border-t border-slate-200 bg-white px-2 md:hidden dark:border-slate-800 dark:bg-slate-900">
        {bottomNavItems.map((item) => {
          const Icon = item.icon;
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href.replace(/\/$/, ""));
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-medium ${
                isActive
                  ? "text-indigo-600 dark:text-indigo-400"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 dark:text-slate-400"
        >
          <Menu className="h-5 w-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile More Drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/70 md:hidden">
          <div className="flex h-full w-72 flex-col bg-white p-4 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
              <span className="font-semibold">{APP_NAME}</span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close menu"
                className="rounded-lg p-1 text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 space-y-1">
              {allowedNav.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setDrawerOpen(false)}
                    className="flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4" />
                      <span>{item.label}</span>
                    </span>
                    {item.href === "/sync-conflicts/" && attentionCount > 0 ? (
                      <Badge tone="rose">{attentionCount}</Badge>
                    ) : null}
                  </Link>
                );
              })}
            </div>
            <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              {pinEnabled ? (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    lockApp();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200"
                >
                  <Lock className="h-4 w-4" />
                  <span>Lock App</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-600 dark:text-rose-400"
              >
                <LogOut className="h-4 w-4" />
                <span>Logout &amp; Wipe Device</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
