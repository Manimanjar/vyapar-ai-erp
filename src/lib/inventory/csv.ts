import type { InventoryProductSummary } from "@/lib/services/inventoryService";
import {
  inventoryCsvRowSchema,
  type InventoryCsvRow,
} from "@/lib/validators/inventory";

export interface CsvRowError {
  rowNumber: number;
  raw: string;
  errors: string[];
}

export interface CsvParseResult {
  validRows: InventoryCsvRow[];
  errorRows: CsvRowError[];
}

export const CSV_HEADERS = [
  "name",
  "sku",
  "barcode",
  "hsn_code",
  "category",
  "salt_composition",
  "gst_rate",
  "tax_mode",
  "pack_unit",
  "loose_unit",
  "conversion_factor",
  "reorder_level_base",
  "is_public_catalog",
  "batch_no",
  "expiry_date",
  "mrp",
  "purchase_rate",
  "sale_rate",
  "qty_packs",
  "loose_qty_base",
] as const;

const REQUIRED_HEADERS = [
  "name",
  "gst_rate",
  "batch_no",
  "mrp",
  "purchase_rate",
  "sale_rate",
  "qty_packs",
] as const;

const COLUMN_DEFAULTS: Record<string, string> = {
  sku: "",
  barcode: "",
  hsn_code: "",
  category: "",
  salt_composition: "",
  tax_mode: "exclusive",
  pack_unit: "PACK",
  loose_unit: "UNIT",
  conversion_factor: "1",
  reorder_level_base: "0",
  is_public_catalog: "false",
  expiry_date: "",
  loose_qty_base: "0",
};

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseInventoryCsv(csvText: string): CsvParseResult {
  const lines = csvText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((l) => l.trim() !== "");

  if (lines.length < 2) {
    return {
      validRows: [],
      errorRows:
        lines.length === 0
          ? []
          : [
              {
                rowNumber: 1,
                raw: lines[0] ?? "",
                errors: ["CSV must contain a header row and at least one data row."],
              },
            ],
    };
  }

  const headers = splitCsvLine(lines[0] ?? "").map((h) =>
    h.trim().toLowerCase()
  );
  const missingHeaders = REQUIRED_HEADERS.filter((h) => !headers.includes(h));
  if (missingHeaders.length > 0) {
    return {
      validRows: [],
      errorRows: [
        {
          rowNumber: 1,
          raw: lines[0] ?? "",
          errors: [
            `Missing required column(s): ${missingHeaders.join(", ")}`,
          ],
        },
      ],
    };
  }

  const validRows: InventoryCsvRow[] = [];
  const errorRows: CsvRowError[] = [];

  for (let idx = 1; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? "";
    const values = splitCsvLine(rawLine);
    const record: Record<string, string> = {};

    headers.forEach((header, colIdx) => {
      record[header] = values[colIdx] ?? "";
    });
    // Fill omitted optional columns with sensible defaults without turning
    // blank required numeric cells into zero.
    for (const [column, fallback] of Object.entries(COLUMN_DEFAULTS)) {
      if (!(column in record)) record[column] = fallback;
    }

    const parsed = inventoryCsvRowSchema.safeParse(record);
    if (parsed.success) {
      validRows.push(parsed.data);
    } else {
      errorRows.push({
        rowNumber: idx + 1,
        raw: rawLine,
        errors: parsed.error.issues.map(
          (issue) => `${issue.path.join(".") || "row"}: ${issue.message}`
        ),
      });
    }
  }

  return { validRows, errorRows };
}

export function generateInventoryCsvTemplate(): string {
  const sampleRow = [
    "Dolo 650mg Strip",
    "DOLO650",
    "8901234567890",
    "3004",
    "Analgesics",
    "Paracetamol 650mg",
    "12",
    "inclusive",
    "STRIP",
    "TAB",
    "15",
    "10",
    "false",
    "B2601",
    "2027-08-31",
    "34.00",
    "24.50",
    "32.00",
    "20",
    "0",
  ];
  return `${CSV_HEADERS.join(",")}\n${sampleRow.map((v) => escapeCsvField(v)).join(",")}\n`;
}

function escapeCsvField(value: string | number | null | undefined): string {
  let str = String(value ?? "");
  // Prevent spreadsheet formula injection in exported fields.
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportInventoryToCsv(items: InventoryProductSummary[]): string {
  const rows: string[] = [CSV_HEADERS.join(",")];

  for (const item of items) {
    const { product, batches } = item;
    const conv =
      Number.isInteger(product.conversion_factor) &&
      product.conversion_factor > 0
        ? product.conversion_factor
        : 1;

    // Only in-stock batches can round-trip through the purchase-bill importer;
    // rows with zero stock would fail the server's positive-quantity check.
    for (const b of batches) {
      const baseQty = Math.max(0, Math.floor(Number(b.qty_available_base) || 0));
      if (baseQty <= 0) continue;
      const packs = Math.floor(baseQty / conv);
      const looseBase = baseQty - packs * conv;
      rows.push(
        [
          product.name,
          product.sku ?? "",
          product.barcode ?? "",
          product.hsn_code ?? "",
          product.category ?? "",
          product.salt_composition ?? "",
          product.gst_rate,
          product.tax_mode,
          product.pack_unit,
          product.loose_unit,
          conv,
          product.reorder_level_base,
          product.is_public_catalog ? "true" : "false",
          b.batch_no,
          b.expiry_date ?? "",
          b.mrp,
          b.purchase_rate,
          b.sale_rate,
          packs,
          looseBase,
        ]
          .map(escapeCsvField)
          .join(",")
      );
    }
  }

  return `${rows.join("\n")}\n`;
}

/**
 * Mirrors commit_purchase_bill's server-side per-line GST math so the client
 * sends the exact computed bill total the hardened RPC validates against.
 */
export function computeInventoryImportBillTotal(
  rows: InventoryCsvRow[]
): number {
  let total = 0;
  for (const row of rows) {
    const gross = round2(row.qty_packs * row.purchase_rate);
    let taxable: number;
    let tax: number;
    if (row.tax_mode === "inclusive") {
      taxable = round2(gross / (1 + row.gst_rate / 100));
      tax = round2(gross - taxable);
    } else {
      taxable = gross;
      tax = round2((taxable * row.gst_rate) / 100);
    }
    total += round2(taxable + tax);
  }
  return Math.round(round2(total));
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
