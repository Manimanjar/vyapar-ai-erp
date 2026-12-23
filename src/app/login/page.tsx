"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, Wrench } from "lucide-react";
import { Button, Card, Input, Tabs } from "@/components/ui";
import { APP_NAME, APP_TAGLINE, DEVELOPER_NAME } from "@/config/brand";
import { useAuth } from "@/context/AuthContext";
import { getSupabaseClient } from "@/lib/supabase/client";
import { getRoleLandingPath } from "@/config/navigation";

export default function LoginPage() {
  const router = useRouter();
  const {
    user,
    roleAssignment,
    isLoading: authLoading,
    contextError,
    isConfigured,
    refreshContext,
  } = useAuth();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (authLoading || !user) return;
    if (roleAssignment) {
      router.replace(getRoleLandingPath(roleAssignment.role));
    } else if (!contextError) {
      router.replace("/onboarding/");
    }
  }, [authLoading, user, roleAssignment, contextError, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");

    const supabase = getSupabaseClient();
    if (!supabase) {
      setError("Supabase environment variables are not configured.");
      return;
    }

    setLoading(true);
    try {
      if (mode === "signin") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInError) {
          setError(signInError.message);
          return;
        }
        await refreshContext();
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpError) {
          setError(signUpError.message);
          return;
        }
        if (data.session) {
          await refreshContext();
        } else {
          setNotice(
            "Account created. Please check your email to confirm, then sign in."
          );
          setMode("signin");
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-between bg-slate-950 p-6 text-slate-100">
      <div />
      <div className="w-full max-w-md space-y-5">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600/20 text-indigo-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold text-white">{APP_NAME}</h1>
          <p className="mt-1 text-xs text-slate-400">{APP_TAGLINE}</p>
        </div>

        {!isConfigured ? (
          <Card
            title="Supabase Setup Required"
            description="Configure NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local."
          >
            <div className="flex items-start gap-2 text-xs text-amber-400">
              <Wrench className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Static offline shell is ready. Add your Supabase credentials to
                enable authentication and cloud sync.
              </span>
            </div>
          </Card>
        ) : (
          <Card>
            <div className="mb-5">
              <Tabs
                tabs={[
                  { id: "signin", label: "Sign In" },
                  { id: "signup", label: "Create Account" },
                ]}
                activeTab={mode}
                onChange={(id) => {
                  setMode(id as "signin" | "signup");
                  setError("");
                  setNotice("");
                }}
              />
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <Input
                name="email"
                label="Email Address"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@shop.in"
              />
              <Input
                name="password"
                label="Password"
                type="password"
                required
                minLength={mode === "signup" ? 6 : undefined}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
              {error ? (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </p>
              ) : null}
              {notice ? (
                <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                  {notice}
                </p>
              ) : null}
              <Button type="submit" loading={loading} className="w-full">
                {mode === "signin" ? "Sign In" : "Create Account"}
              </Button>
            </form>
          </Card>
        )}
      </div>

      <footer className="pt-6 text-center text-xs text-slate-500">
        {APP_NAME} • Engineered by {DEVELOPER_NAME}
      </footer>
    </main>
  );
}
