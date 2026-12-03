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

export default function OnboardingPage() {
  const router = useRouter();
  const { user, roleAssignment, isLoading, refreshContext, signOutAndWipe } =
    useAuth();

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
    if (roleAssignment) {
      router.replace("/settings/");
    }
  }, [isLoading, user, roleAssignment, router]);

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

      const fyCode = getIndianFYCode(new Date());
      await supabase.from("shop_sequences").insert({
        shop_id: createdShop.id,
        fy_code: fyCode,
        invoice_prefix: "INV",
      });

      const { error: roleErr } = await supabase.from("users_roles").insert({
        shop_id: createdShop.id,
        user_id: user.id,
        role: "owner",
        full_name: ownerName.trim(),
        phone: ownerPhone.trim() || null,
        is_active: true,
      });

      if (roleErr) {
        setError(roleErr.message);
        return;
      }

      await refreshContext();
      router.replace("/settings/");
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
      const { error: rpcErr } = await supabase.rpc("join_shop_by_invite_code", {
        p_invite_code: inviteCode.trim().toUpperCase(),
        p_full_name: staffName.trim(),
        p_phone: staffPhone.trim() || null,
      });

      if (rpcErr) {
        setError(rpcErr.message);
        return;
      }

      await refreshContext();
      router.replace("/settings/");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-between bg-slate-950 p-6 text-slate-100">
      <div className="flex w-full max-w-lg justify-end">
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
              tabs={[
                { id: "create", label: "Create New Shop" },
                { id: "join", label: "Join with Invite Code" },
              ]}
              activeTab={tab}
              onChange={(id) => {
                setTab(id as "create" | "join");
                setError("");
              }}
            />
          </div>

          {tab === "create" ? (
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
