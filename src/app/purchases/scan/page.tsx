"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Plus,
  Settings,
  Trash2,
  Upload,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { QuickPartyModal } from "@/components/parties/QuickPartyModal";
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
  Tabs,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { calculateInvoiceTotals, toSafeNonNegativeInt } from "@/lib/math/gstEngine";
import { compressImageFile } from "@/lib/media/compressImage";
import { isValidIsoDate } from "@/lib/date/localDate";
import { offlineDb } from "@/lib/offline/db";
import { syncEngine } from "@/lib/offline/syncEngine";
import {
  listInventoryWithBatches,
  syncInventoryFromSupabase,
} from "@/lib/services/inventoryService";
import {
  listParties,
  syncPartiesFromSupabase,
} from "@/lib/services/partyService";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { Party, Product } from "@/types/database";

interface PurchaseRow {
  rowId: string;
  productId: string | null;
  name: string;
  batchNo: string;
  expiryDate: string;
  hsnCode: string;
  qtyPacks: number;
  freeQtyPacks: number;
  mrp: string;
  purchaseRate: string;
  saleRate: string;
  gstRate: string;
  discountPercent: string;
  confidence: number;
}

function createEmptyRow(): PurchaseRow {
  return {
    rowId: crypto.randomUUID(),
    productId: null,
    name: "",
    batchNo: "",
    expiryDate: "",
    hsnCode: "",
    qtyPacks: 1,
    freeQtyPacks: 0,
    mrp: "0",
    purchaseRate: "0",
    saleRate: "0",
    gstRate: "12",
    discountPercent: "0",
    confidence: 1,
  };
}

function safeInputNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function safeNonNegativeDecimal(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}

function decimalString(value: unknown, fallback: number): string {
  return String(safeNonNegativeDecimal(value, fallback));
}

function safeClampedDecimalString(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): string {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return String(fallback);
  return String(Math.min(max, Math.max(min, n)));
}

function isTransportFailure(err: unknown): boolean {
  const anyErr = err as { message?: string; code?: string } | null;
  if (anyErr?.code) return false;
  const msg = (anyErr?.message ?? (err instanceof Error ? err.message : "")).toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("offline") ||
    msg.includes("load failed") ||
    msg.includes("socket") ||
    msg.includes("fetch failed")
  );
}

export default function PurchaseScanPage() {
  const router = useRouter();
  const { shop, accessToken } = useAuth();

  const [tab, setTab] = useState<"ai" | "manual">("ai");
  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [supplierId, setSupplierId] = useState("");
  const [billNo, setBillNo] = useState("");
  const [rows, setRows] = useState<PurchaseRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [aiErrorBanner, setAiErrorBanner] = useState<string | null>(null);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const loadCache = useCallback(async () => {
    if (!shop) return;
    await Promise.all([
      syncInventoryFromSupabase(shop.id),
      syncPartiesFromSupabase(shop.id),
    ]);
    const [inv, sups] = await Promise.all([
      listInventoryWithBatches(shop.id),
      listParties(shop.id, "supplier"),
    ]);
    setProducts(inv.map((i) => i.product));
    setSuppliers(sups);
  }, [shop]);

  useEffect(() => {
    void loadCache();
  }, [loadCache]);

  const fuzzyMatchProduct = useCallback(
    (name: string): Product | null => {
      const q = name.trim().toLowerCase();
      if (!q) return null;
      return (
        products.find((p) => p.name.toLowerCase() === q) ??
        products.find((p) => p.name.toLowerCase().includes(q)) ??
        null
      );
    },
    [products]
  );

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !shop) return;

    setAiErrorBanner(null);
    setScanning(true);
    try {
      const compressed = await compressImageFile(file, {
        maxDimension: 1600,
        quality: 0.78,
        mimeType: "image/jpeg",
      });

      const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
      if (!baseUrl || !accessToken) {
        setAiErrorBanner(
          "Supabase authentication or Edge Function URL is not configured."
        );
        return;
      }

      const res = await fetch(`${baseUrl}/functions/v1/scan-bill`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          shop_id: shop.id,
          imageBase64: compressed.base64,
          mimeType: compressed.mimeType,
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        message?: string;
        supplierName?: string;
        supplierGstin?: string;
        invoiceNo?: string;
        items?: Array<{
          name: string;
          batchNo: string;
          expiryDate: string;
          hsnCode: string;
          qtyPacks: number;
          freeQtyPacks: number;
          mrp: number;
          purchaseRate: number;
          gstRate: number;
          discountPercent: number;
          confidence: number;
        }>;
      };

      if (!res.ok) {
        if (
          data.error === "MISSING_AI_KEY" ||
          data.error === "DAILY_SCAN_LIMIT_REACHED" ||
          res.status === 429
        ) {
          setAiErrorBanner(
            data.message ?? "AI key missing or daily scan quota reached."
          );
          return;
        }
        pushToast("error", data.message ?? data.error ?? "AI bill scan failed");
        return;
      }

      if (data.invoiceNo) setBillNo(data.invoiceNo);

      // Auto-match supplier by GSTIN or name
      const matchedSup =
        suppliers.find(
          (s) =>
            data.supplierGstin &&
            s.gstin?.toUpperCase() === data.supplierGstin.toUpperCase()
        ) ??
        suppliers.find(
          (s) =>
            data.supplierName &&
            s.name.toLowerCase().includes(data.supplierName.toLowerCase())
        );
      if (matchedSup) {
        setSupplierId(matchedSup.id);
      }

      const mappedRows: PurchaseRow[] = (data.items ?? []).map((it) => {
        const matchedProd = fuzzyMatchProduct(it.name);
        const mrp = safeNonNegativeDecimal(it.mrp, 0);
        return {
          rowId: crypto.randomUUID(),
          productId: matchedProd?.id ?? null,
          name: it.name ?? "",
          batchNo: it.batchNo ?? "",
          expiryDate: isValidIsoDate(it.expiryDate ?? "") ? it.expiryDate : "",
          hsnCode: it.hsnCode ?? "",
          qtyPacks: safeInputNumber(it.qtyPacks, 1, 1, 1_000_000),
          freeQtyPacks: safeInputNumber(it.freeQtyPacks, 0, 0, 1_000_000),
          mrp: String(mrp),
          purchaseRate: decimalString(it.purchaseRate, 0),
          saleRate: decimalString(it.mrp ?? it.purchaseRate, mrp),
          gstRate: String(safeNonNegativeDecimal(it.gstRate, 12)),
          discountPercent: String(
            safeNonNegativeDecimal(it.discountPercent, 0)
          ),
          confidence: Number.isFinite(it.confidence)
            ? Math.min(1, Math.max(0, it.confidence))
            : 1,
        };
      });

      setRows(mappedRows.length > 0 ? mappedRows : [createEmptyRow()]);
      pushToast(
        "success",
        `Extracted ${mappedRows.length} items. Review & commit below.`
      );
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to scan bill image"
      );
    } finally {
      setScanning(false);
    }
  };

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.id === supplierId) ?? null,
    [suppliers, supplierId]
  );

  const totals = useMemo(() => {
    const shopState = shop?.state_code ?? "27";
    const supState = selectedSupplier?.state_code ?? shopState;
    try {
      return calculateInvoiceTotals(
        rows.map((r) => ({
          qtyBase: Math.max(1, toSafeNonNegativeInt(r.qtyPacks) || 1),
          unitRateBase: safeClampedDecimalString(
            r.purchaseRate,
            0,
            0,
            99999999
          ),
          discountPercent: safeClampedDecimalString(
            r.discountPercent,
            0,
            0,
            100
          ),
          gstRate: safeClampedDecimalString(r.gstRate, 0, 0, 100),
          taxMode: "exclusive" as const,
        })),
        shopState,
        supState
      );
    } catch {
      // Malformed intermediate input must never crash the page during render.
      return {
        subtotal: "0.00",
        discountTotal: "0.00",
        billDiscountTotal: "0.00",
        cgstTotal: "0.00",
        sgstTotal: "0.00",
        igstTotal: "0.00",
        roundOff: "0.00",
        grandTotal: "0.00",
        lines: [],
      };
    }
  }, [rows, shop, selectedSupplier]);

  const committingRef = useRef(false);
  const attemptKeyRef = useRef<string | null>(null);

  // Any edit to the bill changes the payload, so a fresh retry must use a new
  // idempotency key instead of replaying the previous attempt's key.
  useEffect(() => {
    attemptKeyRef.current = null;
  }, [rows, billNo, supplierId, tab]);

  const projectQueuedPurchase = useCallback(
    async (
      shopId: string,
      items: Array<{
        product_id: string | null;
        batch_no: string;
        expiry_date: string | null;
        mrp: number;
        purchase_rate: number;
        sale_rate: number;
        qty_packs: number;
        free_qty_base: number;
        conversion_factor: number;
      }>
    ) => {
      const nowIso = new Date().toISOString();
      for (const item of items) {
        if (!item.product_id) continue;
        const product = products.find((p) => p.id === item.product_id);
        const conv = product?.conversion_factor ?? item.conversion_factor ?? 1;
        const addBase = item.qty_packs * conv + item.free_qty_base;
        if (addBase <= 0) continue;
        const siblings = await offlineDb.batches
          .where("shop_id")
          .equals(shopId)
          .toArray();
        const existing = siblings.find(
          (b) =>
            b.product_id === item.product_id &&
            b.batch_no.trim().toUpperCase() ===
              item.batch_no.trim().toUpperCase()
        );
        const merged = {
          id: existing?.id ?? crypto.randomUUID(),
          shop_id: shopId,
          product_id: item.product_id,
          batch_no: item.batch_no.trim(),
          expiry_date: item.expiry_date ?? existing?.expiry_date ?? null,
          mrp: item.mrp,
          purchase_rate: item.purchase_rate,
          sale_rate: item.sale_rate || item.mrp,
          qty_available_base: (existing?.qty_available_base ?? 0) + addBase,
          is_active: true,
          created_at: existing?.created_at ?? nowIso,
          updated_at: nowIso,
        };
        await offlineDb.batches.put(merged);
      }
    },
    [products]
  );

  const handleCommitBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || rows.length === 0) return;
    if (!billNo.trim()) {
      pushToast("error", "Purchase bill number is required.");
      return;
    }

    const items = [];
    for (let idx = 0; idx < rows.length; idx += 1) {
      const r = rows[idx];
      const name = r.name.trim();
      if (!name) {
        pushToast("error", `Row #${idx + 1}: item name is required.`);
        return;
      }
      const qtyPacks = toSafeNonNegativeInt(r.qtyPacks);
      if (qtyPacks < 1) {
        pushToast("error", `Row #${idx + 1}: quantity must be at least 1 pack.`);
        return;
      }
      const freePacks = toSafeNonNegativeInt(r.freeQtyPacks);
      const expiryDate = r.expiryDate.trim();
      if (expiryDate && !isValidIsoDate(expiryDate)) {
        pushToast(
          "error",
          `Row #${idx + 1}: expiry date must be a valid YYYY-MM-DD date.`
        );
        return;
      }
      const gstRate = Number(r.gstRate);
      const discountPercent = Number(r.discountPercent || 0);
      const mrp = Number(r.mrp || 0);
      const purchaseRate = Number(r.purchaseRate || 0);
      const saleRate = Number(r.saleRate || 0);
      if (
        !Number.isFinite(gstRate) ||
        gstRate < 0 ||
        gstRate > 100
      ) {
        pushToast("error", `Row #${idx + 1}: GST % must be between 0 and 100.`);
        return;
      }
      if (
        !Number.isFinite(discountPercent) ||
        discountPercent < 0 ||
        discountPercent > 100
      ) {
        pushToast(
          "error",
          `Row #${idx + 1}: discount % must be between 0 and 100.`
        );
        return;
      }
      if (
        !Number.isFinite(mrp) ||
        mrp < 0 ||
        !Number.isFinite(purchaseRate) ||
        purchaseRate < 0 ||
        !Number.isFinite(saleRate) ||
        saleRate < 0
      ) {
        pushToast(
          "error",
          `Row #${idx + 1}: rates must be valid non-negative numbers.`
        );
        return;
      }
      const linkedProduct = r.productId
        ? products.find((p) => p.id === r.productId)
        : undefined;
      const conversionFactor =
        linkedProduct && Number.isInteger(linkedProduct.conversion_factor)
          ? Math.max(1, linkedProduct.conversion_factor)
          : 1;
      // RPC expects free stock in base units while paid qty is sent in packs
      // and multiplied by the product's conversion factor server-side.
      const freeQtyBase = freePacks * conversionFactor;

      items.push({
        product_id: r.productId,
        name,
        hsn_code: r.hsnCode.trim() || null,
        gst_rate: gstRate,
        tax_mode: "exclusive" as const,
        pack_unit: linkedProduct?.pack_unit ?? "PACK",
        loose_unit: linkedProduct?.loose_unit ?? "UNIT",
        conversion_factor: conversionFactor,
        batch_no: r.batchNo.trim() || "B001",
        expiry_date: expiryDate || null,
        mrp,
        purchase_rate: purchaseRate,
        sale_rate: saleRate || mrp,
        qty_packs: qtyPacks,
        free_qty_base: freeQtyBase,
        discount_percent: Math.round(discountPercent * 100) / 100,
      });
    }

    const billTotal = Number(totals.grandTotal);
    if (!Number.isFinite(billTotal) || billTotal < 0) {
      pushToast("error", "Bill total is invalid. Check row rates and taxes.");
      return;
    }

    if (committingRef.current) return;
    if (!attemptKeyRef.current) {
      attemptKeyRef.current = crypto.randomUUID();
    }
    const idempotencyKey = attemptKeyRef.current;
    const payload = {
      p_shop_id: shop.id,
      p_supplier_id: supplierId || null,
      p_bill_no: billNo.trim(),
      p_bill_total: billTotal,
      p_idempotency_key: idempotencyKey,
      p_items: items,
    };

    committingRef.current = true;
    setCommitting(true);
    try {
      const supabase = getSupabaseClient();
      const isOnline =
        typeof window !== "undefined" ? window.navigator.onLine : true;
      let queued = false;

      if (isOnline && supabase) {
        try {
          const { error } = await supabase.rpc(
            "commit_purchase_bill",
            payload
          );
          if (error) {
            if (isTransportFailure(error)) {
              queued = true;
            } else {
              attemptKeyRef.current = null;
              pushToast("error", error.message);
              return;
            }
          }
        } catch (err) {
          if (isTransportFailure(err)) {
            queued = true;
          } else {
            attemptKeyRef.current = null;
            pushToast(
              "error",
              err instanceof Error ? err.message : "Failed to commit purchase bill"
            );
            return;
          }
        }

        if (!queued) {
          try {
            await syncInventoryFromSupabase(shop.id);
          } catch {
            // Posted bill remains committed even if cache refresh fails.
          }
          attemptKeyRef.current = null;
          await loadCache();
          pushToast("success", `Purchase bill ${billNo} committed to inventory.`);
          setBillNo("");
          setRows([]);
          return;
        }
      } else {
        queued = true;
      }

      if (queued) {
        // Recoverable local projection: merge stock into existing linked
        // products' batches so the inventory list reflects the queued bill
        // before sync; the stable idempotency key makes retries safe.
        await projectQueuedPurchase(shop.id, items);
        await syncEngine.enqueue(
          "commit_purchase_bill",
          payload,
          idempotencyKey
        );
        attemptKeyRef.current = null;
        await loadCache();
        pushToast(
          "info",
          `Offline: Purchase bill ${billNo} queued for sync.`
        );
        setBillNo("");
        setRows([]);
      }
    } finally {
      committingRef.current = false;
      setCommitting(false);
    }
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin", "staff"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              Purchase Entry &amp; AI Bill Scanner
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Scan supplier GST bills with BYOK Vision AI or enter purchases
              manually offline.
            </p>
          </div>

          <Tabs
            tabs={[
              { id: "ai", label: "AI Camera / Image Scan" },
              { id: "manual", label: "Manual Purchase Entry (₹0)" },
            ]}
            activeTab={tab}
            onChange={(id) => {
              setTab(id as "ai" | "manual");
              if (id === "manual" && rows.length === 0) {
                setRows([createEmptyRow()]);
              }
            }}
          />

          {tab === "ai" ? (
            <Card
              title="Upload or Capture Purchase Bill"
              description="Images are compressed client-side (1600px JPEG) before encrypted BYOK OCR."
            >
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500">
                  <Camera className="h-4 w-4" />
                  <span>{scanning ? "Scanning..." : "Capture Bill Photo"}</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    disabled={scanning}
                    onChange={(e) => void handleImageUpload(e)}
                    className="hidden"
                  />
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
                  <Upload className="h-4 w-4" />
                  <span>Upload Image</span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={scanning}
                    onChange={(e) => void handleImageUpload(e)}
                    className="hidden"
                  />
                </label>
              </div>

              {aiErrorBanner ? (
                <div className="mt-4 space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <p>{aiErrorBanner}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => router.push("/settings/")}
                    >
                      <Settings className="h-3.5 w-3.5" />
                      Configure Free AI Key in Settings
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setTab("manual");
                        if (rows.length === 0) setRows([createEmptyRow()]);
                      }}
                    >
                      Switch to Manual Entry
                    </Button>
                  </div>
                </div>
              ) : null}
            </Card>
          ) : null}

          <form onSubmit={handleCommitBill} className="space-y-4">
            <Card title="Supplier & Invoice Header">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="flex items-end gap-2 sm:col-span-2">
                  <div className="flex-1">
                    <Select
                      label="Supplier"
                      value={supplierId}
                      onChange={(e) => setSupplierId(e.target.value)}
                      options={[
                        { value: "", label: "Select Supplier (Optional)" },
                        ...suppliers.map((s) => ({
                          value: s.id,
                          label: `${s.name}${s.gstin ? ` (${s.gstin})` : ""}`,
                        })),
                      ]}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setSupplierModalOpen(true)}
                  >
                    + Create Supplier
                  </Button>
                </div>
                <Input
                  label="Supplier Bill / Invoice No"
                  required
                  value={billNo}
                  onChange={(e) => setBillNo(e.target.value)}
                  placeholder="PUR-2026-001"
                />
              </div>
            </Card>

            <Card
              title={`Verification Grid (${rows.length} items)`}
              description="Low-confidence (< 0.8) or missing fields are highlighted in amber."
              actions={
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setRows((prev) => [...prev, createEmptyRow()])}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Row
                </Button>
              }
            >
              {rows.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Scan a bill above or click &ldquo;Add Row&rdquo; to begin.
                </p>
              ) : (
                <div className="space-y-3">
                  {rows.map((row, idx) => {
                    const lowConf = row.confidence < 0.8;
                    return (
                      <div
                        key={row.rowId}
                        className={`space-y-2 rounded-xl border p-3 ${
                          lowConf
                            ? "border-amber-500/50 bg-amber-500/5"
                            : "border-slate-200 dark:border-slate-800"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-slate-400">
                              #{idx + 1}
                            </span>
                            {lowConf ? (
                              <Badge tone="amber">
                                Low Confidence ({Math.round(row.confidence * 100)}
                                %)
                              </Badge>
                            ) : null}
                            {row.productId ? (
                              <Badge tone="emerald">Linked Product</Badge>
                            ) : (
                              <Badge tone="indigo">Create New Product</Badge>
                            )}
                          </div>
                          <button
                            type="button"
                            aria-label="Remove row"
                            onClick={() =>
                              setRows((prev) =>
                                prev.filter((r) => r.rowId !== row.rowId)
                              )
                            }
                            className="rounded p-1 text-rose-400 hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-6">
                          <div className="sm:col-span-2">
                            <Input
                              label="Item Name"
                              required
                              value={row.name}
                              onChange={(e) => {
                                const val = e.target.value;
                                const match = fuzzyMatchProduct(val);
                                setRows((prev) =>
                                  prev.map((r) =>
                                    r.rowId === row.rowId
                                      ? {
                                          ...r,
                                          name: val,
                                          productId: match?.id ?? null,
                                        }
                                      : r
                                  )
                                );
                              }}
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <Select
                              label="Link Existing Product"
                              value={row.productId ?? ""}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((r) =>
                                    r.rowId === row.rowId
                                      ? {
                                          ...r,
                                          productId: e.target.value || null,
                                        }
                                      : r
                                  )
                                )
                              }
                              options={[
                                { value: "", label: "Create New Product" },
                                ...products.map((p) => ({
                                  value: p.id,
                                  label: p.name,
                                })),
                              ]}
                            />
                          </div>
                          <Input
                            label="Batch No"
                            required
                            value={row.batchNo}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, batchNo: e.target.value }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="Expiry"
                            type="date"
                            value={row.expiryDate}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, expiryDate: e.target.value }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="Qty (Packs)"
                            type="number"
                            min={1}
                            required
                            value={row.qtyPacks}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? {
                                        ...r,
                                        qtyPacks: Math.max(
                                          1,
                                          toSafeNonNegativeInt(e.target.value)
                                        ),
                                      }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="Free"
                            type="number"
                            min={0}
                            value={row.freeQtyPacks}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? {
                                        ...r,
                                        freeQtyPacks: toSafeNonNegativeInt(
                                          e.target.value
                                        ),
                                      }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="Purchase Rate"
                            type="number"
                            step="0.01"
                            min={0}
                            required
                            value={row.purchaseRate}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, purchaseRate: e.target.value }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="MRP"
                            type="number"
                            step="0.01"
                            min={0}
                            required
                            value={row.mrp}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, mrp: e.target.value }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="Sale Rate"
                            type="number"
                            step="0.01"
                            min={0}
                            required
                            value={row.saleRate}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, saleRate: e.target.value }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="GST %"
                            type="number"
                            min={0}
                            max={100}
                            value={row.gstRate}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? { ...r, gstRate: e.target.value }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            label="Discount %"
                            type="number"
                            min={0}
                            max={100}
                            step="0.01"
                            value={row.discountPercent}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) =>
                                  r.rowId === row.rowId
                                    ? {
                                        ...r,
                                        discountPercent: e.target.value,
                                      }
                                    : r
                                )
                              )
                            }
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {rows.length > 0 ? (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
                  <div className="text-xs text-slate-400">
                    Taxable: ₹{totals.subtotal} • GST: ₹
                    {(
                      Number(totals.cgstTotal) +
                      Number(totals.sgstTotal) +
                      Number(totals.igstTotal)
                    ).toFixed(2)}{" "}
                    •{" "}
                    <strong className="text-sm text-white">
                      Bill Total: ₹{totals.grandTotal}
                    </strong>
                  </div>
                  <Button type="submit" loading={committing}>
                    <CheckCircle2 className="h-4 w-4" />
                    Commit Purchase Bill
                  </Button>
                </div>
              ) : null}
            </Card>
          </form>
        </div>

        {shop ? (
          <QuickPartyModal
            open={supplierModalOpen}
            onClose={() => setSupplierModalOpen(false)}
            shopId={shop.id}
            defaultType="supplier"
            onCreated={(party) => {
              setSuppliers((prev) => [...prev, party]);
              setSupplierId(party.id);
              pushToast("success", `Supplier ${party.name} created.`);
            }}
          />
        ) : null}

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
