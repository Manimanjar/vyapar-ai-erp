export interface EscPosLineItem {
  name: string;
  qtyLabel: string;
  amount: string;
}

export interface EscPosReceiptData {
  paperWidth: 58 | 80;
  shopName: string;
  shopGstin?: string | null;
  shopPhone?: string | null;
  invoiceNo: string;
  invoiceDate: string;
  partyName: string;
  items: EscPosLineItem[];
  subtotal: string;
  discountTotal?: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  roundOff: string;
  grandTotal: string;
  upiUri?: string | null;
  showBrandFooter: boolean;
}

const ASCII_FALLBACK_MAP: Record<string, string> = {
  "\u20b9": "Rs.",
  "\u2022": "-",
  "\u2013": "-",
  "\u2014": "-",
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u2026": "...",
};

export function toPrinterAscii(text: string): string {
  let normalized = text;
  for (const [char, replacement] of Object.entries(ASCII_FALLBACK_MAP)) {
    normalized = normalized.split(char).join(replacement);
  }
  return normalized;
}

function encodeAscii(text: string): number[] {
  const normalized = toPrinterAscii(text);
  const bytes: number[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    bytes.push(code >= 32 && code <= 126 ? code : 63);
  }
  return bytes;
}

function formatColumns(left: string, right: string, width: number): string {
  const maxLeft = Math.max(1, width - right.length - 1);
  const trimmedLeft = left.slice(0, maxLeft);
  const spaces = Math.max(1, width - trimmedLeft.length - right.length);
  return `${trimmedLeft}${" ".repeat(spaces)}${right}`;
}

function buildQrCommands(data: string): number[] {
  const payload = encodeAscii(data);
  const storeLen = payload.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;

  return [
    // Model 2
    0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    // Module size 5
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x05,
    // Error correction M (49)
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31,
    // Store data
    0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, ...payload,
    // Print QR
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30,
  ];
}

export function buildEscPosReceipt(data: EscPosReceiptData): Uint8Array {
  const width = data.paperWidth === 58 ? 32 : 48;
  const divider = "-".repeat(width);
  const out: number[] = [];

  const pushLine = (line = "") => {
    out.push(...encodeAscii(line), 0x0a);
  };

  // Initialize printer
  out.push(0x1b, 0x40);
  // Center align + Bold
  out.push(0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01);
  pushLine(data.shopName.slice(0, width));
  out.push(0x1b, 0x45, 0x00);
  if (data.shopGstin) pushLine(`GSTIN: ${data.shopGstin}`);
  if (data.shopPhone) pushLine(`Ph: ${data.shopPhone}`);
  pushLine(divider);

  // Left align
  out.push(0x1b, 0x61, 0x00);
  pushLine(formatColumns(`Inv: ${data.invoiceNo}`, data.invoiceDate, width));
  pushLine(`Party: ${data.partyName.slice(0, width - 7)}`);
  pushLine(divider);

  for (const item of data.items) {
    pushLine(item.name.slice(0, width));
    pushLine(formatColumns(`  ${item.qtyLabel}`, `Rs.${item.amount}`, width));
  }
  pushLine(divider);

  pushLine(formatColumns("Taxable Subtotal", `Rs.${data.subtotal}`, width));
  if (data.discountTotal && Number(data.discountTotal) > 0) {
    pushLine(
      formatColumns("Discount (incl.)", `Rs.${data.discountTotal}`, width)
    );
  }
  if (Number(data.cgstTotal) > 0 || Number(data.sgstTotal) > 0) {
    pushLine(formatColumns("CGST", `Rs.${data.cgstTotal}`, width));
    pushLine(formatColumns("SGST", `Rs.${data.sgstTotal}`, width));
  }
  if (Number(data.igstTotal) > 0) {
    pushLine(formatColumns("IGST", `Rs.${data.igstTotal}`, width));
  }
  if (Number(data.roundOff) !== 0) {
    pushLine(formatColumns("Round Off", `Rs.${data.roundOff}`, width));
  }

  out.push(0x1b, 0x45, 0x01);
  pushLine(formatColumns("GRAND TOTAL", `Rs.${data.grandTotal}`, width));
  out.push(0x1b, 0x45, 0x00);
  pushLine(divider);

  if (data.upiUri) {
    out.push(0x1b, 0x61, 0x01);
    pushLine("Scan to Pay via UPI");
    out.push(...buildQrCommands(data.upiUri));
    pushLine("");
  }

  if (data.showBrandFooter) {
    out.push(0x1b, 0x61, 0x01);
    pushLine("VyaparAI ERP • Mani PP");
  }

  // Feed & partial cut
  out.push(0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00);
  return new Uint8Array(out);
}
