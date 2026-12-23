import { offlineDb } from "@/lib/offline/db";
import { syncEngine } from "@/lib/offline/syncEngine";
import { getSupabaseClient } from "@/lib/supabase/client";
import { fetchAllRows, type RangeQuery } from "@/lib/supabase/fetchAll";
import { toLocalDateIso } from "@/lib/date/localDate";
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
  return toLocalDateIso();
}

function isNavigatorOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

function isNetworkErrorMessage(message: string | undefined): boolean {
  const msg = (message ?? "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("load failed") ||
    msg.includes("fetch failed") ||
    msg.includes("timeout") ||
    msg.includes("offline") ||
    msg.includes("socket")
  );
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

  const loadProducts = async (): Promise<Product[] | null> => {
    try {
      return await fetchAllRows<Product>(
        () =>
          supabase
            .from("products")
            .select("*")
            .eq("shop_id", shopId)
            .order("name", { ascending: true })
            .order("id", { ascending: true }) as unknown as RangeQuery<Product>
      );
    } catch {
      return null;
    }
  };
  const loadBatches = async (): Promise<Batch[] | null> => {
    try {
      return await fetchAllRows<Batch>(
        () =>
          supabase
            .from("batches")
            .select("*")
            .eq("shop_id", shopId)
            .order("expiry_date", { ascending: true })
            .order("id", { ascending: true }) as unknown as RangeQuery<Batch>
      );
    } catch {
      return null;
    }
  };

  const [prodData, batchData, queued] = await Promise.all([
    loadProducts(),
    loadBatches(),
    offlineDb.syncQueue
      .where("status")
      .anyOf(["pending", "syncing"])
      .toArray(),
  ]);

  // Preserve locally created/edited rows still awaiting sync so a refresh does
  // not wipe optimistic offline inventory before the queue drains.
  const pendingProductIds = new Set<string>();
  const pendingBatchIds = new Set<string>();
  for (const item of queued) {
    if (item.operationType === "upsert_product") {
      const p = item.payload as { product_id?: string };
      if (p.product_id) pendingProductIds.add(p.product_id);
    } else if (item.operationType === "add_batch") {
      const p = item.payload as { batch_id?: string };
      if (p.batch_id) pendingBatchIds.add(p.batch_id);
    }
  }

  if (prodData) {
    const serverProducts = prodData as Product[];
    // Pending local rows win even when the server already has an older copy
    // (offline edit of an existing product).
    const preserved = pendingProductIds.size
      ? (
          await offlineDb.products.where("shop_id").equals(shopId).toArray()
        ).filter((p) => pendingProductIds.has(p.id))
      : [];
    await offlineDb.products.where("shop_id").equals(shopId).delete();
    if (serverProducts.length > 0) {
      await offlineDb.products.bulkPut(serverProducts);
    }
    if (preserved.length > 0) {
      await offlineDb.products.bulkPut(preserved);
    }
  }

  if (batchData) {
    const serverBatches = batchData as Batch[];
    const preserved = pendingBatchIds.size
      ? (
          await offlineDb.batches.where("shop_id").equals(shopId).toArray()
        ).filter((b) => pendingBatchIds.has(b.id))
      : [];
    await offlineDb.batches.where("shop_id").equals(shopId).delete();
    if (serverBatches.length > 0) {
      await offlineDb.batches.bulkPut(serverBatches);
    }
    if (preserved.length > 0) {
      await offlineDb.batches.bulkPut(preserved);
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

      for (const batch of productBatches) {
        if (!batch.is_active) continue;
        const status = getBatchExpiryStatus(batch.expiry_date, todayIso);
        if (status === "EXPIRED") {
          totalExpiredQtyBase += batch.qty_available_base;
        } else {
          totalValidQtyBase += batch.qty_available_base;
          if (batch.qty_available_base > 0 && nearestValidBatch === null) {
            nearestValidBatch = batch;
          }
        }
      }

      // Expired stock always takes precedence over healthy stock; otherwise
      // the worst/nearest valid batch status drives the badge.
      const expiryStatus: ExpiryStatus =
        totalExpiredQtyBase > 0
          ? "EXPIRED"
          : nearestValidBatch
            ? getBatchExpiryStatus(nearestValidBatch.expiry_date, todayIso)
            : "HEALTHY";

      return {
        product,
        batches: productBatches,
        totalValidQtyBase,
        totalExpiredQtyBase,
        nearestValidBatch,
        expiryStatus,
        isLowStock: totalValidQtyBase <= product.reorder_level_base,
      };
    });
}

export async function upsertProduct(
  shopId: string,
  input: ProductInput,
  productId?: string
): Promise<Product> {
  const existing = productId
    ? await offlineDb.products.get(productId)
    : undefined;
  const nowIso = new Date().toISOString();
  const normalizedBarcode = input.barcode?.trim() || null;
  const normalizedSku = input.sku?.trim() || null;

  // Client-side per-shop barcode uniqueness check (mirrors DB unique index).
  if (normalizedBarcode) {
    const siblings = await offlineDb.products
      .where("shop_id")
      .equals(shopId)
      .toArray();
    const duplicate = siblings.find(
      (p) =>
        p.id !== productId &&
        (p.barcode ?? "").trim().toUpperCase() ===
          normalizedBarcode.toUpperCase()
    );
    if (duplicate) {
      throw new Error(
        `DUPLICATE_BARCODE: Barcode "${normalizedBarcode}" is already assigned to ${duplicate.name}.`
      );
    }
  }

  const resolvedId = productId ?? crypto.randomUUID();
  const localProduct: Product = {
    id: resolvedId,
    shop_id: shopId,
    name: input.name.trim(),
    sku: normalizedSku,
    barcode: normalizedBarcode,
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
    created_at: existing?.created_at ?? nowIso,
    updated_at: nowIso,
  };

  const supabase = getSupabaseClient();
  let fallbackToQueue = !supabase || !isNavigatorOnline();

  if (supabase && !fallbackToQueue) {
    const payload = {
      shop_id: shopId,
      name: localProduct.name,
      sku: localProduct.sku,
      barcode: localProduct.barcode,
      hsn_code: localProduct.hsn_code,
      category: localProduct.category,
      salt_composition: localProduct.salt_composition,
      tax_mode: localProduct.tax_mode,
      gst_rate: localProduct.gst_rate,
      pack_unit: localProduct.pack_unit,
      loose_unit: localProduct.loose_unit,
      conversion_factor: localProduct.conversion_factor,
      reorder_level_base: localProduct.reorder_level_base,
      preferred_supplier_id: localProduct.preferred_supplier_id,
      is_public_catalog: localProduct.is_public_catalog,
      updated_at: nowIso,
    };
    try {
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
      if (!error && data) {
        const saved = data as Product;
        await offlineDb.products.put(saved);
        return saved;
      }
      if (error) {
        const networkish = isNetworkErrorMessage(error.message);
        const uniqueViolation =
          error.code === "23505" ||
          (error.message ?? "").toLowerCase().includes("duplicate key");
        if (uniqueViolation) {
          throw new Error(
            `DUPLICATE_BARCODE: ${error.message || "Barcode/SKU already exists."}`
          );
        }
        if (networkish || !isNavigatorOnline()) {
          fallbackToQueue = true;
        } else {
          throw new Error(error.message ?? "Failed to save product");
        }
      } else {
        throw new Error("Failed to save product");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.startsWith("DUPLICATE_BARCODE")) throw err;
      if (isNetworkErrorMessage(message) || !isNavigatorOnline()) {
        fallbackToQueue = true;
      } else {
        throw err;
      }
    }
  }

  if (fallbackToQueue) {
    await offlineDb.products.put(localProduct);
    await syncEngine.enqueue(
      "upsert_product",
      { shop_id: shopId, product_id: resolvedId, data: input },
      `upsert-product-${resolvedId}-${crypto.randomUUID()}`
    );
    return localProduct;
  }

  throw new Error("Failed to save product");
}

export async function addBatch(
  shopId: string,
  input: BatchInput
): Promise<Batch> {
  const nowIso = new Date().toISOString();
  const batchId = crypto.randomUUID();
  const localBatch: Batch = {
    id: batchId,
    shop_id: shopId,
    product_id: input.product_id,
    batch_no: input.batch_no.trim(),
    expiry_date: input.expiry_date || null,
    mrp: input.mrp,
    purchase_rate: input.purchase_rate,
    sale_rate: input.sale_rate,
    qty_available_base: input.qty_available_base,
    is_active: input.is_active,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const supabase = getSupabaseClient();
  let fallbackToQueue = !supabase || !isNavigatorOnline();

  if (supabase && !fallbackToQueue) {
    try {
      const { data, error } = await supabase
        .from("batches")
        .insert({
          shop_id: shopId,
          product_id: input.product_id,
          batch_no: localBatch.batch_no,
          expiry_date: localBatch.expiry_date,
          mrp: input.mrp,
          purchase_rate: input.purchase_rate,
          sale_rate: input.sale_rate,
          qty_available_base: input.qty_available_base,
          is_active: input.is_active,
        })
        .select("*")
        .single();

      if (!error && data) {
        const saved = data as Batch;
        await offlineDb.batches.put(saved);
        return saved;
      }
      if (error) {
        if (isNetworkErrorMessage(error.message) || !isNavigatorOnline()) {
          fallbackToQueue = true;
        } else {
          throw new Error(error.message ?? "Failed to add batch");
        }
      } else {
        throw new Error("Failed to add batch");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (isNetworkErrorMessage(message) || !isNavigatorOnline()) {
        fallbackToQueue = true;
      } else {
        throw err;
      }
    }
  }

  if (fallbackToQueue) {
    await offlineDb.batches.put(localBatch);
    await syncEngine.enqueue(
      "add_batch",
      { shop_id: shopId, batch_id: batchId, data: input },
      `add-batch-${batchId}-${crypto.randomUUID()}`
    );
    return localBatch;
  }

  throw new Error("Failed to add batch");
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
