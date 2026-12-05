"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, MessageCircle } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Badge, Button, Card, Table, Tabs } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import {
  computeReorderSuggestions,
  exportReorderToCsv,
  groupReorderBySupplier,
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
import type { Party } from "@/types/database";

export default function InsightsPage() {
  const { shop } = useAuth();
  const [inventory, setInventory] = useState<InventoryProductSummary[]>([]);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [tab, setTab] = useState<
    "expiring" | "expired" | "low_stock" | "reorder"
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

  const lowStockItems = useMemo(
    () => inventory.filter((i) => i.isLowStock),
    [inventory]
  );

  const reorderSuggestions = useMemo(
    () => computeReorderSuggestions(inventory, [], suppliers, 15),
    [inventory, suppliers]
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
    a.download = `vyapar-reorder-${new Date().toISOString().slice(0, 10)}.csv`;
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
                Monitor 30/60/90-day expiries, expired stock, low stock, and
                supplier Purchase Orders.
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
              { id: "expiring", label: `Expiring ≤90d (${expiringItems.length})` },
              { id: "expired", label: `Expired (${expiredItems.length})` },
              { id: "low_stock", label: `Low Stock (${lowStockItems.length})` },
              {
                id: "reorder",
                label: `Reorder POs (${supplierGroups.length})`,
              },
            ]}
            activeTab={tab}
            onChange={(id) =>
              setTab(id as "expiring" | "expired" | "low_stock" | "reorder")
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
