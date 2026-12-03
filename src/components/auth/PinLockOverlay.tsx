"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Lock, LogOut } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";

export function PinLockOverlay() {
  const router = useRouter();
  const { isLocked, unlockApp, signOutAndWipe, shop } = useAuth();
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  if (!isLocked) return null;

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setChecking(true);
    try {
      const ok = await unlockApp(pin);
      if (!ok) {
        setError("Incorrect 4-digit PIN");
      } else {
        setPin("");
      }
    } finally {
      setChecking(false);
    }
  };

  const handleWipeLogout = async () => {
    await signOutAndWipe();
    router.replace("/login/");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/95 p-6 backdrop-blur-md">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="mb-4 flex items-center gap-3 text-indigo-400">
          <Lock className="h-6 w-6" />
          <div>
            <h2 className="text-base font-semibold text-white">
              App Locked
            </h2>
            <p className="text-xs text-slate-400">
              {shop?.name ?? "VyaparAI ERP"}
            </p>
          </div>
        </div>
        <form onSubmit={handleUnlock} className="space-y-4">
          <Input
            label="Enter 4-Digit PIN"
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            error={error}
            autoFocus
          />
          <Button type="submit" loading={checking} className="w-full">
            Unlock
          </Button>
        </form>
        <div className="mt-4 border-t border-slate-800 pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleWipeLogout}
            className="w-full text-rose-400 hover:text-rose-300"
          >
            <LogOut className="h-4 w-4" />
            Logout &amp; Wipe Device
          </Button>
        </div>
      </div>
    </div>
  );
}
