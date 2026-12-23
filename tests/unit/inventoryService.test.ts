import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { offlineDb } from "@/lib/offline/db";
import {
  addBatch,
  getBatchExpiryStatus,
  listInventoryWithBatches,
  upsertProduct,
} from "@/lib/services/inventoryService";
import type { ProductInput } from "@/lib/validators/inventory";

const SHOP_ID = "550e8400-e29b-41d4-a716-446655440000";

const BASE_PRODUCT: ProductInput = {
  name: "Toor Dal Loose",
  sku: null,
  barcode: null,
  hsn_code: "0713",
  category: "Pulses",
  salt_composition: null,
  tax_mode: "exclusive",
  gst_rate: 5,
  pack_unit: "KG",
  loose_unit: "GM",
  conversion_factor: 1,
  reorder_level_base: 5,
  preferred_supplier_id: null,
  is_public_catalog: false,
};

describe("inventoryService offline fallback & expiry status", () => {
  beforeEach(async () => {
    await Promise.all([
      offlineDb.products.clear(),
      offlineDb.batches.clear(),
      offlineDb.syncQueue.clear(),
    ]);
  });

  it("saves products and batches locally with queued sync ops when offline", async () => {
    const product = await upsertProduct(SHOP_ID, {
      ...BASE_PRODUCT,
      barcode: "VYLOOSE001",
    });
    expect(product.shop_id).toBe(SHOP_ID);
    expect(product.barcode).toBe("VYLOOSE001");
    expect(await offlineDb.products.get(product.id)).toBeTruthy();

    const batch = await addBatch(SHOP_ID, {
      product_id: product.id,
      batch_no: "B01",
      expiry_date: null,
      mrp: 180,
      purchase_rate: 150,
      sale_rate: 180,
      qty_available_base: 25,
      is_active: true,
    });
    expect(await offlineDb.batches.get(batch.id)).toBeTruthy();

    const queued = await offlineDb.syncQueue.toArray();
    expect(queued.map((q) => q.operationType).sort()).toEqual([
      "add_batch",
      "upsert_product",
    ]);
    expect(queued.every((q) => q.status === "pending")).toBe(true);

    const inventory = await listInventoryWithBatches(SHOP_ID);
    expect(inventory).toHaveLength(1);
    expect(inventory[0]?.totalValidQtyBase).toBe(25);
    expect(inventory[0]?.nearestValidBatch?.id).toBe(batch.id);
  });

  it("rejects duplicate barcodes within the same shop", async () => {
    await upsertProduct(SHOP_ID, { ...BASE_PRODUCT, barcode: "8901234567890" });
    await expect(
      upsertProduct(SHOP_ID, {
        ...BASE_PRODUCT,
        name: "Duplicate Item",
        barcode: " 8901234567890 ",
      })
    ).rejects.toThrow(/DUPLICATE_BARCODE/);
  });

  it("keeps EXPIRED status when an expired batch precedes healthy stock", async () => {
    const product = await upsertProduct(SHOP_ID, BASE_PRODUCT);
    await addBatch(SHOP_ID, {
      product_id: product.id,
      batch_no: "OLD",
      expiry_date: "2020-01-01",
      mrp: 100,
      purchase_rate: 80,
      sale_rate: 100,
      qty_available_base: 10,
      is_active: true,
    });
    await addBatch(SHOP_ID, {
      product_id: product.id,
      batch_no: "NEW",
      expiry_date: "2099-01-01",
      mrp: 100,
      purchase_rate: 80,
      sale_rate: 100,
      qty_available_base: 20,
      is_active: true,
    });

    const inventory = await listInventoryWithBatches(SHOP_ID);
    expect(inventory[0]?.totalExpiredQtyBase).toBe(10);
    expect(inventory[0]?.totalValidQtyBase).toBe(20);
    expect(inventory[0]?.expiryStatus).toBe("EXPIRED");
  });

  it("classifies batch expiry thresholds correctly", () => {
    expect(getBatchExpiryStatus("2026-12-01", "2026-12-23")).toBe("EXPIRED");
    expect(getBatchExpiryStatus("2027-01-10", "2026-12-23")).toBe(
      "EXPIRING_30"
    );
    expect(getBatchExpiryStatus("2027-02-10", "2026-12-23")).toBe(
      "EXPIRING_60"
    );
    expect(getBatchExpiryStatus("2027-03-10", "2026-12-23")).toBe(
      "EXPIRING_90"
    );
    expect(getBatchExpiryStatus("2027-06-10", "2026-12-23")).toBe("HEALTHY");
    expect(getBatchExpiryStatus(null, "2026-12-23")).toBe("HEALTHY");
  });
});
