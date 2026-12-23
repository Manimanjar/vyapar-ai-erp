import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { offlineDb } from "@/lib/offline/db";
import { syncEngine } from "@/lib/offline/syncEngine";
import {
  computeOfflineInvoiceTotals,
  getInvoiceDetail,
  listInvoices,
  submitSaleInvoice,
} from "@/lib/services/billingService";
import {
  createParty,
  listParties,
} from "@/lib/services/partyService";
import type { Batch, CreateSaleInvoiceParams, Product } from "@/types/database";

const SHOP_ID = "550e8400-e29b-41d4-a716-446655440000";
const PRODUCT_ID = "550e8400-e29b-41d4-a716-446655440002";
const BATCH_ID = "550e8400-e29b-41d4-a716-446655440003";

const PRODUCT: Product = {
  id: PRODUCT_ID,
  shop_id: SHOP_ID,
  name: "Basmati Rice 1kg",
  sku: "RICE-1KG",
  barcode: null,
  hsn_code: "1006",
  category: "Grains",
  salt_composition: null,
  tax_mode: "exclusive",
  gst_rate: 18,
  pack_unit: "BAG",
  loose_unit: "GM",
  conversion_factor: 1000,
  reorder_level_base: 1000,
  preferred_supplier_id: null,
  is_public_catalog: false,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const BATCH: Batch = {
  id: BATCH_ID,
  shop_id: SHOP_ID,
  product_id: PRODUCT_ID,
  batch_no: "R01",
  expiry_date: null,
  mrp: 120,
  purchase_rate: 90,
  sale_rate: 100,
  qty_available_base: 10,
  is_active: true,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const INVOICE_PARAMS: CreateSaleInvoiceParams = {
  p_shop_id: SHOP_ID,
  p_idempotency_key: "idem-offline-bill-1",
  p_draft_client_id: null,
  p_party_id: null,
  p_party_name: "Walk-in Cash",
  p_party_gstin: null,
  p_party_state_code: "27",
  p_invoice_date: "2026-12-23",
  p_fy_code: "26-27",
  p_payment_mode: "cash",
  p_amount_paid: 212,
  p_round_off: 0,
  p_bill_discount_type: "percent",
  p_bill_discount_value: 10,
  p_items: [
    {
      product_id: PRODUCT_ID,
      batch_id: BATCH_ID,
      qty_base: 2,
      unit_rate_base: 100,
      discount_percent: 0,
    },
  ],
};

describe("offline billing, drafts and party queue", () => {
  beforeEach(async () => {
    await Promise.all([
      offlineDb.products.clear(),
      offlineDb.batches.clear(),
      offlineDb.parties.clear(),
      offlineDb.recentInvoices.clear(),
      offlineDb.syncQueue.clear(),
    ]);
    await offlineDb.products.put(PRODUCT);
    await offlineDb.batches.put(BATCH);
  });

  it("computes offline totals with bill discount and queues optimistic sale", async () => {
    const totals = await computeOfflineInvoiceTotals(INVOICE_PARAMS);
    expect(totals.subtotal).toBe("180.00");
    expect(totals.billDiscountTotal).toBe("20.00");
    expect(totals.discountTotal).toBe("20.00");
    expect(totals.cgstTotal).toBe("16.20");
    expect(totals.sgstTotal).toBe("16.20");
    expect(totals.grandTotal).toBe("212.00");

    const outcome = await submitSaleInvoice(
      INVOICE_PARAMS,
      212,
      false,
      null
    );
    expect(outcome.isOffline).toBe(true);
    expect(outcome.grandTotal).toBe(212);
    expect(outcome.invoiceNo).toMatch(/^DRAFT-/);

    const batch = await offlineDb.batches.get(BATCH_ID);
    expect(batch?.qty_available_base).toBe(8);

    const queued = await offlineDb.syncQueue.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.operationType).toBe("create_sale_invoice");
    expect(
      (queued[0]?.payload as CreateSaleInvoiceParams)
        .p_bill_discount_type
    ).toBe("percent");

    const invoices = await listInvoices(SHOP_ID);
    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.grand_total).toBe(212);
    expect(invoices[0]?.discount_total).toBe(20);

    const detail = await getInvoiceDetail(
      SHOP_ID,
      `draft-${INVOICE_PARAMS.p_idempotency_key}`
    );
    expect(detail?.lines[0]?.bill_discount_amount).toBe(20);
    expect(detail?.lines[0]?.taxable_value).toBe(180);
  });

  it("allows creating parties offline and queues them for sync", async () => {
    const party = await createParty(SHOP_ID, {
      type: "customer",
      name: "Lakshmi Stores",
      phone: "9876543210",
      gstin: null,
      state_code: "27",
      credit_limit: 500,
      opening_balance: 100,
    });
    expect(party.name).toBe("Lakshmi Stores");
    expect(party.current_balance).toBe(100);

    const local = await listParties(SHOP_ID, "customer");
    expect(local.map((p) => p.id)).toContain(party.id);

    const queued = await offlineDb.syncQueue.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.operationType).toBe("create_party");
    expect(queued[0]?.payload).toMatchObject({
      shop_id: SHOP_ID,
      party_id: party.id,
      name: "Lakshmi Stores",
    });

    const counts = await syncEngine.getCounts();
    expect(counts.pendingCount).toBe(1);
  });
});
