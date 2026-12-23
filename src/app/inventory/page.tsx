"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Camera,
  Download,
  Layers,
  Lock,
  Plus,
  Printer,
  Search,
  Upload,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { BarcodeLabelSheet } from "@/components/barcode/BarcodeLabel";
import { BarcodeScannerModal } from "@/components/barcode/BarcodeScannerModal";
import {
  getLabelBarcodeValue,
  resolveProductByBarcode,
} from "@/lib/barcode/looseBarcode";
import { CsvImportModal } from "@/components/inventory/CsvImportModal";
import { AppShell } from "@/components/layout/AppShell";
import { QuickPartyModal } from "@/components/parties/QuickPartyModal";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  Table,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { toLocalDateIso } from "@/lib/date/localDate";
import { useBarcodeScanner } from "@/hooks/useBarcodeScanner";
import { exportInventoryToCsv } from "@/lib/inventory/csv";
import { formatBaseUnits } from "@/lib/math/gstEngine";
import {
  addBatch,
  adjustBatchStock,
  getBatchExpiryStatus,
  listInventoryWithBatches,
  syncInventoryFromSupabase,
  upsertProduct,
  type InventoryProductSummary,
} from "@/lib/services/inventoryService";
import {
  listParties,
  syncPartiesFromSupabase,
} from "@/lib/services/partyService";
import { batchSchema, productSchema } from "@/lib/validators/inventory";
import type { Party, Product, TaxMode } from "@/types/database";

type FilterChip = "all" | "low_stock" | "expiring_90" | "expired" | "public_b2b";

export default function InventoryPage() {
  const { shop } = useAuth();
  const [items, setItems] = useState<InventoryProductSummary[]>([]);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterChip>("all");
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Scanners & Modals
  const [searchScanOpen, setSearchScanOpen] = useState(false);
  const [barcodeFieldScanOpen, setBarcodeFieldScanOpen] = useState(false);
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [labelTarget, setLabelTarget] =
    useState<InventoryProductSummary | null>(null);
  const [labelCopies, setLabelCopies] = useState("6");

  // Product Modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [pName, setPName] = useState("");
  const [pSku, setPSku] = useState("");
  const [pBarcode, setPBarcode] = useState("");
  const [pHsn, setPHsn] = useState("");
  const [pCategory, setPCategory] = useState("");
  const [pSalt, setPSalt] = useState("");
  const [pTaxMode, setPTaxMode] = useState<TaxMode>("inclusive");
  const [pGstRate, setPGstRate] = useState("12");
  const [pPackUnit, setPPackUnit] = useState("STRIP");
  const [pLooseUnit, setPLooseUnit] = useState("TAB");
  const [pConvFactor, setPConvFactor] = useState("10");
  const [pReorder, setPReorder] = useState("10");
  const [pSupplierId, setPSupplierId] = useState("");
  const [pPublicB2b, setPPublicB2b] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);

  // Batch Modal
  const [batchTarget, setBatchTarget] =
    useState<InventoryProductSummary | null>(null);
  const [bNo, setBNo] = useState("");
  const [bExpiry, setBExpiry] = useState("");
  const [bMrp, setBMrp] = useState("0");
  const [bPurchase, setBPurchase] = useState("0");
  const [bSale, setBSale] = useState("0");
  const [bQtyBase, setBQtyBase] = useState("0");
  const [savingBatch, setSavingBatch] = useState(false);

  // Stock Adjustment inside Batch Modal
  const [adjustBatchId, setAdjustBatchId] = useState<string | null>(null);
  const [adjustDelta, setAdjustDelta] = useState("0");
  const [adjustReason, setAdjustReason] = useState("");
  const [adjusting, setAdjusting] = useState(false);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const loadData = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    try {
      await Promise.all([
        syncInventoryFromSupabase(shop.id),
        syncPartiesFromSupabase(shop.id),
      ]);
      const [inv, sups] = await Promise.all([
        listInventoryWithBatches(shop.id),
        listParties(shop.id, "supplier"),
      ]);
      setItems(inv);
      setSuppliers(sups);
    } finally {
      setLoading(false);
    }
  }, [shop]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Keep batchTarget refreshed when items reload
  useEffect(() => {
    if (!batchTarget) return;
    const fresh = items.find((i) => i.product.id === batchTarget.product.id);
    if (fresh) {
      setBatchTarget(fresh);
    }
  }, [items, batchTarget]);

  const handleBarcodeMatch = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim();
      setSearch(code);
      const found = resolveProductByBarcode(
        items.map((i) => i.product),
        code
      );
      const exact = found
        ? items.find((i) => i.product.id === found.id)
        : undefined;
      if (exact) {
        setBatchTarget(exact);
        pushToast("info", `Scanned: ${exact.product.name}`);
      } else {
        pushToast("info", `Filtered by barcode: ${code}`);
      }
    },
    [items, pushToast]
  );

  useBarcodeScanner({
    enabled:
      !productModalOpen &&
      !batchTarget &&
      !csvModalOpen &&
      !labelTarget &&
      !supplierModalOpen &&
      !searchScanOpen &&
      !barcodeFieldScanOpen,
    onScan: handleBarcodeMatch,
  });

  const openNewProductModal = () => {
    setEditingProduct(null);
    setPName("");
    setPSku("");
    setPBarcode("");
    setPHsn("");
    setPCategory("");
    setPSalt("");
    setPTaxMode("inclusive");
    setPGstRate("12");
    setPPackUnit("STRIP");
    setPLooseUnit("TAB");
    setPConvFactor("10");
    setPReorder("10");
    setPSupplierId("");
    setPPublicB2b(false);
    setProductModalOpen(true);
  };

  const openEditProductModal = (prod: Product) => {
    setEditingProduct(prod);
    setPName(prod.name);
    setPSku(prod.sku ?? "");
    setPBarcode(prod.barcode ?? "");
    setPHsn(prod.hsn_code ?? "");
    setPCategory(prod.category ?? "");
    setPSalt(prod.salt_composition ?? "");
    setPTaxMode(prod.tax_mode);
    setPGstRate(String(prod.gst_rate));
    setPPackUnit(prod.pack_unit);
    setPLooseUnit(prod.loose_unit);
    setPConvFactor(String(prod.conversion_factor));
    setPReorder(String(prod.reorder_level_base));
    setPSupplierId(prod.preferred_supplier_id ?? "");
    setPPublicB2b(prod.is_public_catalog);
    setProductModalOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop) return;

    const parsed = productSchema.safeParse({
      name: pName,
      sku: pSku || null,
      barcode: pBarcode || null,
      hsn_code: pHsn || null,
      category: pCategory || null,
      salt_composition: pSalt || null,
      tax_mode: pTaxMode,
      gst_rate: Number(pGstRate),
      pack_unit: pPackUnit,
      loose_unit: pLooseUnit,
      conversion_factor: Number(pConvFactor),
      reorder_level_base: Number(pReorder),
      preferred_supplier_id: pSupplierId || null,
      is_public_catalog: pPublicB2b,
    });

    if (!parsed.success) {
      pushToast("error", parsed.error.issues[0]?.message ?? "Invalid product");
      return;
    }

    setSavingProduct(true);
    try {
      await upsertProduct(shop.id, parsed.data, editingProduct?.id);
      const fresh = await listInventoryWithBatches(shop.id);
      setItems(fresh);
      setProductModalOpen(false);
      pushToast(
        "success",
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "Product saved offline — queued for sync."
          : "Product saved."
      );
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to save product"
      );
    } finally {
      setSavingProduct(false);
    }
  };

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || !batchTarget) return;

    const parsed = batchSchema.safeParse({
      product_id: batchTarget.product.id,
      batch_no: bNo,
      expiry_date: bExpiry || null,
      mrp: Number(bMrp),
      purchase_rate: Number(bPurchase),
      sale_rate: Number(bSale),
      qty_available_base: Number(bQtyBase),
      is_active: true,
    });

    if (!parsed.success) {
      pushToast("error", parsed.error.issues[0]?.message ?? "Invalid batch");
      return;
    }

    setSavingBatch(true);
    try {
      await addBatch(shop.id, parsed.data);
      const fresh = await listInventoryWithBatches(shop.id);
      setItems(fresh);
      setBNo("");
      setBExpiry("");
      setBQtyBase("0");
      pushToast(
        "success",
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "Batch saved offline — queued for sync."
          : "Batch added."
      );
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to add batch"
      );
    } finally {
      setSavingBatch(false);
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || !adjustBatchId) return;

    const delta = Number(adjustDelta);
    if (!Number.isInteger(delta) || delta === 0) {
      pushToast("error", "Delta must be a non-zero integer.");
      return;
    }
    if (adjustReason.trim().length < 2) {
      pushToast("error", "Adjustment reason is required.");
      return;
    }

    setAdjusting(true);
    try {
      await adjustBatchStock(shop.id, adjustBatchId, delta, adjustReason);
      const fresh = await listInventoryWithBatches(shop.id);
      setItems(fresh);
      setAdjustBatchId(null);
      setAdjustDelta("0");
      setAdjustReason("");
      pushToast("success", "Batch stock adjusted & audited.");
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Stock adjustment failed"
      );
    } finally {
      setAdjusting(false);
    }
  };

  const handleExportCsv = () => {
    const csv = exportInventoryToCsv(items);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `vyapar-inventory-${toLocalDateIso()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    pushToast("success", "Inventory exported to CSV.");
  };

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      const matchesSearch =
        q === "" ||
        item.product.name.toLowerCase().includes(q) ||
        (item.product.sku?.toLowerCase().includes(q) ?? false) ||
        (item.product.barcode?.toLowerCase().includes(q) ?? false) ||
        getLabelBarcodeValue(item.product).toLowerCase().includes(q) ||
        (item.product.salt_composition?.toLowerCase().includes(q) ?? false);

      if (!matchesSearch) return false;

      if (filter === "low_stock") return item.isLowStock;
      if (filter === "expired") return item.totalExpiredQtyBase > 0;
      if (filter === "expiring_90") {
        return (
          item.expiryStatus === "EXPIRING_30" ||
          item.expiryStatus === "EXPIRING_60" ||
          item.expiryStatus === "EXPIRING_90"
        );
      }
      if (filter === "public_b2b") return item.product.is_public_catalog;
      return true;
    });
  }, [items, search, filter]);

  return (
    <RoleGuard allowedRoles={["owner", "admin", "staff"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Smart FEFO Inventory
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Manage products, packs &amp; loose units, FEFO expiry batches,
                and CSV bulk import.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleExportCsv}
              >
                <Download className="h-4 w-4" />
                Export CSV
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setCsvModalOpen(true)}
              >
                <Upload className="h-4 w-4" />
                Import CSV
              </Button>
              <Button type="button" size="sm" onClick={openNewProductModal}>
                <Plus className="h-4 w-4" />
                Add Product
              </Button>
            </div>
          </div>

          <Card>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by name, SKU, barcode, or salt..."
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setSearchScanOpen(true)}
                >
                  <Camera className="h-4 w-4" />
                  Camera Scan
                </Button>
              </div>

              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["all", "All"],
                    ["low_stock", "Low Stock"],
                    ["expiring_90", "Expiring ≤ 90d"],
                    ["expired", "Expired"],
                    ["public_b2b", "Public B2B"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                      filter === key
                        ? "border-indigo-500 bg-indigo-600 text-white"
                        : "border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </Card>

          {loading ? (
            <Card>
              <p className="text-sm text-slate-400">Loading inventory...</p>
            </Card>
          ) : (
            <Table
              rows={filteredItems}
              rowKey={(row) => row.product.id}
              emptyMessage="No inventory products match the current filter."
              columns={[
                {
                  key: "product",
                  header: "Product",
                  render: (row) => (
                    <div>
                      <p className="font-medium">{row.product.name}</p>
                      <p className="text-xs text-slate-500">
                        {row.product.sku ?? "No SKU"} • GST{" "}
                        {row.product.gst_rate}% ({row.product.tax_mode})
                      </p>
                    </div>
                  ),
                },
                {
                  key: "stock",
                  header: "Valid Stock",
                  render: (row) => (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">
                        {formatBaseUnits(
                          row.totalValidQtyBase,
                          row.product.conversion_factor,
                          row.product.pack_unit,
                          row.product.loose_unit
                        )}
                      </span>
                      {row.isLowStock ? (
                        <Badge tone="amber">LOW</Badge>
                      ) : null}
                      {row.totalExpiredQtyBase > 0 ? (
                        <Badge tone="rose">
                          {row.totalExpiredQtyBase} Expired
                        </Badge>
                      ) : null}
                    </div>
                  ),
                },
                {
                  key: "fefo",
                  header: "Nearest FEFO",
                  render: (row) =>
                    row.nearestValidBatch ? (
                      <div className="text-xs">
                        <p className="font-medium">
                          {row.nearestValidBatch.expiry_date ?? "No Expiry"}
                        </p>
                        <p className="text-slate-500">
                          Batch {row.nearestValidBatch.batch_no}
                        </p>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-500">—</span>
                    ),
                },
                {
                  key: "rates",
                  header: "MRP / Sale",
                  render: (row) =>
                    row.nearestValidBatch ? (
                      <span className="text-xs">
                        ₹{row.nearestValidBatch.mrp.toFixed(2)} /{" "}
                        <strong>
                          ₹{row.nearestValidBatch.sale_rate.toFixed(2)}
                        </strong>
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500">—</span>
                    ),
                },
                {
                  key: "actions",
                  header: "Actions",
                  align: "right",
                  render: (row) => (
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => setBatchTarget(row)}
                      >
                        <Layers className="h-3.5 w-3.5" />
                        Batches ({row.batches.length})
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setLabelCopies("6");
                          setLabelTarget(row);
                        }}
                      >
                        <Printer className="h-3.5 w-3.5" />
                        Label
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => openEditProductModal(row.product)}
                      >
                        Edit
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          )}
        </div>

        {/* Add/Edit Product Modal */}
        <Modal
          open={productModalOpen}
          onClose={() => setProductModalOpen(false)}
          title={editingProduct ? "Edit Product" : "Add Product"}
        >
          <form onSubmit={handleSaveProduct} className="space-y-3">
            <Input
              label="Product Name"
              required
              value={pName}
              onChange={(e) => setPName(e.target.value)}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="SKU"
                value={pSku}
                onChange={(e) => setPSku(e.target.value)}
              />
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Barcode"
                    value={pBarcode}
                    onChange={(e) => setPBarcode(e.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setBarcodeFieldScanOpen(true)}
                >
                  <Camera className="h-4 w-4" />
                </Button>
              </div>
              <p className="text-[11px] text-slate-400 sm:col-span-2">
                Leave barcode blank for loose items — a stable in-store
                Code-39 code is generated for printing labels and scanning at
                billing.
              </p>
              <Input
                label="HSN Code"
                value={pHsn}
                onChange={(e) => setPHsn(e.target.value)}
              />
              <Input
                label="Category"
                value={pCategory}
                onChange={(e) => setPCategory(e.target.value)}
              />
              <Input
                label="Salt / Composition"
                value={pSalt}
                onChange={(e) => setPSalt(e.target.value)}
              />
              <Select
                label="Tax Mode"
                value={pTaxMode}
                onChange={(e) => setPTaxMode(e.target.value as TaxMode)}
                options={[
                  { value: "inclusive", label: "GST Inclusive" },
                  { value: "exclusive", label: "GST Exclusive" },
                ]}
              />
              <Select
                label="GST Rate (%)"
                value={pGstRate}
                onChange={(e) => setPGstRate(e.target.value)}
                options={[
                  { value: "0", label: "0%" },
                  { value: "5", label: "5%" },
                  { value: "12", label: "12%" },
                  { value: "18", label: "18%" },
                  { value: "28", label: "28%" },
                ]}
              />
              <Input
                label="Conversion Factor (Loose per Pack)"
                type="number"
                min={1}
                required
                value={pConvFactor}
                onChange={(e) => setPConvFactor(e.target.value)}
              />
              <Input
                label="Pack Unit"
                required
                value={pPackUnit}
                onChange={(e) => setPPackUnit(e.target.value)}
              />
              <Input
                label="Loose Unit"
                required
                value={pLooseUnit}
                onChange={(e) => setPLooseUnit(e.target.value)}
              />
              <Input
                label="Reorder Level (Base Units)"
                type="number"
                min={0}
                value={pReorder}
                onChange={(e) => setPReorder(e.target.value)}
              />
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Select
                    label="Preferred Supplier"
                    value={pSupplierId}
                    onChange={(e) => setPSupplierId(e.target.value)}
                    options={[
                      { value: "", label: "None" },
                      ...suppliers.map((s) => ({
                        value: s.id,
                        label: s.name,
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
                  + New
                </Button>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={pPublicB2b}
                onChange={(e) => setPPublicB2b(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              <span>Expose in Public B2B Catalog</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setProductModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={savingProduct}>
                Save Product
              </Button>
            </div>
          </form>
        </Modal>

        {/* FEFO Batch & Stock Adjustment Modal */}
        <Modal
          open={Boolean(batchTarget)}
          onClose={() => {
            setBatchTarget(null);
            setAdjustBatchId(null);
          }}
          title={
            batchTarget ? `FEFO Batches — ${batchTarget.product.name}` : "Batches"
          }
        >
          {batchTarget ? (
            <div className="space-y-4">
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {batchTarget.batches.length === 0 ? (
                  <p className="text-xs text-slate-400">No batches yet.</p>
                ) : (
                  batchTarget.batches.map((b) => {
                    const status = getBatchExpiryStatus(b.expiry_date);
                    const isExpired = status === "EXPIRED";
                    return (
                      <div
                        key={b.id}
                        className={`rounded-xl border p-3 text-xs ${
                          isExpired
                            ? "border-rose-500/40 bg-rose-950/30"
                            : "border-slate-800 bg-slate-900/60"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold text-white">
                              Batch {b.batch_no} • Qty:{" "}
                              {formatBaseUnits(
                                b.qty_available_base,
                                batchTarget.product.conversion_factor,
                                batchTarget.product.pack_unit,
                                batchTarget.product.loose_unit
                              )}
                            </p>
                            <p className="text-slate-400">
                              Exp: {b.expiry_date ?? "N/A"} • MRP ₹
                              {b.mrp.toFixed(2)} • Sale ₹{b.sale_rate.toFixed(2)}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            {isExpired ? (
                              <Badge tone="rose">
                                <Lock className="h-3 w-3" />
                                Blocked from Billing
                              </Badge>
                            ) : (
                              <Badge
                                tone={
                                  status === "HEALTHY" ? "emerald" : "amber"
                                }
                              >
                                {status}
                              </Badge>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={() => setAdjustBatchId(b.id)}
                            >
                              Adjust
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {adjustBatchId ? (
                <form
                  onSubmit={handleAdjustStock}
                  className="space-y-3 rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-3"
                >
                  <p className="text-xs font-semibold text-indigo-300">
                    Audit Stock Adjustment (Base Units)
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      label="Delta (+/- base units)"
                      type="number"
                      required
                      value={adjustDelta}
                      onChange={(e) => setAdjustDelta(e.target.value)}
                    />
                    <Input
                      label="Reason"
                      required
                      value={adjustReason}
                      onChange={(e) => setAdjustReason(e.target.value)}
                      placeholder="Damaged / Audit count"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setAdjustBatchId(null)}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" loading={adjusting}>
                      Commit Adjustment
                    </Button>
                  </div>
                </form>
              ) : null}

              <form
                onSubmit={handleAddBatch}
                className="space-y-3 border-t border-slate-800 pt-3"
              >
                <p className="text-xs font-semibold text-slate-300">
                  Add New Batch
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Input
                    label="Batch No"
                    required
                    value={bNo}
                    onChange={(e) => setBNo(e.target.value)}
                  />
                  <Input
                    label="Expiry Date"
                    type="date"
                    value={bExpiry}
                    onChange={(e) => setBExpiry(e.target.value)}
                  />
                  <Input
                    label="Qty (Base Units)"
                    type="number"
                    min={0}
                    required
                    value={bQtyBase}
                    onChange={(e) => setBQtyBase(e.target.value)}
                  />
                  <Input
                    label="MRP (₹)"
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={bMrp}
                    onChange={(e) => setBMrp(e.target.value)}
                  />
                  <Input
                    label="Purchase Rate (₹)"
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={bPurchase}
                    onChange={(e) => setBPurchase(e.target.value)}
                  />
                  <Input
                    label="Sale Rate (₹)"
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={bSale}
                    onChange={(e) => setBSale(e.target.value)}
                  />
                </div>
                <div className="flex justify-end">
                  <Button type="submit" size="sm" loading={savingBatch}>
                    Add Batch
                  </Button>
                </div>
              </form>
            </div>
          ) : null}
        </Modal>

        <Modal
          open={Boolean(labelTarget)}
          onClose={() => setLabelTarget(null)}
          title={
            labelTarget
              ? `Print Labels — ${labelTarget.product.name}`
              : "Print Labels"
          }
          footer={
            <Button
              type="button"
              variant="ghost"
              onClick={() => setLabelTarget(null)}
            >
              Cancel
            </Button>
          }
        >
          {labelTarget ? (
            <div className="space-y-4">
              <div className="no-print flex flex-wrap items-end gap-3">
                <div className="w-28">
                  <Input
                    label="Copies"
                    type="number"
                    min={1}
                    max={48}
                    value={labelCopies}
                    onChange={(e) => setLabelCopies(e.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  onClick={() => window.print()}
                  disabled={
                    !Number.isFinite(Number(labelCopies)) ||
                    Number(labelCopies) < 1
                  }
                >
                  <Printer className="h-4 w-4" />
                  Print Label Sheet
                </Button>
              </div>
              <p className="no-print rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-300">
                Code:{" "}
                <span className="font-mono">
                  {getLabelBarcodeValue(labelTarget.product)}
                </span>
                {labelTarget.product.barcode
                  ? " (manufacturer barcode)"
                  : " (auto-generated loose item code)"}
              </p>
              <BarcodeLabelSheet
                productName={labelTarget.product.name}
                code={getLabelBarcodeValue(labelTarget.product)}
                unitLabel={
                  labelTarget.product.conversion_factor > 1
                    ? `1 ${labelTarget.product.pack_unit} = ${labelTarget.product.conversion_factor} ${labelTarget.product.loose_unit}`
                    : labelTarget.product.loose_unit
                }
                priceLabel={
                  labelTarget.nearestValidBatch
                    ? `MRP ₹${labelTarget.nearestValidBatch.mrp.toFixed(2)}`
                    : undefined
                }
                copies={Number(labelCopies) || 1}
              />
            </div>
          ) : null}
        </Modal>

        <BarcodeScannerModal
          open={searchScanOpen}
          onClose={() => setSearchScanOpen(false)}
          onDetected={handleBarcodeMatch}
          title="Scan Inventory Barcode"
        />

        <BarcodeScannerModal
          open={barcodeFieldScanOpen}
          onClose={() => setBarcodeFieldScanOpen(false)}
          onDetected={(code) => setPBarcode(code)}
          title="Scan Product Barcode"
        />

        {shop ? (
          <>
            <QuickPartyModal
              open={supplierModalOpen}
              onClose={() => setSupplierModalOpen(false)}
              shopId={shop.id}
              defaultType="supplier"
              onCreated={(party) => {
                setSuppliers((prev) => [...prev, party]);
                setPSupplierId(party.id);
                pushToast("success", `Supplier ${party.name} added.`);
              }}
            />

            <CsvImportModal
              open={csvModalOpen}
              onClose={() => setCsvModalOpen(false)}
              shopId={shop.id}
              onImported={async () => {
                const fresh = await listInventoryWithBatches(shop.id);
                setItems(fresh);
                pushToast("success", "CSV inventory imported.");
              }}
            />
          </>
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
