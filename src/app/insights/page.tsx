"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, MessageCircle } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Badge, Button, Card, Table, Tabs } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { localDaysAgoIso, toLocalDateIso } from "@/lib/date/localDate";
import {
  computeReorderSuggestions,
  exportReorderToCsv,
  groupReorderBySupplier,
  type SaleVelocityInput,
} from "@/lib/analytics/reorderEngine";
import {
  listInventoryWithBatches,
  syncInventoryFromSupabase,
  type InventoryProductSummary,
} from "@/lib/services/inventoryService";
import {
  listParties,
  syncPartiesFromSupabase,
} from "@/lib/services/partyService";
import { chunkArray, fetchAllRows, type RangeQuery } from "@/lib/supabase/fetchAll";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { Party } from "@/types/database";

export default function InsightsPage() {
  const { shop } = useAuth();
  const [inventory, setInventory] = useState<InventoryProductSummary[]>([]);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [sales30d, setSales30d] = useState<SaleVelocityInput[]>([]);
  const [soldProductIds60d, setSoldProductIds60d] = useState<Set<string>>(
    () => new Set()
  );
  const [tab, setTab] = useState<
    "expiring" | "expired" | "dead_stock" | "low_stock" | "reorder"
  >("expiring");

  const load = useCallback(async () => {
    if (!shop) return;
    await Promise.all([
      syncInventoryFromSupabase(shop.id),
      syncPartiesFromSupabase(shop.id),
    ]);
    const [inv, sups] = await Promise.all([
      listInventoryWithBatches(shop.id),
      listParties(shop.id, "supplier"),
    ]);
    setInventory(inv);
    setSuppliers(sups);

    const supabase = getSupabaseClient();
    if (!supabase) return;

    // Inclusive calendar windows: today plus the previous 59 / 29 days.
    const cutoff60 = localDaysAgoIso(59);
    const cutoff30 = localDaysAgoIso(29);

    try {
      const invRows = await fetchAllRows<{
        id: string;
        invoice_date: string;
      }>(
        () =>
          supabase
            .from("invoices")
            .select("id, invoice_date")
            .eq("shop_id", shop.id)
            .eq("status", "posted")
            .gte("invoice_date", cutoff60)
            .order("id", { ascending: true }) as unknown as RangeQuery<{
            id: string;
            invoice_date: string;
          }>
      );
      if (invRows.length === 0) {
        setSales30d([]);
        setSoldProductIds60d(new Set());
        return;
      }

      const invDateMap = new Map(invRows.map((r) => [r.id, r.invoice_date]));
      const lineRows: Array<{
        invoice_id: string;
        product_id: string;
        qty_base: number;
        free_qty_base: number;
      }> = [];
      for (const ids of chunkArray(
        invRows.map((r) => r.id),
        100
      )) {
        const chunk = await fetchAllRows<{
          invoice_id: string;
          product_id: string;
          qty_base: number;
          free_qty_base: number;
        }>(
          () =>
            supabase
              .from("invoice_items")
              .select("invoice_id, product_id, qty_base, free_qty_base")
              .in("invoice_id", ids)
              .order("id", { ascending: true }) as unknown as RangeQuery<{
              invoice_id: string;
              product_id: string;
              qty_base: number;
              free_qty_base: number;
            }>
        );
        lineRows.push(...chunk);
      }

      const velocityMap = new Map<string, number>();
      const sold60 = new Set<string>();

      for (const line of lineRows) {
        sold60.add(line.product_id);
        const invDate = invDateMap.get(line.invoice_id) ?? "";
        if (invDate >= cutoff30) {
          velocityMap.set(
            line.product_id,
            (velocityMap.get(line.product_id) ?? 0) +
              Number(line.qty_base || 0) +
              Number(line.free_qty_base || 0)
          );
        }
      }

      setSoldProductIds60d(sold60);
      setSales30d(
        Array.from(velocityMap.entries()).map(
          ([productId, qtyBaseSold30d]) => ({
            productId,
            qtyBaseSold30d,
          })
        )
      );
    } catch {
      setSales30d([]);
      setSoldProductIds60d(new Set());
    }
  }, [shop]);

  useEffect(() => {
    void load();
  }, [load]);

  const expiringItems = useMemo(
    () =>
      inventory.filter(
        (i) =>
          i.expiryStatus === "EXPIRING_30" ||
          i.expiryStatus === "EXPIRING_60" ||
          i.expiryStatus === "EXPIRING_90"
      ),
    [inventory]
  );

  const expiredItems = useMemo(
    () => inventory.filter((i) => i.totalExpiredQtyBase > 0),
    [inventory]
  );

  const deadStockItems = useMemo(
    () =>
      inventory.filter(
        (i) => i.totalValidQtyBase > 0 && !soldProductIds60d.has(i.product.id)
      ),
    [inventory, soldProductIds60d]
  );

  const lowStockItems = useMemo(
    () => inventory.filter((i) => i.isLowStock),
    [inventory]
  );

  const reorderSuggestions = useMemo(
    () => computeReorderSuggestions(inventory, sales30d, suppliers, 15),
    [inventory, sales30d, suppliers]
  );

  const supplierGroups = useMemo(
    () =>
      groupReorderBySupplier(
        reorderSuggestions,
        shop?.name ?? "VyaparAI Shop"
      ),
    [reorderSuggestions, shop]
  );

  const handleDownloadReorderCsv = () => {
    const csv = exportReorderToCsv(reorderSuggestions);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vyapar-reorder-${toLocalDateIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Alerts &amp; AI Reorder Engine
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Monitor 30/60/90-day expiries, expired stock, dead stock, low
                stock, and 30-day velocity Purchase Orders.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleDownloadReorderCsv}
              disabled={reorderSuggestions.length === 0}
            >
              <Download className="h-4 w-4" />
              Export Reorder CSV
            </Button>
          </div>

          <Tabs
            tabs={[
              {
                id: "expiring",
                label: `Expiring ≤90d (${expiringItems.length})`,
              },
              { id: "expired", label: `Expired (${expiredItems.length})` },
              {
                id: "dead_stock",
                label: `Dead Stock 60d (${deadStockItems.length})`,
              },
              { id: "low_stock", label: `Low Stock (${lowStockItems.length})` },
              {
                id: "reorder",
                label: `Reorder POs (${supplierGroups.length})`,
              },
            ]}
            activeTab={tab}
            onChange={(id) =>
              setTab(
                id as
                  | "expiring"
                  | "expired"
                  | "dead_stock"
                  | "low_stock"
                  | "reorder"
              )
            }
          />

          {tab === "reorder" ? (
            <div className="space-y-4">
              {supplierGroups.length === 0 ? (
                <Card>
                  <p className="text-sm text-slate-400">
                    All stock levels are healthy. No reorders needed.
                  </p>
                </Card>
              ) : (
                supplierGroups.map((grp) => (
                  <Card
                    key={grp.supplierId ?? "unassigned"}
                    title={grp.supplierName}
                    description={`${grp.items.length} items to reorder`}
                    actions={
                      <a
                        href={grp.whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        Send WhatsApp PO
                      </a>
                    }
                  >
                    <Table
                      rows={grp.items}
                      rowKey={(r) => r.productId}
                      columns={[
                        {
                          key: "name",
                          header: "Product",
                          render: (r) => r.productName,
                        },
                        {
                          key: "velocity",
                          header: "Daily Velocity",
                          align: "right",
                          render: (r) => r.dailyVelocityBase,
                        },
                        {
                          key: "current",
                          header: "Valid Base",
                          align: "right",
                          render: (r) => r.currentValidBase,
                        },
                        {
                          key: "suggested",
                          header: "Order Qty",
                          align: "right",
                          render: (r) => (
                            <strong>
                              {r.suggestedOrderPacks} {r.packUnit}
                            </strong>
                          ),
                        },
                      ]}
                    />
                  </Card>
                ))
              )}
            </div>
          ) : (
            <Table
              rows={
                tab === "expiring"
                  ? expiringItems
                  : tab === "expired"
                  ? expiredItems
                  : tab === "dead_stock"
                  ? deadStockItems
                  : lowStockItems
              }
              rowKey={(r) => r.product.id}
              emptyMessage="No alerts in this category."
              columns={[
                {
                  key: "name",
                  header: "Product",
                  render: (r) => r.product.name,
                },
                {
                  key: "qty",
                  header: "Valid Base Qty",
                  align: "right",
                  render: (r) => r.totalValidQtyBase,
                },
                {
                  key: "status",
                  header: "Alert",
                  render: (r) => (
                    <Badge
                      tone={
                        tab === "expired"
                          ? "rose"
                          : tab === "expiring"
                          ? "amber"
                          : "indigo"
                      }
                    >
                      {tab === "expired"
                        ? `${r.totalExpiredQtyBase} Expired`
                        : tab === "expiring"
                        ? r.expiryStatus
                        : tab === "dead_stock"
                        ? "ZERO_SALES_60D"
                        : "LOW_STOCK"}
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
