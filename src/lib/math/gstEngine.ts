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

export interface BillDiscountInput {
  type: "percent" | "flat";
  value: string | number;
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
  billDiscountAmount: string;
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
  billDiscountTotal: string;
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

/**
 * Coerces untrusted numeric input (including NaN/Infinity/decimals/negatives)
 * into a safe non-negative integer. Used by UI quantity inputs so an empty or
 * malformed field can never crash render or produce a fractional base unit.
 */
export function toSafeNonNegativeInt(value: unknown): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), 1_000_000_000);
}

/** Splits a base-unit quantity into whole packs + loose units. */
export function baseUnitsToPackLoose(
  qtyBase: number,
  conversionFactor: number
): { packs: number; loose: number } {
  const conv =
    Number.isInteger(conversionFactor) && conversionFactor >= 1
      ? conversionFactor
      : 1;
  const safeQty = toSafeNonNegativeInt(qtyBase);
  if (conv === 1) {
    return { packs: 0, loose: safeQty };
  }
  return {
    packs: Math.floor(safeQty / conv),
    loose: safeQty % conv,
  };
}

/**
 * Normalizes a packs+loose pair so loose units roll over into packs when
 * loose >= conversion factor. Invalid/negative/fractional inputs are coerced
 * to safe integers.
 */
export function normalizePackLoose(
  packsInput: unknown,
  looseInput: unknown,
  conversionFactor: number
): { packs: number; loose: number } {
  const conv =
    Number.isInteger(conversionFactor) && conversionFactor >= 1
      ? conversionFactor
      : 1;
  const packs = toSafeNonNegativeInt(packsInput);
  const loose = toSafeNonNegativeInt(looseInput);
  if (conv === 1) {
    return { packs: 0, loose: packs + loose };
  }
  return {
    packs: packs + Math.floor(loose / conv),
    loose: loose % conv,
  };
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

function toFiniteDecimal(value: string | number, label: string): Decimal {
  const dec = new Decimal(value);
  if (!dec.isFinite()) {
    throw new RangeError(`${label} must be a finite number`);
  }
  return dec;
}

function computeLineItemWithBillDiscount(
  input: LineItemInput,
  shopStateCode: string,
  partyStateCode: string | null | undefined,
  billDiscountAmount: Decimal
): LineItemResult {
  const qty = toFiniteDecimal(input.qtyBase, "qtyBase");
  const rate = toFiniteDecimal(input.unitRateBase, "unitRateBase");
  const discountPct = toFiniteDecimal(
    input.discountPercent ?? 0,
    "discountPercent"
  );
  const gstRate = toFiniteDecimal(input.gstRate, "gstRate");

  if (qty.isNegative()) {
    throw new RangeError("qtyBase must be non-negative");
  }
  if (rate.isNegative()) {
    throw new RangeError("unitRateBase must be non-negative");
  }
  if (discountPct.isNegative() || discountPct.gt(100)) {
    throw new RangeError("discountPercent must be between 0 and 100");
  }
  if (gstRate.isNegative() || gstRate.gt(100)) {
    throw new RangeError("gstRate must be between 0 and 100");
  }

  const gross = qty.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const lineDiscountAmt = gross
    .times(discountPct.dividedBy(100))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const netAfterLineDiscount = gross.minus(lineDiscountAmt);
  const safeBillDiscount = Decimal.max(
    0,
    Decimal.min(
      billDiscountAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      netAfterLineDiscount
    )
  );
  const netAfterAllDiscounts = netAfterLineDiscount.minus(safeBillDiscount);

  let taxable: Decimal;
  let taxTotal: Decimal;

  if (input.taxMode === "inclusive") {
    const divisor = new Decimal(1).plus(gstRate.dividedBy(100));
    taxable = netAfterAllDiscounts
      .dividedBy(divisor)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    taxTotal = netAfterAllDiscounts.minus(taxable);
  } else {
    taxable = netAfterAllDiscounts;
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
  const totalDiscount = lineDiscountAmt.plus(safeBillDiscount);

  return {
    qtyBase: input.qtyBase,
    freeQtyBase: input.freeQtyBase ?? 0,
    unitRateBase: rate.toFixed(4),
    discountPercent: discountPct.toFixed(2),
    gstRate: gstRate.toFixed(2),
    taxMode: input.taxMode,
    grossAmount: gross.toFixed(2),
    discountAmount: totalDiscount.toFixed(2),
    billDiscountAmount: safeBillDiscount.toFixed(2),
    taxableValue: taxable.toFixed(2),
    cgst: cgst.toFixed(2),
    sgst: sgst.toFixed(2),
    igst: igst.toFixed(2),
    taxTotal: taxTotal.toFixed(2),
    lineTotal: lineTotal.toFixed(2),
  };
}

export function calculateLineItem(
  input: LineItemInput,
  shopStateCode: string,
  partyStateCode?: string | null
): LineItemResult {
  return computeLineItemWithBillDiscount(
    input,
    shopStateCode,
    partyStateCode,
    new Decimal(0)
  );
}

/**
 * Resolves the absolute bill-level discount from either a percentage of the
 * post-line-discount net total or a flat rupee amount (clamped to net total).
 */
export function calculateBillDiscountAmount(
  totalNetAfterLineDiscount: Decimal,
  billDiscount?: BillDiscountInput | null
): Decimal {
  if (!billDiscount) return new Decimal(0);
  const net = Decimal.max(0, totalNetAfterLineDiscount);
  if (net.lte(0)) return new Decimal(0);
  const rawValue = toFiniteDecimal(billDiscount.value ?? 0, "bill discount");
  if (rawValue.lte(0)) return new Decimal(0);

  if (billDiscount.type === "percent") {
    const pct = Decimal.min(rawValue, 100);
    return net
      .times(pct.dividedBy(100))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }
  return Decimal.min(
    rawValue.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    net
  );
}

/**
 * Distributes a bill-level discount proportionally across lines by their net
 * (post line-discount) value. The final positive line absorbs any paise
 * rounding remainder so the allocation sum always equals the bill discount.
 */
export function allocateBillDiscount(
  lineNets: Decimal[],
  billDiscountTotal: Decimal
): Decimal[] {
  const allocations = lineNets.map(() => new Decimal(0));
  if (billDiscountTotal.lte(0) || lineNets.length === 0) return allocations;

  const totalNet = lineNets.reduce(
    (acc, net) => acc.plus(Decimal.max(0, net)),
    new Decimal(0)
  );
  if (totalNet.lte(0)) return allocations;

  const target = Decimal.min(
    billDiscountTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    totalNet
  );
  let remainingDiscount = target;
  let remainingNet = totalNet;

  for (let i = 0; i < lineNets.length; i += 1) {
    const net = Decimal.max(0, lineNets[i]);
    if (net.lte(0) || remainingDiscount.lte(0)) continue;

    const nextRemainingNet = remainingNet.minus(net);
    let share: Decimal;
    if (nextRemainingNet.lte(0)) {
      share = Decimal.min(remainingDiscount, net);
    } else {
      share = remainingDiscount
        .times(net)
        .dividedBy(remainingNet)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      share = Decimal.min(share, net, remainingDiscount);
    }

    allocations[i] = share;
    remainingDiscount = remainingDiscount.minus(share);
    remainingNet = remainingNet.minus(net);
  }

  return allocations;
}

export function calculateInvoiceTotals(
  items: LineItemInput[],
  shopStateCode: string,
  partyStateCode?: string | null,
  billDiscount?: BillDiscountInput | null
): InvoiceTotalsResult {
  // Pass 1: validate each line and obtain gross / line discount / net so the
  // bill-level discount can be allocated deterministically across lines.
  const preliminary = items.map((item) =>
    calculateLineItem(item, shopStateCode, partyStateCode)
  );
  const lineNets = preliminary.map((line) =>
    new Decimal(line.grossAmount).minus(line.discountAmount)
  );
  const totalNet = lineNets.reduce((acc, net) => acc.plus(net), new Decimal(0));
  const billDiscountTotal = calculateBillDiscountAmount(totalNet, billDiscount);
  const allocations = allocateBillDiscount(lineNets, billDiscountTotal);

  // Pass 2: recompute each line with its allocated bill discount share.
  const lines = items.map((item, idx) =>
    computeLineItemWithBillDiscount(
      item,
      shopStateCode,
      partyStateCode,
      allocations[idx] ?? new Decimal(0)
    )
  );

  let subtotal = new Decimal(0);
  let discountTotal = new Decimal(0);
  let actualBillDiscountTotal = new Decimal(0);
  let cgstTotal = new Decimal(0);
  let sgstTotal = new Decimal(0);
  let igstTotal = new Decimal(0);

  for (const line of lines) {
    subtotal = subtotal.plus(line.taxableValue);
    discountTotal = discountTotal.plus(line.discountAmount);
    actualBillDiscountTotal = actualBillDiscountTotal.plus(
      line.billDiscountAmount
    );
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
    billDiscountTotal: actualBillDiscountTotal.toFixed(2),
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
