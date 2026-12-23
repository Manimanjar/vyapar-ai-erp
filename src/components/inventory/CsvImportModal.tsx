"use client";

import React, { useState } from "react";
import { Download, Upload } from "lucide-react";
import { Badge, Button, Modal, Table } from "@/components/ui";
import {
  computeInventoryImportBillTotal,
  generateInventoryCsvTemplate,
  parseInventoryCsv,
  type CsvParseResult,
} from "@/lib/inventory/csv";
import { offlineDb } from "@/lib/offline/db";
import { syncInventoryFromSupabase } from "@/lib/services/inventoryService";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { Product } from "@/types/database";

export interface CsvImportModalProps {
  open: boolean;
  onClose: () => void;
  shopId: string;
  onImported: () => Promise<void>;
}

const CHUNK_SIZE = 25;

function isTransportError(error: { message?: string; code?: string }): boolean {
  const message = (error.message ?? "").toLowerCase();
  if (error.code) return false;
  return (
    message.includes("failed to fetch") ||
    message.includes("network") ||
    message.includes("timeout") ||
    message.includes("offline") ||
    message.includes("load failed")
  );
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
  const [importSeed, setImportSeed] = useState("");
  const [completedChunks, setCompletedChunks] = useState<number[]>([]);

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
    setImportSeed(crypto.randomUUID());
    setCompletedChunks([]);
  };

  const handleCommitImport = async () => {
    if (!parsed || parsed.validRows.length === 0) return;
    const supabase = getSupabaseClient();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }
    if (!importSeed) {
      setError("Re-select the CSV file to start a new import session.");
      return;
    }

    setImporting(true);
    setError("");
    try {
      const localProducts = await offlineDb.products
        .where("shop_id")
        .equals(shopId)
        .toArray();
      const findProduct = (row: (typeof parsed.validRows)[number]) => {
        const sku = row.sku.trim().toUpperCase();
        const barcode = row.barcode.trim().toUpperCase();
        const name = row.name.trim().toUpperCase();
        const match =
          (sku &&
            localProducts.find(
              (p: Product) => (p.sku ?? "").trim().toUpperCase() === sku
            )) ||
          (barcode &&
            localProducts.find(
              (p: Product) => (p.barcode ?? "").trim().toUpperCase() === barcode
            )) ||
          localProducts.find(
            (p: Product) => p.name.trim().toUpperCase() === name
          );
        return match ?? null;
      };

      const totalChunks = Math.ceil(parsed.validRows.length / CHUNK_SIZE);
      const done = new Set(completedChunks);

      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx += 1) {
        if (done.has(chunkIdx)) continue;
        const start = chunkIdx * CHUNK_SIZE;
        const chunk = parsed.validRows.slice(start, start + CHUNK_SIZE);
        const p_bill_total = computeInventoryImportBillTotal(chunk);
        const p_bill_no = `CSV-IMPORT-${importSeed.slice(0, 8)}-C${chunkIdx + 1}`;
        const p_idempotency_key = `${importSeed}-chunk-${chunkIdx}`;

        const { error: rpcErr } = await supabase.rpc("commit_purchase_bill", {
          p_shop_id: shopId,
          p_supplier_id: null,
          p_bill_no,
          p_bill_total,
          p_idempotency_key,
          p_items: chunk.map((row, rowIdx) => {
            const existing = findProduct(row);
            const conversionFactor = existing?.conversion_factor ?? row.conversion_factor;
            // Preserve exact base stock for exported batches, including loose
            // remainder that does not fill a whole pack.
            const looseFromRemainder =
              row.loose_qty_base > 0
                ? row.loose_qty_base
                : 0;
            return {
              product_id: existing?.id ?? null,
              product_row_key: `${chunkIdx}-${rowIdx}`,
              name: row.name,
              sku: row.sku || null,
              barcode: row.barcode || null,
              hsn_code: row.hsn_code || null,
              category: row.category || null,
              salt_composition: row.salt_composition || null,
              gst_rate: row.gst_rate,
              tax_mode: row.tax_mode,
              pack_unit: row.pack_unit,
              loose_unit: row.loose_unit,
              conversion_factor:
                existing?.conversion_factor ?? Math.max(1, conversionFactor),
              reorder_level_base: row.reorder_level_base,
              is_public_catalog: row.is_public_catalog,
              batch_no: row.batch_no,
              expiry_date: row.expiry_date || null,
              mrp: row.mrp,
              purchase_rate: row.purchase_rate,
              sale_rate: row.sale_rate,
              qty_packs: row.qty_packs,
              free_qty_base: looseFromRemainder,
              discount_percent: 0,
            };
          }),
        });
        if (rpcErr) {
          if (isTransportError(rpcErr)) {
            setError(
              `Connection lost after ${done.size}/${totalChunks} chunks. Imported chunks are remembered — retry to resume.`
            );
          } else {
            setError(
              `Chunk ${chunkIdx + 1}/${totalChunks} failed: ${rpcErr.message}`
            );
          }
          return;
        }
        done.add(chunkIdx);
        setCompletedChunks(Array.from(done));
      }

      await syncInventoryFromSupabase(shopId);
      await onImported();
      setParsed(null);
      setCompletedChunks([]);
      setImportSeed("");
      onClose();
    } finally {
      setImporting(false);
    }
  };

  const totalChunks = parsed
    ? Math.ceil(parsed.validRows.length / CHUNK_SIZE)
    : 0;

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
            {completedChunks.length > 0
              ? `Resume Import (${completedChunks.length}/${totalChunks})`
              : `Import ${parsed?.validRows.length ?? 0} Valid Rows`}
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
              {completedChunks.length > 0 ? (
                <Badge tone="amber">
                  {completedChunks.length}/{totalChunks} chunks imported
                </Badge>
              ) : null}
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
