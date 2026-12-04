import { describe, expect, it } from "vitest";
import {
  generateInventoryCsvTemplate,
  parseInventoryCsv,
} from "@/lib/inventory/csv";

describe("inventory CSV parser", () => {
  it("parses the generated CSV template cleanly with zero errors", () => {
    const csv = generateInventoryCsvTemplate();
    const result = parseInventoryCsv(csv);

    expect(result.errorRows).toHaveLength(0);
    expect(result.validRows).toHaveLength(1);
    expect(result.validRows[0]?.name).toBe("Dolo 650mg Strip");
    expect(result.validRows[0]?.conversion_factor).toBe(15);
    expect(result.validRows[0]?.qty_packs).toBe(20);
  });

  it("separates valid rows from malformed rows with column errors", () => {
    const csv = [
      "name,sku,hsn_code,gst_rate,tax_mode,pack_unit,loose_unit,conversion_factor,batch_no,expiry_date,mrp,purchase_rate,sale_rate,qty_packs",
      "Paracetamol 500,PARA500,3004,12,inclusive,STRIP,TAB,10,B101,2027-06-30,20,14,18,5",
      ",BAD01,3004,150,inclusive,STRIP,TAB,0,,2027-06-30,-5,10,12,-2",
    ].join("\n");

    const result = parseInventoryCsv(csv);

    expect(result.validRows).toHaveLength(1);
    expect(result.errorRows).toHaveLength(1);
    expect(result.errorRows[0]?.rowNumber).toBe(3);
    expect(result.errorRows[0]?.errors.length).toBeGreaterThan(0);
  });
});
