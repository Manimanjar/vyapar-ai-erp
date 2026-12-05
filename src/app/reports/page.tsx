"use client";

import React, { useState } from "react";
import { Download, FileJson, HardDriveDownload } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Button, Card, Input } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { buildGstr1Report, gstr1ToCsv } from "@/lib/analytics/gstr1";
import { getSupabaseClient } from "@/lib/supabase/client";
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

export default function ReportsPage() {
  const { shop } = useAuth();
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [dateTo, setDateTo] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [exporting, setExporting] = useState(false);
  const [backingUp, setBackingUp] = useState(false);

  const handleGstr1Export = async (format: "csv" | "json") => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    setExporting(true);
    try {
      const { data: invData } = await supabase
        .from("invoices")
        .select("*")
        .eq("shop_id", shop.id)
        .gte("invoice_date", dateFrom)
        .lte("invoice_date", dateTo);

      const invoices = (invData as Invoice[] | null) ?? [];
      const invIds = invoices.map((i) => i.id);

      let items: InvoiceItem[] = [];
      if (invIds.length > 0) {
        const { data: itemData } = await supabase
          .from("invoice_items")
          .select("*")
          .in("invoice_id", invIds);
        items = (itemData as InvoiceItem[] | null) ?? [];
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
    } finally {
      setExporting(false);
    }
  };

  const handleFullBackup = async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    setBackingUp(true);
    try {
      const [parties, products, batches, invoices, creditNotes, ledger] =
        await Promise.all([
          supabase.from("parties").select("*").eq("shop_id", shop.id),
          supabase.from("products").select("*").eq("shop_id", shop.id),
          supabase.from("batches").select("*").eq("shop_id", shop.id),
          supabase.from("invoices").select("*").eq("shop_id", shop.id),
          supabase.from("credit_notes").select("*").eq("shop_id", shop.id),
          supabase.from("ledger_entries").select("*").eq("shop_id", shop.id),
        ]);

      const backup = {
        exportedAt: new Date().toISOString(),
        shop,
        parties: parties.data ?? [],
        products: products.data ?? [],
        batches: batches.data ?? [],
        invoices: invoices.data ?? [],
        creditNotes: creditNotes.data ?? [],
        ledgerEntries: ledger.data ?? [],
      };

      triggerDownload(
        `vyapar-backup-${shop.slug}-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(backup, null, 2),
        "application/json"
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
            description="Downloads a timestamped JSON snapshot of shop profile, parties, products, batches, invoices, credit notes, and ledger entries (zero secrets)."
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
