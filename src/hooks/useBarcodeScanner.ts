"use client";

import { useEffect, useRef } from "react";

export interface UseBarcodeScannerOptions {
  enabled?: boolean;
  minLength?: number;
  maxInterKeyMs?: number;
  onScan: (code: string) => void;
}

export function useBarcodeScanner({
  enabled = true,
  minLength = 4,
  maxInterKeyMs = 50,
  onScan,
}: UseBarcodeScannerOptions): void {
  const bufferRef = useRef("");
  const lastKeyTimeRef = useRef(0);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true;

      const now = Date.now();
      const delta = now - lastKeyTimeRef.current;

      if (e.key === "Enter") {
        const scanned = bufferRef.current.trim();
        bufferRef.current = "";
        lastKeyTimeRef.current = 0;

        if (scanned.length >= minLength) {
          if (isTextInput && delta > maxInterKeyMs) {
            return;
          }
          e.preventDefault();
          onScanRef.current(scanned);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (delta > maxInterKeyMs) {
          bufferRef.current = isTextInput ? "" : e.key;
        } else {
          bufferRef.current += e.key;
        }
        lastKeyTimeRef.current = now;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      bufferRef.current = "";
    };
  }, [enabled, minLength, maxInterKeyMs]);
}
