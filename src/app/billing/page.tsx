"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  baseUnitsToPackLoose,
  calculateInvoiceTotals,
  formatBaseUnits,
  getIndianFYCode,
  normalizePackLoose,
  toBaseUnits,
  toSafeNonNegativeInt,
} from "@/lib/math/gstEngine";
import {
  getLabelBarcodeValue,
  resolveProductByBarcode,
} from "@/lib/barcode/looseBarcode";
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
import { toLocalDateIso } from "@/lib/date/localDate";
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

type BillDiscountType = "percent" | "flat";

interface SubmittedSnapshot {
  invoiceNo: string;
  invoiceId: string | null;
  isOffline: boolean;
  invoiceDate: string;
  partyName: string;
  partyPhone: string | null;
  partyGstin: string | null;
  partyStateCode: string | null;
  shopName: string;
  shopGstin: string | null;
  shopStateCode: string;
  shopAddress: string | null;
  shopPhone: string | null;
  shopUpiId: string | null;
  showBrandFooter: boolean;
  printerPaperWidth: 58 | 80;
  items: Array<{
    name: string;
    hsn: string;
    qtyLabel: string;
    rate: string;
    taxableValue: string;
    gstAmount: string;
    lineTotal: string;
  }>;
  thermalItems: Array<{ name: string; qtyLabel: string; amount: string }>;
  subtotal: string;
  discountTotal: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  roundOff: string;
  grandTotal: string;
  amountPaid: number;
  amountDue: string;
}

function safeDecimal(value: string): Decimal {
  if (value.trim() === "") return new Decimal(0);
  try {
    const parsed = new Decimal(value);
    if (!parsed.isFinite() || parsed.isNegative()) return new Decimal(0);
    return parsed;
  } catch {
    return new Decimal(0);
  }
}

function parseRateInput(value: string): string {
  return safeDecimal(value).toFixed(4);
}

function parseDiscountInput(value: string): string {
  const parsed = safeDecimal(value);
  return Decimal.min(parsed, 100).toFixed(2);
}

function parseBillDiscountInput(value: string, type: BillDiscountType): string {
  const parsed = safeDecimal(value);
  if (type === "percent") {
    return Decimal.min(parsed, 100).toFixed(2);
  }
  return parsed.toFixed(2);
}

export default function BillingPage() {
  const router = useRouter();
  const { shop, isLocked } = useAuth();

  const [inventory, setInventory] = useState<InventoryProductSummary[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [search, setSearch] = useState("");
  const [cart, setCartState] = useState<CartLine[]>([]);
  const cartRef = useRef<CartLine[]>([]);
  const setCart = useCallback(
    (updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
      if (submittingRef.current) return;
      const resolved =
        typeof updater === "function"
          ? (updater as (prev: CartLine[]) => CartLine[])(cartRef.current)
          : updater;
      cartRef.current = resolved;
      setCartState(resolved);
    },
    []
  );
  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [walkInCustomerName, setWalkInCustomerName] = useState("");
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("cash");
  const [billDiscountType, setBillDiscountType] =
    useState<BillDiscountType>("percent");
  const [billDiscountValue, setBillDiscountValue] = useState("");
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
  const submittingRef = useRef(false);
  const [outcome, setOutcome] = useState<SubmitInvoiceOutcome | null>(null);
  const [submittedSnapshot, setSubmittedSnapshot] =
    useState<SubmittedSnapshot | null>(null);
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
    (summary: InventoryProductSummary, initialQtyBase?: number): boolean => {
      if (submittingRef.current) return false;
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
        return false;
      }

      const firstBatch = validBatches[0];
      if (!firstBatch) return false;

      const conv = summary.product.conversion_factor;
      // Default action (tap/scan) adds one selling unit: one pack when the
      // product is packed, else one loose base unit. Drafts pass exact base qty.
      const addBase =
        initialQtyBase !== undefined
          ? toSafeNonNegativeInt(initialQtyBase)
          : conv > 1
            ? conv
            : 1;
      if (addBase <= 0) return false;

      const prev = cartRef.current;
      const existingIdx = prev.findIndex(
        (l) => l.product.id === summary.product.id
      );

      if (existingIdx >= 0) {
        const line = prev[existingIdx];
        const batch =
          line.validBatches.find((b) => b.id === line.batchId) ??
          line.validBatches[0];
        const stock = batch?.qty_available_base ?? 0;
        const currentBase = toBaseUnits(line.packs, line.loose, conv);
        if (stock <= currentBase) {
          pushToast(
            "error",
            `Only ${stock} ${summary.product.loose_unit} of ${summary.product.name} available in the selected batch.`
          );
          return false;
        }
        const desired = currentBase + addBase;
        const nextBase = Math.min(stock, desired);
        if (nextBase < desired) {
          pushToast(
            "info",
            `Capped at available stock (${stock} ${summary.product.loose_unit}) for ${summary.product.name}.`
          );
        }
        const normalized = baseUnitsToPackLoose(nextBase, conv);
        setCart(
          prev.map((l, idx) =>
            idx === existingIdx ? { ...l, ...normalized } : l
          )
        );
        return true;
      }

      const stock = firstBatch.qty_available_base;
      const takeBase = Math.min(stock, addBase);
      if (takeBase <= 0) {
        pushToast(
          "error",
          `No stock available in batch ${firstBatch.batch_no}.`
        );
        return false;
      }
      if (takeBase < addBase) {
        pushToast(
          "info",
          `Only ${stock} ${summary.product.loose_unit} available; added partial quantity.`
        );
      }
      const normalized = baseUnitsToPackLoose(takeBase, conv);

      setCart([
        ...prev,
        {
          product: summary.product,
          validBatches,
          batchId: firstBatch.id,
          ...normalized,
          freeBase: 0,
          unitRateBase: String(firstBatch.sale_rate),
          discountPercent: "0",
        },
      ]);
      return true;
    },
    [pushToast, setCart]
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
      if (draft.partyId && parties.some((p) => p.id === draft.partyId)) {
        setSelectedPartyId(draft.partyId);
        setWalkInCustomerName("");
      } else if (
        typeof draft.customerName === "string" &&
        draft.customerName.trim()
      ) {
        // Field orders for walk-in customers carry only a name; keep it so
        // the invoice snapshot reflects who the salesman actually visited.
        setWalkInCustomerName(draft.customerName.trim().slice(0, 150));
      }
      let missingItems = 0;
      for (const item of draft.items ?? []) {
        const match = inventory.find((i) => i.product.id === item.product_id);
        if (match) {
          addProductToCart(match, item.qty_base);
        } else {
          missingItems += 1;
        }
      }
      if (missingItems > 0) {
        pushToast(
          "error",
          `${missingItems} order item(s) were not found in inventory and could not be added.`
        );
      } else {
        pushToast("info", "Loaded order items into POS billing cart.");
      }
    } catch {
      window.sessionStorage.removeItem("vyapar_pending_order_draft");
    }
  }, [inventory, parties, addProductToCart, pushToast]);

  const handleBarcodeScan = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      const found = resolveProductByBarcode(
        inventory.map((i) => i.product),
        code
      );
      const match = found
        ? inventory.find((i) => i.product.id === found.id)
        : undefined;
      if (!match) {
        pushToast("error", `No product found for barcode "${code}".`);
        return;
      }
      if (addProductToCart(match)) {
        pushToast("success", `Added ${match.product.name} to cart.`);
      }
    },
    [inventory, addProductToCart, pushToast]
  );

  useBarcodeScanner({
    enabled: !scannerOpen && !partyModalOpen && !outcome && !submitting && !isLocked,
    onScan: handleBarcodeScan,
  });

  const closeScanner = useCallback(() => setScannerOpen(false), []);

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === selectedPartyId) ?? null,
    [parties, selectedPartyId]
  );

  const hasBillDiscount = useMemo(
    () =>
      billDiscountValue.trim() !== "" &&
      Number(parseBillDiscountInput(billDiscountValue, billDiscountType)) > 0,
    [billDiscountValue, billDiscountType]
  );

  const cartQtyBase = useCallback((line: CartLine) => {
    const conv = Number.isInteger(line.product.conversion_factor)
      ? line.product.conversion_factor
      : 1;
    return toBaseUnits(
      toSafeNonNegativeInt(line.packs),
      toSafeNonNegativeInt(line.loose),
      conv
    );
  }, []);

  const lineStockIssue = useCallback(
    (line: CartLine): string | null => {
      const qtyBase = cartQtyBase(line);
      if (qtyBase <= 0) {
        return `Enter a quantity of at least 1 for ${line.product.name}.`;
      }
      const batch =
        line.validBatches.find((b) => b.id === line.batchId) ??
        line.validBatches[0];
      const stock = batch?.qty_available_base ?? 0;
      const needed = qtyBase + toSafeNonNegativeInt(line.freeBase);
      if (needed > stock) {
        return `${line.product.name} exceeds batch stock (available ${stock} ${line.product.loose_unit}).`;
      }
      return null;
    },
    [cartQtyBase]
  );

  const totals = useMemo(() => {
    const shopState = shop?.state_code ?? "27";
    const partyState = selectedParty?.state_code ?? shopState;
    const lineInputs = cart.map((line) => ({
      qtyBase: cartQtyBase(line),
      freeQtyBase: toSafeNonNegativeInt(line.freeBase),
      unitRateBase: parseRateInput(line.unitRateBase),
      discountPercent: parseDiscountInput(line.discountPercent),
      gstRate: line.product.gst_rate,
      taxMode: line.product.tax_mode,
    }));
    const billDiscount = hasBillDiscount
      ? {
          type: billDiscountType,
          value: parseBillDiscountInput(billDiscountValue, billDiscountType),
        }
      : null;
    return calculateInvoiceTotals(
      lineInputs,
      shopState,
      partyState,
      billDiscount
    );
  }, [
    cart,
    shop,
    selectedParty,
    cartQtyBase,
    hasBillDiscount,
    billDiscountType,
    billDiscountValue,
  ]);

  const effectiveAmountPaid = useMemo(() => {
    const grandTotal = safeDecimal(totals.grandTotal);
    if (paymentMode === "credit") return new Decimal(0);
    if (paymentMode === "split") {
      return Decimal.min(
        grandTotal,
        safeDecimal(splitCash).plus(safeDecimal(splitUpi)).plus(safeDecimal(splitCard))
      );
    }
    if (amountPaidInput.trim() === "") {
      return grandTotal;
    }
    return Decimal.min(grandTotal, safeDecimal(amountPaidInput));
  }, [
    paymentMode,
    amountPaidInput,
    splitCash,
    splitUpi,
    splitCard,
    totals.grandTotal,
  ]);

  const splitMatchesTotal = useMemo(() => {
    if (paymentMode !== "split") return true;
    const sum = safeDecimal(splitCash)
      .plus(safeDecimal(splitUpi))
      .plus(safeDecimal(splitCard))
      .plus(safeDecimal(splitCredit));
    return sum.toFixed(2) === totals.grandTotal;
  }, [
    paymentMode,
    splitCash,
    splitUpi,
    splitCard,
    splitCredit,
    totals.grandTotal,
  ]);

  const creditLimitExceeded = useMemo(() => {
    if (!selectedParty || selectedParty.credit_limit <= 0) return false;
    const unpaid = new Decimal(totals.grandTotal).minus(effectiveAmountPaid);
    if (unpaid.lte(0)) return false;
    return new Decimal(selectedParty.current_balance)
      .plus(unpaid)
      .gt(selectedParty.credit_limit);
  }, [selectedParty, totals.grandTotal, effectiveAmountPaid]);

  const checkoutIssue = useMemo(() => {
    if (cart.length === 0) return "Add at least one item to bill.";
    for (const line of cart) {
      const issue = lineStockIssue(line);
      if (issue) return issue;
    }
    return null;
  }, [cart, lineStockIssue]);

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return inventory.slice(0, 8);
    return inventory
      .filter(
        (i) =>
          i.product.name.toLowerCase().includes(q) ||
          (i.product.barcode?.toLowerCase().includes(q) ?? false) ||
          (i.product.sku?.toLowerCase().includes(q) ?? false) ||
          getLabelBarcodeValue(i.product).toLowerCase().includes(q) ||
          (i.product.salt_composition?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 12);
  }, [inventory, search]);

  const updateLinePackLoose = useCallback(
    (idx: number, field: "packs" | "loose", rawValue: string) => {
      if (submittingRef.current) return;
      setCart((prev) =>
        prev.map((line, i) => {
          if (i !== idx) return line;
          const conv = line.product.conversion_factor;
          const normalized =
            field === "packs"
              ? normalizePackLoose(rawValue, line.loose, conv)
              : normalizePackLoose(line.packs, rawValue, conv);
          return { ...line, ...normalized };
        })
      );
    },
    [setCart]
  );

  const handleBatchChange = useCallback(
    (idx: number, nextBatchId: string) => {
      if (submittingRef.current) return;
      const line = cartRef.current[idx];
      if (!line) return;
      const nextBatch = line.validBatches.find((b) => b.id === nextBatchId);
      const conv = line.product.conversion_factor;
      const currentBase = cartQtyBase(line);
      const stock = nextBatch?.qty_available_base ?? 0;
      let packs = line.packs;
      let loose = line.loose;
      if (currentBase + toSafeNonNegativeInt(line.freeBase) > stock) {
        const capped = baseUnitsToPackLoose(Math.min(currentBase, stock), conv);
        packs = capped.packs;
        loose = capped.loose;
        pushToast(
          "info",
          `Quantity capped to ${stock} ${line.product.loose_unit} for batch ${nextBatch?.batch_no ?? ""}.`
        );
      }
      setCart((prev) =>
        prev.map((l, i) =>
          i === idx
            ? {
                ...l,
                batchId: nextBatchId,
                packs,
                loose,
                unitRateBase: nextBatch
                  ? String(nextBatch.sale_rate)
                  : l.unitRateBase,
              }
            : l
        )
      );
    },
    [cartQtyBase, pushToast, setCart]
  );

  const handleCheckout = async () => {
    if (!shop || submittingRef.current) return;
    if (checkoutIssue) {
      pushToast("error", checkoutIssue);
      return;
    }
    if (!splitMatchesTotal) {
      pushToast(
        "error",
        `Split payment components must equal ₹${totals.grandTotal}.`
      );
      return;
    }

    const grandTotalDec = safeDecimal(totals.grandTotal);
    const amountPaidDec = effectiveAmountPaid;
    const amountDueDec = Decimal.max(0, grandTotalDec.minus(amountPaidDec));
    if (
      !selectedParty &&
      (paymentMode === "credit" || amountDueDec.gt(0))
    ) {
      pushToast(
        "error",
        "Select a customer before using credit or partial payment."
      );
      return;
    }

    const today = new Date();
    const invoiceDate = toLocalDateIso(today);
    const fyCode = getIndianFYCode(today);
    const shopState = shop.state_code ?? "27";
    const partyName =
      selectedParty?.name ?? (walkInCustomerName.trim() || "Walk-in Cash");
    const amountPaidNumber = Number(amountPaidDec.toFixed(2));

    // Freeze everything needed for printing/sharing BEFORE the async call so
    // later cart edits or background refresh can never mutate the receipt.
    const snapshotBase: Omit<SubmittedSnapshot, "invoiceNo" | "invoiceId" | "isOffline"> = {
      invoiceDate,
      partyName,
      partyPhone: selectedParty?.phone ?? null,
      partyGstin: selectedParty?.gstin ?? null,
      partyStateCode: selectedParty?.state_code ?? shopState,
      shopName: shop.name,
      shopGstin: shop.gstin,
      shopStateCode: shopState,
      shopAddress: shop.address,
      shopPhone: shop.phone,
      shopUpiId: shop.upi_id,
      showBrandFooter: shop.show_brand_footer,
      printerPaperWidth: shop.printer_paper_width ?? 80,
      items: cart.map((l, idx) => ({
        name: l.product.name,
        hsn: l.product.hsn_code ?? "—",
        qtyLabel: formatBaseUnits(
          cartQtyBase(l),
          l.product.conversion_factor,
          l.product.pack_unit,
          l.product.loose_unit
        ),
        rate: parseRateInput(l.unitRateBase),
        taxableValue: totals.lines[idx]?.taxableValue ?? "0.00",
        gstAmount: totals.lines[idx]?.taxTotal ?? "0.00",
        lineTotal: totals.lines[idx]?.lineTotal ?? "0.00",
      })),
      thermalItems: cart.map((l, idx) => ({
        name: l.product.name,
        qtyLabel: formatBaseUnits(
          cartQtyBase(l),
          l.product.conversion_factor,
          l.product.pack_unit,
          l.product.loose_unit
        ),
        amount: totals.lines[idx]?.lineTotal ?? "0.00",
      })),
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      cgstTotal: totals.cgstTotal,
      sgstTotal: totals.sgstTotal,
      igstTotal: totals.igstTotal,
      roundOff: totals.roundOff,
      grandTotal: totals.grandTotal,
      amountPaid: amountPaidNumber,
      amountDue: amountDueDec.toFixed(2),
    };

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await submitSaleInvoice(
        {
          p_shop_id: shop.id,
          p_idempotency_key: idempotencyKey,
          p_draft_client_id: null,
          p_party_id: selectedParty?.id ?? null,
          p_party_name: partyName,
          p_party_gstin: selectedParty?.gstin ?? null,
          p_party_state_code: selectedParty?.state_code ?? shopState,
          p_invoice_date: invoiceDate,
          p_fy_code: fyCode,
          p_payment_mode: paymentMode,
          p_amount_paid: amountPaidNumber,
          p_round_off: Number(totals.roundOff),
          p_bill_discount_type: hasBillDiscount ? billDiscountType : null,
          p_bill_discount_value: hasBillDiscount
            ? Number(parseBillDiscountInput(billDiscountValue, billDiscountType))
            : 0,
          p_items: cart.map((line) => ({
            product_id: line.product.id,
            batch_id: line.batchId,
            qty_base: cartQtyBase(line),
            free_qty_base: toSafeNonNegativeInt(line.freeBase),
            unit_rate_base: Number(parseRateInput(line.unitRateBase)),
            discount_percent: Number(parseDiscountInput(line.discountPercent)),
            // Immutable snapshots keep offline totals/labels exact even if
            // product tax settings change before the queue syncs.
            gst_rate: line.product.gst_rate,
            tax_mode: line.product.tax_mode,
            product_name: line.product.name,
            hsn_code: line.product.hsn_code,
            shop_state_code: shopState,
          })),
        },
        Number(totals.grandTotal),
        typeof window !== "undefined" ? window.navigator.onLine : true,
        sourceOrderId
      );

      setSubmittedSnapshot({
        ...snapshotBase,
        invoiceNo: result.invoiceNo,
        invoiceId: result.invoiceId,
        isOffline: result.isOffline,
        grandTotal: Number(result.grandTotal).toFixed(2),
        amountDue: Decimal.max(
          0,
          new Decimal(result.grandTotal).minus(amountPaidDec)
        ).toFixed(2),
      });
      setOutcome(result);
      await loadData();
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to post invoice"
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleNewBill = () => {
    setCart([]);
    setSelectedPartyId("");
    setWalkInCustomerName("");
    setPaymentMode("cash");
    setAmountPaidInput("");
    setSplitCash("0");
    setSplitUpi("0");
    setSplitCard("0");
    setSplitCredit("0");
    setBillDiscountType("percent");
    setBillDiscountValue("");
    setSourceOrderId(null);
    setIdempotencyKey(crypto.randomUUID());
    setOutcome(null);
    setSubmittedSnapshot(null);
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin", "cashier", "salesman"]}>
      <AppShell>
        <div
          className={`mx-auto grid max-w-7xl gap-6 lg:grid-cols-12 ${
            submitting ? "pointer-events-none select-none opacity-60" : ""
          }`}
          aria-busy={submitting}
        >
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
                  disabled={submitting}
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
                    onClick={() => addProductToCart(item)}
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
                              onChange={(e) =>
                                handleBatchChange(idx, e.target.value)
                              }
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
                            step={1}
                            value={line.packs}
                            onChange={(e) =>
                              updateLinePackLoose(idx, "packs", e.target.value)
                            }
                          />
                          <Input
                            label={line.product.loose_unit}
                            type="number"
                            min={0}
                            step={1}
                            value={line.loose}
                            onChange={(e) =>
                              updateLinePackLoose(idx, "loose", e.target.value)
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
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span>
                            {cartQtyBase(line)}{" "}
                            {line.product.loose_unit} @ ₹
                            {parseRateInput(line.unitRateBase)} /{" "}
                            {line.product.loose_unit}
                          </span>
                          <span className="flex flex-wrap items-center gap-2">
                            {Number(calcLine?.discountAmount ?? 0) -
                              Number(calcLine?.billDiscountAmount ?? 0) >
                            0 ? (
                              <span className="text-emerald-500">
                                Item disc -₹
                                {(
                                  Number(calcLine?.discountAmount ?? 0) -
                                  Number(calcLine?.billDiscountAmount ?? 0)
                                ).toFixed(2)}
                              </span>
                            ) : null}
                            {Number(calcLine?.billDiscountAmount ?? 0) > 0 ? (
                              <span className="text-emerald-500">
                                Bill disc share -₹{calcLine?.billDiscountAmount}
                              </span>
                            ) : null}
                            {lineStockIssue(line) ? (
                              <span className="text-rose-400">
                                {lineStockIssue(line)}
                              </span>
                            ) : null}
                          </span>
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
                      onChange={(e) => {
                        setSelectedPartyId(e.target.value);
                        if (e.target.value) setWalkInCustomerName("");
                      }}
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

                {!selectedPartyId ? (
                  <Input
                    label="Walk-in Customer Name (optional)"
                    value={walkInCustomerName}
                    onChange={(e) => setWalkInCustomerName(e.target.value)}
                    maxLength={150}
                    placeholder="Walk-in Cash"
                  />
                ) : null}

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

                <div className="grid grid-cols-2 gap-2">
                  <Select
                    id="bill-discount-type"
                    label="Bill Discount"
                    value={billDiscountType}
                    onChange={(e) =>
                      setBillDiscountType(e.target.value as BillDiscountType)
                    }
                    options={[
                      { value: "percent", label: "Percent %" },
                      { value: "flat", label: "Flat ₹" },
                    ]}
                  />
                  <Input
                    id="bill-discount-value"
                    label={
                      billDiscountType === "percent"
                        ? "Bill Disc %"
                        : "Bill Disc ₹"
                    }
                    type="number"
                    step="0.01"
                    min={0}
                    max={billDiscountType === "percent" ? 100 : undefined}
                    placeholder="0"
                    value={billDiscountValue}
                    onChange={(e) => setBillDiscountValue(e.target.value)}
                  />
                </div>
                {Number(totals.billDiscountTotal) > 0 ? (
                  <p className="text-[11px] text-emerald-500">
                    Bill discount auto-applied: -₹{totals.billDiscountTotal}
                    {billDiscountType === "percent"
                      ? ` (${parseBillDiscountInput(billDiscountValue, billDiscountType)}% of line-discounted total)`
                      : ""}
                  </p>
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
                  {Number(totals.billDiscountTotal) > 0 ? (
                    <div className="flex justify-between">
                      <dt className="text-slate-500">incl. Bill Discount</dt>
                      <dd>-₹{totals.billDiscountTotal}</dd>
                    </div>
                  ) : null}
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

                {checkoutIssue && cart.length > 0 ? (
                  <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {checkoutIssue}
                  </p>
                ) : null}

                <Button
                  type="button"
                  size="lg"
                  className="w-full"
                  loading={submitting}
                  disabled={
                    cart.length === 0 ||
                    !splitMatchesTotal ||
                    Boolean(checkoutIssue)
                  }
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
          open={Boolean(outcome && submittedSnapshot)}
          onClose={handleNewBill}
          title="Invoice Posted"
        >
          {outcome && submittedSnapshot ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 text-emerald-400">
                <CheckCircle2 className="h-7 w-7" />
                <div>
                  <p className="text-base font-bold text-white">
                    {submittedSnapshot.invoiceNo}
                  </p>
                  <p className="text-xs text-slate-400">
                    {submittedSnapshot.isOffline
                      ? "Saved offline — queued for sync"
                      : "Synced to GST ledger"}
                  </p>
                </div>
              </div>
              <p className="text-sm">
                Grand Total:{" "}
                <strong className="text-white">
                  ₹{submittedSnapshot.grandTotal}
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
                      const snap = submittedSnapshot;
                      const amountDueNumber = Number(snap.amountDue);
                      const upiUri =
                        snap.shopUpiId && amountDueNumber > 0
                          ? buildUpiUri({
                              upiId: snap.shopUpiId,
                              shopName: snap.shopName,
                              amount: snap.amountDue,
                              invoiceNo: snap.invoiceNo,
                            })
                          : null;
                      const bytes = buildEscPosReceipt({
                        paperWidth: snap.printerPaperWidth,
                        shopName: snap.shopName,
                        shopGstin: snap.shopGstin,
                        shopPhone: snap.shopPhone,
                        invoiceNo: snap.invoiceNo,
                        invoiceDate: snap.invoiceDate,
                        partyName: snap.partyName,
                        items: snap.thermalItems,
                        subtotal: snap.subtotal,
                        discountTotal: snap.discountTotal,
                        cgstTotal: snap.cgstTotal,
                        sgstTotal: snap.sgstTotal,
                        igstTotal: snap.igstTotal,
                        roundOff: snap.roundOff,
                        grandTotal: snap.grandTotal,
                        upiUri,
                        showBrandFooter: snap.showBrandFooter,
                      });
                      await printEscPosOverBluetooth(bytes);
                      pushToast(
                        "success",
                        "Sent to Bluetooth thermal printer."
                      );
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
                  onClick={() => {
                    const snap = submittedSnapshot;
                    void downloadGstInvoicePdf({
                      shopName: snap.shopName,
                      shopGstin: snap.shopGstin,
                      shopStateCode: snap.shopStateCode,
                      shopAddress: snap.shopAddress,
                      shopPhone: snap.shopPhone,
                      shopUpiId: snap.shopUpiId,
                      showBrandFooter: snap.showBrandFooter,
                      invoiceNo: snap.invoiceNo,
                      invoiceDate: snap.invoiceDate,
                      partyName: snap.partyName,
                      partyGstin: snap.partyGstin,
                      partyStateCode: snap.partyStateCode,
                      items: snap.items,
                      subtotal: snap.subtotal,
                      discountTotal: snap.discountTotal,
                      cgstTotal: snap.cgstTotal,
                      sgstTotal: snap.sgstTotal,
                      igstTotal: snap.igstTotal,
                      roundOff: snap.roundOff,
                      grandTotal: snap.grandTotal,
                      amountPaid: snap.amountPaid,
                    });
                  }}
                >
                  <FileDown className="h-4 w-4" />
                  A4 GST PDF
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const snap = submittedSnapshot;
                    const url = buildWhatsAppReceiptUrl(
                      snap.partyPhone,
                      snap.shopName,
                      snap.invoiceNo,
                      snap.grandTotal,
                      {
                        itemCount: snap.thermalItems.length,
                        invoiceDate: snap.invoiceDate,
                        upiId:
                          Number(snap.amountDue) > 0
                            ? snap.shopUpiId
                            : null,
                      }
                    );
                    window.open(url, "_blank", "noopener,noreferrer");
                  }}
                >
                  <MessageCircle className="h-4 w-4" />
                  WhatsApp Share
                </Button>
                {submittedSnapshot.invoiceId ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      router.push(
                        `/invoice/?id=${submittedSnapshot.invoiceId}`
                      )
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

        {outcome && submittedSnapshot ? (
          <ThermalReceipt
            paperWidth={submittedSnapshot.printerPaperWidth}
            shopName={submittedSnapshot.shopName}
            shopGstin={submittedSnapshot.shopGstin}
            shopPhone={submittedSnapshot.shopPhone}
            shopUpiId={submittedSnapshot.shopUpiId}
            showBrandFooter={submittedSnapshot.showBrandFooter}
            invoiceNo={submittedSnapshot.invoiceNo}
            invoiceDate={submittedSnapshot.invoiceDate}
            partyName={submittedSnapshot.partyName}
            items={submittedSnapshot.thermalItems}
            subtotal={submittedSnapshot.subtotal}
            discountTotal={submittedSnapshot.discountTotal}
            cgstTotal={submittedSnapshot.cgstTotal}
            sgstTotal={submittedSnapshot.sgstTotal}
            igstTotal={submittedSnapshot.igstTotal}
            roundOff={submittedSnapshot.roundOff}
            grandTotal={submittedSnapshot.grandTotal}
            amountPaid={submittedSnapshot.amountPaid}
          />
        ) : null}

        <BarcodeScannerModal
          open={scannerOpen}
          onClose={closeScanner}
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
              setWalkInCustomerName("");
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
