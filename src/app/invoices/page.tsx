"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { RefreshCw, Search } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Badge, Button, Card, Input, Select, Table } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { listInvoices } from "@/lib/services/billingService";
import type { Invoice, InvoiceStatus } from "@/types/database";

export default function InvoicesHistoryPage() {
  const { shop } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | InvoiceStatus>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const load = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    try {
      const data = await listInvoices(shop.id);
      setInvoices(data);
    } finally {
      setLoading(false);
    }
  }, [shop]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter !== "all" && inv.status !== statusFilter) return false;
      if (dateFrom && inv.invoice_date < dateFrom) return false;
      if (dateTo && inv.invoice_date > dateTo) return false;
      if (!q) return true;
      return (
        inv.invoice_no.toLowerCase().includes(q) ||
        inv.party_name_snapshot.toLowerCase().includes(q)
      );
    });
  }, [invoices, query, statusFilter, dateFrom, dateTo]);

  return (
    <RoleGuard allowedRoles={["owner", "admin", "cashier"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Invoice History
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Search posted &amp; voided GST bills, inspect snapshots, or
                issue credit notes.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void load()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>

          <Card>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="relative sm:col-span-2">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search invoice no or party name..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <Select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as "all" | InvoiceStatus)
                }
                options={[
                  { value: "all", label: "All Statuses" },
                  { value: "posted", label: "Posted" },
                  { value: "voided", label: "Voided" },
                ]}
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>
            </div>
          </Card>

          {loading ? (
            <Card>
              <p className="text-sm text-slate-400">Loading invoices...</p>
            </Card>
          ) : (
            <Table
              rows={filtered}
              rowKey={(inv) => inv.id}
              emptyMessage="No invoices match your filters."
              columns={[
                {
                  key: "invoice_no",
                  header: "Invoice #",
                  render: (inv) => (
                    <Link
                      href={`/invoice/?id=${inv.id}`}
                      className="font-semibold text-indigo-500 hover:underline dark:text-indigo-400"
                    >
                      {inv.invoice_no}
                    </Link>
                  ),
                },
                {
                  key: "date",
                  header: "Date",
                  render: (inv) => inv.invoice_date,
                },
                {
                  key: "party",
                  header: "Party",
                  render: (inv) => inv.party_name_snapshot,
                },
                {
                  key: "mode",
                  header: "Payment",
                  render: (inv) => (
                    <span className="uppercase text-xs">{inv.payment_mode}</span>
                  ),
                },
                {
                  key: "total",
                  header: "Grand Total",
                  align: "right",
                  render: (inv) => (
                    <span className="font-semibold">
                      ₹{Number(inv.grand_total).toFixed(2)}
                    </span>
                  ),
                },
                {
                  key: "status",
                  header: "Status",
                  render: (inv) => (
                    <Badge tone={inv.status === "posted" ? "emerald" : "rose"}>
                      {inv.status.toUpperCase()}
                    </Badge>
                  ),
                },
              ]}
            />
          )}
        </div>
      </AppShell>
    </RoleGuard>
  );
}
