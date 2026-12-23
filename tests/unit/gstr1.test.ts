import { describe, expect, it } from "vitest";
import { buildGstr1Report, gstr1ToCsv } from "@/lib/analytics/gstr1";
import type { Invoice, InvoiceItem } from "@/types/database";

const SAMPLE_INVOICES: Invoice[] = [
  {
    id: "inv-1",
    shop_id: "shop-1",
    invoice_no: "INV-26-27-00001",
    draft_client_id: null,
    idempotency_key: "key-1",
    party_id: "p-1",
    party_name_snapshot: "Apollo Pharma",
    party_gstin_snapshot: "27AABCU9603R1ZM",
    party_state_code: "27",
    invoice_date: "2026-12-05",
    subtotal: 100,
    discount_total: 0,
    cgst_total: 6,
    sgst_total: 6,
    igst_total: 0,
    round_off: 0,
    grand_total: 112,
    payment_mode: "cash",
    amount_paid: 112,
    status: "posted",
    created_by: "u-1",
    created_at: "2026-12-05T00:00:00Z",
  },
  {
    id: "inv-2",
    shop_id: "shop-1",
    invoice_no: "INV-26-27-00002",
    draft_client_id: null,
    idempotency_key: "key-2",
    party_id: null,
    party_name_snapshot: "Walk-in Cash",
    party_gstin_snapshot: null,
    party_state_code: "27",
    invoice_date: "2026-12-05",
    subtotal: 50,
    discount_total: 0,
    cgst_total: 2.5,
    sgst_total: 2.5,
    igst_total: 0,
    round_off: 0,
    grand_total: 55,
    payment_mode: "upi",
    amount_paid: 55,
    status: "posted",
    created_by: "u-1",
    created_at: "2026-12-05T00:00:00Z",
  },
];

const SAMPLE_ITEMS: InvoiceItem[] = [
  {
    id: "it-1",
    invoice_id: "inv-1",
    product_id: "prod-1",
    batch_id: "b-1",
    product_name_snapshot: "Dolo 650",
    hsn_snapshot: "3004",
    qty_base: 10,
    free_qty_base: 0,
    unit_rate_base: 10,
    discount_percent: 0,
    gst_rate: 12,
    taxable_value: 100,
    cgst: 6,
    sgst: 6,
    igst: 0,
    line_total: 112,
  },
  {
    id: "it-2",
    invoice_id: "inv-2",
    product_id: "prod-2",
    batch_id: "b-2",
    product_name_snapshot: "Bandage",
    hsn_snapshot: "3004",
    qty_base: 5,
    free_qty_base: 0,
    unit_rate_base: 10,
    discount_percent: 0,
    gst_rate: 10,
    taxable_value: 50,
    cgst: 2.5,
    sgst: 2.5,
    igst: 0,
    line_total: 55,
  },
];

describe("gstr1", () => {
  it("classifies B2B vs B2C invoices and aggregates HSN totals", () => {
    const report = buildGstr1Report(SAMPLE_INVOICES, SAMPLE_ITEMS);

    expect(report.b2b).toHaveLength(1);
    expect(report.b2b[0]?.partyGstin).toBe("27AABCU9603R1ZM");
    expect(report.b2c.invoiceCount).toBe(1);
    expect(report.b2c.grandTotal).toBe("55.00");

    expect(report.hsn).toHaveLength(1);
    expect(report.hsn[0]?.hsnCode).toBe("3004");
    expect(report.hsn[0]?.totalQtyBase).toBe(15);
    expect(report.hsn[0]?.taxableValue).toBe("150.00");
  });

  it("includes free quantity in HSN totals and neutralizes CSV formulas", () => {
    const freeItems: InvoiceItem[] = [
      { ...SAMPLE_ITEMS[0]!, free_qty_base: 3 },
    ];
    const report = buildGstr1Report([SAMPLE_INVOICES[0]!], freeItems);
    expect(report.hsn[0]?.totalQtyBase).toBe(13);

    const invoices: Invoice[] = [
      { ...SAMPLE_INVOICES[0]!, party_name_snapshot: "=HYPERLINK(\"x\")" },
    ];
    const csv = gstr1ToCsv(buildGstr1Report(invoices, []));
    expect(csv).toContain("'=HYPERLINK");
  });

  it("escapes commas, quotes and newlines in CSV output", () => {
    const invoices: Invoice[] = [
      {
        ...SAMPLE_INVOICES[0]!,
        party_name_snapshot: 'Sharma, "Medical"\nStore',
      },
    ];
    const csv = gstr1ToCsv(buildGstr1Report(invoices, []));
    expect(csv).toContain(
      'B2B,INV-26-27-00001,2026-12-05,"Sharma, ""Medical""\nStore (27AABCU9603R1ZM)",100.00,6.00,6.00,0.00,112.00'
    );
  });
});
