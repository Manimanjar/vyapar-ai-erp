"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, Trash2 } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { Badge, Button, Card, Input } from "@/components/ui";
import { offlineDb, type SyncQueueItem } from "@/lib/offline/db";
import { computeOfflineInvoiceTotals } from "@/lib/services/billingService";
import { executeSyncItemWithSupabase } from "@/lib/offline/supabaseExecutor";
import { syncEngine } from "@/lib/offline/syncEngine";
import type { CreateSaleInvoiceParams } from "@/types/database";

export default function SyncConflictsPage() {
  const [items, setItems] = useState<SyncQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [qtyEdits, setQtyEdits] = useState<Record<string, number>>({});

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const all = await offlineDb.syncQueue.orderBy("createdAt").toArray();
      setItems(all);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQueue();
    const unsub = syncEngine.subscribe(() => {
      void loadQueue();
    });
    return unsub;
  }, [loadQueue]);

  const handleQtyChange = (
    itemId: number,
    lineIndex: number,
    nextQty: number
  ) => {
    setQtyEdits((prev) => ({
      ...prev,
      [`${itemId}:${lineIndex}`]: Math.max(1, Math.floor(nextQty || 1)),
    }));
  };

  const handleRetry = async (item: SyncQueueItem) => {
    if (item.id === undefined) return;
    setBusyId(item.id);
    try {
      let updatedPayload = item.payload;
      if (item.operationType === "create_sale_invoice") {
        const invoicePayload = item.payload as CreateSaleInvoiceParams;
        const updatedItems = invoicePayload.p_items.map((line, idx) => {
          const edited = qtyEdits[`${item.id}:${idx}`];
          return edited !== undefined ? { ...line, qty_base: edited } : line;
        });
        const draftPayload: CreateSaleInvoiceParams = {
          ...invoicePayload,
          p_items: updatedItems,
        };
        try {
          const totals = await computeOfflineInvoiceTotals(draftPayload);
          const newGrand = Number(totals.grandTotal);
          if (Number.isFinite(newGrand)) {
            const paid = Number(draftPayload.p_amount_paid) || 0;
            draftPayload.p_amount_paid = Math.min(
              Math.max(paid, 0),
              newGrand
            );
            draftPayload.p_round_off = Number(totals.roundOff) || 0;
          }
        } catch {
          // Server remains authoritative if cached product data is missing.
        }
        updatedPayload = draftPayload;
      }

      await offlineDb.syncQueue.update(item.id, {
        payload: updatedPayload,
        status: "pending",
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
      });

      await syncEngine.processQueue(executeSyncItemWithSupabase);
      await loadQueue();
    } finally {
      setBusyId(null);
    }
  };

  const handleDiscard = async (item: SyncQueueItem) => {
    if (item.id === undefined) return;
    setBusyId(item.id);
    try {
      // Undo the optimistic batch deduction made when the offline sale was
      // queued, otherwise discarding a draft permanently loses local stock.
      if (item.operationType === "create_sale_invoice") {
        const payload = item.payload as CreateSaleInvoiceParams;
        for (const line of payload.p_items ?? []) {
          if (!line.batch_id) continue;
          const batch = await offlineDb.batches.get(line.batch_id);
          if (!batch) continue;
          const restoreQty =
            Math.max(0, Math.floor(Number(line.qty_base) || 0)) +
            Math.max(0, Math.floor(Number(line.free_qty_base) || 0));
          if (restoreQty <= 0) continue;
          await offlineDb.batches.update(batch.id, {
            qty_available_base: batch.qty_available_base + restoreQty,
            updated_at: new Date().toISOString(),
          });
        }
      }
      await offlineDb.syncQueue.delete(item.id);
      await loadQueue();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <RoleGuard
      allowedRoles={["owner", "admin", "cashier", "staff", "salesman"]}
    >
      <AppShell>
        <div className="mx-auto max-w-4xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Offline Sync &amp; Conflicts
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Review conflicted offline bills, adjust quantities, retry sync,
                or discard drafts.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadQueue()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>

          {loading ? (
            <Card>
              <p className="text-sm text-slate-400">Loading sync queue...</p>
            </Card>
          ) : items.length === 0 ? (
            <Card>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                All offline operations are synced. Zero pending, conflicted,
                or failed items.
              </p>
            </Card>
          ) : (
            <div className="space-y-4">
              {items.map((item) => {
                const isInvoice = item.operationType === "create_sale_invoice";
                const invoicePayload = isInvoice
                  ? (item.payload as CreateSaleInvoiceParams)
                  : null;

                return (
                  <Card
                    key={item.id ?? item.idempotencyKey}
                    title={item.draftInvoiceNo}
                    description={`Operation: ${item.operationType} • Key: ${item.idempotencyKey}`}
                    actions={
                      <Badge
                        tone={
                          item.status === "conflict" || item.status === "failed"
                            ? "rose"
                            : "indigo"
                        }
                      >
                        {item.status.toUpperCase()}
                      </Badge>
                    }
                  >
                    <div className="space-y-4">
                      {item.errorMessage ? (
                        <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <p className="font-semibold">
                              {item.errorCode ?? "SYNC_ERROR"}
                            </p>
                            <p className="mt-0.5">{item.errorMessage}</p>
                          </div>
                        </div>
                      ) : null}

                      {invoicePayload ? (
                        <div className="space-y-2">
                          <p className="text-xs font-medium text-slate-400">
                            Party: {invoicePayload.p_party_name} • Date:{" "}
                            {invoicePayload.p_invoice_date}
                          </p>
                          <div className="space-y-2">
                            {invoicePayload.p_items.map((line, idx) => {
                              const currentQty =
                                item.id !== undefined &&
                                qtyEdits[`${item.id}:${idx}`] !== undefined
                                  ? qtyEdits[`${item.id}:${idx}`]
                                  : line.qty_base;
                              return (
                                <div
                                  key={`${line.product_id}-${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-800"
                                >
                                  <span className="font-mono text-slate-500 dark:text-slate-400">
                                    Product: {line.product_id.slice(0, 8)}… •
                                    Rate: ₹{line.unit_rate_base}
                                  </span>
                                  <div className="w-28">
                                    <Input
                                      type="number"
                                      min={1}
                                      value={currentQty}
                                      onChange={(e) => {
                                        if (item.id !== undefined) {
                                          handleQtyChange(
                                            item.id,
                                            idx,
                                            Number(e.target.value)
                                          );
                                        }
                                      }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap justify-end gap-2">
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          loading={busyId === item.id}
                          onClick={() => void handleDiscard(item)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Discard Draft
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          loading={busyId === item.id}
                          onClick={() => void handleRetry(item)}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Retry Sync
                        </Button>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      </AppShell>
    </RoleGuard>
  );
}
