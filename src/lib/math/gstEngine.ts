import Decimal from "decimal.js";
import type { TaxMode } from "@/types/database";

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export interface LineItemInput {
  qtyBase: number;
  freeQtyBase?: number;
  unitRateBase: string | number;
  discountPercent?: string | number;
  gstRate: string | number;
  taxMode: TaxMode;
}

export interface LineItemResult {
  qtyBase: number;
  freeQtyBase: number;
  unitRateBase: string;
  discountPercent: string;
  gstRate: string;
  taxMode: TaxMode;
  grossAmount: string;
  discountAmount: string;
  taxableValue: string;
  cgst: string;
  sgst: string;
  igst: string;
  taxTotal: string;
  lineTotal: string;
}

export interface InvoiceTotalsResult {
  lines: LineItemResult[];
  subtotal: string;
  discountTotal: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  roundOff: string;
  grandTotal: string;
}

export function toBaseUnits(
  packs: number,
  loose: number,
  conversionFactor: number
): number {
  if (!Number.isInteger(conversionFactor) || conversionFactor < 1) {
    throw new Error("conversionFactor must be an integer >= 1");
  }
  if (!Number.isInteger(packs) || packs < 0) {
    throw new Error("packs must be a non-negative integer");
  }
  if (!Number.isInteger(loose) || loose < 0) {
    throw new Error("loose must be a non-negative integer");
  }
  return packs * conversionFactor + loose;
}

export function formatBaseUnits(
  qtyBase: number,
  conversionFactor: number,
  packUnit: string,
  looseUnit: string
): string {
  if (!Number.isInteger(conversionFactor) || conversionFactor < 1) {
    throw new Error("conversionFactor must be an integer >= 1");
  }
  if (!Number.isInteger(qtyBase) || qtyBase < 0) {
    throw new Error("qtyBase must be a non-negative integer");
  }
  if (conversionFactor === 1) {
    return `${qtyBase} ${looseUnit}`;
  }
  const packs = Math.floor(qtyBase / conversionFactor);
  const loose = qtyBase % conversionFactor;
  if (packs > 0 && loose > 0) {
    return `${packs} ${packUnit} + ${loose} ${looseUnit}`;
  }
  if (packs > 0) {
    return `${packs} ${packUnit}`;
  }
  return `${loose} ${looseUnit}`;
}

export function isInterstateSupply(
  shopStateCode: string,
  partyStateCode?: string | null
): boolean {
  const normalizedParty = partyStateCode?.trim() ?? "";
  if (normalizedParty === "") {
    return false;
  }
  return normalizedParty !== shopStateCode.trim();
}

export function calculateLineItem(
  input: LineItemInput,
  shopStateCode: string,
  partyStateCode?: string | null
): LineItemResult {
  const qty = new Decimal(input.qtyBase);
  const rate = new Decimal(input.unitRateBase);
  const discountPct = new Decimal(input.discountPercent ?? 0);
  const gstRate = new Decimal(input.gstRate);

  const gross = qty.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const discountAmt = gross
    .times(discountPct.dividedBy(100))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const netAfterDiscount = gross.minus(discountAmt);

  let taxable: Decimal;
  let taxTotal: Decimal;

  if (input.taxMode === "inclusive") {
    const divisor = new Decimal(1).plus(gstRate.dividedBy(100));
    taxable = netAfterDiscount
      .dividedBy(divisor)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    taxTotal = netAfterDiscount.minus(taxable);
  } else {
    taxable = netAfterDiscount;
    taxTotal = taxable
      .times(gstRate.dividedBy(100))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  let cgst = new Decimal(0);
  let sgst = new Decimal(0);
  let igst = new Decimal(0);

  if (isInterstateSupply(shopStateCode, partyStateCode)) {
    igst = taxTotal;
  } else {
    cgst = taxTotal.dividedBy(2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    sgst = taxTotal.minus(cgst);
  }

  const lineTotal = taxable.plus(cgst).plus(sgst).plus(igst);

  return {
    qtyBase: input.qtyBase,
    freeQtyBase: input.freeQtyBase ?? 0,
    unitRateBase: rate.toFixed(4),
    discountPercent: discountPct.toFixed(2),
    gstRate: gstRate.toFixed(2),
    taxMode: input.taxMode,
    grossAmount: gross.toFixed(2),
    discountAmount: discountAmt.toFixed(2),
    taxableValue: taxable.toFixed(2),
    cgst: cgst.toFixed(2),
    sgst: sgst.toFixed(2),
    igst: igst.toFixed(2),
    taxTotal: taxTotal.toFixed(2),
    lineTotal: lineTotal.toFixed(2),
  };
}

export function calculateInvoiceTotals(
  items: LineItemInput[],
  shopStateCode: string,
  partyStateCode?: string | null
): InvoiceTotalsResult {
  const lines = items.map((item) =>
    calculateLineItem(item, shopStateCode, partyStateCode)
  );

  let subtotal = new Decimal(0);
  let discountTotal = new Decimal(0);
  let cgstTotal = new Decimal(0);
  let sgstTotal = new Decimal(0);
  let igstTotal = new Decimal(0);

  for (const line of lines) {
    subtotal = subtotal.plus(line.taxableValue);
    discountTotal = discountTotal.plus(line.discountAmount);
    cgstTotal = cgstTotal.plus(line.cgst);
    sgstTotal = sgstTotal.plus(line.sgst);
    igstTotal = igstTotal.plus(line.igst);
  }

  const preRoundGrandTotal = subtotal
    .plus(cgstTotal)
    .plus(sgstTotal)
    .plus(igstTotal);
  const roundedGrandTotal = preRoundGrandTotal.toDecimalPlaces(
    0,
    Decimal.ROUND_HALF_UP
  );
  const roundOff = roundedGrandTotal.minus(preRoundGrandTotal);

  return {
    lines,
    subtotal: subtotal.toFixed(2),
    discountTotal: discountTotal.toFixed(2),
    cgstTotal: cgstTotal.toFixed(2),
    sgstTotal: sgstTotal.toFixed(2),
    igstTotal: igstTotal.toFixed(2),
    roundOff: roundOff.toFixed(2),
    grandTotal: roundedGrandTotal.toFixed(2),
  };
}

export function getIndianFYCode(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1; // 1-12
  const fyStartYear = month >= 4 ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  const startShort = String(fyStartYear).slice(-2);
  const endShort = String(fyEndYear).slice(-2);
  return `${startShort}-${endShort}`;
}
