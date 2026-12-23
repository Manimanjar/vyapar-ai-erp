"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ShieldAlert, Wrench } from "lucide-react";
import { Button, Card } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import type { UserRole } from "@/types/database";

export interface RoleGuardProps {
  allowedRoles?: UserRole[];
  children: React.ReactNode;
}

export function RoleGuard({ allowedRoles, children }: RoleGuardProps) {
  const router = useRouter();
  const { user, roleAssignment, isLoading, contextError, isConfigured } =
    useAuth();

  useEffect(() => {
    if (!isConfigured || isLoading) return;
    if (!user) {
      router.replace("/login/");
      return;
    }
    if (!roleAssignment && !contextError) {
      router.replace("/onboarding/");
    }
  }, [isConfigured, isLoading, user, roleAssignment, contextError, router]);

  if (!isConfigured) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 p-6">
        <Card
          title="Supabase Environment Not Configured"
          description="Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to connect."
          className="max-w-md"
        >
          <div className="flex items-start gap-3 text-xs text-slate-400">
            <Wrench className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <p>
              Copy <code>.env.example</code> to <code>.env.local</code> and add
              your Supabase project credentials.
            </p>
          </div>
        </Card>
      </div>
    );
  }

  if (!isLoading && user && !roleAssignment && contextError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 p-6">
        <Card
          title="Could not load your shop"
          description={contextError}
          className="max-w-md"
        >
          <Button type="button" onClick={() => window.location.reload()}>
            Retry
          </Button>
        </Card>
      </div>
    );
  }

  if (isLoading || !user || !roleAssignment) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
      </div>
    );
  }

  if (allowedRoles && !allowedRoles.includes(roleAssignment.role)) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <Card
          title="Access Restricted"
          description={`Your role (${roleAssignment.role}) does not have permission to view this screen.`}
          className="max-w-md"
        >
          <div className="flex items-center gap-2 text-sm text-rose-400">
            <ShieldAlert className="h-5 w-5" />
            <span>Contact your shop owner or admin for access.</span>
          </div>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}
