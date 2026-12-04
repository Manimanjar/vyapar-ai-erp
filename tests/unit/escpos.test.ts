import { describe, expect, it } from "vitest";
import { buildUpiUri } from "@/lib/invoice/upiQr";
import { buildEscPosReceipt } from "@/lib/printer/escpos";

describe("ESC/POS thermal receipt builder", () => {
  it("formats 58mm (32-char) and 80mm (48-char) receipts with ESC/POS init and cut bytes", () => {
    const baseData = {
      shopName: "Mani Medicals",
      shopGstin: "27AABCU9603R1ZM",
      shopPhone: "9876543210",
      invoiceNo: "INV-26-27-00001",
      invoiceDate: "2026-12-04",
      partyName: "Walk-in Cash",
      items: [{ name: "Dolo 650", qtyLabel: "10 TAB", amount: "32.00" }],
      subtotal: "28.57",
      cgstTotal: "1.71",
      sgstTotal: "1.72",
      igstTotal: "0.00",
      roundOff: "0.00",
      grandTotal: "32.00",
      upiUri: buildUpiUri({
        upiId: "mani@okicici",
        shopName: "Mani Medicals",
        amount: "32.00",
        invoiceNo: "INV-26-27-00001",
      }),
      showBrandFooter: true,
    };

    const bytes58 = buildEscPosReceipt({ ...baseData, paperWidth: 58 });
    const bytes80 = buildEscPosReceipt({ ...baseData, paperWidth: 80 });

    // Starts with ESC @ (0x1B 0x40)
    expect(bytes58[0]).toBe(0x1b);
    expect(bytes58[1]).toBe(0x40);
    // Ends with GS V 66 0 (0x1D 0x56 0x42 0x00)
    expect(bytes58.slice(-4)).toEqual(new Uint8Array([0x1d, 0x56, 0x42, 0x00]));
    // 80mm has wider divider lines than 58mm
    expect(bytes80.length).toBeGreaterThan(bytes58.length);
  });
});
