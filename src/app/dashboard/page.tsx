"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Decimal from "decimal.js";
import {
  ClipboardList,
  IndianRupee,
  Package,
  TrendingUp,
  Truck,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Badge, Card } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { toLocalDateIso, localDaysAgoIso } from "@/lib/date/localDate";
import { chunkArray, fetchAllRows, type RangeQuery } from "@/lib/supabase/fetchAll";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { AuditLog, Batch, Invoice, InvoiceItem } from "@/types/database";

interface DaySale {
  label: string;
  total: number;
}

export default function DashboardPage() {
  const { shop } = useAuth();
  const [todaySales, setTodaySales] = useState("0.00");
  const [estProfit, setEstProfit] = useState("0.00");
  const [modeSplit, setModeSplit] = useState({
    cash: "0.00",
    upi: "0.00",
    card: "0.00",
    credit: "0.00",
  });
  const [stockPurchaseVal, setStockPurchaseVal] = useState("0.00");
  const [stockMrpVal, setStockMrpVal] = useState("0.00");
  const [pendingOrders, setPendingOrders] = useState(0);
  const [pendingDeliveries, setPendingDeliveries] = useState(0);
  const [sevenDaySales, setSevenDaySales] = useState<DaySale[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  const loadDashboard = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    const todayIso = toLocalDateIso();
    const sevenDaysAgo = localDaysAgoIso(6);

    let invoices: Invoice[] = [];
    let batches: Batch[] = [];
    let ordCount: number | null = 0;
    let delCount: number | null = 0;
    let auditData: AuditLog[] | null = null;
    try {
      [invoices, batches] = await Promise.all([
        fetchAllRows<Invoice>(
          () =>
            supabase
              .from("invoices")
              .select("*")
              .eq("shop_id", shop.id)
              .eq("status", "posted")
              .gte("invoice_date", sevenDaysAgo)
              .order("invoice_date", { ascending: true })
              .order("id", { ascending: true }) as unknown as RangeQuery<Invoice>
        ),
        fetchAllRows<Batch>(
          () =>
            supabase
              .from("batches")
              .select("*")
              .eq("shop_id", shop.id)
              .eq("is_active", true)
              .order("id", { ascending: true }) as unknown as RangeQuery<Batch>
        ),
      ]);
    } catch {
      invoices = [];
      batches = [];
    }

    const [
      { count: pendingOrderCount },
      { count: pendingDeliveryCount },
      { data: recentAudit },
    ] = await Promise.all([
      supabase
        .from("sales_orders")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop.id)
        .eq("status", "pending"),
      supabase
        .from("deliveries")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop.id)
        .in("status", ["assigned", "out_for_delivery"]),
      supabase
        .from("audit_logs")
        .select("*")
        .eq("shop_id", shop.id)
        .order("created_at", { ascending: false })
        .limit(8),
    ]);
    ordCount = pendingOrderCount;
    delCount = pendingDeliveryCount;
    auditData = recentAudit as AuditLog[] | null;
    let tSales = new Decimal(0);
    let cash = new Decimal(0);
    let upi = new Decimal(0);
    let card = new Decimal(0);
    let credit = new Decimal(0);

    const dayTotals = new Map<string, Decimal>();
    for (let i = 6; i >= 0; i -= 1) {
      const d = localDaysAgoIso(i);
      dayTotals.set(d, new Decimal(0));
    }

    for (const inv of invoices) {
      const gt = new Decimal(inv.grand_total);
      if (dayTotals.has(inv.invoice_date)) {
        dayTotals.set(
          inv.invoice_date,
          (dayTotals.get(inv.invoice_date) ?? new Decimal(0)).plus(gt)
        );
      }
      if (inv.invoice_date === todayIso) {
        tSales = tSales.plus(gt);
        if (inv.payment_mode === "cash") cash = cash.plus(gt);
        else if (inv.payment_mode === "upi") upi = upi.plus(gt);
        else if (inv.payment_mode === "card") card = card.plus(gt);
        else credit = credit.plus(gt);
      }
    }

    // Estimate gross margin from actual invoice lines and batch purchase cost
    // over the visible 7-day window instead of a hard-coded percentage.
    let grossMargin = new Decimal(0);
    try {
      const lineItems: InvoiceItem[] = [];
      for (const idChunk of chunkArray(
        invoices.map((inv) => inv.id),
        100
      )) {
        const rows = await fetchAllRows<InvoiceItem>(
          () =>
            supabase
              .from("invoice_items")
              .select("*")
              .in("invoice_id", idChunk)
              .order("id", { ascending: true }) as unknown as RangeQuery<InvoiceItem>
        );
        lineItems.push(...rows);
      }
      const batchCostById = new Map<string, number>();
      for (const b of batches) {
        batchCostById.set(b.id, b.purchase_rate);
      }
      for (const line of lineItems) {
        const revenue = new Decimal(line.taxable_value ?? 0);
        const costRate = line.batch_id
          ? batchCostById.get(line.batch_id)
          : undefined;
        const qty = Math.max(
          0,
          Number(line.qty_base || 0) + Number(line.free_qty_base || 0)
        );
        const cogs = costRate ? new Decimal(costRate).times(qty) : new Decimal(0);
        grossMargin = grossMargin.plus(revenue.minus(cogs));
      }
    } catch {
      grossMargin = new Decimal(0);
    }
    setTodaySales(tSales.toFixed(2));
    setEstProfit(grossMargin.toFixed(2));
    setModeSplit({
      cash: cash.toFixed(2),
      upi: upi.toFixed(2),
      card: card.toFixed(2),
      credit: credit.toFixed(2),
    });

    setSevenDaySales(
      Array.from(dayTotals.entries()).map(([date, val]) => ({
        label: date.slice(5),
        total: val.toNumber(),
      }))
    );

    let pVal = new Decimal(0);
    let mVal = new Decimal(0);
    for (const b of batches) {
      pVal = pVal.plus(new Decimal(b.purchase_rate).times(b.qty_available_base));
      mVal = mVal.plus(new Decimal(b.mrp).times(b.qty_available_base));
    }
    setStockPurchaseVal(pVal.toFixed(2));
    setStockMrpVal(mVal.toFixed(2));

    setPendingOrders(ordCount ?? 0);
    setPendingDeliveries(delCount ?? 0);
    setAuditLogs(auditData ?? []);
  }, [shop]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const maxBar = Math.max(1, ...sevenDaySales.map((d) => d.total));

  return (
    <RoleGuard allowedRoles={["owner", "admin"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-6">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              Owner Command Center (eOwner)
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Live sales, gross margin estimate, stock valuation, and field
              activity.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">Today&apos;s Sales</span>
                <IndianRupee className="h-4 w-4 text-indigo-400" />
              </div>
              <p className="mt-2 text-2xl font-bold">₹{todaySales}</p>
              <p className="mt-1 text-xs text-emerald-400">
                Est. Gross Profit: ₹{estProfit}
              </p>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">Stock Valuation</span>
                <Package className="h-4 w-4 text-indigo-400" />
              </div>
              <p className="mt-2 text-lg font-bold">₹{stockPurchaseVal}</p>
              <p className="mt-1 text-xs text-slate-400">
                MRP Value: ₹{stockMrpVal}
              </p>
            </Card>

            <Link href="/field/orders/" className="block">
              <Card className="h-full transition hover:border-indigo-500">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">
                    Pending Field / B2B Orders
                  </span>
                  <ClipboardList className="h-4 w-4 text-amber-400" />
                </div>
                <p className="mt-2 text-2xl font-bold">{pendingOrders}</p>
                <p className="mt-1 text-xs text-indigo-400">Open Orders →</p>
              </Card>
            </Link>

            <Link href="/field/deliveries/" className="block">
              <Card className="h-full transition hover:border-indigo-500">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">
                    Pending Deliveries
                  </span>
                  <Truck className="h-4 w-4 text-emerald-400" />
                </div>
                <p className="mt-2 text-2xl font-bold">{pendingDeliveries}</p>
                <p className="mt-1 text-xs text-indigo-400">
                  Open Deliveries →
                </p>
              </Card>
            </Link>
          </div>

          <div className="grid gap-4 lg:grid-cols-12">
            <Card
              title="7-Day Sales Trend"
              actions={<TrendingUp className="h-4 w-4 text-indigo-400" />}
              className="lg:col-span-7"
            >
              <div className="flex h-44 items-end gap-3 pt-4">
                {sevenDaySales.map((d) => {
                  const pct = Math.max(4, Math.round((d.total / maxBar) * 100));
                  return (
                    <div
                      key={d.label}
                      className="flex flex-1 flex-col items-center gap-1"
                    >
                      <div
                        className="w-full rounded-t-md bg-indigo-600/80 transition-all"
                        style={{ height: `${pct}%` }}
                        title={`₹${d.total.toFixed(2)}`}
                      />
                      <span className="text-[10px] text-slate-400">
                        {d.label}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800 pt-3 text-xs">
                <Badge tone="emerald">Cash: ₹{modeSplit.cash}</Badge>
                <Badge tone="indigo">UPI: ₹{modeSplit.upi}</Badge>
                <Badge tone="neutral">Card: ₹{modeSplit.card}</Badge>
                <Badge tone="amber">Credit: ₹{modeSplit.credit}</Badge>
              </div>
            </Card>

            <Card title="Recent Audit Activity" className="lg:col-span-5">
              <div className="space-y-2 text-xs">
                {auditLogs.length === 0 ? (
                  <p className="text-slate-500">No audit events recorded yet.</p>
                ) : (
                  auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 p-2"
                    >
                      <span className="font-medium text-slate-200">
                        {log.action}
                      </span>
                      <span className="text-slate-500">
                        {log.created_at.slice(0, 10)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>
        </div>
      </AppShell>
    </RoleGuard>
  );
}
