"use client";

import React, { useState } from "react";
import { Download, Upload } from "lucide-react";
import { Badge, Button, Modal, Table } from "@/components/ui";
import {
  generateInventoryCsvTemplate,
  parseInventoryCsv,
  type CsvParseResult,
} from "@/lib/inventory/csv";
import { syncInventoryFromSupabase } from "@/lib/services/inventoryService";
import { getSupabaseClient } from "@/lib/supabase/client";

export interface CsvImportModalProps {
  open: boolean;
  onClose: () => void;
  shopId: string;
  onImported: () => Promise<void>;
}

export function CsvImportModal({
  open,
  onClose,
  shopId,
  onImported,
}: CsvImportModalProps) {
  const [parsed, setParsed] = useState<CsvParseResult | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");

  const handleDownloadTemplate = () => {
    const csv = generateInventoryCsvTemplate();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "vyapar-inventory-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError("");
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setParsed(parseInventoryCsv(text));
  };

  const handleCommitImport = async () => {
    if (!parsed || parsed.validRows.length === 0) return;
    const supabase = getSupabaseClient();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }

    setImporting(true);
    setError("");
    try {
      const CHUNK_SIZE = 25;
      for (let i = 0; i < parsed.validRows.length; i += CHUNK_SIZE) {
        const chunk = parsed.validRows.slice(i, i + CHUNK_SIZE);
        const { error: rpcErr } = await supabase.rpc("commit_purchase_bill", {
          p_shop_id: shopId,
          p_supplier_id: null,
          p_bill_no: `CSV-IMPORT-${Date.now()}`,
          p_bill_total: 0,
          p_items: chunk.map((row) => ({
            name: row.name,
            sku: row.sku || null,
            hsn_code: row.hsn_code || null,
            gst_rate: row.gst_rate,
            tax_mode: row.tax_mode,
            pack_unit: row.pack_unit,
            loose_unit: row.loose_unit,
            conversion_factor: row.conversion_factor,
            batch_no: row.batch_no,
            expiry_date: row.expiry_date || null,
            mrp: row.mrp,
            purchase_rate: row.purchase_rate,
            sale_rate: row.sale_rate,
            qty_packs: row.qty_packs,
            free_qty_base: 0,
          })),
        });
        if (rpcErr) {
          setError(rpcErr.message);
          return;
        }
      }

      await syncInventoryFromSupabase(shopId);
      await onImported();
      setParsed(null);
      onClose();
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Bulk CSV Inventory Import"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            loading={importing}
            disabled={!parsed || parsed.validRows.length === 0}
            onClick={() => void handleCommitImport()}
          >
            <Upload className="h-4 w-4" />
            Import {parsed?.validRows.length ?? 0} Valid Rows
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleDownloadTemplate}
          >
            <Download className="h-4 w-4" />
            Download CSV Template
          </Button>
          <label className="cursor-pointer rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-400 hover:bg-indigo-500/20">
            Select CSV File
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
          </label>
        </div>

        {parsed ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge tone="emerald">{parsed.validRows.length} Valid</Badge>
              <Badge tone={parsed.errorRows.length > 0 ? "rose" : "neutral"}>
                {parsed.errorRows.length} Errors
              </Badge>
            </div>

            {parsed.errorRows.length > 0 ? (
              <Table
                rows={parsed.errorRows}
                rowKey={(r) => String(r.rowNumber)}
                columns={[
                  {
                    key: "row",
                    header: "Row #",
                    render: (r) => r.rowNumber,
                  },
                  {
                    key: "errors",
                    header: "Validation Errors",
                    render: (r) => (
                      <span className="text-xs text-rose-400">
                        {r.errors.join("; ")}
                      </span>
                    ),
                  },
                ]}
              />
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
