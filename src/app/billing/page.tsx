"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import {
  AlertTriangle,
  Bluetooth,
  Camera,
  CheckCircle2,
  FileDown,
  MessageCircle,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Trash2,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { BarcodeScannerModal } from "@/components/barcode/BarcodeScannerModal";
import { ThermalReceipt } from "@/components/invoice/ThermalReceipt";
import { AppShell } from "@/components/layout/AppShell";
import { QuickPartyModal } from "@/components/parties/QuickPartyModal";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { useBarcodeScanner } from "@/hooks/useBarcodeScanner";
import {
  calculateInvoiceTotals,
  getIndianFYCode,
  toBaseUnits,
} from "@/lib/math/gstEngine";
import {
  buildWhatsAppReceiptUrl,
  submitSaleInvoice,
  type SubmitInvoiceOutcome,
} from "@/lib/services/billingService";
import { downloadGstInvoicePdf } from "@/lib/invoice/pdfGenerator";
import { buildUpiUri } from "@/lib/invoice/upiQr";
import {
  isWebBluetoothSupported,
  printEscPosOverBluetooth,
} from "@/lib/printer/bluetoothPrinter";
import { buildEscPosReceipt } from "@/lib/printer/escpos";
import {
  getBatchExpiryStatus,
  listInventoryWithBatches,
  syncInventoryFromSupabase,
  type InventoryProductSummary,
} from "@/lib/services/inventoryService";
import {
  listParties,
  syncPartiesFromSupabase,
} from "@/lib/services/partyService";
import type { Batch, Party, PaymentMode, Product } from "@/types/database";

interface CartLine {
  product: Product;
  validBatches: Batch[];
  batchId: string;
  packs: number;
  loose: number;
  freeBase: number;
  unitRateBase: string;
  discountPercent: string;
}

interface PendingOrderDraft {
  sourceOrderId?: string;
  partyId?: string | null;
  customerName?: string;
  items: Array<{ product_id: string; qty_base: number }>;
}

export default function BillingPage() {
  const router = useRouter();
  const { shop } = useAuth();

  const [inventory, setInventory] = useState<InventoryProductSummary[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("cash");
  const [amountPaidInput, setAmountPaidInput] = useState("");
  const [splitCash, setSplitCash] = useState("0");
  const [splitUpi, setSplitUpi] = useState("0");
  const [splitCard, setSplitCard] = useState("0");
  const [splitCredit, setSplitCredit] = useState("0");
  const [sourceOrderId, setSourceOrderId] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    crypto.randomUUID()
  );

  const [scannerOpen, setScannerOpen] = useState(false);
  const [partyModalOpen, setPartyModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<SubmitInvoiceOutcome | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const loadData = useCallback(async () => {
    if (!shop) return;
    await Promise.all([
      syncInventoryFromSupabase(shop.id),
      syncPartiesFromSupabase(shop.id),
    ]);
    const [inv, partyList] = await Promise.all([
      listInventoryWithBatches(shop.id),
      listParties(shop.id, "customer"),
    ]);
    setInventory(inv);
    setParties(partyList);
  }, [shop]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const addProductToCart = useCallback(
    (summary: InventoryProductSummary, initialQtyBase?: number) => {
      const validBatches = summary.batches.filter(
        (b) =>
          b.is_active &&
          b.qty_available_base > 0 &&
          getBatchExpiryStatus(b.expiry_date) !== "EXPIRED"
      );

      if (validBatches.length === 0) {
        pushToast(
          "error",
          `No valid non-expired stock available for ${summary.product.name}.`
        );
        return;
      }

      const firstBatch = validBatches[0];
      if (!firstBatch) return;

      setCart((prev) => {
        const existingIdx = prev.findIndex(
          (l) => l.product.id === summary.product.id
        );
        if (existingIdx >= 0) {
          return prev.map((line, idx) =>
            idx === existingIdx
              ? { ...line, loose: line.loose + (initialQtyBase ?? 1) }
              : line
          );
        }

        const conv = summary.product.conversion_factor;
        const qty = initialQtyBase ?? 1;
        const packs = conv > 1 ? Math.floor(qty / conv) : 0;
        const loose = conv > 1 ? qty % conv : qty;

        return [
          ...prev,
          {
            product: summary.product,
            validBatches,
            batchId: firstBatch.id,
            packs,
            loose,
            freeBase: 0,
            unitRateBase: String(firstBatch.sale_rate),
            discountPercent: "0",
          },
        ];
      });
    },
    [pushToast]
  );

  // Order-to-Bill Handoff via sessionStorage
  useEffect(() => {
    if (inventory.length === 0 || typeof window === "undefined") return;
    const raw = window.sessionStorage.getItem("vyapar_pending_order_draft");
    if (!raw) return;

    try {
      const draft = JSON.parse(raw) as PendingOrderDraft;
      window.sessionStorage.removeItem("vyapar_pending_order_draft");
      if (draft.sourceOrderId) {
        setSourceOrderId(draft.sourceOrderId);
      }
      if (draft.partyId) {
        setSelectedPartyId(draft.partyId);
      }
      for (const item of draft.items ?? []) {
        const match = inventory.find((i) => i.product.id === item.product_id);
        if (match) {
          addProductToCart(match, item.qty_base);
        }
      }
      pushToast("info", "Loaded order items into POS billing cart.");
    } catch {
      window.sessionStorage.removeItem("vyapar_pending_order_draft");
    }
  }, [inventory, addProductToCart, pushToast]);

  const handleBarcodeScan = useCallback(
    (code: string) => {
      const match = inventory.find(
        (i) => i.product.barcode === code || i.product.sku === code
      );
      if (!match) {
        pushToast("error", `No product found for barcode "${code}".`);
        return;
      }
      addProductToCart(match, 1);
      pushToast("success", `Added ${match.product.name} to cart.`);
    },
    [inventory, addProductToCart, pushToast]
  );

  useBarcodeScanner({
    enabled: !scannerOpen && !partyModalOpen && !outcome,
    onScan: handleBarcodeScan,
  });

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === selectedPartyId) ?? null,
    [parties, selectedPartyId]
  );

  const totals = useMemo(() => {
    const shopState = shop?.state_code ?? "27";
    const partyState = selectedParty?.state_code ?? shopState;
    const lineInputs = cart.map((line) => ({
      qtyBase: Math.max(
        1,
        toBaseUnits(line.packs, line.loose, line.product.conversion_factor)
      ),
      freeQtyBase: line.freeBase,
      unitRateBase: line.unitRateBase || "0",
      discountPercent: line.discountPercent || "0",
      gstRate: line.product.gst_rate,
      taxMode: line.product.tax_mode,
    }));
    return calculateInvoiceTotals(lineInputs, shopState, partyState);
  }, [cart, shop, selectedParty]);

  const effectiveAmountPaid = useMemo(() => {
    if (paymentMode === "credit") return new Decimal(0);
    if (paymentMode === "split") {
      return new Decimal(splitCash || 0)
        .plus(splitUpi || 0)
        .plus(splitCard || 0);
    }
    if (amountPaidInput.trim() === "") {
      return new Decimal(totals.grandTotal);
    }
    return new Decimal(amountPaidInput || 0);
  }, [paymentMode, amountPaidInput, splitCash, splitUpi, splitCard, totals.grandTotal]);

  const splitMatchesTotal = useMemo(() => {
    if (paymentMode !== "split") return true;
    const sum = new Decimal(splitCash || 0)
      .plus(splitUpi || 0)
      .plus(splitCard || 0)
      .plus(splitCredit || 0);
    return sum.toFixed(2) === totals.grandTotal;
  }, [paymentMode, splitCash, splitUpi, splitCard, splitCredit, totals.grandTotal]);

  const creditLimitExceeded = useMemo(() => {
    if (!selectedParty || selectedParty.credit_limit <= 0) return false;
    const unpaid = new Decimal(totals.grandTotal).minus(effectiveAmountPaid);
    if (unpaid.lte(0)) return false;
    return new Decimal(selectedParty.current_balance)
      .plus(unpaid)
      .gt(selectedParty.credit_limit);
  }, [selectedParty, totals.grandTotal, effectiveAmountPaid]);

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return inventory.slice(0, 8);
    return inventory
      .filter(
        (i) =>
          i.product.name.toLowerCase().includes(q) ||
          (i.product.barcode?.toLowerCase().includes(q) ?? false) ||
          (i.product.sku?.toLowerCase().includes(q) ?? false) ||
          (i.product.salt_composition?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 12);
  }, [inventory, search]);

  const handleCheckout = async () => {
    if (!shop || cart.length === 0) return;
    if (!splitMatchesTotal) {
      pushToast(
        "error",
        `Split payment components must equal ₹${totals.grandTotal}.`
      );
      return;
    }

    const today = new Date();
    const invoiceDate = today.toISOString().slice(0, 10);
    const fyCode = getIndianFYCode(today);

    setSubmitting(true);
    try {
      const result = await submitSaleInvoice(
        {
          p_shop_id: shop.id,
          p_idempotency_key: idempotencyKey,
          p_draft_client_id: null,
          p_party_id: selectedParty?.id ?? null,
          p_party_name: selectedParty?.name ?? "Walk-in Cash",
          p_party_gstin: selectedParty?.gstin ?? null,
          p_party_state_code: selectedParty?.state_code ?? shop.state_code,
          p_invoice_date: invoiceDate,
          p_fy_code: fyCode,
          p_payment_mode: paymentMode,
          p_amount_paid: Number(effectiveAmountPaid.toFixed(2)),
          p_round_off: Number(totals.roundOff),
          p_items: cart.map((line) => ({
            product_id: line.product.id,
            batch_id: line.batchId,
            qty_base: Math.max(
              1,
              toBaseUnits(line.packs, line.loose, line.product.conversion_factor)
            ),
            free_qty_base: line.freeBase,
            unit_rate_base: Number(line.unitRateBase || 0),
            discount_percent: Number(line.discountPercent || 0),
          })),
        },
        Number(totals.grandTotal),
        typeof window !== "undefined" ? window.navigator.onLine : true,
        sourceOrderId
      );

      setOutcome(result);
      await loadData();
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to post invoice"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleNewBill = () => {
    setCart([]);
    setSelectedPartyId("");
    setPaymentMode("cash");
    setAmountPaidInput("");
    setSplitCash("0");
    setSplitUpi("0");
    setSplitCard("0");
    setSplitCredit("0");
    setSourceOrderId(null);
    setIdempotencyKey(crypto.randomUUID());
    setOutcome(null);
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin", "cashier"]}>
      <AppShell>
        <div className="mx-auto grid max-w-7xl gap-6 lg:grid-cols-12">
          {/* Left: Item Search & Cart */}
          <div className="space-y-4 lg:col-span-8">
            <Card>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search item by name, barcode, SKU, or salt..."
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setScannerOpen(true)}
                >
                  <Camera className="h-4 w-4" />
                  Scan Barcode
                </Button>
              </div>

              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {searchResults.map((item) => (
                  <button
                    key={item.product.id}
                    type="button"
                    onClick={() => addProductToCart(item, 1)}
                    className="flex items-center justify-between rounded-xl border border-slate-200 p-2.5 text-left transition hover:border-indigo-500 dark:border-slate-800 dark:hover:border-indigo-500"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {item.product.name}
                      </p>
                      <p className="text-xs text-slate-500">
                        Avail: {item.totalValidQtyBase} {item.product.loose_unit}
                        {item.nearestValidBatch
                          ? ` • ₹${item.nearestValidBatch.sale_rate.toFixed(2)}`
                          : ""}
                      </p>
                    </div>
                    <Plus className="h-4 w-4 shrink-0 text-indigo-400" />
                  </button>
                ))}
              </div>
            </Card>

            <Card
              title={`Billing Cart (${cart.length} items)`}
              actions={
                cart.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setCart([])}
                  >
                    Clear Cart
                  </Button>
                ) : null
              }
            >
              {cart.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-8 text-xs text-slate-500">
                  <ShoppingCart className="h-8 w-8 opacity-40" />
                  <p>Scan a barcode or tap an item above to start billing.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {cart.map((line, idx) => {
                    const calcLine = totals.lines[idx];
                    return (
                      <div
                        key={line.product.id}
                        className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold">
                              {line.product.name}
                            </p>
                            <p className="text-xs text-slate-500">
                              GST {line.product.gst_rate}% ({line.product.tax_mode})
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-indigo-400">
                              ₹{calcLine?.lineTotal ?? "0.00"}
                            </span>
                            <button
                              type="button"
                              aria-label="Remove item"
                              onClick={() =>
                                setCart((prev) =>
                                  prev.filter((_, i) => i !== idx)
                                )
                              }
                              className="rounded p-1 text-rose-400 hover:bg-rose-500/10"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-6">
                          <div className="sm:col-span-2">
                            <Select
                              label="Batch (FEFO)"
                              value={line.batchId}
                              onChange={(e) => {
                                const nextBatch = line.validBatches.find(
                                  (b) => b.id === e.target.value
                                );
                                setCart((prev) =>
                                  prev.map((l, i) =>
                                    i === idx
                                      ? {
                                          ...l,
                                          batchId: e.target.value,
                                          unitRateBase: nextBatch
                                            ? String(nextBatch.sale_rate)
                                            : l.unitRateBase,
                                        }
                                      : l
                                  )
                                );
                              }}
                              options={line.validBatches.map((b) => ({
                                value: b.id,
                                label: `${b.batch_no} (${b.expiry_date ?? "No Exp"}) • ${b.qty_available_base}`,
                              }))}
                            />
                          </div>
                          <Input
                            label={line.product.pack_unit}
                            type="number"
                            min={0}
                            value={line.packs}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l, i) =>
                                  i === idx
                                    ? {
                                        ...l,
                                        packs: Math.max(0, Number(e.target.value)),
                                      }
                                    : l
                                )
                              )
                            }
                          />
                          <Input
                            label={line.product.loose_unit}
                            type="number"
                            min={0}
                            value={line.loose}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l, i) =>
                                  i === idx
                                    ? {
                                        ...l,
                                        loose: Math.max(0, Number(e.target.value)),
                                      }
                                    : l
                                )
                              )
                            }
                          />
                          <Input
                            label="Rate (₹)"
                            type="number"
                            step="0.01"
                            min={0}
                            value={line.unitRateBase}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l, i) =>
                                  i === idx
                                    ? { ...l, unitRateBase: e.target.value }
                                    : l
                                )
                              )
                            }
                          />
                          <Input
                            label="Disc %"
                            type="number"
                            step="0.1"
                            min={0}
                            max={100}
                            value={line.discountPercent}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((l, i) =>
                                  i === idx
                                    ? { ...l, discountPercent: e.target.value }
                                    : l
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
            </Card>
          </div>

          {/* Right: Customer, Payment & Totals */}
          <div className="space-y-4 lg:col-span-4">
            <Card title="Customer & Payment">
              <div className="space-y-4">
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <Select
                      label="Customer"
                      value={selectedPartyId}
                      onChange={(e) => setSelectedPartyId(e.target.value)}
                      options={[
                        { value: "", label: "Walk-in Cash Customer" },
                        ...parties.map((p) => ({
                          value: p.id,
                          label: `${p.name} (Bal: ₹${p.current_balance.toFixed(0)})`,
                        })),
                      ]}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setPartyModalOpen(true)}
                  >
                    + New
                  </Button>
                </div>

                {creditLimitExceeded ? (
                  <Badge tone="rose">
                    <AlertTriangle className="h-3 w-3" />
                    Credit Limit Exceeded (Limit: ₹
                    {selectedParty?.credit_limit.toFixed(2)})
                  </Badge>
                ) : null}

                <Select
                  label="Payment Mode"
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
                  options={[
                    { value: "cash", label: "Cash" },
                    { value: "upi", label: "UPI" },
                    { value: "card", label: "Card" },
                    { value: "credit", label: "Credit (Khata)" },
                    { value: "split", label: "Split Payment" },
                  ]}
                />

                {paymentMode === "split" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      label="Cash (₹)"
                      type="number"
                      step="0.01"
                      value={splitCash}
                      onChange={(e) => setSplitCash(e.target.value)}
                    />
                    <Input
                      label="UPI (₹)"
                      type="number"
                      step="0.01"
                      value={splitUpi}
                      onChange={(e) => setSplitUpi(e.target.value)}
                    />
                    <Input
                      label="Card (₹)"
                      type="number"
                      step="0.01"
                      value={splitCard}
                      onChange={(e) => setSplitCard(e.target.value)}
                    />
                    <Input
                      label="Credit (₹)"
                      type="number"
                      step="0.01"
                      value={splitCredit}
                      onChange={(e) => setSplitCredit(e.target.value)}
                    />
                  </div>
                ) : paymentMode !== "credit" ? (
                  <Input
                    label="Amount Paid (₹)"
                    type="number"
                    step="0.01"
                    placeholder={totals.grandTotal}
                    value={amountPaidInput}
                    onChange={(e) => setAmountPaidInput(e.target.value)}
                  />
                ) : null}

                <dl className="space-y-1.5 border-t border-slate-200 pt-3 text-xs dark:border-slate-800">
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Taxable Subtotal</dt>
                    <dd>₹{totals.subtotal}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Discount</dt>
                    <dd>-₹{totals.discountTotal}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">CGST + SGST</dt>
                    <dd>
                      ₹{totals.cgstTotal} + ₹{totals.sgstTotal}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">IGST</dt>
                    <dd>₹{totals.igstTotal}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Round Off</dt>
                    <dd>₹{totals.roundOff}</dd>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold dark:border-slate-800">
                    <dt>Grand Total</dt>
                    <dd className="text-indigo-400">₹{totals.grandTotal}</dd>
                  </div>
                </dl>

                <Button
                  type="button"
                  size="lg"
                  className="w-full"
                  loading={submitting}
                  disabled={cart.length === 0 || !splitMatchesTotal}
                  onClick={() => void handleCheckout()}
                >
                  Complete Bill • ₹{totals.grandTotal}
                </Button>
              </div>
            </Card>
          </div>
        </div>

        {/* Post-Checkout Modal */}
        <Modal
          open={Boolean(outcome)}
          onClose={handleNewBill}
          title="Invoice Posted"
        >
          {outcome ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 text-emerald-400">
                <CheckCircle2 className="h-7 w-7" />
                <div>
                  <p className="text-base font-bold text-white">
                    {outcome.invoiceNo}
                  </p>
                  <p className="text-xs text-slate-400">
                    {outcome.isOffline
                      ? "Saved offline — queued for sync"
                      : "Synced to GST ledger"}
                  </p>
                </div>
              </div>
              <p className="text-sm">
                Grand Total:{" "}
                <strong className="text-white">
                  ₹{outcome.grandTotal.toFixed(2)}
                </strong>
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={async () => {
                    if (!isWebBluetoothSupported()) {
                      pushToast(
                        "info",
                        "Web Bluetooth unavailable; opening Wi-Fi/System print."
                      );
                      window.print();
                      return;
                    }
                    try {
                      const upiUri = shop?.upi_id
                        ? buildUpiUri({
                            upiId: shop.upi_id,
                            shopName: shop.name,
                            amount: outcome.grandTotal,
                            invoiceNo: outcome.invoiceNo,
                          })
                        : null;
                      const bytes = buildEscPosReceipt({
                        paperWidth: shop?.printer_paper_width ?? 80,
                        shopName: shop?.name ?? "VyaparAI ERP",
                        shopGstin: shop?.gstin,
                        shopPhone: shop?.phone,
                        invoiceNo: outcome.invoiceNo,
                        invoiceDate: new Date().toISOString().slice(0, 10),
                        partyName: selectedParty?.name ?? "Walk-in Cash",
                        items: cart.map((l, idx) => ({
                          name: l.product.name,
                          qtyLabel: `${toBaseUnits(l.packs, l.loose, l.product.conversion_factor)} ${l.product.loose_unit}`,
                          amount: totals.lines[idx]?.lineTotal ?? "0.00",
                        })),
                        subtotal: totals.subtotal,
                        cgstTotal: totals.cgstTotal,
                        sgstTotal: totals.sgstTotal,
                        igstTotal: totals.igstTotal,
                        roundOff: totals.roundOff,
                        grandTotal: totals.grandTotal,
                        upiUri,
                        showBrandFooter: shop?.show_brand_footer ?? true,
                      });
                      await printEscPosOverBluetooth(bytes);
                      pushToast("success", "Sent to Bluetooth thermal printer.");
                    } catch (err) {
                      pushToast(
                        "error",
                        err instanceof Error
                          ? err.message
                          : "Bluetooth print failed"
                      );
                    }
                  }}
                >
                  <Bluetooth className="h-4 w-4" />
                  Bluetooth Print
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => window.print()}
                >
                  <Printer className="h-4 w-4" />
                  Wi-Fi Thermal Print
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    void downloadGstInvoicePdf({
                      shopName: shop?.name ?? "VyaparAI ERP",
                      shopGstin: shop?.gstin,
                      shopStateCode: shop?.state_code ?? "27",
                      shopAddress: shop?.address,
                      shopPhone: shop?.phone,
                      shopUpiId: shop?.upi_id,
                      showBrandFooter: shop?.show_brand_footer ?? true,
                      invoiceNo: outcome.invoiceNo,
                      invoiceDate: new Date().toISOString().slice(0, 10),
                      partyName: selectedParty?.name ?? "Walk-in Cash",
                      partyGstin: selectedParty?.gstin,
                      partyStateCode: selectedParty?.state_code,
                      items: cart.map((l, idx) => ({
                        name: l.product.name,
                        hsn: l.product.hsn_code ?? "—",
                        qtyLabel: `${toBaseUnits(l.packs, l.loose, l.product.conversion_factor)} ${l.product.loose_unit}`,
                        rate: l.unitRateBase,
                        taxableValue: totals.lines[idx]?.taxableValue ?? "0.00",
                        gstAmount: totals.lines[idx]?.taxTotal ?? "0.00",
                        lineTotal: totals.lines[idx]?.lineTotal ?? "0.00",
                      })),
                      subtotal: totals.subtotal,
                      cgstTotal: totals.cgstTotal,
                      sgstTotal: totals.sgstTotal,
                      igstTotal: totals.igstTotal,
                      roundOff: totals.roundOff,
                      grandTotal: totals.grandTotal,
                    })
                  }
                >
                  <FileDown className="h-4 w-4" />
                  A4 GST PDF
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const url = buildWhatsAppReceiptUrl(
                      selectedParty?.phone,
                      shop?.name ?? "VyaparAI Shop",
                      outcome.invoiceNo,
                      outcome.grandTotal
                    );
                    window.open(url, "_blank", "noopener,noreferrer");
                  }}
                >
                  <MessageCircle className="h-4 w-4" />
                  WhatsApp Share
                </Button>
                {outcome.invoiceId ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      router.push(`/invoice/?id=${outcome.invoiceId}`)
                    }
                  >
                    View Invoice
                  </Button>
                ) : null}
                <Button type="button" onClick={handleNewBill}>
                  New Bill
                </Button>
              </div>
            </div>
          ) : null}
        </Modal>

        {outcome ? (
          <ThermalReceipt
            paperWidth={shop?.printer_paper_width ?? 80}
            shopName={shop?.name ?? "VyaparAI ERP"}
            shopGstin={shop?.gstin}
            shopPhone={shop?.phone}
            shopUpiId={shop?.upi_id}
            showBrandFooter={shop?.show_brand_footer ?? true}
            invoiceNo={outcome.invoiceNo}
            invoiceDate={new Date().toISOString().slice(0, 10)}
            partyName={selectedParty?.name ?? "Walk-in Cash"}
            items={cart.map((l, idx) => ({
              name: l.product.name,
              qtyLabel: `${toBaseUnits(l.packs, l.loose, l.product.conversion_factor)} ${l.product.loose_unit}`,
              amount: totals.lines[idx]?.lineTotal ?? "0.00",
            }))}
            subtotal={totals.subtotal}
            cgstTotal={totals.cgstTotal}
            sgstTotal={totals.sgstTotal}
            igstTotal={totals.igstTotal}
            roundOff={totals.roundOff}
            grandTotal={totals.grandTotal}
          />
        ) : null}

        <BarcodeScannerModal
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onDetected={handleBarcodeScan}
          title="Scan Item for POS"
        />

        {shop ? (
          <QuickPartyModal
            open={partyModalOpen}
            onClose={() => setPartyModalOpen(false)}
            shopId={shop.id}
            defaultType="customer"
            onCreated={(party) => {
              setParties((prev) => [...prev, party]);
              setSelectedPartyId(party.id);
              pushToast("success", `Customer ${party.name} added.`);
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
