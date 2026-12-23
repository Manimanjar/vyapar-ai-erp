"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, RefreshCw, RotateCcw, Shield, Sparkles } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
  Table,
  Tabs,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import {
  ANDROID_PACKAGE_ID,
  APP_NAME,
  APP_TAGLINE,
  APP_VERSION,
  COPYRIGHT,
  DEVELOPER_NAME,
} from "@/config/brand";
import { useAuth } from "@/context/AuthContext";
import { toLocalDateIso } from "@/lib/date/localDate";
import { clearPinLock, setPinLock, verifyPinLock } from "@/lib/auth/pinLock";
import {
  isWebBluetoothSupported,
  printEscPosOverBluetooth,
} from "@/lib/printer/bluetoothPrinter";
import { buildEscPosReceipt } from "@/lib/printer/escpos";
import { getSupabaseClient } from "@/lib/supabase/client";
import { shopSchema } from "@/lib/validators/shop";
import type {
  AiConfigMetadata,
  AiProvider,
  UserRole,
  UserRoleAssignment,
} from "@/types/database";

const AI_PRESETS: Record<
  AiProvider,
  { label: string; model: string; baseUrl: string }
> = {
  gemini: {
    label: "Google AI Studio / Gemini Free",
    model: "gemini-2.5-flash",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  openrouter: {
    label: "OpenRouter Free",
    model: "google/gemini-2.0-flash-exp:free",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  groq: {
    label: "Groq",
    model: "llama-3.2-90b-vision-preview",
    baseUrl: "https://api.groq.com/openai/v1",
  },
  custom: {
    label: "Custom OpenAI-Compatible",
    model: "gpt-4o-mini",
    baseUrl: "",
  },
};

const ASSIGNABLE_ROLES: Array<{ value: UserRole; label: string }> = [
  { value: "admin", label: "Admin" },
  { value: "cashier", label: "Cashier" },
  { value: "staff", label: "Staff" },
  { value: "salesman", label: "Salesman" },
  { value: "delivery", label: "Delivery" },
];

export default function SettingsPage() {
  const {
    shop,
    roleAssignment,
    memberships,
    switchShop,
    accessToken,
    pinEnabled,
    idleMinutes,
    refreshContext,
    refreshPinConfig,
  } = useAuth();

  const router = useRouter();
  const isAdminOrOwner =
    roleAssignment?.role === "owner" || roleAssignment?.role === "admin";
  const isOwner = roleAssignment?.role === "owner";

  const [activeTab, setActiveTab] = useState("shop");
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  // Shop Profile & Printer Prefs
  const [shopName, setShopName] = useState("");
  const [gstin, setGstin] = useState("");
  const [stateCode, setStateCode] = useState("27");
  const [upiId, setUpiId] = useState("");
  const [paperWidth, setPaperWidth] = useState<"58" | "80">("80");
  const [showBrandFooter, setShowBrandFooter] = useState(true);
  const [savingShop, setSavingShop] = useState(false);

  useEffect(() => {
    if (!shop) return;
    setShopName(shop.name);
    setGstin(shop.gstin ?? "");
    setStateCode(shop.state_code);
    setUpiId(shop.upi_id ?? "");
    setPaperWidth(shop.printer_paper_width === 58 ? "58" : "80");
    setShowBrandFooter(shop.show_brand_footer);
  }, [shop]);

  const handleSaveShop = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    const parsed = shopSchema.safeParse({
      name: shopName,
      slug: shop.slug,
      gstin: gstin.trim() === "" ? null : gstin.trim().toUpperCase(),
      state_code: stateCode,
      upi_id: upiId.trim() === "" ? null : upiId.trim(),
      show_brand_footer: showBrandFooter,
    });

    if (!parsed.success) {
      pushToast("error", parsed.error.issues[0]?.message ?? "Invalid shop data");
      return;
    }

    setSavingShop(true);
    try {
      const { error } = await supabase
        .from("shops")
        .update({
          name: parsed.data.name,
          gstin: parsed.data.gstin ?? null,
          state_code: parsed.data.state_code,
          upi_id: parsed.data.upi_id ?? null,
          printer_paper_width: Number(paperWidth),
          show_brand_footer: showBrandFooter,
          updated_at: new Date().toISOString(),
        })
        .eq("id", shop.id);

      if (error) {
        pushToast("error", error.message);
        return;
      }
      await refreshContext();
      pushToast("success", "Shop profile & printer preferences saved.");
    } finally {
      setSavingShop(false);
    }
  };

  // AI Provider & BYOK Vault
  const [aiProvider, setAiProvider] = useState<AiProvider>("gemini");
  const [aiModel, setAiModel] = useState(AI_PRESETS.gemini.model);
  const [aiBaseUrl, setAiBaseUrl] = useState(AI_PRESETS.gemini.baseUrl);
  const [aiApiKey, setAiApiKey] = useState("");
  const [aiMeta, setAiMeta] = useState<AiConfigMetadata | null>(null);
  const [savingAi, setSavingAi] = useState(false);
  const [aiLoaded, setAiLoaded] = useState(false);
  const [aiLoadError, setAiLoadError] = useState("");

  const loadAiConfig = useCallback(async () => {
    if (!shop || !accessToken || !isAdminOrOwner) return;
    const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
    if (!baseUrl) {
      setAiLoadError("Supabase URL is not configured.");
      return;
    }
    setAiLoadError("");
    try {
      const res = await fetch(
        `${baseUrl}/functions/v1/manage-ai-config?shop_id=${encodeURIComponent(
          shop.id
        )}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson.error) detail = errJson.error;
        } catch {
          // Keep status detail.
        }
        setAiLoadError(`Could not load AI configuration: ${detail}`);
        return;
      }
      const data = (await res.json()) as Partial<AiConfigMetadata>;
      if (
        typeof data.provider !== "string" ||
        !Object.prototype.hasOwnProperty.call(AI_PRESETS, data.provider)
      ) {
        setAiLoadError("AI configuration response was malformed.");
        return;
      }
      const provider = data.provider as AiProvider;
      const storedBaseUrl =
        typeof data.baseUrl === "string" && data.baseUrl ? data.baseUrl : null;
      setAiMeta({
        provider,
        model:
          typeof data.model === "string" && data.model
            ? data.model
            : AI_PRESETS[provider].model,
        baseUrl: storedBaseUrl,
        hasCustomKey: Boolean(data.hasCustomKey),
        keyLast4: typeof data.keyLast4 === "string" ? data.keyLast4 : null,
        usingFallbackDefault: Boolean(data.usingFallbackDefault),
      });
      setAiProvider(provider);
      setAiModel(
        typeof data.model === "string" && data.model
          ? data.model
          : AI_PRESETS[provider].model
      );
      setAiBaseUrl(storedBaseUrl ?? AI_PRESETS[provider].baseUrl);
      setAiLoaded(true);
      setAiLoadError("");
    } catch (err) {
      setAiLoadError(
        `Could not load AI configuration: ${
          err instanceof Error ? err.message : "network error"
        }`
      );
    }
  }, [shop, accessToken, isAdminOrOwner]);

  useEffect(() => {
    void loadAiConfig();
  }, [loadAiConfig]);

  const handleAiPresetChange = (provider: AiProvider) => {
    setAiProvider(provider);
    setAiModel(AI_PRESETS[provider].model);
    setAiBaseUrl(AI_PRESETS[provider].baseUrl);
  };

  const handleSaveAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || !accessToken) return;
    if (!aiLoaded) {
      pushToast(
        "error",
        "AI configuration has not loaded yet. Retry loading before saving."
      );
      return;
    }
    const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
    const submittedKey = aiApiKey.trim();
    setSavingAi(true);
    try {
      const res = await fetch(`${baseUrl}/functions/v1/manage-ai-config`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          shop_id: shop.id,
          provider: aiProvider,
          model: aiModel.trim(),
          baseUrl: aiBaseUrl.trim() || null,
          apiKey: aiApiKey.trim() || undefined,
        }),
      });
      let json: (AiConfigMetadata & { error?: string }) | null = null;
      try {
        json = (await res.json()) as AiConfigMetadata & { error?: string };
      } catch {
        json = null;
      }
      if (!res.ok) {
        pushToast(
          "error",
          json?.error ?? `Failed to update AI settings (HTTP ${res.status})`
        );
        return;
      }
      if (!json) {
        pushToast("error", "AI configuration response was malformed.");
        return;
      }
      // A blank key field means "keep the existing encrypted key"; reflect
      // that retained state instead of falling back to "no custom key".
      const hadCustomKey = Boolean(aiMeta?.hasCustomKey);
      const mergedMeta: AiConfigMetadata = submittedKey
        ? {
            ...json,
            hasCustomKey: Boolean(json.hasCustomKey),
            keyLast4: json.keyLast4 ?? null,
            usingFallbackDefault: !json.hasCustomKey,
          }
        : {
            ...json,
            hasCustomKey: hadCustomKey || Boolean(json.hasCustomKey),
            keyLast4:
              json.keyLast4 ?? (hadCustomKey ? aiMeta?.keyLast4 ?? null : null),
            usingFallbackDefault: !(hadCustomKey || Boolean(json.hasCustomKey)),
          };
      setAiMeta(mergedMeta);
      setAiApiKey("");
      pushToast("success", "Encrypted AI provider configuration saved.");
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to update AI settings"
      );
    } finally {
      setSavingAi(false);
    }
  };

  const handleResetAi = async () => {
    if (!shop || !accessToken) return;
    const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
    setSavingAi(true);
    try {
      const res = await fetch(`${baseUrl}/functions/v1/manage-ai-config`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ shop_id: shop.id }),
      });
      if (!res.ok) {
        let message = `Failed to reset custom API key (HTTP ${res.status})`;
        try {
          const json = (await res.json()) as { error?: string };
          if (json.error) message = json.error;
        } catch {
          // Non-JSON error response; keep the HTTP status message.
        }
        pushToast("error", message);
        return;
      }
      setAiApiKey("");
      setAiProvider("gemini");
      setAiModel(AI_PRESETS.gemini.model);
      setAiBaseUrl(AI_PRESETS.gemini.baseUrl);
      await loadAiConfig();
      pushToast("success", "AI configuration reset to default.");
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to reset custom API key"
      );
    } finally {
      setSavingAi(false);
    }
  };

  // Team & Invite Code
  const [members, setMembers] = useState<UserRoleAssignment[]>([]);
  const [copiedCode, setCopiedCode] = useState(false);
  const [regeneratingCode, setRegeneratingCode] = useState(false);

  const loadMembers = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop || !isAdminOrOwner) return;
    const { data } = await supabase
      .from("users_roles")
      .select("*")
      .eq("shop_id", shop.id)
      .order("created_at", { ascending: true });
    if (data) {
      setMembers(data as UserRoleAssignment[]);
    }
  }, [shop, isAdminOrOwner]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const handleCopyInviteCode = async () => {
    if (!shop?.invite_code) return;
    try {
      await navigator.clipboard.writeText(shop.invite_code);
      setCopiedCode(true);
      pushToast("success", "Invite code copied to clipboard.");
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      pushToast(
        "error",
        "Could not copy invite code. Select and copy it manually."
      );
    }
  };

  const handleRegenerateInviteCode = async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;
    setRegeneratingCode(true);
    try {
      const { error } = await supabase.rpc("regenerate_shop_invite_code", {
        p_shop_id: shop.id,
      });
      if (error) {
        pushToast("error", error.message);
        return;
      }
      await refreshContext();
      pushToast("success", "Shop invite code regenerated.");
    } finally {
      setRegeneratingCode(false);
    }
  };

  const handleMemberRoleChange = async (memberId: string, nextRole: UserRole) => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;
    if (!ASSIGNABLE_ROLES.some((r) => r.value === nextRole)) {
      pushToast("error", "That role cannot be assigned from this screen.");
      return;
    }
    const { error } = await supabase
      .from("users_roles")
      .update({ role: nextRole })
      .eq("id", memberId)
      .eq("shop_id", shop.id);
    if (error) {
      pushToast("error", error.message);
      return;
    }
    await loadMembers();
    pushToast("success", "Member role updated.");
  };

  const handleToggleMemberActive = async (
    memberId: string,
    currentActive: boolean
  ) => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;
    const { error } = await supabase
      .from("users_roles")
      .update({ is_active: !currentActive })
      .eq("id", memberId)
      .eq("shop_id", shop.id);
    if (error) {
      pushToast("error", error.message);
      return;
    }
    await loadMembers();
    pushToast("success", "Member status updated.");
  };

  // Security & PIN Lock
  const [newPin, setNewPin] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [pinTimeout, setPinTimeout] = useState(String(idleMinutes));
  const [pinBusy, setPinBusy] = useState(false);

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinEnabled) {
      if (!currentPin) {
        pushToast("error", "Enter your current PIN to change the device lock.");
        return;
      }
    }
    setPinBusy(true);
    try {
      if (pinEnabled) {
        const verified = await verifyPinLock(currentPin);
        if (!verified) {
          pushToast("error", "Current PIN is incorrect.");
          return;
        }
      }
      await setPinLock(newPin, Number(pinTimeout) || 5);
      refreshPinConfig();
      setNewPin("");
      setCurrentPin("");
      pushToast("success", "4-digit PIN lock enabled on this device.");
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Invalid PIN");
    } finally {
      setPinBusy(false);
    }
  };

  const handleDisablePin = async () => {
    if (!currentPin) {
      pushToast("error", "Enter your current PIN to disable the device lock.");
      return;
    }
    setPinBusy(true);
    try {
      const verified = await verifyPinLock(currentPin);
      if (!verified) {
        pushToast("error", "Current PIN is incorrect.");
        return;
      }
      clearPinLock();
      refreshPinConfig();
      setCurrentPin("");
      setNewPin("");
      pushToast("info", "Device PIN lock disabled.");
    } finally {
      setPinBusy(false);
    }
  };

  const availableTabs = [
    ...(isAdminOrOwner
      ? [
          { id: "shop", label: "Shop & Printer" },
          { id: "ai", label: "AI Config" },
          { id: "team", label: "Team & Roles" },
          { id: "security", label: "Security & PIN" },
        ]
      : []),
    { id: "about", label: "About" },
  ];

  const effectiveTab = availableTabs.some((t) => t.id === activeTab)
    ? activeTab
    : isAdminOrOwner
      ? "shop"
      : "about";

  return (
    <RoleGuard
      allowedRoles={["owner", "admin", "cashier", "staff", "salesman", "delivery"]}
    >
      <AppShell>
        <div className="mx-auto max-w-4xl space-y-6">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              Settings
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Manage shop profile, printer preferences, AI keys, team roles, and
              device security.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              {memberships.length > 1 ? (
                <div className="w-full max-w-xs">
                  <Select
                    label="Active Shop"
                    value={shop?.id ?? ""}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      void switchShop(nextId).then((ok) => {
                        if (!ok) {
                          pushToast("error", "Could not switch shop.");
                        }
                      });
                    }}
                    options={memberships.map((m) => ({
                      value: m.shop_id,
                      label: `${m.shop_id.slice(0, 8)} (${m.role})`,
                    }))}
                  />
                </div>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => router.push("/onboarding/?mode=join")}
              >
                Join Another Shop
              </Button>
            </div>
          </div>

          <Tabs
            tabs={availableTabs}
            activeTab={effectiveTab}
            onChange={setActiveTab}
          />

          {effectiveTab === "shop" && isAdminOrOwner ? (
            <Card
              title="Shop Profile & Thermal Printer"
              description="Edits apply strictly to future bills. Historical invoices retain their frozen snapshot."
            >
              <form onSubmit={handleSaveShop} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Input
                    label="Shop Name"
                    required
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                  />
                  <Input
                    label="GSTIN"
                    value={gstin}
                    onChange={(e) => setGstin(e.target.value.toUpperCase())}
                    placeholder="27AABCU9603R1ZM"
                  />
                  <Input
                    label="State Code"
                    required
                    maxLength={2}
                    value={stateCode}
                    onChange={(e) => setStateCode(e.target.value)}
                  />
                  <Input
                    label="UPI ID"
                    value={upiId}
                    onChange={(e) => setUpiId(e.target.value)}
                    placeholder="shop@okicici"
                  />
                  <Select
                    label="Thermal Paper Width"
                    value={paperWidth}
                    onChange={(e) =>
                      setPaperWidth(e.target.value === "58" ? "58" : "80")
                    }
                    options={[
                      { value: "80", label: "80mm Standard Thermal" },
                      { value: "58", label: "58mm Compact Thermal" },
                    ]}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={showBrandFooter}
                    onChange={(e) => setShowBrandFooter(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                  <span>Show VyaparAI ERP footer on printed invoices</span>
                </label>
                <div className="flex flex-wrap justify-between gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={async () => {
                      const bytes = buildEscPosReceipt({
                        paperWidth: paperWidth === "58" ? 58 : 80,
                        shopName: shopName || APP_NAME,
                        shopGstin: gstin || null,
                        shopPhone: shop?.phone,
                        invoiceNo: "TEST-0001",
                        invoiceDate: toLocalDateIso(),
                        partyName: "Test Print",
                        items: [
                          {
                            name: "VyaparAI Sample Item",
                            qtyLabel: "1 UNIT",
                            amount: "100.00",
                          },
                        ],
                        subtotal: "100.00",
                        cgstTotal: "0.00",
                        sgstTotal: "0.00",
                        igstTotal: "0.00",
                        roundOff: "0.00",
                        grandTotal: "100.00",
                        showBrandFooter,
                      });
                      if (!isWebBluetoothSupported()) {
                        pushToast(
                          "info",
                          "Web Bluetooth unavailable; opening system print."
                        );
                        window.print();
                        return;
                      }
                      try {
                        await printEscPosOverBluetooth(bytes);
                        pushToast("success", "Test slip sent via Bluetooth.");
                      } catch (err) {
                        pushToast(
                          "error",
                          err instanceof Error
                            ? err.message
                            : "Bluetooth test print failed"
                        );
                      }
                    }}
                  >
                    Test Wireless Printer
                  </Button>
                  <Button type="submit" loading={savingShop}>
                    Save Shop Settings
                  </Button>
                </div>
              </form>
            </Card>
          ) : null}

          {effectiveTab === "ai" && isAdminOrOwner ? (
            <Card
              title="AI Provider & Encrypted BYOK Vault"
              description="API keys are AES-GCM encrypted in Supabase Edge Functions and never returned to the browser."
              actions={
                aiMeta ? (
                  <Badge tone={aiMeta.hasCustomKey ? "emerald" : "indigo"}>
                    <Sparkles className="h-3 w-3" />
                    {aiMeta.hasCustomKey
                      ? `Custom Key (••••${aiMeta.keyLast4 ?? ""})`
                      : "Fallback Default"}
                  </Badge>
                ) : null
              }
            >
              <form onSubmit={handleSaveAi} className="space-y-4">
                {aiLoadError ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    <span>{aiLoadError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void loadAiConfig()}
                    >
                      Retry
                    </Button>
                  </div>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Select
                    label="AI Provider Preset"
                    value={aiProvider}
                    onChange={(e) =>
                      handleAiPresetChange(e.target.value as AiProvider)
                    }
                    options={Object.entries(AI_PRESETS).map(([val, cfg]) => ({
                      value: val,
                      label: cfg.label,
                    }))}
                  />
                  <Input
                    label="Model Name"
                    required
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                  />
                </div>
                <Input
                  label="Base URL (HTTPS only)"
                  value={aiBaseUrl}
                  onChange={(e) => setAiBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  hint="Built-in provider hosts are allowlisted. Custom hosts must be added to ALLOWED_AI_BASE_HOSTS on the server."
                />
                <Input
                  label="API Key (Leave blank to keep existing)"
                  type="password"
                  value={aiApiKey}
                  onChange={(e) => setAiApiKey(e.target.value)}
                  placeholder="sk-..."
                />
                <div className="flex flex-wrap justify-between gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void handleResetAi()}
                    disabled={savingAi}
                  >
                    <RotateCcw className="h-4 w-4" />
                    Reset to Default
                  </Button>
                  <Button
                    type="submit"
                    loading={savingAi}
                    disabled={!aiLoaded || savingAi}
                  >
                    Save AI Configuration
                  </Button>
                </div>
              </form>
            </Card>
          ) : null}

          {effectiveTab === "team" && isAdminOrOwner ? (
            <div className="space-y-4">
              <Card
                title="Shop Invite Code"
                description="Share this code with staff so they can join your shop during onboarding."
              >
                <div className="flex flex-wrap items-center gap-3">
                  <code className="rounded-lg border border-slate-300 bg-slate-100 px-4 py-2 font-mono text-base font-bold tracking-widest text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-indigo-300">
                    {shop?.invite_code ?? "--------"}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopyInviteCode()}
                  >
                    {copiedCode ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    {copiedCode ? "Copied" : "Copy"}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={regeneratingCode}
                    onClick={() => void handleRegenerateInviteCode()}
                  >
                    <RefreshCw className="h-4 w-4" />
                    Regenerate
                  </Button>
                </div>
              </Card>

              <Card title="Team Members">
                <Table
                  rows={members}
                  rowKey={(m) => m.id}
                  columns={[
                    {
                      key: "name",
                      header: "Name",
                      render: (m) => (
                        <div>
                          <p className="font-medium">{m.full_name}</p>
                          <p className="text-xs text-slate-500">
                            {m.phone ?? "No phone"}
                          </p>
                        </div>
                      ),
                    },
                    {
                      key: "role",
                      header: "Role",
                      render: (m) =>
                        m.role === "owner" || (m.role === "admin" && !isOwner) ? (
                          <Badge tone="indigo">{m.role.toUpperCase()}</Badge>
                        ) : (
                          <Select
                            value={m.role}
                            onChange={(e) =>
                              void handleMemberRoleChange(
                                m.id,
                                e.target.value as UserRole
                              )
                            }
                            options={ASSIGNABLE_ROLES}
                          />
                        ),
                    },
                    {
                      key: "status",
                      header: "Status",
                      render: (m) => (
                        <Badge tone={m.is_active ? "emerald" : "rose"}>
                          {m.is_active ? "Active" : "Disabled"}
                        </Badge>
                      ),
                    },
                    {
                      key: "action",
                      header: "Action",
                      align: "right",
                      render: (m) =>
                        m.role === "owner" ||
                        (m.role === "admin" && !isOwner) ? null : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void handleToggleMemberActive(m.id, m.is_active)
                            }
                          >
                            {m.is_active ? "Disable" : "Enable"}
                          </Button>
                        ),
                    },
                  ]}
                />
              </Card>
            </div>
          ) : null}

          {effectiveTab === "security" ? (
            <Card
              title="Device Privacy & 4-Digit PIN Lock"
              description="Stored locally as a salted PBKDF2-SHA256 hash (legacy hashes upgrade on next unlock). Auto-locks after idle minutes; 5 wrong attempts trigger a 30s cooldown."
              actions={
                <Badge tone={pinEnabled ? "emerald" : "neutral"}>
                  <Shield className="h-3 w-3" />
                  {pinEnabled ? `Enabled (${idleMinutes}m)` : "Disabled"}
                </Badge>
              }
            >
              <form onSubmit={handleSavePin} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  {pinEnabled ? (
                    <Input
                      name="current-pin"
                      label="Current 4-Digit PIN"
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={4}
                      required
                      value={currentPin}
                      onChange={(e) =>
                        setCurrentPin(e.target.value.replace(/\D/g, ""))
                      }
                      placeholder="••••"
                    />
                  ) : null}
                  <Input
                    name="new-pin"
                    label={pinEnabled ? "New 4-Digit PIN" : "Set 4-Digit PIN"}
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
                    placeholder="••••"
                  />
                  <Input
                    label="Auto-Lock Idle Minutes"
                    type="number"
                    min={1}
                    max={120}
                    required
                    value={pinTimeout}
                    onChange={(e) => setPinTimeout(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  {pinEnabled ? (
                    <Button
                      type="button"
                      variant="danger"
                      loading={pinBusy}
                      onClick={() => void handleDisablePin()}
                    >
                      Disable PIN Lock
                    </Button>
                  ) : (
                    <div />
                  )}
                  <Button type="submit" loading={pinBusy}>
                    {pinEnabled ? "Update PIN" : "Enable PIN Lock"}
                  </Button>
                </div>
              </form>
            </Card>
          ) : null}

          {effectiveTab === "about" ? (
            <Card title={`About ${APP_NAME}`} description={APP_TAGLINE}>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-slate-500">Application</dt>
                  <dd className="font-medium">{APP_NAME}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Version</dt>
                  <dd className="font-medium">v{APP_VERSION}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Android Package ID</dt>
                  <dd className="font-mono text-xs">{ANDROID_PACKAGE_ID}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">License</dt>
                  <dd className="font-medium">MIT License</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-500">Engineering</dt>
                  <dd className="font-semibold text-indigo-500 dark:text-indigo-400">
                    Developed &amp; Engineered by {DEVELOPER_NAME}
                  </dd>
                  <dd className="mt-0.5 text-xs text-slate-500">{COPYRIGHT}</dd>
                </div>
              </dl>
            </Card>
          ) : null}
        </div>
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) =>
            setToasts((prev) => prev.filter((t) => t.id !== id))
          }
        />
      </AppShell>
    </RoleGuard>
  );
}
