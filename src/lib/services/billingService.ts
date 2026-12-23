import Decimal from "decimal.js";
import { calculateInvoiceTotals, type InvoiceTotalsResult } from "@/lib/math/gstEngine";
import { offlineDb } from "@/lib/offline/db";
import { syncEngine } from "@/lib/offline/syncEngine";
import { syncInventoryFromSupabase } from "@/lib/services/inventoryService";
import { getSupabaseClient } from "@/lib/supabase/client";
import type {
  CreateSaleInvoiceParams,
  CreateSaleInvoiceResult,
  CreditNote,
  Invoice,
  InvoiceItem,
  Product,
  VoidInvoiceResult,
} from "@/types/database";

export interface SubmitInvoiceOutcome {
  invoiceId: string | null;
  invoiceNo: string;
  grandTotal: number;
  isOffline: boolean;
}

export interface InvoiceDetailData {
  invoice: Invoice;
  lines: InvoiceItem[];
  items: InvoiceItem[];
  creditNotes: CreditNote[];
}

const BUSINESS_ERROR_PATTERNS = [
  "INSUFFICIENT_STOCK",
  "EXPIRED_BATCH",
  "BATCH_EXPIRED",
  "INVALID_INPUT",
  "NOT_FOUND",
  "UNAUTHORIZED",
  "PRIVILEGE_ESCALATION",
  "ALREADY_VOIDED",
  "IMMUTABLE_RECORD",
  "DUPLICATE_BARCODE",
  "RATE_LIMIT_EXCEEDED",
];

function isPermanentRpcError(error: { message?: string; code?: string } | null) {
  if (!error) return false;
  const message = error.message ?? "";
  return BUSINESS_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
}

/**
 * Only genuine transport failures may fall back to the offline queue. A
 * missing error code is NOT proof of a network failure: RPC/DB errors without
 * codes must surface immediately instead of deducting local stock and queuing
 * an invoice the server already rejected.
 */
export function isNetworkFailure(error: {
  message?: string;
  code?: string;
} | null): boolean {
  if (!error) return false;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network request failed") ||
    message.includes("load failed") ||
    message.includes("fetch failed") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("offline") ||
    message.includes("econn") ||
    message.includes("enotfound")
  );
}

export interface OfflineInvoiceTotals {
  subtotal: string;
  discountTotal: string;
  billDiscountTotal: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  roundOff: string;
  grandTotal: string;
}

function clampNumber(value: unknown, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function safeQty(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

async function computeOfflineSnapshot(
  params: CreateSaleInvoiceParams
): Promise<{
  totals: InvoiceTotalsResult;
  productById: Map<string, Product>;
}> {
  const productIds = Array.from(
    new Set(params.p_items.map((line) => line.product_id))
  );
  const products =
    productIds.length > 0 ? await offlineDb.products.bulkGet(productIds) : [];
  const productById = new Map<string, Product>();
  for (const p of products) {
    if (p) productById.set(p.id, p);
  }

  const shopState =
    params.p_items.find((line) => line.shop_state_code)?.shop_state_code ??
    "27";
  const partyState = params.p_party_state_code ?? shopState;

  const totals = calculateInvoiceTotals(
    params.p_items.map((line) => {
      const product = productById.get(line.product_id);
      return {
        qtyBase: safeQty(line.qty_base),
        freeQtyBase: safeQty(line.free_qty_base),
        unitRateBase: String(clampNumber(line.unit_rate_base, 0, 99999999)),
        discountPercent: String(
          clampNumber(line.discount_percent ?? 0, 0, 100)
        ),
        gstRate: clampNumber(line.gst_rate ?? product?.gst_rate ?? 0, 0, 100),
        taxMode: line.tax_mode ?? product?.tax_mode ?? "exclusive",
      };
    }),
    shopState,
    partyState,
    params.p_bill_discount_type
      ? {
          type: params.p_bill_discount_type,
          value: clampNumber(params.p_bill_discount_value ?? 0, 0, 1e9),
        }
      : null
  );
  return { totals, productById };
}

/**
 * Recomputes an offline draft's totals from immutable per-line snapshots
 * captured at checkout (falling back to cached products for legacy drafts).
 */
export async function computeOfflineInvoiceTotals(
  params: CreateSaleInvoiceParams
): Promise<OfflineInvoiceTotals> {
  try {
    const { totals } = await computeOfflineSnapshot(params);
    return {
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      billDiscountTotal: totals.billDiscountTotal,
      cgstTotal: totals.cgstTotal,
      sgstTotal: totals.sgstTotal,
      igstTotal: totals.igstTotal,
      roundOff: totals.roundOff,
      grandTotal: totals.grandTotal,
    };
  } catch {
    return {
      subtotal: "0.00",
      discountTotal: "0.00",
      billDiscountTotal: "0.00",
      cgstTotal: "0.00",
      sgstTotal: "0.00",
      igstTotal: "0.00",
      roundOff: "0.00",
      grandTotal: String(clampNumber(params.p_amount_paid, 0, 1e12)),
    };
  }
}

async function buildOfflineDraft(
  item: {
    idempotencyKey: string;
    draftInvoiceNo: string;
    status: string;
    createdAt: number;
  },
  params: CreateSaleInvoiceParams,
  shopId: string
): Promise<InvoiceDetailData> {
  const { totals, productById } = await computeOfflineSnapshot(params);
  const invoiceId = `draft-${item.idempotencyKey}`;
  const createdIso = new Date(item.createdAt).toISOString();
  const shopState =
    params.p_items.find((line) => line.shop_state_code)?.shop_state_code ??
    "27";
  const invoice: Invoice = {
    id: invoiceId,
    shop_id: shopId,
    invoice_no: `${item.draftInvoiceNo} (${item.status.toUpperCase()})`,
    draft_client_id: item.draftInvoiceNo,
    idempotency_key: item.idempotencyKey,
    party_id: params.p_party_id,
    party_name_snapshot: params.p_party_name,
    party_gstin_snapshot: params.p_party_gstin,
    party_state_code: params.p_party_state_code,
    invoice_date: params.p_invoice_date,
    subtotal: Number(totals.subtotal),
    discount_total: Number(totals.discountTotal),
    cgst_total: Number(totals.cgstTotal),
    sgst_total: Number(totals.sgstTotal),
    igst_total: Number(totals.igstTotal),
    round_off: Number(totals.roundOff),
    grand_total: Number(totals.grandTotal),
    payment_mode: params.p_payment_mode,
    amount_paid: params.p_amount_paid,
    status: item.status as Invoice["status"],
    created_by: "offline",
    created_at: createdIso,
  };

  const lines: InvoiceItem[] = params.p_items.map((line, idx) => {
    const product = productById.get(line.product_id);
    const calc = totals.lines[idx];
    const gstRate = clampNumber(
      line.gst_rate ?? product?.gst_rate ?? 0,
      0,
      100
    );
    return {
      id: `offline-line-${item.idempotencyKey}-${idx}`,
      invoice_id: invoiceId,
      product_id: line.product_id,
      batch_id: line.batch_id ?? "",
      product_name_snapshot:
        line.product_name?.trim() || product?.name || line.product_id,
      hsn_snapshot: line.hsn_code ?? product?.hsn_code ?? null,
      qty_base: safeQty(line.qty_base),
      free_qty_base: safeQty(line.free_qty_base),
      unit_rate_base: clampNumber(line.unit_rate_base, 0, 99999999),
      discount_percent: clampNumber(line.discount_percent ?? 0, 0, 100),
      bill_discount_amount: calc ? Number(calc.billDiscountAmount) : 0,
      gst_rate: gstRate,
      taxable_value: calc ? Number(calc.taxableValue) : 0,
      cgst: calc ? Number(calc.cgst) : 0,
      sgst: calc ? Number(calc.sgst) : 0,
      igst: calc ? Number(calc.igst) : 0,
      line_total: calc ? Number(calc.lineTotal) : 0,
    };
  });

  // Reference shopState for future diagnostics; snapshot stored per line.
  void shopState;

  return { invoice, lines, items: lines, creditNotes: [] };
}

export async function submitSaleInvoice(
  params: CreateSaleInvoiceParams,
  computedGrandTotal: number,
  isOnline: boolean,
  sourceOrderId?: string | null
): Promise<SubmitInvoiceOutcome> {
  if (
    !params.p_party_id &&
    (params.p_payment_mode === "credit" ||
      params.p_amount_paid < computedGrandTotal - 0.01)
  ) {
    throw new Error(
      "INVALID_INPUT: Select a customer before using credit or partial payment."
    );
  }

  const supabase = getSupabaseClient();
  const browserOnline =
    typeof navigator !== "undefined" ? navigator.onLine !== false : true;
  const canAttemptOnline = isOnline && browserOnline && Boolean(supabase);

  if (canAttemptOnline && supabase) {
    let rpcData: CreateSaleInvoiceResult | null = null;
    let rpcError: { message?: string; code?: string } | null = null;
    const rpcParams: CreateSaleInvoiceParams = sourceOrderId
      ? { ...params, p_source_order_id: sourceOrderId }
      : params;

    try {
      const { data, error } = await supabase.rpc(
        "create_sale_invoice",
        rpcParams
      );
      rpcData = (data as CreateSaleInvoiceResult | null) ?? null;
      rpcError = error;
    } catch (err) {
      const transportError =
        err instanceof Error
          ? { message: err.message, code: (err as { code?: string }).code }
          : { message: "Failed to fetch" };
      if (!isNetworkFailure(transportError)) {
        throw err instanceof Error ? err : new Error("Failed to post invoice");
      }
      // Genuine transport failure: fall through to the offline queue.
      rpcError = transportError;
    }

    if (rpcData && !rpcError) {
      const result = rpcData;

      // Bookkeeping happens AFTER the invoice is durably posted. Failures
      // here must never re-enter the offline queue and create a duplicate.
      if (sourceOrderId) {
        try {
          await supabase
            .from("sales_orders")
            .update({ status: "invoiced" })
            .eq("id", sourceOrderId)
            .eq("shop_id", params.p_shop_id)
            .eq("status", "pending");
        } catch {
          // create_sale_invoice updates the source order atomically when the
          // server migration is applied; this is a best-effort fallback.
        }
      }

      try {
        await syncInventoryFromSupabase(params.p_shop_id);
      } catch {
        // Keep the posted invoice result even if cache refresh fails.
      }
      return {
        invoiceId: result.invoice_id,
        invoiceNo: result.invoice_no,
        grandTotal: Number(result.grand_total),
        isOffline: false,
      };
    }

    if (rpcError) {
      // Surface business/validation errors immediately instead of silently
      // queuing a sale the server has definitively rejected.
      if (isPermanentRpcError(rpcError) || !isNetworkFailure(rpcError)) {
        throw new Error(rpcError.message ?? "Failed to post invoice");
      }
    } else {
      throw new Error("Invoice RPC returned no data");
    }
    // Network failure fell through here.
  }

  let grandTotal = computedGrandTotal;
  try {
    const offlineTotals = await computeOfflineInvoiceTotals(params);
    if (Number.isFinite(Number(offlineTotals.grandTotal))) {
      grandTotal = Number(offlineTotals.grandTotal);
    }
  } catch {
    // Keep caller-computed total if cached product tax data is unavailable.
  }

  // Idempotent replay guard: a double-tap/retry must never deduct local stock
  // twice or enqueue a duplicate bill.
  const existing = await offlineDb.syncQueue
    .where("idempotencyKey")
    .equals(params.p_idempotency_key)
    .first();
  if (existing) {
    return {
      invoiceId: null,
      invoiceNo: existing.draftInvoiceNo,
      grandTotal,
      isOffline: true,
    };
  }

  // Offline / network fallback: optimistic Dexie deduction + FIFO syncQueue
  for (const line of params.p_items) {
    const needed =
      Math.max(0, Math.floor(Number(line.qty_base) || 0)) +
      Math.max(0, Math.floor(Number(line.free_qty_base) || 0));
    if (needed <= 0) continue;
    if (line.batch_id) {
      const batch = await offlineDb.batches.get(line.batch_id);
      if (batch) {
        await offlineDb.batches.update(batch.id, {
          qty_available_base: Math.max(0, batch.qty_available_base - needed),
          updated_at: new Date().toISOString(),
        });
      }
    }
  }

  const queued = await syncEngine.enqueue(
    "create_sale_invoice",
    params,
    params.p_idempotency_key
  );

  return {
    invoiceId: null,
    invoiceNo: queued.draftInvoiceNo,
    grandTotal,
    isOffline: true,
  };
}

export async function listInvoices(shopId: string): Promise<Invoice[]> {
  const queued = await offlineDb.syncQueue
    .where("operationType")
    .equals("create_sale_invoice")
    .toArray();

  const offlineDrafts: Invoice[] = [];
  for (const q of queued) {
    const p = q.payload as CreateSaleInvoiceParams;
    if (p.p_shop_id !== shopId) continue;
    const draft = await buildOfflineDraft(q, p, shopId);
    offlineDrafts.push(draft.invoice);
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from("invoices")
        .select("*")
        .eq("shop_id", shopId)
        .order("created_at", { ascending: false })
        .limit(200);

      if (!error && data) {
        const typed = data as Invoice[];
        await offlineDb.recentInvoices.where("shop_id").equals(shopId).delete();
        if (typed.length > 0) {
          await offlineDb.recentInvoices.bulkPut(typed);
        }
        return [...offlineDrafts, ...typed];
      }
    } catch {
      // Fall back to cached rows below.
    }
  }

  const cached = await offlineDb.recentInvoices
    .where("shop_id")
    .equals(shopId)
    .toArray();
  const sortedCached = cached.sort((a, b) =>
    b.created_at.localeCompare(a.created_at)
  );
  return [...offlineDrafts, ...sortedCached];
}

async function loadCachedInvoiceDetail(
  shopId: string,
  invoiceId: string
): Promise<InvoiceDetailData | null> {
  const cached = await offlineDb.recentInvoices.get(invoiceId);
  if (!cached || cached.shop_id !== shopId) return null;
  const lines = await offlineDb.invoiceItems
    .where("invoice_id")
    .equals(invoiceId)
    .toArray();
  const creditNotes = await offlineDb.creditNotes
    .where("original_invoice_id")
    .equals(invoiceId)
    .toArray();
  return {
    invoice: cached,
    lines,
    items: lines,
    creditNotes: creditNotes.filter((cn) => cn.shop_id === shopId),
  };
}

export async function getInvoiceDetail(
  shopId: string,
  invoiceId: string
): Promise<InvoiceDetailData | null> {
  // Offline queued draft detail (id format: draft-<idempotencyKey>)
  if (invoiceId.startsWith("draft-")) {
    const key = invoiceId.slice("draft-".length);
    const item = await offlineDb.syncQueue
      .where("idempotencyKey")
      .equals(key)
      .first();
    if (!item) return null;
    const p = item.payload as CreateSaleInvoiceParams;
    if (p.p_shop_id !== shopId) return null;
    return buildOfflineDraft(item, p, shopId);
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      const [invRes, itemsRes, cnRes] = await Promise.all([
        supabase
          .from("invoices")
          .select("*")
          .eq("id", invoiceId)
          .eq("shop_id", shopId)
          .maybeSingle(),
        supabase
          .from("invoice_items")
          .select("*")
          .eq("invoice_id", invoiceId)
          .order("id", { ascending: true }),
        supabase
          .from("credit_notes")
          .select("*")
          .eq("original_invoice_id", invoiceId)
          .eq("shop_id", shopId),
      ]);

      if (
        !invRes.error &&
        !itemsRes.error &&
        !cnRes.error &&
        invRes.data
      ) {
        const invoice = invRes.data as Invoice;
        const items = (itemsRes.data as InvoiceItem[] | null) ?? [];
        const cns = (cnRes.data as CreditNote[] | null) ?? [];
        try {
          await offlineDb.transaction(
            "rw",
            [
              offlineDb.recentInvoices,
              offlineDb.invoiceItems,
              offlineDb.creditNotes,
            ],
            async () => {
              await offlineDb.recentInvoices.put(invoice);
              await offlineDb.invoiceItems
                .where("invoice_id")
                .equals(invoiceId)
                .delete();
              if (items.length > 0) {
                await offlineDb.invoiceItems.bulkPut(items);
              }
              await offlineDb.creditNotes
                .where("original_invoice_id")
                .equals(invoiceId)
                .delete();
              if (cns.length > 0) {
                await offlineDb.creditNotes.bulkPut(cns);
              }
            }
          );
        } catch {
          // Cache writes are best effort.
        }
        return { invoice, lines: items, items, creditNotes: cns };
      }
    } catch {
      // Network failure: use the cached copy below.
    }
  }

  return loadCachedInvoiceDetail(shopId, invoiceId);
}

export async function voidInvoice(
  shopId: string,
  invoiceId: string,
  reason: string,
  fyCode: string
): Promise<VoidInvoiceResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Voiding invoices requires an online connection.");
  }

  const { data, error } = await supabase.rpc("void_invoice_and_credit_note", {
    p_shop_id: shopId,
    p_invoice_id: invoiceId,
    p_reason: reason.trim(),
    p_fy_code: fyCode,
  });

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to void invoice");
  }

  try {
    await syncInventoryFromSupabase(shopId);
  } catch {
    // Inventory cache refresh failure must not fail the already-posted void.
  }
  return data as VoidInvoiceResult;
}

export function getInvoiceAmountDue(invoice: {
  grand_total: number;
  amount_paid: number;
}): number {
  const due = Number(invoice.grand_total) - Number(invoice.amount_paid);
  if (!Number.isFinite(due) || due <= 0) return 0;
  return Math.round(due * 100) / 100;
}

export function buildWhatsAppReceiptUrl(
  phone: string | null | undefined,
  shopName: string,
  invoiceNo: string,
  grandTotal: string | number,
  extras?: {
    itemCount?: number;
    invoiceDate?: string;
    upiId?: string | null;
  }
): string {
  const totalFormatted = new Decimal(grandTotal).toFixed(2);
  const lines = [
    `Thank you for shopping at ${shopName}!`,
    `Invoice: ${invoiceNo}`,
    extras?.invoiceDate ? `Date: ${extras.invoiceDate}` : null,
    typeof extras?.itemCount === "number"
      ? `Items: ${extras.itemCount}`
      : null,
    `Total: ₹${totalFormatted}`,
  ].filter((line): line is string => Boolean(line));
  if (extras?.upiId) {
    lines.push(`Pay via UPI: ${extras.upiId}`);
  }
  const text = encodeURIComponent(lines.join("\n"));
  const digits = (phone ?? "").replace(/\D/g, "").slice(-10);
  if (digits.length === 10) {
    return `https://wa.me/91${digits}?text=${text}`;
  }
  return `https://wa.me/?text=${text}`;
}
