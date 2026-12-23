"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Rocket } from "lucide-react";
import { Button, Modal } from "@/components/ui";
import {
  checkForAppUpdate,
  dismissUpdateForSession,
  getLocalVersion,
  isUpdateDismissedForSession,
  type LocalVersion,
  type VersionInfo,
} from "@/lib/update/versionCheck";

const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export function UpdatePrompt() {
  const [local] = useState<LocalVersion>(() => getLocalVersion());
  const [remote, setRemote] = useState<VersionInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const checkingRef = useRef(false);

  const checkForUpdate = useCallback(async () => {
    if (checkingRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return;
    }
    checkingRef.current = true;
    try {
      const result = await checkForAppUpdate();
      if (!result.updateAvailable || !result.remote) return;
      if (isUpdateDismissedForSession(result.remote.buildId)) return;
      setRemote(result.remote);
      setOpen(true);
    } finally {
      checkingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void checkForUpdate();

    const onVisible = () => {
      if (document.visibilityState === "visible") void checkForUpdate();
    };
    const onFocus = () => void checkForUpdate();
    const onOnline = () => void checkForUpdate();

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("pageshow", onFocus);
    const interval = window.setInterval(
      () => void checkForUpdate(),
      UPDATE_CHECK_INTERVAL_MS
    );

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pageshow", onFocus);
      window.clearInterval(interval);
    };
  }, [checkForUpdate]);

  const handleLater = () => {
    if (remote) dismissUpdateForSession(remote.buildId);
    setOpen(false);
  };

  const handleUpdateNow = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      if ("serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.allSettled(
          registrations.map(async (registration) => {
            try {
              await registration.update();
            } catch {
              // Ignore update failures; unregistering below still clears it.
            }
            try {
              await registration.unregister();
            } catch {
              // Continue to cache cleanup and reload.
            }
          })
        );
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.allSettled(keys.map((key) => caches.delete(key)));
      }
    } catch (err: unknown) {
      console.warn("Update cleanup skipped:", err);
    }

    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("_v", remote?.buildId ?? String(Date.now()));
    window.location.replace(nextUrl.toString());
  };

  return (
    <Modal
      open={open && Boolean(remote)}
      onClose={handleLater}
      title="Update Available"
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            onClick={handleLater}
            disabled={updating}
          >
            Later
          </Button>
          <Button
            type="button"
            onClick={() => void handleUpdateNow()}
            loading={updating}
          >
            <RefreshCw className="h-4 w-4" />
            Update Now
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3 dark:border-indigo-900/60 dark:bg-indigo-950/40">
          <Rocket className="mt-0.5 h-5 w-5 shrink-0 text-indigo-500" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              VyaparAI ERP {remote?.version} is ready
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              You are running {local.version}
              {remote?.builtAt
                ? ` • published ${new Date(remote.builtAt).toLocaleString()}`
                : ""}
              . Update now to load the latest fixes and features.
            </p>
          </div>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Updating clears the offline app shell cache and reloads the latest
          version. Your local shop data stays on this device.
        </p>
      </div>
    </Modal>
  );
}
