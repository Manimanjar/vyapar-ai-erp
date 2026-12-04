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

const CSV_HEADERS = [
  "name",
  "sku",
  "hsn_code",
  "gst_rate",
  "tax_mode",
  "pack_unit",
  "loose_unit",
  "conversion_factor",
  "batch_no",
  "expiry_date",
  "mrp",
  "purchase_rate",
  "sale_rate",
  "qty_packs",
] as const;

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

  const headers = splitCsvLine(lines[0] ?? "").map((h) => h.toLowerCase());
  const validRows: InventoryCsvRow[] = [];
  const errorRows: CsvRowError[] = [];

  for (let idx = 1; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? "";
    const values = splitCsvLine(rawLine);
    const record: Record<string, string> = {};

    headers.forEach((header, colIdx) => {
      record[header] = values[colIdx] ?? "";
    });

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
    "3004",
    "12",
    "inclusive",
    "STRIP",
    "TAB",
    "15",
    "B2601",
    "2027-08-31",
    "34.00",
    "24.50",
    "32.00",
    "20",
  ];
  return `${CSV_HEADERS.join(",")}\n${sampleRow.join(",")}\n`;
}

function escapeCsvField(value: string | number | null | undefined): string {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportInventoryToCsv(items: InventoryProductSummary[]): string {
  const rows: string[] = [CSV_HEADERS.join(",")];

  for (const item of items) {
    const { product, batches } = item;
    if (batches.length === 0) {
      rows.push(
        [
          product.name,
          product.sku ?? "",
          product.hsn_code ?? "",
          product.gst_rate,
          product.tax_mode,
          product.pack_unit,
          product.loose_unit,
          product.conversion_factor,
          "",
          "",
          0,
          0,
          0,
          0,
        ]
          .map(escapeCsvField)
          .join(",")
      );
    } else {
      for (const b of batches) {
        const packs = Math.floor(b.qty_available_base / product.conversion_factor);
        rows.push(
          [
            product.name,
            product.sku ?? "",
            product.hsn_code ?? "",
            product.gst_rate,
            product.tax_mode,
            product.pack_unit,
            product.loose_unit,
            product.conversion_factor,
            b.batch_no,
            b.expiry_date ?? "",
            b.mrp,
            b.purchase_rate,
            b.sale_rate,
            packs,
          ]
            .map(escapeCsvField)
            .join(",")
        );
      }
    }
  }

  return `${rows.join("\n")}\n`;
}
