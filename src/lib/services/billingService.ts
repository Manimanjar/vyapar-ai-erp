import Decimal from "decimal.js";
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
  items: InvoiceItem[];
  creditNotes: CreditNote[];
}

export async function submitSaleInvoice(
  params: CreateSaleInvoiceParams,
  computedGrandTotal: number,
  isOnline: boolean,
  sourceOrderId?: string | null
): Promise<SubmitInvoiceOutcome> {
  const supabase = getSupabaseClient();

  if (isOnline && supabase) {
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

    // If it's a business logic error (stock/expiry), surface it immediately
    if (
      error &&
      (error.message.includes("INSUFFICIENT_STOCK") ||
        error.message.includes("EXPIRED_BATCH") ||
        error.message.includes("UNAUTHORIZED"))
    ) {
      throw new Error(error.message);
    }
  }

  // Offline / network fallback: optimistic Dexie deduction + FIFO syncQueue
  for (const line of params.p_items) {
    const needed = line.qty_base + (line.free_qty_base ?? 0);
    if (line.batch_id) {
      const batch = await offlineDb.batches.get(line.batch_id);
      if (batch) {
        await offlineDb.batches.update(batch.id, {
          qty_available_base: Math.max(0, batch.qty_available_base - needed),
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
    grandTotal: computedGrandTotal,
    isOffline: true,
  };
}

export async function listInvoices(shopId: string): Promise<Invoice[]> {
  const queued = await offlineDb.syncQueue
    .where("operationType")
    .equals("create_sale_invoice")
    .toArray();

  const offlineDrafts: Invoice[] = queued
    .filter((q) => {
      const p = q.payload as CreateSaleInvoiceParams;
      return p.p_shop_id === shopId;
    })
    .map((q) => {
      const p = q.payload as CreateSaleInvoiceParams;
      return {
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
        subtotal: 0,
        discount_total: 0,
        cgst_total: 0,
        sgst_total: 0,
        igst_total: 0,
        round_off: p.p_round_off,
        grand_total: p.p_amount_paid,
        payment_mode: p.p_payment_mode,
        amount_paid: p.p_amount_paid,
        status: "posted",
        created_by: "offline",
        created_at: new Date(q.createdAt).toISOString(),
      };
    });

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

  return {
    invoice: inv as Invoice,
    items: (items as InvoiceItem[] | null) ?? [],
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
  grandTotal: string | number
): string {
  const totalFormatted = new Decimal(grandTotal).toFixed(2);
  const text = encodeURIComponent(
    `Thank you for shopping at ${shopName}!\nInvoice: ${invoiceNo}\nTotal: ₹${totalFormatted}`
  );
  const digits = (phone ?? "").replace(/\D/g, "").slice(-10);
  if (digits.length === 10) {
    return `https://wa.me/91${digits}?text=${text}`;
  }
  return `https://wa.me/?text=${text}`;
}
