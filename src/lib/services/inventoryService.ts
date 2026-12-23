import { createDraftInvoiceNo, offlineDb } from "@/lib/offline/db";
import { getSupabaseClient } from "@/lib/supabase/client";
import { fetchAllRows, type RangeQuery } from "@/lib/supabase/fetchAll";
import { toLocalDateIso } from "@/lib/date/localDate";
import type { BatchInput, ProductInput } from "@/lib/validators/inventory";
import type { Batch, CreateSaleInvoiceParams, Product } from "@/types/database";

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

const RETAINED_QUEUE_STATUSES = ["pending", "syncing", "conflict", "failed"];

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
    offlineDb.syncQueue.where("status").anyOf(RETAINED_QUEUE_STATUSES).toArray(),
  ]);

  // Preserve locally created/edited rows still awaiting sync (including rows
  // that failed/conflicted so they remain visible until user resolution).
  const pendingProductIds = new Set<string>();
  const pendingBatchIds = new Set<string>();
  const queuedSales: CreateSaleInvoiceParams[] = [];
  for (const item of queued) {
    if (item.operationType === "upsert_product") {
      const p = item.payload as { product_id?: string };
      if (p.product_id) pendingProductIds.add(p.product_id);
    } else if (item.operationType === "add_batch") {
      const p = item.payload as { batch_id?: string };
      if (p.batch_id) pendingBatchIds.add(p.batch_id);
    } else if (item.operationType === "create_sale_invoice") {
      queuedSales.push(item.payload as CreateSaleInvoiceParams);
    }
  }

  const localProducts = await offlineDb.products
    .where("shop_id")
    .equals(shopId)
    .toArray();
  const localBatches = await offlineDb.batches
    .where("shop_id")
    .equals(shopId)
    .toArray();

  await offlineDb.transaction(
    "rw",
    [offlineDb.products, offlineDb.batches],
    async () => {
      if (prodData) {
        const mergedProducts = new Map<string, Product>();
        for (const p of prodData as Product[]) mergedProducts.set(p.id, p);
        for (const p of localProducts) {
          if (pendingProductIds.has(p.id)) mergedProducts.set(p.id, p);
        }
        await offlineDb.products.where("shop_id").equals(shopId).delete();
        if (mergedProducts.size > 0) {
          await offlineDb.products.bulkPut(Array.from(mergedProducts.values()));
        }
      }

      if (batchData) {
        const mergedBatches = new Map<string, Batch>();
        for (const b of batchData as Batch[]) mergedBatches.set(b.id, b);
        for (const b of localBatches) {
          if (pendingBatchIds.has(b.id)) mergedBatches.set(b.id, b);
        }

        // Re-apply optimistic deductions for queued offline sales, otherwise
        // refreshing from the server silently resurrects already-sold stock.
        for (const sale of queuedSales) {
          for (const line of sale.p_items ?? []) {
            if (!line.batch_id) continue;
            const batch = mergedBatches.get(line.batch_id);
            if (!batch) continue;
            const needed =
              Math.max(0, Math.floor(Number(line.qty_base) || 0)) +
              Math.max(0, Math.floor(Number(line.free_qty_base) || 0));
            if (needed <= 0) continue;
            mergedBatches.set(batch.id, {
              ...batch,
              qty_available_base: Math.max(
                0,
                batch.qty_available_base - needed
              ),
            });
          }
        }

        await offlineDb.batches.where("shop_id").equals(shopId).delete();
        if (mergedBatches.size > 0) {
          await offlineDb.batches.bulkPut(Array.from(mergedBatches.values()));
        }
      }
    }
  );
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

async function updateQueuedOperation(
  idempotencyKey: string,
  operationType: "upsert_product" | "add_batch",
  payload: unknown
): Promise<void> {
  await offlineDb.transaction("rw", offlineDb.syncQueue, async () => {
    const existing = await offlineDb.syncQueue
      .where("idempotencyKey")
      .equals(idempotencyKey)
      .first();
    if (existing?.id !== undefined) {
      await offlineDb.syncQueue.update(existing.id, {
        payload: payload as never,
        status: "pending",
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
        leaseOwner: null,
        leaseUntil: null,
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("vyapar:sync-enqueued"));
      }
      return;
    }
    await offlineDb.syncQueue.add({
      idempotencyKey,
      draftInvoiceNo: createDraftInvoiceNo(idempotencyKey),
      operationType,
      payload: payload as never,
      status: "pending",
      errorCode: null,
      errorMessage: null,
      retryCount: 0,
      createdAt: Date.now(),
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("vyapar:sync-enqueued"));
    }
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
    is_public_catalog: input.is_public_catalog ?? false,
    created_at: existing?.created_at ?? nowIso,
    updated_at: nowIso,
  };

  const deterministicKey = `upsert-product-${resolvedId}`;
  const queuedExisting = await offlineDb.syncQueue
    .where("idempotencyKey")
    .equals(deterministicKey)
    .first();

  const queueForLater = async (): Promise<Product> => {
    await offlineDb.products.put(localProduct);
    await updateQueuedOperation(deterministicKey, "upsert_product", {
      shop_id: shopId,
      product_id: resolvedId,
      data: input,
    });
    return localProduct;
  };

  // If an earlier offline edit is still queued, keep editing the queued
  // payload instead of racing the server with an out-of-order update.
  if (queuedExisting && queuedExisting.status !== "syncing") {
    return queueForLater();
  }

  const supabase = getSupabaseClient();
  let fallbackToQueue = !supabase || !isNavigatorOnline();

  if (supabase && !fallbackToQueue) {
    const payload = {
      id: resolvedId,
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
      // Upsert by client UUID works for both new offline-created products and
      // edits, avoiding PGRST116 when the initial insert hasn't synced yet.
      const { data, error } = await supabase
        .from("products")
        .upsert(payload, { onConflict: "id" })
        .select("*")
        .single();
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
    return queueForLater();
  }

  throw new Error("Failed to save product");
}

function mergeBatchRows(
  existing: Batch | undefined,
  shopId: string,
  batchId: string,
  input: BatchInput,
  deltaQty: number,
  nowIso: string
): Batch {
  return {
    id: existing?.id ?? batchId,
    shop_id: shopId,
    product_id: input.product_id,
    batch_no: input.batch_no.trim(),
    expiry_date: input.expiry_date || null,
    mrp: input.mrp,
    purchase_rate: input.purchase_rate,
    sale_rate: input.sale_rate,
    qty_available_base: (existing?.qty_available_base ?? 0) + deltaQty,
    is_active: input.is_active,
    created_at: existing?.created_at ?? nowIso,
    updated_at: nowIso,
  };
}

export async function addBatch(
  shopId: string,
  input: BatchInput
): Promise<Batch> {
  const nowIso = new Date().toISOString();
  const batchNo = input.batch_no.trim();

  // Offline duplicate batches with the same natural key (shop, product,
  // batch_no) must merge locally; inserting a second row would fail unique
  // constraints during sync and lose stock.
  const siblings = await offlineDb.batches
    .where("shop_id")
    .equals(shopId)
    .toArray();
  const existing = siblings.find(
    (b) =>
      b.product_id === input.product_id &&
      b.batch_no.trim().toUpperCase() === batchNo.toUpperCase()
  );

  const batchId = existing?.id ?? crypto.randomUUID();
  const deltaQty = input.qty_available_base;
  const localBatch = mergeBatchRows(
    existing,
    shopId,
    batchId,
    input,
    deltaQty,
    nowIso
  );
  const idempotencyKey = `add-batch-${crypto.randomUUID()}`;

  const supabase = getSupabaseClient();
  let fallbackToQueue = !supabase || !isNavigatorOnline();

  if (supabase && !fallbackToQueue) {
    try {
      const { data, error } = await supabase.rpc("sync_product_batch", {
        p_shop_id: shopId,
        p_batch_id: batchId,
        p_idempotency_key: idempotencyKey,
        p_batch: {
          product_id: input.product_id,
          batch_no: batchNo,
          expiry_date: input.expiry_date || null,
          mrp: input.mrp,
          purchase_rate: input.purchase_rate,
          sale_rate: input.sale_rate,
          qty_available_base: deltaQty,
          is_active: input.is_active,
        },
      });
      if (!error && data) {
        const saved = data as Batch;
        if (existing && existing.id !== saved.id) {
          await offlineDb.batches.delete(existing.id);
        }
        if (saved.id !== localBatch.id) {
          // A server-side batch with the same natural key already existed.
          await offlineDb.batches.delete(localBatch.id);
        }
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
    await updateQueuedOperation(idempotencyKey, "add_batch", {
      shop_id: shopId,
      batch_id: localBatch.id,
      mode: "merge",
      data: { ...input, batch_no: batchNo, qty_available_base: deltaQty },
    });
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

