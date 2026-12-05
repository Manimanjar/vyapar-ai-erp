import { describe, expect, it } from "vitest";
import {
  computeReorderSuggestions,
  groupReorderBySupplier,
} from "@/lib/analytics/reorderEngine";
import type { InventoryProductSummary } from "@/lib/services/inventoryService";
import type { Party } from "@/types/database";

const SUPPLIER_A: Party = {
  id: "sup-a",
  shop_id: "shop-1",
  type: "supplier",
  name: "Apollo Pharma",
  phone: "9876543210",
  gstin: null,
  state_code: "27",
  address: null,
  credit_limit: 0,
  opening_balance: 0,
  current_balance: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const ITEM_LOW: InventoryProductSummary = {
  product: {
    id: "prod-1",
    shop_id: "shop-1",
    name: "Dolo 650",
    sku: "DOLO",
    barcode: null,
    hsn_code: "3004",
    category: "Pharma",
    salt_composition: null,
    tax_mode: "inclusive",
    gst_rate: 12,
    pack_unit: "STRIP",
    loose_unit: "TAB",
    conversion_factor: 15,
    reorder_level_base: 30,
    preferred_supplier_id: "sup-a",
    is_public_catalog: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  batches: [],
  totalValidQtyBase: 10,
  totalExpiredQtyBase: 0,
  nearestValidBatch: null,
  expiryStatus: "HEALTHY",
  isLowStock: true,
};

describe("reorderEngine", () => {
  it("computes 30-day sales velocity and groups POs by preferred_supplier_id", () => {
    const suggestions = computeReorderSuggestions(
      [ITEM_LOW],
      [{ productId: "prod-1", qtyBaseSold30d: 90 }],
      [SUPPLIER_A],
      15
    );

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.dailyVelocityBase).toBe(3);
    expect(suggestions[0]?.suggestedOrderPacks).toBe(3); // (45 - 10) / 15 = 2.33 -> 3 packs

    const groups = groupReorderBySupplier(suggestions, "Mani Medicals");
    expect(groups).toHaveLength(1);
    expect(groups[0]?.supplierName).toBe("Apollo Pharma");
    expect(groups[0]?.whatsappUrl).toContain("https://wa.me/919876543210");
  });
});
