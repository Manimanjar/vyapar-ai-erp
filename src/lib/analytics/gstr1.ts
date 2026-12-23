import Decimal from "decimal.js";
import type { Invoice, InvoiceItem } from "@/types/database";

export interface Gstr1B2bRow {
  invoiceNo: string;
  invoiceDate: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  taxableValue: string;
  cgst: string;
  sgst: string;
  igst: string;
  grandTotal: string;
}

export interface Gstr1B2cSummary {
  invoiceCount: number;
  taxableValue: string;
  cgst: string;
  sgst: string;
  igst: string;
  grandTotal: string;
}

export interface Gstr1HsnRow {
  hsnCode: string;
  totalQtyBase: number;
  taxableValue: string;
  cgst: string;
  sgst: string;
  igst: string;
  totalValue: string;
}

export interface Gstr1Report {
  b2b: Gstr1B2bRow[];
  b2c: Gstr1B2cSummary;
  hsn: Gstr1HsnRow[];
}

export function buildGstr1Report(
  invoices: Invoice[],
  items: InvoiceItem[]
): Gstr1Report {
  const postedInvoices = invoices.filter((inv) => inv.status === "posted");
  const postedIds = new Set(postedInvoices.map((i) => i.id));

  const b2b: Gstr1B2bRow[] = [];
  let b2cCount = 0;
  let b2cTaxable = new Decimal(0);
  let b2cCgst = new Decimal(0);
  let b2cSgst = new Decimal(0);
  let b2cIgst = new Decimal(0);
  let b2cTotal = new Decimal(0);

  for (const inv of postedInvoices) {
    const gstin = inv.party_gstin_snapshot?.trim() ?? "";
    if (gstin.length === 15) {
      b2b.push({
        invoiceNo: inv.invoice_no,
        invoiceDate: inv.invoice_date,
        partyName: inv.party_name_snapshot,
        partyGstin: gstin,
        placeOfSupply: inv.party_state_code ?? "",
        taxableValue: new Decimal(inv.subtotal).toFixed(2),
        cgst: new Decimal(inv.cgst_total).toFixed(2),
        sgst: new Decimal(inv.sgst_total).toFixed(2),
        igst: new Decimal(inv.igst_total).toFixed(2),
        grandTotal: new Decimal(inv.grand_total).toFixed(2),
      });
    } else {
      b2cCount += 1;
      b2cTaxable = b2cTaxable.plus(inv.subtotal);
      b2cCgst = b2cCgst.plus(inv.cgst_total);
      b2cSgst = b2cSgst.plus(inv.sgst_total);
      b2cIgst = b2cIgst.plus(inv.igst_total);
      b2cTotal = b2cTotal.plus(inv.grand_total);
    }
  }

  const hsnMap = new Map<
    string,
    {
      qty: number;
      taxable: Decimal;
      cgst: Decimal;
      sgst: Decimal;
      igst: Decimal;
      total: Decimal;
    }
  >();

  for (const it of items) {
    if (!postedIds.has(it.invoice_id)) continue;
    const hsn = it.hsn_snapshot?.trim() || "UNCLASSIFIED";
    const cur = hsnMap.get(hsn) ?? {
      qty: 0,
      taxable: new Decimal(0),
      cgst: new Decimal(0),
      sgst: new Decimal(0),
      igst: new Decimal(0),
      total: new Decimal(0),
    };
    cur.qty += it.qty_base + (it.free_qty_base ?? 0);
    cur.taxable = cur.taxable.plus(it.taxable_value);
    cur.cgst = cur.cgst.plus(it.cgst);
    cur.sgst = cur.sgst.plus(it.sgst);
    cur.igst = cur.igst.plus(it.igst);
    cur.total = cur.total.plus(it.line_total);
    hsnMap.set(hsn, cur);
  }

  const hsn: Gstr1HsnRow[] = Array.from(hsnMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([hsnCode, agg]) => ({
      hsnCode,
      totalQtyBase: agg.qty,
      taxableValue: agg.taxable.toFixed(2),
      cgst: agg.cgst.toFixed(2),
      sgst: agg.sgst.toFixed(2),
      igst: agg.igst.toFixed(2),
      totalValue: agg.total.toFixed(2),
    }));

  return {
    b2b,
    b2c: {
      invoiceCount: b2cCount,
      taxableValue: b2cTaxable.toFixed(2),
      cgst: b2cCgst.toFixed(2),
      sgst: b2cSgst.toFixed(2),
      igst: b2cIgst.toFixed(2),
      grandTotal: b2cTotal.toFixed(2),
    },
    hsn,
  };
}

function csvField(value: string): string {
  // Neutralize spreadsheet formula injection before quoting.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function csvRow(fields: string[]): string {
  return fields.map(csvField).join(",");
}

export function gstr1ToCsv(report: Gstr1Report): string {
  const lines: string[] = [
    csvRow([
      "SECTION",
      "Invoice/HSN",
      "Date/Qty",
      "Party/GSTIN",
      "Taxable",
      "CGST",
      "SGST",
      "IGST",
      "Total",
    ]),
  ];
  for (const row of report.b2b) {
    lines.push(
      csvRow([
        "B2B",
        row.invoiceNo,
        row.invoiceDate,
        `${row.partyName} (${row.partyGstin})`,
        row.taxableValue,
        row.cgst,
        row.sgst,
        row.igst,
        row.grandTotal,
      ])
    );
  }
  lines.push(
    csvRow([
      "B2C_SUMMARY",
      `${report.b2c.invoiceCount} invoices`,
      "",
      "Unregistered Consumers",
      report.b2c.taxableValue,
      report.b2c.cgst,
      report.b2c.sgst,
      report.b2c.igst,
      report.b2c.grandTotal,
    ])
  );
  for (const h of report.hsn) {
    lines.push(
      csvRow([
        "HSN",
        h.hsnCode,
        String(h.totalQtyBase),
        "",
        h.taxableValue,
        h.cgst,
        h.sgst,
        h.igst,
        h.totalValue,
      ])
    );
  }
  return `${lines.join("\n")}\n`;
}
