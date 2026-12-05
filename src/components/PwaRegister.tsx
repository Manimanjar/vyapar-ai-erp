"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      window.location.protocol === "https:"
    ) {
      void navigator.serviceWorker.register("/sw.js").catch(() => {
        // Ignore SW registration failures in unsupported contexts
      });
    }
  }, []);

  return null;
}
