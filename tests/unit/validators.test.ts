import { describe, expect, it } from "vitest";
import { createInvoicePayloadSchema } from "@/lib/validators/billing";
import { batchSchema } from "@/lib/validators/inventory";
import { shopSchema } from "@/lib/validators/shop";

describe("validators", () => {
  it("accepts valid shop with Indian GSTIN, state code, and UPI ID", () => {
    const result = shopSchema.safeParse({
      name: "Mani Medicals",
      slug: "mani-medicals",
      gstin: "27AABCU9603R1ZM",
      state_code: "27",
      phone: "9876543210",
      upi_id: "manimedicals@okicici",
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid GSTIN and invalid state code", () => {
    const badGstin = shopSchema.safeParse({
      name: "Mani Medicals",
      slug: "mani-medicals",
      gstin: "INVALID123",
      state_code: "27",
    });
    expect(badGstin.success).toBe(false);

    const badState = shopSchema.safeParse({
      name: "Mani Medicals",
      slug: "mani-medicals",
      state_code: "99",
    });
    expect(badState.success).toBe(false);
  });

  it("rejects negative quantities in batch and invoice payloads", () => {
    const badBatch = batchSchema.safeParse({
      product_id: "550e8400-e29b-41d4-a716-446655440000",
      batch_no: "B001",
      mrp: 100,
      purchase_rate: 70,
      sale_rate: 90,
      qty_available_base: -5,
    });
    expect(badBatch.success).toBe(false);

    const badInvoice = createInvoicePayloadSchema.safeParse({
      shop_id: "550e8400-e29b-41d4-a716-446655440000",
      idempotency_key: "550e8400-e29b-41d4-a716-446655440001",
      party_name: "Walk-in",
      invoice_date: "2026-12-03",
      fy_code: "26-27",
      payment_mode: "cash",
      amount_paid: 100,
      items: [
        {
          product_id: "550e8400-e29b-41d4-a716-446655440002",
          qty_base: -1,
          unit_rate_base: 50,
        },
      ],
    });
    expect(badInvoice.success).toBe(false);
  });
});
