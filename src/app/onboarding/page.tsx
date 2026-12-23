"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, LogOut } from "lucide-react";
import { Button, Card, Input, Tabs } from "@/components/ui";
import { APP_NAME, DEVELOPER_NAME } from "@/config/brand";
import { useAuth } from "@/context/AuthContext";
import { getIndianFYCode } from "@/lib/math/gstEngine";
import { getSupabaseClient } from "@/lib/supabase/client";
import { shopSchema } from "@/lib/validators/shop";
import { getRoleLandingPath } from "@/config/navigation";

export default function OnboardingPage() {
  const router = useRouter();
  const {
    user,
    roleAssignment,
    isLoading,
    contextError,
    refreshContext,
    signOutAndWipe,
  } = useAuth();

  const [forceJoin, setForceJoin] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "join") {
      setForceJoin(true);
      setTab("join");
    }
  }, []);

  const [tab, setTab] = useState<"create" | "join">("create");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Create Shop fields
  const [shopName, setShopName] = useState("");
  const [slug, setSlug] = useState("");
  const [gstin, setGstin] = useState("");
  const [stateCode, setStateCode] = useState("27");
  const [ownerName, setOwnerName] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");

  // Join Shop fields
  const [inviteCode, setInviteCode] = useState("");
  const [staffName, setStaffName] = useState("");
  const [staffPhone, setStaffPhone] = useState("");

  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      router.replace("/login/");
      return;
    }
    if (roleAssignment && !forceJoin) {
      router.replace(getRoleLandingPath(roleAssignment.role));
    }
  }, [isLoading, user, roleAssignment, forceJoin, router]);

  const handleShopNameChange = (value: string) => {
    setShopName(value);
    const autoSlug = value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    setSlug(autoSlug);
  };

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const supabase = getSupabaseClient();
    if (!supabase || !user) return;

    const parsed = shopSchema.safeParse({
      name: shopName,
      slug,
      gstin: gstin.trim() === "" ? null : gstin.trim().toUpperCase(),
      state_code: stateCode,
      phone: ownerPhone.trim() === "" ? null : ownerPhone.trim(),
    });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid shop details");
      return;
    }
    if (ownerName.trim().length < 2) {
      setError("Owner full name is required");
      return;
    }

    setSubmitting(true);
    try {
      const fyCode = getIndianFYCode(new Date());
      // Prefer the atomic onboarding RPC (shop + sequence + owner role in one
      // transaction). Legacy deployments fall back to sequential inserts with
      // compensating cleanup so no orphan shop blocks a retry.
      let createdShopId: string | null = null;
      const rpcRes = await supabase.rpc("create_shop_for_owner", {
        p_name: parsed.data.name,
        p_slug: parsed.data.slug,
        p_gstin: parsed.data.gstin ?? null,
        p_state_code: parsed.data.state_code,
        p_phone: parsed.data.phone ?? null,
        p_owner_name: ownerName.trim(),
        p_owner_phone: ownerPhone.trim() || null,
        p_fy_code: fyCode,
      });
      if (!rpcRes.error && rpcRes.data) {
        const result = rpcRes.data as { shop_id?: string };
        createdShopId = result.shop_id ?? null;
      } else {
        const rpcMissing =
          rpcRes.error?.code === "PGRST202" ||
          (rpcRes.error?.message ?? "").toLowerCase().includes("could not find the function");
        if (!rpcMissing) {
          setError(rpcRes.error?.message ?? "Failed to create shop");
          return;
        }

        const { data: createdShop, error: shopErr } = await supabase
          .from("shops")
          .insert({
            name: parsed.data.name,
            slug: parsed.data.slug,
            gstin: parsed.data.gstin ?? null,
            state_code: parsed.data.state_code,
            phone: parsed.data.phone ?? null,
          })
          .select("id")
          .single();

        if (shopErr || !createdShop) {
          setError(shopErr?.message ?? "Failed to create shop");
          return;
        }
        createdShopId = createdShop.id;

        const { error: seqErr } = await supabase
          .from("shop_sequences")
          .insert({
            shop_id: createdShop.id,
            fy_code: fyCode,
            invoice_prefix: "INV",
          });
        if (seqErr) {
          // Clean up the orphan shop so the user can retry cleanly.
          await supabase.from("shops").delete().eq("id", createdShop.id);
          setError(seqErr.message);
          return;
        }

        const { error: roleErr } = await supabase.from("users_roles").insert({
          shop_id: createdShop.id,
          user_id: user.id,
          role: "owner",
          full_name: ownerName.trim(),
          phone: ownerPhone.trim() || null,
          is_active: true,
        });

        if (roleErr) {
          await supabase.from("shop_sequences").delete().eq("shop_id", createdShop.id);
          await supabase.from("shops").delete().eq("id", createdShop.id);
          setError(roleErr.message);
          return;
        }
      }

      if (!createdShopId) {
        setError("Failed to create shop");
        return;
      }
      try {
        window.localStorage.setItem("vyapar_active_shop_id", createdShopId);
      } catch {
        // Ignore storage failures.
      }
      await refreshContext();
      router.replace(getRoleLandingPath("owner"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoinShop = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const supabase = getSupabaseClient();
    if (!supabase || !user) return;

    if (inviteCode.trim().length < 4 || staffName.trim().length < 2) {
      setError("Valid invite code and full name are required");
      return;
    }

    setSubmitting(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc(
        "join_shop_by_invite_code",
        {
          p_invite_code: inviteCode.trim().toUpperCase(),
          p_full_name: staffName.trim(),
          p_phone: staffPhone.trim() || null,
        }
      );

      if (rpcErr) {
        setError(rpcErr.message);
        return;
      }

      const joined = data as { shop_id?: string } | null;
      if (joined?.shop_id) {
        try {
          window.localStorage.setItem("vyapar_active_shop_id", joined.shop_id);
        } catch {
          // Ignore storage failures.
        }
      }
      await refreshContext();
      if (forceJoin) {
        router.replace("/settings/");
      } else {
        router.replace(getRoleLandingPath("staff"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
      </main>
    );
  }

  if (!isLoading && user && contextError && !roleAssignment) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950 p-6 text-slate-100">
        <p className="max-w-md rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-center text-xs text-rose-300">
          {contextError}
        </p>
        <Button type="button" onClick={() => window.location.reload()}>
          Retry
        </Button>
      </main>
    );
  }

  if (roleAssignment && !forceJoin) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-between bg-slate-950 p-6 text-slate-100">
      <div className="flex w-full max-w-lg justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={async () => {
            await signOutAndWipe();
            router.replace("/login/");
          }}
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </Button>
      </div>

      <div className="w-full max-w-lg space-y-5">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600/20 text-indigo-400">
            <Building2 className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold text-white">Setup Your Workspace</h1>
          <p className="mt-1 text-xs text-slate-400">
            Create a new GST shop or join an existing team with an invite code.
          </p>
        </div>

        <Card>
          <div className="mb-5">
            <Tabs
              tabs={
                forceJoin
                  ? [{ id: "join", label: "Join Another Shop" }]
                  : [
                      { id: "create", label: "Create New Shop" },
                      { id: "join", label: "Join with Invite Code" },
                    ]
              }
              activeTab={tab}
              onChange={(id) => {
                setTab(id as "create" | "join");
                setError("");
              }}
            />
          </div>

          {tab === "create" && !forceJoin ? (
            <form onSubmit={handleCreateShop} className="space-y-4">
              <Input
                label="Shop / Business Name"
                required
                value={shopName}
                onChange={(e) => handleShopNameChange(e.target.value)}
                placeholder="Sri Lakshmi Pharma"
              />
              <Input
                label="Catalog Slug"
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="sri-lakshmi-pharma"
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="GSTIN (Optional)"
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="27AABCU9603R1ZM"
                />
                <Input
                  label="State Code (2 digits)"
                  required
                  maxLength={2}
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
                  placeholder="27"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Your Full Name"
                  required
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="Mani PP"
                />
                <Input
                  label="Mobile (10 digits, Optional)"
                  value={ownerPhone}
                  onChange={(e) => setOwnerPhone(e.target.value)}
                  placeholder="9876543210"
                />
              </div>
              {error ? (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </p>
              ) : null}
              <Button type="submit" loading={submitting} className="w-full">
                Create Shop &amp; Continue
              </Button>
            </form>
          ) : (
            <form onSubmit={handleJoinShop} className="space-y-4">
              <Input
                label="8-Character Shop Invite Code"
                required
                maxLength={12}
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                placeholder="A1B2C3D4"
              />
              <Input
                label="Your Full Name"
                required
                value={staffName}
                onChange={(e) => setStaffName(e.target.value)}
                placeholder="Rahul Sharma"
              />
              <Input
                label="Mobile Number (Optional)"
                value={staffPhone}
                onChange={(e) => setStaffPhone(e.target.value)}
                placeholder="9876543210"
              />
              {error ? (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </p>
              ) : null}
              <Button type="submit" loading={submitting} className="w-full">
                Join Shop
              </Button>
            </form>
          )}
        </Card>
      </div>

      <footer className="pt-6 text-center text-xs text-slate-500">
        {APP_NAME} • Engineered by {DEVELOPER_NAME}
      </footer>
    </main>
  );
}
