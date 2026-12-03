import { describe, expect, it } from "vitest";
import {
  calculateInvoiceTotals,
  calculateLineItem,
  formatBaseUnits,
  getIndianFYCode,
  toBaseUnits,
} from "@/lib/math/gstEngine";

describe("gstEngine", () => {
  it("converts packs and loose units to base units and formats back", () => {
    expect(toBaseUnits(2, 3, 10)).toBe(23);
    expect(toBaseUnits(0, 5, 10)).toBe(5);
    expect(formatBaseUnits(23, 10, "STRIP", "TAB")).toBe("2 STRIP + 3 TAB");
    expect(formatBaseUnits(20, 10, "STRIP", "TAB")).toBe("2 STRIP");
    expect(formatBaseUnits(7, 10, "STRIP", "TAB")).toBe("7 TAB");
    expect(formatBaseUnits(5, 1, "PCS", "PCS")).toBe("5 PCS");
  });

  it("calculates exclusive GST with intrastate CGST/SGST split", () => {
    const line = calculateLineItem(
      {
        qtyBase: 2,
        unitRateBase: "100.00",
        discountPercent: "10",
        gstRate: "18",
        taxMode: "exclusive",
      },
      "27",
      "27"
    );

    expect(line.grossAmount).toBe("200.00");
    expect(line.discountAmount).toBe("20.00");
    expect(line.taxableValue).toBe("180.00");
    expect(line.cgst).toBe("16.20");
    expect(line.sgst).toBe("16.20");
    expect(line.igst).toBe("0.00");
    expect(line.lineTotal).toBe("212.40");
  });

  it("calculates inclusive GST back-calculating taxable value accurately", () => {
    const line = calculateLineItem(
      {
        qtyBase: 1,
        unitRateBase: "118.00",
        gstRate: "18",
        taxMode: "inclusive",
      },
      "27",
      "29"
    );

    expect(line.taxableValue).toBe("100.00");
    expect(line.cgst).toBe("0.00");
    expect(line.sgst).toBe("0.00");
    expect(line.igst).toBe("18.00");
    expect(line.lineTotal).toBe("118.00");
  });

  it("avoids IEEE-754 0.1 + 0.2 floating-point drift", () => {
    const totals = calculateInvoiceTotals(
      [
        {
          qtyBase: 1,
          unitRateBase: "0.10",
          gstRate: "0",
          taxMode: "exclusive",
        },
        {
          qtyBase: 1,
          unitRateBase: "0.20",
          gstRate: "0",
          taxMode: "exclusive",
        },
      ],
      "27",
      "27"
    );

    expect(totals.subtotal).toBe("0.30");
    expect(totals.roundOff).toBe("-0.30");
    expect(totals.grandTotal).toBe("0.00");
  });

  it("rounds grand total to nearest rupee and computes roundOff", () => {
    const totals = calculateInvoiceTotals(
      [
        {
          qtyBase: 1,
          unitRateBase: "99.60",
          gstRate: "5",
          taxMode: "exclusive",
        },
      ],
      "27",
      "27"
    );

    // 99.60 + 5% (4.98 -> cgst 2.49 + sgst 2.49) = 104.58 -> rounds to 105.00
    expect(totals.subtotal).toBe("99.60");
    expect(totals.cgstTotal).toBe("2.49");
    expect(totals.sgstTotal).toBe("2.49");
    expect(totals.roundOff).toBe("0.42");
    expect(totals.grandTotal).toBe("105.00");
  });

  it("computes Indian financial year code correctly", () => {
    expect(getIndianFYCode(new Date("2026-04-01T00:00:00Z"))).toBe("26-27");
    expect(getIndianFYCode(new Date("2027-03-31T00:00:00Z"))).toBe("26-27");
    expect(getIndianFYCode(new Date("2026-02-15T00:00:00Z"))).toBe("25-26");
  });
});
