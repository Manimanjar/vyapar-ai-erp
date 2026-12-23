import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { offlineDb } from "@/lib/offline/db";
import { syncInventoryFromSupabase } from "@/lib/services/inventoryService";
import type { Batch, Product } from "@/types/database";

const { serverState } = vi.hoisted(() => ({
  serverState: {
    products: [] as Product[],
    batches: [] as Batch[],
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  getSupabaseClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            order: () => ({
              range: async (from: number, to: number) => {
                const rows =
                  table === "products"
                    ? serverState.products
                    : serverState.batches;
                return { data: rows.slice(from, to + 1), error: null };
              },
            }),
          }),
        }),
      }),
    }),
  }),
}));

const SHOP_ID = "550e8400-e29b-41d4-a716-446655440000";

function makeProduct(id: string, name: string): Product {
  return {
    id,
    shop_id: SHOP_ID,
    name,
    sku: null,
    barcode: null,
    hsn_code: null,
    category: null,
    salt_composition: null,
    tax_mode: "exclusive",
    gst_rate: 5,
    pack_unit: "KG",
    loose_unit: "GM",
    conversion_factor: 1000,
    reorder_level_base: 0,
    preferred_supplier_id: null,
    is_public_catalog: false,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

function makeBatch(id: string, productId: string, batchNo: string): Batch {
  return {
    id,
    shop_id: SHOP_ID,
    product_id: productId,
    batch_no: batchNo,
    expiry_date: null,
    mrp: 100,
    purchase_rate: 80,
    sale_rate: 100,
    qty_available_base: 10,
    is_active: true,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

describe("syncInventoryFromSupabase pending queue preservation", () => {
  beforeEach(async () => {
    await Promise.all([
      offlineDb.products.clear(),
      offlineDb.batches.clear(),
      offlineDb.syncQueue.clear(),
    ]);
    serverState.products = [];
    serverState.batches = [];
  });

  it("keeps offline-created and offline-edited rows over server copies", async () => {
    const localNew = makeProduct("11111111-1111-4111-8111-111111111111", "New Loose Dal");
    const editedLocal = makeProduct("22222222-2222-4222-8222-222222222222", "Edited Local Name");
    const serverOnly = makeProduct("33333333-3333-4333-8333-333333333333", "Server Product");
    serverState.products = [
      makeProduct(editedLocal.id, "Old Server Name"),
      serverOnly,
    ];

    const localBatch = makeBatch("44444444-4444-4444-8444-444444444444", localNew.id, "LOCAL-B1");
    const serverBatch = makeBatch("55555555-5555-4555-8555-555555555555", serverOnly.id, "SERVER-B1");
    serverState.batches = [serverBatch];

    await offlineDb.products.bulkPut([localNew, editedLocal]);
    await offlineDb.batches.put(localBatch);
    await offlineDb.syncQueue.bulkAdd([
      {
        idempotencyKey: "upsert-local-new",
        draftInvoiceNo: "DRAFT-AAAAAA",
        operationType: "upsert_product",
        payload: { shop_id: SHOP_ID, product_id: localNew.id, data: {} as never },
        status: "pending",
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
        createdAt: 1,
      },
      {
        idempotencyKey: "upsert-local-edit",
        draftInvoiceNo: "DRAFT-BBBBBB",
        operationType: "upsert_product",
        payload: { shop_id: SHOP_ID, product_id: editedLocal.id, data: {} as never },
        status: "pending",
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
        createdAt: 2,
      },
      {
        idempotencyKey: "add-local-batch",
        draftInvoiceNo: "DRAFT-CCCCCC",
        operationType: "add_batch",
        payload: { shop_id: SHOP_ID, batch_id: localBatch.id, data: {} as never },
        status: "pending",
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
        createdAt: 3,
      },
    ]);

    await syncInventoryFromSupabase(SHOP_ID);

    const products = await offlineDb.products.where("shop_id").equals(SHOP_ID).toArray();
    const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));
    expect(productNames[localNew.id]).toBe("New Loose Dal");
    expect(productNames[editedLocal.id]).toBe("Edited Local Name");
    expect(productNames[serverOnly.id]).toBe("Server Product");

    const batches = await offlineDb.batches.where("shop_id").equals(SHOP_ID).toArray();
    expect(batches.map((b) => b.id).sort()).toEqual(
      [localBatch.id, serverBatch.id].sort()
    );
  });
});
