import Decimal from "decimal.js";
import { calculateInvoiceTotals } from "@/lib/math/gstEngine";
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

function isNetworkFailure(error: { message?: string; code?: string } | null) {
  if (!error) return false;
  const message = (error.message ?? "").toLowerCase();
  if (
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network request failed") ||
    message.includes("load failed") ||
    message.includes("fetch failed") ||
    message.includes("timeout") ||
    message.includes("offline")
  ) {
    return true;
  }
  // PostgREST/Postgres error codes are typically 5-char alphanumeric codes;
  // absence of any code alongside a transport error usually means fetch failed.
  return !error.code;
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

/**
 * Recomputes an offline draft's totals from cached product tax settings so
 * Invoice History never displays zeroed/misleading totals for queued bills.
 */
export async function computeOfflineInvoiceTotals(
  params: CreateSaleInvoiceParams
): Promise<OfflineInvoiceTotals> {
  const productIds = Array.from(
    new Set(params.p_items.map((line) => line.product_id))
  );
  const products =
    productIds.length > 0
      ? await offlineDb.products.bulkGet(productIds)
      : [];
  const productById = new Map(
    products.filter((p): p is NonNullable<typeof p> => Boolean(p)).map((p) => [p.id, p])
  );

  const totals = calculateInvoiceTotals(
    params.p_items.map((line) => {
      const product = productById.get(line.product_id);
      return {
        qtyBase: Math.max(0, Math.floor(Number(line.qty_base) || 0)),
        freeQtyBase: Math.max(0, Math.floor(Number(line.free_qty_base) || 0)),
        unitRateBase: String(line.unit_rate_base ?? 0),
        discountPercent: String(line.discount_percent ?? 0),
        gstRate: product?.gst_rate ?? 0,
        taxMode: product?.tax_mode ?? "exclusive",
      };
    }),
    "27",
    params.p_party_state_code ?? "27",
    params.p_bill_discount_type
      ? {
          type: params.p_bill_discount_type,
          value: params.p_bill_discount_value ?? 0,
        }
      : null
  );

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
}

export async function submitSaleInvoice(
  params: CreateSaleInvoiceParams,
  computedGrandTotal: number,
  isOnline: boolean,
  sourceOrderId?: string | null
): Promise<SubmitInvoiceOutcome> {
  const supabase = getSupabaseClient();
  const browserOnline =
    typeof navigator !== "undefined" ? navigator.onLine !== false : true;
  const canAttemptOnline = isOnline && browserOnline && Boolean(supabase);

  if (canAttemptOnline && supabase) {
    try {
      const { data, error } = await supabase.rpc("create_sale_invoice", params);
      if (!error && data) {
        const result = data as CreateSaleInvoiceResult;

        if (sourceOrderId) {
          await supabase
            .from("sales_orders")
            .update({ status: "invoiced" })
            .eq("id", sourceOrderId)
            .eq("shop_id", params.p_shop_id);
        }

        await syncInventoryFromSupabase(params.p_shop_id);
        return {
          invoiceId: result.invoice_id,
          invoiceNo: result.invoice_no,
          grandTotal: Number(result.grand_total),
          isOffline: false,
        };
      }

      if (error) {
        // Surface business/validation errors immediately instead of silently
        // queuing a sale the server has definitively rejected.
        if (isPermanentRpcError(error)) {
          throw new Error(error.message);
        }
        // Non-network server errors (e.g. DB constraint/RPC bug) must not be
        // masked as offline sales; only genuine connectivity failures fall back.
        if (!isNetworkFailure(error)) {
          throw new Error(error.message);
        }
      } else if (!data) {
        throw new Error("Invoice RPC returned no data");
      }
    } catch (err) {
      if (err instanceof Error && isPermanentRpcError({ message: err.message })) {
        throw err;
      }
      const isNetworkish =
        (err instanceof Error && isNetworkFailure({ message: err.message })) ||
        (typeof err === "object" &&
          err !== null &&
          "message" in err &&
          isNetworkFailure(err as { message?: string; code?: string }));
      if (!isNetworkish) {
        throw err instanceof Error ? err : new Error("Failed to post invoice");
      }
      // fall through to offline queue for genuine transport failures
    }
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
    const totals = await computeOfflineInvoiceTotals(p);
    offlineDrafts.push({
      id: `draft-${q.idempotencyKey}`,
      shop_id: shopId,
      invoice_no: `${q.draftInvoiceNo} (${q.status.toUpperCase()})`,
      draft_client_id: q.draftInvoiceNo,
      idempotency_key: q.idempotencyKey,
      party_id: p.p_party_id,
      party_name_snapshot: p.p_party_name,
      party_gstin_snapshot: p.p_party_gstin,
      party_state_code: p.p_party_state_code,
      invoice_date: p.p_invoice_date,
      subtotal: Number(totals.subtotal),
      discount_total: Number(totals.discountTotal),
      cgst_total: Number(totals.cgstTotal),
      sgst_total: Number(totals.sgstTotal),
      igst_total: Number(totals.igstTotal),
      round_off: Number(totals.roundOff),
      grand_total: Number(totals.grandTotal),
      payment_mode: p.p_payment_mode,
      amount_paid: p.p_amount_paid,
      status: "posted",
      created_by: "offline",
      created_at: new Date(q.createdAt).toISOString(),
    });
  }

  const supabase = getSupabaseClient();
  if (supabase) {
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
    const totals = await computeOfflineInvoiceTotals(p);
    const nowIso = new Date(item.createdAt).toISOString();
    const invoice: Invoice = {
      id: invoiceId,
      shop_id: shopId,
      invoice_no: item.draftInvoiceNo,
      draft_client_id: item.draftInvoiceNo,
      idempotency_key: item.idempotencyKey,
      party_id: p.p_party_id,
      party_name_snapshot: p.p_party_name,
      party_gstin_snapshot: p.p_party_gstin,
      party_state_code: p.p_party_state_code,
      invoice_date: p.p_invoice_date,
      subtotal: Number(totals.subtotal),
      discount_total: Number(totals.discountTotal),
      cgst_total: Number(totals.cgstTotal),
      sgst_total: Number(totals.sgstTotal),
      igst_total: Number(totals.igstTotal),
      round_off: Number(totals.roundOff),
      grand_total: Number(totals.grandTotal),
      payment_mode: p.p_payment_mode,
      amount_paid: p.p_amount_paid,
      status: "posted",
      created_by: "offline",
      created_at: nowIso,
    };
    const productData = await offlineDb.products.bulkGet(
      p.p_items.map((l) => l.product_id)
    );
    const productById = new Map(
      productData
        .filter((prod): prod is NonNullable<typeof prod> => Boolean(prod))
        .map((prod) => [prod.id, prod])
    );
    const recomputed = calculateInvoiceTotals(
      p.p_items.map((line) => {
        const product = productById.get(line.product_id);
        return {
          qtyBase: line.qty_base,
          freeQtyBase: line.free_qty_base ?? 0,
          unitRateBase: line.unit_rate_base,
          discountPercent: line.discount_percent ?? 0,
          gstRate: product?.gst_rate ?? 0,
          taxMode: product?.tax_mode ?? "exclusive",
        };
      }),
      "27",
      p.p_party_state_code ?? "27",
      p.p_bill_discount_type
        ? {
            type: p.p_bill_discount_type,
            value: p.p_bill_discount_value ?? 0,
          }
        : null
    );
    const detailedLines: InvoiceItem[] = p.p_items.map((line, idx) => {
      const product = productById.get(line.product_id);
      const calc = recomputed.lines[idx];
      return {
        id: `offline-line-${item.id ?? 0}-${idx}`,
        invoice_id: invoiceId,
        product_id: line.product_id,
        batch_id: line.batch_id ?? "",
        product_name_snapshot: product?.name ?? line.product_id,
        hsn_snapshot: product?.hsn_code ?? null,
        qty_base: line.qty_base,
        free_qty_base: line.free_qty_base ?? 0,
        unit_rate_base: line.unit_rate_base,
        discount_percent: line.discount_percent ?? 0,
        bill_discount_amount: calc ? Number(calc.billDiscountAmount) : 0,
        gst_rate: product?.gst_rate ?? 0,
        taxable_value: calc ? Number(calc.taxableValue) : 0,
        cgst: calc ? Number(calc.cgst) : 0,
        sgst: calc ? Number(calc.sgst) : 0,
        igst: calc ? Number(calc.igst) : 0,
        line_total: calc ? Number(calc.lineTotal) : 0,
      };
    });
    return { invoice, lines: detailedLines, items: detailedLines, creditNotes: [] };
  }

  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const [{ data: inv }, { data: items }, { data: cns }] = await Promise.all([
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

  if (!inv) return null;

  const typedItems = (items as InvoiceItem[] | null) ?? [];
  return {
    invoice: inv as Invoice,
    lines: typedItems,
    items: typedItems,
    creditNotes: (cns as CreditNote[] | null) ?? [],
  };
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

  await syncInventoryFromSupabase(shopId);
  return data as VoidInvoiceResult;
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
