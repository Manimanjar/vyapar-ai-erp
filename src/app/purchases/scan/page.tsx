"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import { calculateInvoiceTotals } from "@/lib/math/gstEngine";
import { compressImageFile } from "@/lib/media/compressImage";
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
        return {
          rowId: crypto.randomUUID(),
          productId: matchedProd?.id ?? null,
          name: it.name,
          batchNo: it.batchNo,
          expiryDate: it.expiryDate,
          hsnCode: it.hsnCode,
          qtyPacks: Math.max(1, it.qtyPacks || 1),
          freeQtyPacks: Math.max(0, it.freeQtyPacks || 0),
          mrp: String(it.mrp),
          purchaseRate: String(it.purchaseRate),
          saleRate: String(it.mrp),
          gstRate: String(it.gstRate),
          discountPercent: String(it.discountPercent),
          confidence: it.confidence,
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
    return calculateInvoiceTotals(
      rows.map((r) => ({
        qtyBase: Math.max(1, r.qtyPacks),
        unitRateBase: r.purchaseRate || "0",
        discountPercent: r.discountPercent || "0",
        gstRate: r.gstRate || "0",
        taxMode: "exclusive",
      })),
      shopState,
      supState
    );
  }, [rows, shop, selectedSupplier]);

  const handleCommitBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || rows.length === 0) return;
    if (!billNo.trim()) {
      pushToast("error", "Purchase bill number is required.");
      return;
    }

    const payload = {
      p_shop_id: shop.id,
      p_supplier_id: supplierId || null,
      p_bill_no: billNo.trim(),
      p_bill_total: Number(totals.grandTotal),
      p_items: rows.map((r) => ({
        product_id: r.productId,
        name: r.name.trim(),
        hsn_code: r.hsnCode.trim() || null,
        gst_rate: Number(r.gstRate || 0),
        tax_mode: "exclusive" as const,
        pack_unit: "PACK",
        loose_unit: "UNIT",
        conversion_factor: 1,
        batch_no: r.batchNo.trim() || "B001",
        expiry_date: r.expiryDate.trim() || null,
        mrp: Number(r.mrp || 0),
        purchase_rate: Number(r.purchaseRate || 0),
        sale_rate: Number(r.saleRate || r.mrp || 0),
        qty_packs: Math.max(1, r.qtyPacks),
        free_qty_base: Math.max(0, r.freeQtyPacks),
      })),
    };

    setCommitting(true);
    try {
      const supabase = getSupabaseClient();
      const isOnline =
        typeof window !== "undefined" ? window.navigator.onLine : true;

      if (isOnline && supabase) {
        const { error } = await supabase.rpc("commit_purchase_bill", payload);
        if (error) {
          pushToast("error", error.message);
          return;
        }
        await syncInventoryFromSupabase(shop.id);
        pushToast("success", `Purchase bill ${billNo} committed to inventory.`);
      } else {
        await syncEngine.enqueue("commit_purchase_bill", payload);
        pushToast("info", `Offline: Purchase bill ${billNo} queued for sync.`);
      }

      setBillNo("");
      setRows([]);
    } finally {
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
                                          productId: match?.id ?? r.productId,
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
                                          Number(e.target.value)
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
                                        freeQtyPacks: Math.max(
                                          0,
                                          Number(e.target.value)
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
