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
  const [error, setError] = useState("");
  const checkingRef = useRef(false);

  useEffect(() => {
    if (!open) setError("");
  }, [open]);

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
    if (updating) return;
    if (remote) dismissUpdateForSession(remote.buildId);
    setOpen(false);
  };

  const verifyServerReachable = async (): Promise<boolean> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    try {
      const probeUrl = new URL("/version.json", window.location.origin);
      probeUrl.searchParams.set("t", String(Date.now()));
      const probe = await fetch(probeUrl.toString(), {
        method: "GET",
        cache: "no-store",
        headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
        signal: controller.signal,
      });
      if (!probe.ok) return false;
      const shellUrl = new URL(window.location.pathname || "/", window.location.origin);
      shellUrl.searchParams.set("t", String(Date.now()));
      const shell = await fetch(shellUrl.toString(), {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      return shell.ok;
    } catch {
      return false;
    } finally {
      window.clearTimeout(timer);
    }
  };

  const handleUpdateNow = async () => {
    if (updating) return;
    setError("");
    setUpdating(true);
    try {
      // Prove the network can serve the new build before tearing down the
      // service worker and caches; otherwise an offline update would brick
      // the installed app.
      const reachable = await verifyServerReachable();
      if (!reachable) {
        setError(
          "Could not reach the update server. Check your connection and try again — your offline app is unchanged."
        );
        return;
      }

      try {
        if ("serviceWorker" in navigator) {
          const registrations =
            await navigator.serviceWorker.getRegistrations();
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
      // Unique cache-buster so repeated attempts never reuse the same URL.
      nextUrl.searchParams.set(
        "_v",
        `${remote?.buildId ?? "update"}-${Date.now()}`
      );
      window.location.replace(nextUrl.toString());
    } finally {
      // If navigation is blocked the modal stays usable for retry.
      setUpdating(false);
    }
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
        {error ? (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </p>
        ) : null}
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Updating clears the offline app shell cache and reloads the latest
          version. Your local shop data stays on this device.
        </p>
      </div>
    </Modal>
  );
}
