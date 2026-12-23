import type {
  AddBatchPayload,
  CreatePartyPayload,
  SalesOrderQueuePayload,
  SyncQueueItem,
  UpsertProductPayload,
} from "@/lib/offline/db";
import type { SyncExecutor } from "@/lib/offline/syncEngine";
import { getSupabaseClient } from "@/lib/supabase/client";
import { salesOrderSchema } from "@/lib/validators/field";
import type { SalesOrderInput } from "@/lib/validators/field";
import type {
  CommitPurchaseBillParams,
  CreateSaleInvoiceParams,
  RecordPartyPaymentParams,
} from "@/types/database";

function throwRpcError(error: { message: string; code?: string }): never {
  const err = new Error(error.message) as Error & { code?: string };
  if (error.code) err.code = error.code;
  throw err;
}

export const executeSyncItemWithSupabase: SyncExecutor = async (
  item: SyncQueueItem
): Promise<void> => {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase client is not configured");
  }

  if (item.operationType === "create_sale_invoice") {
    const p = item.payload as CreateSaleInvoiceParams;
    const { error } = await supabase.rpc("create_sale_invoice", p);
    if (error) throwRpcError(error);
    return;
  }

  if (item.operationType === "record_party_payment") {
    const p = item.payload as RecordPartyPaymentParams;
    const { error } = await supabase.rpc("record_party_payment", {
      ...p,
      p_idempotency_key: p.p_idempotency_key ?? item.idempotencyKey,
    });
    if (error) throwRpcError(error);
    return;
  }

  if (item.operationType === "commit_purchase_bill") {
    const p = item.payload as CommitPurchaseBillParams;
    const { error } = await supabase.rpc("commit_purchase_bill", {
      ...p,
      p_idempotency_key: p.p_idempotency_key ?? item.idempotencyKey,
    });
    if (error) throwRpcError(error);
    return;
  }

  if (item.operationType === "sales_order") {
    const raw = item.payload as Partial<SalesOrderQueuePayload>;
    const parsed = salesOrderSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(
        `INVALID_INPUT: ${parsed.error.issues[0]?.message ?? "Malformed field order payload"}`
      );
    }
    const p = parsed.data;
    const row = {
      id: raw.order_id ?? crypto.randomUUID(),
      shop_id: p.shop_id,
      order_source: p.order_source,
      party_id: p.party_id ?? null,
      customer_name: p.customer_name,
      customer_phone: p.customer_phone ?? null,
      items_json: p.items,
      estimated_total: Number.isFinite(p.estimated_total)
        ? p.estimated_total
        : 0,
      status: "pending" as const,
      gps_lat: p.gps_lat ?? null,
      gps_lng: p.gps_lng ?? null,
      created_by:
        typeof raw.created_by === "string" && raw.created_by.trim()
          ? raw.created_by
          : null,
    };
    // Replaying after an ambiguous timeout must not duplicate the order.
    const { error } = await supabase
      .from("sales_orders")
      .upsert(row, { onConflict: "id", ignoreDuplicates: true });
    if (error) throwRpcError(error);
    return;
  }

  if (item.operationType === "upsert_product") {
    const p = item.payload as UpsertProductPayload;
    const { error } = await supabase.from("products").upsert(
      {
        id: p.product_id,
        shop_id: p.shop_id,
        name: p.data.name.trim(),
        sku: p.data.sku?.trim() || null,
        barcode: p.data.barcode?.trim() || null,
        hsn_code: p.data.hsn_code?.trim() || null,
        category: p.data.category?.trim() || null,
        salt_composition: p.data.salt_composition?.trim() || null,
        tax_mode: p.data.tax_mode,
        gst_rate: p.data.gst_rate,
        pack_unit: p.data.pack_unit.trim(),
        loose_unit: p.data.loose_unit.trim(),
        conversion_factor: p.data.conversion_factor,
        reorder_level_base: p.data.reorder_level_base,
        preferred_supplier_id: p.data.preferred_supplier_id ?? null,
        is_public_catalog: p.data.is_public_catalog ?? false,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
    if (error) throwRpcError(error);
    return;
  }

  if (item.operationType === "add_batch") {
    const p = item.payload as AddBatchPayload;
    const { error } = await supabase.rpc("sync_product_batch", {
      p_shop_id: p.shop_id,
      p_batch_id: p.batch_id,
      p_idempotency_key: item.idempotencyKey,
      p_batch: {
        product_id: p.data.product_id,
        batch_no: p.data.batch_no.trim(),
        expiry_date: p.data.expiry_date || null,
        mrp: p.data.mrp,
        purchase_rate: p.data.purchase_rate,
        sale_rate: p.data.sale_rate,
        qty_available_base: p.data.qty_available_base,
        is_active: p.data.is_active,
      },
    });
    if (error) throwRpcError(error);
    return;
  }

  if (item.operationType === "create_party") {
    const p = item.payload as CreatePartyPayload;
    const nowIso = new Date().toISOString();
    // ignoreDuplicates preserves any balance/payment updates already applied
    // on the server if this replay follows an ambiguous timeout.
    const { error } = await supabase.from("parties").upsert(
      {
        id: p.party_id,
        shop_id: p.shop_id,
        type: p.type,
        name: p.name.trim(),
        phone: p.phone,
        gstin: p.gstin,
        state_code: p.state_code,
        address: p.address,
        credit_limit: p.credit_limit,
        opening_balance: p.opening_balance,
        current_balance: p.opening_balance,
        created_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: "id", ignoreDuplicates: true }
    );
    if (error) throwRpcError(error);
  }
};

export type { SalesOrderInput };
