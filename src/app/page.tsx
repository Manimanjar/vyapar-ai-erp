"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Wrench } from "lucide-react";
import { Card } from "@/components/ui";
import { APP_NAME, APP_TAGLINE, DEVELOPER_NAME } from "@/config/brand";
import { useAuth } from "@/context/AuthContext";

export default function RootRouterPage() {
  const router = useRouter();
  const { user, roleAssignment, isLoading, isConfigured } = useAuth();

  useEffect(() => {
    if (!isConfigured || isLoading) return;
    if (!user) {
      router.replace("/login/");
      return;
    }
    if (!roleAssignment) {
      router.replace("/onboarding/");
      return;
    }
    if (
      roleAssignment.role === "owner" ||
      roleAssignment.role === "admin"
    ) {
      router.replace("/dashboard/");
      return;
    }
    if (roleAssignment.role === "cashier") {
      router.replace("/billing/");
      return;
    }
    if (roleAssignment.role === "staff") {
      router.replace("/inventory/");
      return;
    }
    if (roleAssignment.role === "salesman") {
      router.replace("/field/orders/");
      return;
    }
    if (roleAssignment.role === "delivery") {
      router.replace("/field/deliveries/");
      return;
    }
    router.replace("/settings/");
  }, [isConfigured, isLoading, user, roleAssignment, router]);

  if (!isConfigured) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6">
        <Card
          title={APP_NAME}
          description={APP_TAGLINE}
          className="w-full max-w-md"
        >
          <div className="space-y-3 text-sm text-slate-300">
            <div className="flex items-start gap-2.5 text-amber-400">
              <Wrench className="mt-0.5 h-5 w-5 shrink-0" />
              <p>
                Supabase environment variables are not configured yet. Copy{" "}
                <code>.env.example</code> to <code>.env.local</code> and set{" "}
                <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
                <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>.
              </p>
            </div>
            <p className="pt-2 text-xs text-slate-500">
              {APP_NAME} • Engineered by {DEVELOPER_NAME}
            </p>
          </div>
        </Card>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
      <div className="flex flex-col items-center gap-3">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
        <p className="text-xs text-slate-400">Loading {APP_NAME}...</p>
      </div>
    </main>
  );
}
