import { describe, expect, it } from "vitest";
import {
  buildLooseProductCode,
  encodeCode39,
  getLabelBarcodeValue,
  resolveProductByBarcode,
} from "@/lib/barcode/looseBarcode";

const products = [
  {
    id: "550e8400-e29b-41d4-a716-446655440000",
    barcode: "8901234567890",
    sku: "TATA-1KG",
  },
  {
    id: "660e8400-e29b-41d4-a716-446655440000",
    barcode: null,
    sku: null,
  },
];

describe("loose item barcodes", () => {
  it("generates a stable Code-39-safe code from the product id", () => {
    expect(buildLooseProductCode("660e8400-e29b-41d4-a716-446655440000")).toBe(
      "VY660E8400E29B"
    );
    expect(buildLooseProductCode("")).toBe("VYPRODUCT");
  });

  it("resolves scanned manufacturer barcodes, SKUs and generated loose codes", () => {
    expect(resolveProductByBarcode(products, "8901234567890")?.id).toBe(
      products[0].id
    );
    expect(resolveProductByBarcode(products, "  tata-1kg ")?.id).toBe(
      products[0].id
    );
    expect(resolveProductByBarcode(products, "vy660e8400")?.id).toBe(
      products[1].id
    );
    expect(resolveProductByBarcode(products, "vy660e8400e29b")?.id).toBe(
      products[1].id
    );
    expect(resolveProductByBarcode(products, "UNKNOWN")).toBeNull();
    expect(resolveProductByBarcode(products, "   ")).toBeNull();
  });

  it("uses manufacturer barcode when present, else generated loose code", () => {
    expect(getLabelBarcodeValue(products[0])).toBe("8901234567890");
    expect(getLabelBarcodeValue(products[1])).toBe("VY660E8400E29B");
  });

  it("encodes a printable Code-39 barcode with start/stop guards", () => {
    const barcode = encodeCode39("VY660E8400");
    expect(barcode.value).toBe("VY660E8400");
    // 12 characters (10 + 2 guards) x 5 bars each.
    expect(barcode.bars).toHaveLength(12 * 5);
    expect(barcode.width).toBeGreaterThan(200);
    expect(barcode.bars.every((b) => b.width === 1 || b.width === 3)).toBe(true);

    // Unsupported characters are stripped, never produce invalid output.
    const sanitized = encodeCode39("ab$%*");
    expect(sanitized.value).toBe("AB$%");
    expect(encodeCode39("***").value).toBe("VY");
  });
});
