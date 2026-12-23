"use client";

import { useEffect, useRef } from "react";

export interface UseBarcodeScannerOptions {
  enabled?: boolean;
  minLength?: number;
  maxInterKeyMs?: number;
  onScan: (code: string) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) {
    const type = (target.getAttribute("type") ?? "text").toLowerCase();
    // Checkboxes/buttons do not consume text, but we never want wedge input
    // hijacked while the user is focused in a form control.
    if (["button", "submit", "reset", "checkbox", "radio"].includes(type)) {
      return false;
    }
    return true;
  }
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}

export function useBarcodeScanner({
  enabled = true,
  minLength = 4,
  maxInterKeyMs = 120,
  onScan,
}: UseBarcodeScannerOptions): void {
  const bufferRef = useRef("");
  const lastKeyTimeRef = useRef(0);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Never treat keystrokes inside text inputs/modals as a hardware wedge
      // scan. Previously a fast "type + Enter" in an input could fire a scan.
      if (isEditableTarget(e.target)) {
        bufferRef.current = "";
        lastKeyTimeRef.current = 0;
        return;
      }

      if (e.repeat) return;
      const now = Date.now();
      const delta = now - lastKeyTimeRef.current;

      if (e.key === "Enter") {
        const scanned = bufferRef.current.trim();
        const lastDelta = now - lastKeyTimeRef.current;
        bufferRef.current = "";
        lastKeyTimeRef.current = 0;

        if (scanned.length >= minLength && lastDelta <= maxInterKeyMs * 2) {
          e.preventDefault();
          onScanRef.current(scanned);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (delta > maxInterKeyMs) {
          bufferRef.current = e.key;
        } else if (bufferRef.current.length < 128) {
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
