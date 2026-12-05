"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }
    const isSecureOrigin =
      window.location.protocol === "https:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";

    if (isSecureOrigin) {
      navigator.serviceWorker.register("/sw.js").catch((err: unknown) => {
        console.warn("Service worker registration skipped:", err);
      });
    }
  }, []);

  return null;
}
