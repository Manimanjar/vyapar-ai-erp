import { offlineDb } from "@/lib/offline/db";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { BatchInput, ProductInput } from "@/lib/validators/inventory";
import type { Batch, Product } from "@/types/database";

export type ExpiryStatus =
  | "EXPIRED"
  | "EXPIRING_30"
  | "EXPIRING_60"
  | "EXPIRING_90"
  | "HEALTHY";

export interface InventoryProductSummary {
  product: Product;
  batches: Batch[];
  totalValidQtyBase: number;
  totalExpiredQtyBase: number;
  nearestValidBatch: Batch | null;
  expiryStatus: ExpiryStatus;
  isLowStock: boolean;
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getBatchExpiryStatus(
  expiryDate: string | null,
  todayIso: string = getTodayIso()
): ExpiryStatus {
  if (!expiryDate) return "HEALTHY";
  if (expiryDate < todayIso) return "EXPIRED";

  const todayMs = new Date(`${todayIso}T00:00:00Z`).getTime();
  const expMs = new Date(`${expiryDate}T00:00:00Z`).getTime();
  const diffDays = Math.ceil((expMs - todayMs) / (1000 * 60 * 60 * 24));

  if (diffDays <= 30) return "EXPIRING_30";
  if (diffDays <= 60) return "EXPIRING_60";
  if (diffDays <= 90) return "EXPIRING_90";
  return "HEALTHY";
}

export function sortBatchesFefo(batches: Batch[]): Batch[] {
  return [...batches].sort((a, b) => {
    if (!a.expiry_date && !b.expiry_date) return 0;
    if (!a.expiry_date) return 1;
    if (!b.expiry_date) return -1;
    return a.expiry_date.localeCompare(b.expiry_date);
  });
}

export async function syncInventoryFromSupabase(shopId: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;

  const [{ data: prodData }, { data: batchData }] = await Promise.all([
    supabase
      .from("products")
      .select("*")
      .eq("shop_id", shopId)
      .order("name", { ascending: true }),
    supabase
      .from("batches")
      .select("*")
      .eq("shop_id", shopId)
      .order("expiry_date", { ascending: true }),
  ]);

  if (prodData) {
    await offlineDb.products.where("shop_id").equals(shopId).delete();
    if (prodData.length > 0) {
      await offlineDb.products.bulkPut(prodData as Product[]);
    }
  }

  if (batchData) {
    await offlineDb.batches.where("shop_id").equals(shopId).delete();
    if (batchData.length > 0) {
      await offlineDb.batches.bulkPut(batchData as Batch[]);
    }
  }
}

export async function listInventoryWithBatches(
  shopId: string
): Promise<InventoryProductSummary[]> {
  const [products, batches] = await Promise.all([
    offlineDb.products.where("shop_id").equals(shopId).toArray(),
    offlineDb.batches.where("shop_id").equals(shopId).toArray(),
  ]);

  const todayIso = getTodayIso();
  const batchesByProduct = new Map<string, Batch[]>();

  for (const batch of batches) {
    const existing = batchesByProduct.get(batch.product_id) ?? [];
    existing.push(batch);
    batchesByProduct.set(batch.product_id, existing);
  }

  return products
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((product) => {
      const productBatches = sortBatchesFefo(
        batchesByProduct.get(product.id) ?? []
      );
      let totalValidQtyBase = 0;
      let totalExpiredQtyBase = 0;
      let nearestValidBatch: Batch | null = null;
      let worstStatus: ExpiryStatus = "HEALTHY";

      for (const batch of productBatches) {
        if (!batch.is_active) continue;
        const status = getBatchExpiryStatus(batch.expiry_date, todayIso);
        if (status === "EXPIRED") {
          totalExpiredQtyBase += batch.qty_available_base;
          if (batch.qty_available_base > 0 && nearestValidBatch === null) {
            worstStatus = "EXPIRED";
          }
        } else {
          totalValidQtyBase += batch.qty_available_base;
          if (batch.qty_available_base > 0 && nearestValidBatch === null) {
            nearestValidBatch = batch;
            worstStatus = status;
          }
        }
      }

      return {
        product,
        batches: productBatches,
        totalValidQtyBase,
        totalExpiredQtyBase,
        nearestValidBatch,
        expiryStatus: worstStatus,
        isLowStock: totalValidQtyBase <= product.reorder_level_base,
      };
    });
}

export async function upsertProduct(
  shopId: string,
  input: ProductInput,
  productId?: string
): Promise<Product> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured");
  }

  const payload = {
    shop_id: shopId,
    name: input.name.trim(),
    sku: input.sku?.trim() || null,
    barcode: input.barcode?.trim() || null,
    hsn_code: input.hsn_code?.trim() || null,
    category: input.category?.trim() || null,
    salt_composition: input.salt_composition?.trim() || null,
    tax_mode: input.tax_mode,
    gst_rate: input.gst_rate,
    pack_unit: input.pack_unit.trim(),
    loose_unit: input.loose_unit.trim(),
    conversion_factor: input.conversion_factor,
    reorder_level_base: input.reorder_level_base,
    preferred_supplier_id: input.preferred_supplier_id ?? null,
    is_public_catalog: input.is_public_catalog,
    updated_at: new Date().toISOString(),
  };

  const query = productId
    ? supabase
        .from("products")
        .update(payload)
        .eq("id", productId)
        .eq("shop_id", shopId)
        .select("*")
        .single()
    : supabase.from("products").insert(payload).select("*").single();

  const { data, error } = await query;
  if (error || !data) {
    throw new Error(error?.message ?? "Failed to save product");
  }

  const saved = data as Product;
  await offlineDb.products.put(saved);
  return saved;
}

export async function addBatch(
  shopId: string,
  input: BatchInput
): Promise<Batch> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured");
  }

  const { data, error } = await supabase
    .from("batches")
    .insert({
      shop_id: shopId,
      product_id: input.product_id,
      batch_no: input.batch_no.trim(),
      expiry_date: input.expiry_date || null,
      mrp: input.mrp,
      purchase_rate: input.purchase_rate,
      sale_rate: input.sale_rate,
      qty_available_base: input.qty_available_base,
      is_active: input.is_active,
    })
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to add batch");
  }

  const saved = data as Batch;
  await offlineDb.batches.put(saved);
  return saved;
}

export async function adjustBatchStock(
  shopId: string,
  batchId: string,
  deltaBase: number,
  reason: string
): Promise<number> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured");
  }

  const { data, error } = await supabase.rpc("adjust_batch_stock", {
    p_shop_id: shopId,
    p_batch_id: batchId,
    p_delta_base: deltaBase,
    p_reason: reason,
  });

  if (error) {
    throw new Error(error.message);
  }

  const result = data as { new_qty: number };
  await offlineDb.batches.update(batchId, {
    qty_available_base: result.new_qty,
    updated_at: new Date().toISOString(),
  });
  return result.new_qty;
}
