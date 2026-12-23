"use client";

import React, { useState } from "react";
import { AlertTriangle, Download, FileJson, HardDriveDownload } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Button, Card, Input } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { buildGstr1Report, gstr1ToCsv } from "@/lib/analytics/gstr1";
import {
  chunkArray,
  fetchAllRows,
  type RangeQuery,
} from "@/lib/supabase/fetchAll";
import { getSupabaseClient } from "@/lib/supabase/client";
import {
  firstDayOfLocalMonthIso,
  toLocalDateIso,
} from "@/lib/date/localDate";
import type { Invoice, InvoiceItem } from "@/types/database";

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function fetchAllFrom<T>(
  supabase: NonNullable<ReturnType<typeof getSupabaseClient>>,
  table: string,
  shopId: string,
  orderColumn = "id"
): Promise<T[]> {
  return fetchAllRows<T>(
    () =>
      supabase
        .from(table)
        .select("*")
        .eq("shop_id", shopId)
        .order(orderColumn, { ascending: true }) as unknown as RangeQuery<T>
  );
}

export default function ReportsPage() {
  const { shop } = useAuth();
  const [dateFrom, setDateFrom] = useState(() => firstDayOfLocalMonthIso());
  const [dateTo, setDateTo] = useState(() => toLocalDateIso());
  const [exporting, setExporting] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleGstr1Export = async (format: "csv" | "json") => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) {
      setErrorMessage("Supabase is not configured.");
      return;
    }
    if (!dateFrom || !dateTo || dateFrom > dateTo) {
      setErrorMessage("Choose a valid date range (From date must be on or before To date).");
      return;
    }

    setErrorMessage(null);
    setExporting(true);
    try {
      const invoices = await fetchAllRows<Invoice>(
        () =>
          supabase
            .from("invoices")
            .select("*")
            .eq("shop_id", shop.id)
            .gte("invoice_date", dateFrom)
            .lte("invoice_date", dateTo)
            .order("invoice_date", { ascending: true })
            .order("id", { ascending: true }) as unknown as RangeQuery<Invoice>
      );

      const invIds = invoices.map((i) => i.id);
      const items: InvoiceItem[] = [];
      for (const idChunk of chunkArray(invIds, 100)) {
        const chunkItems = await fetchAllRows<InvoiceItem>(
          () =>
            supabase
              .from("invoice_items")
              .select("*")
              .in("invoice_id", idChunk)
              .order("id", { ascending: true }) as unknown as RangeQuery<InvoiceItem>
        );
        items.push(...chunkItems);
      }

      const report = buildGstr1Report(invoices, items);
      if (format === "csv") {
        triggerDownload(
          `gstr1-${dateFrom}-to-${dateTo}.csv`,
          gstr1ToCsv(report),
          "text/csv;charset=utf-8;"
        );
      } else {
        triggerDownload(
          `gstr1-${dateFrom}-to-${dateTo}.json`,
          JSON.stringify(report, null, 2),
          "application/json"
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to export GSTR-1 report."
      );
    } finally {
      setExporting(false);
    }
  };

  const handleFullBackup = async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) {
      setErrorMessage("Supabase is not configured.");
      return;
    }

    setErrorMessage(null);
    setBackingUp(true);
    try {
      const [
        parties,
        products,
        batches,
        invoices,
        creditNotes,
        ledgerEntries,
        salesOrders,
        deliveries,
        shopSequences,
      ] = await Promise.all([
        fetchAllFrom<unknown>(supabase, "parties", shop.id),
        fetchAllFrom<unknown>(supabase, "products", shop.id),
        fetchAllFrom<unknown>(supabase, "batches", shop.id),
        fetchAllFrom<Invoice>(supabase, "invoices", shop.id),
        fetchAllFrom<unknown>(supabase, "credit_notes", shop.id),
        fetchAllFrom<unknown>(supabase, "ledger_entries", shop.id),
        fetchAllFrom<unknown>(supabase, "sales_orders", shop.id),
        fetchAllFrom<unknown>(supabase, "deliveries", shop.id),
        fetchAllFrom<unknown>(supabase, "shop_sequences", shop.id, "fy_code"),
      ]);

      // invoice_items has no shop_id column; scope rows through the shop's
      // invoice ids in chunks so RLS and pagination both behave correctly.
      const invoiceItems: InvoiceItem[] = [];
      for (const idChunk of chunkArray(
        invoices.map((inv) => inv.id),
        100
      )) {
        if (idChunk.length === 0) continue;
        const rows = await fetchAllRows<InvoiceItem>(
          () =>
            supabase
              .from("invoice_items")
              .select("*")
              .in("invoice_id", idChunk)
              .order("id", { ascending: true }) as unknown as RangeQuery<InvoiceItem>
        );
        invoiceItems.push(...rows);
      }

      const backup = {
        exportedAt: new Date().toISOString(),
        shop,
        parties,
        products,
        batches,
        invoices,
        invoiceItems,
        creditNotes,
        ledgerEntries,
        salesOrders,
        deliveries,
        shopSequences,
      };

      triggerDownload(
        `vyapar-backup-${shop.slug}-${toLocalDateIso()}.json`,
        JSON.stringify(backup, null, 2),
        "application/json"
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create shop backup."
      );
    } finally {
      setBackingUp(false);
    }
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin"]}>
      <AppShell>
        <div className="mx-auto max-w-4xl space-y-6">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              GST Reports &amp; Full Shop Backup
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Export GSTR-1 B2B/B2C/HSN summaries or download a complete JSON
              backup.
            </p>
          </div>

          {errorMessage ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{errorMessage}</p>
            </div>
          ) : null}

          <Card
            title="GSTR-1 Export"
            description="Generates B2B, B2C summary, and HSN-wise tax aggregation for posted invoices."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="From Date"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
              />
              <Input
                label="To Date"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
              />
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                loading={exporting}
                onClick={() => void handleGstr1Export("csv")}
              >
                <Download className="h-4 w-4" />
                Download GSTR-1 CSV
              </Button>
              <Button
                type="button"
                loading={exporting}
                onClick={() => void handleGstr1Export("json")}
              >
                <FileJson className="h-4 w-4" />
                Download GST-Portal JSON
              </Button>
            </div>
          </Card>

          <Card
            title="Full Shop Backup"
            description="Downloads a timestamped JSON snapshot of shop profile, parties, products, batches, invoices with line items, credit notes, ledger entries, orders, deliveries, and invoice sequences (zero secrets)."
          >
            <Button
              type="button"
              variant="secondary"
              loading={backingUp}
              onClick={() => void handleFullBackup()}
            >
              <HardDriveDownload className="h-4 w-4" />
              Download Full Shop Backup (JSON)
            </Button>
          </Card>
        </div>
      </AppShell>
    </RoleGuard>
  );
}
