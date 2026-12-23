export interface BarcodeProductLike {
  id: string;
  barcode: string | null;
  sku: string | null;
}

/**
 * Deterministic in-store barcode for loose items / products without a
 * manufacturer barcode. Fits Code-39 and stays stable for the product UUID.
 */
export function buildLooseProductCode(productId: string): string {
  const clean = productId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  // 12 chars (48 bits) makes accidental collisions negligible while still
  // fitting comfortably in Code-39 labels.
  const suffix = clean.slice(0, 12) || "PRODUCT";
  return `VY${suffix}`;
}

/** Legacy 8-char loose codes remain resolvable for already-printed labels. */
function buildLegacyLooseCode(productId: string): string {
  const clean = productId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return `VY${clean.slice(0, 8) || "PRODUCT"}`;
}

/** Barcode printed on labels for a product: manufacturer barcode if present, else generated loose code. */
export function getLabelBarcodeValue(product: BarcodeProductLike): string {
  const existing = product.barcode?.trim();
  return existing && existing.length > 0
    ? existing.toUpperCase()
    : buildLooseProductCode(product.id);
}

const CODE39_PATTERNS: Record<string, string> = {
  "0": "000110100",
  "1": "100100001",
  "2": "001100001",
  "3": "101100000",
  "4": "000110001",
  "5": "100110000",
  "6": "001110000",
  "7": "000100101",
  "8": "100100100",
  "9": "001100100",
  A: "100001001",
  B: "001001001",
  C: "101001000",
  D: "000011001",
  E: "100011000",
  F: "001011000",
  G: "000001101",
  H: "100001100",
  I: "001001100",
  J: "000011100",
  K: "100000011",
  L: "001000011",
  M: "101000010",
  N: "000010011",
  O: "100010010",
  P: "001010010",
  Q: "000000111",
  R: "100000110",
  S: "001000110",
  T: "000010110",
  U: "110000001",
  V: "011000001",
  W: "111000000",
  X: "010010001",
  Y: "110010000",
  Z: "011010000",
  "-": "010000101",
  ".": "110000100",
  " ": "011000100",
  $: "010101000",
  "/": "010100010",
  "+": "010001010",
  "%": "000101010",
  "*": "010010100",
};

/**
 * Characters that Code-39 can actually encode. Label bars and printed text
 * must both use this value so a scanned label always matches what is stored.
 */
export function sanitizeCode39Value(rawValue: string): string {
  return rawValue
    .toUpperCase()
    .split("")
    .filter((ch) => ch !== "*" && CODE39_PATTERNS[ch])
    .join("");
}

/**
 * Resolves a scanned code against product barcode, SKU, or generated loose
 * item barcode (case-insensitive). Matching is tiered globally so a SKU on an
 * earlier product cannot shadow an exact barcode match on a later product.
 */
export function resolveProductByBarcode<T extends BarcodeProductLike>(
  products: T[],
  rawCode: string
): T | null {
  const code = rawCode.trim().toUpperCase();
  if (!code) return null;
  const byBarcode = products.find(
    (p) => p.barcode?.trim().toUpperCase() === code
  );
  if (byBarcode) return byBarcode;
  const bySku = products.find((p) => p.sku?.trim().toUpperCase() === code);
  if (bySku) return bySku;
  const byLoose = products.find(
    (p) =>
      buildLooseProductCode(p.id) === code ||
      buildLegacyLooseCode(p.id) === code
  );
  if (byLoose) return byLoose;
  // Fallback: labels printed for barcodes containing non-Code-39 characters
  // encode the sanitized value only.
  return (
    products.find((p) => {
      const barcode = p.barcode?.trim().toUpperCase();
      return Boolean(barcode) && sanitizeCode39Value(barcode ?? "") === code;
    }) ?? null
  );
}


export interface Code39Barcode {
  value: string;
  width: number;
  height: number;
  bars: Array<{ x: number; width: number }>;
}

const NARROW = 1;
const WIDE = 3;
const INTER_CHAR_GAP = 1;
const QUIET_ZONE = 10;

/**
 * Pure TypeScript Code-39 encoder for printable SVG labels (no external
 * dependency). Unsupported characters are upper-cased or stripped.
 */
export function encodeCode39(rawValue: string): Code39Barcode {
  const cleaned = sanitizeCode39Value(rawValue);
  const value = cleaned || "VY";
  const sequence = `*${value}*`;
  const bars: Array<{ x: number; width: number }> = [];
  let x = QUIET_ZONE;

  for (let i = 0; i < sequence.length; i += 1) {
    const pattern = CODE39_PATTERNS[sequence[i]] ?? CODE39_PATTERNS["*"];
    for (let j = 0; j < 9; j += 1) {
      const moduleWidth = pattern[j] === "1" ? WIDE : NARROW;
      // Even indices (0,2,4,6,8) are bars; odd indices are spaces.
      if (j % 2 === 0) {
        bars.push({ x, width: moduleWidth });
      }
      x += moduleWidth;
    }
    if (i < sequence.length - 1) {
      x += INTER_CHAR_GAP;
    }
  }

  return {
    value,
    width: x + QUIET_ZONE,
    height: 44,
    bars,
  };
}
