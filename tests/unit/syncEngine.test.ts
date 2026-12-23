import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VyaparOfflineDB } from "@/lib/offline/db";
import { OfflineSyncEngine, type SyncSummary } from "@/lib/offline/syncEngine";
import type { CreateSaleInvoiceParams } from "@/types/database";

const SAMPLE_INVOICE_PAYLOAD: CreateSaleInvoiceParams = {
  p_shop_id: "550e8400-e29b-41d4-a716-446655440000",
  p_idempotency_key: "550e8400-e29b-41d4-a716-446655440001",
  p_draft_client_id: "DRAFT-550E84",
  p_party_id: null,
  p_party_name: "Walk-in Customer",
  p_party_gstin: null,
  p_party_state_code: "27",
  p_invoice_date: "2026-12-03",
  p_fy_code: "26-27",
  p_payment_mode: "cash",
  p_amount_paid: 100,
  p_round_off: 0,
  p_items: [
    {
      product_id: "550e8400-e29b-41d4-a716-446655440002",
      qty_base: 2,
      unit_rate_base: 50,
    },
  ],
};

describe("OfflineSyncEngine", () => {
  let db: VyaparOfflineDB;
  let engine: OfflineSyncEngine;

  beforeEach(async () => {
    db = new VyaparOfflineDB(`test_vyapar_db_${crypto.randomUUID()}`);
    engine = new OfflineSyncEngine(db, 3);
  });

  it("deduplicates enqueued items by idempotencyKey and generates draftInvoiceNo", async () => {
    const key = "8f3a1200-e29b-41d4-a716-446655440001";
    const first = await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD,
      key
    );
    const second = await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD,
      key
    );

    expect(first.draftInvoiceNo).toBe("DRAFT-8F3A12");
    expect(second.id).toBe(first.id);
    expect(await db.syncQueue.count()).toBe(1);
  });

  it("transitions INSUFFICIENT_STOCK to conflict immediately without infinite retries", async () => {
    await engine.enqueue("create_sale_invoice", SAMPLE_INVOICE_PAYLOAD);

    const summaries: SyncSummary[] = [];
    engine.subscribe((s) => summaries.push(s));

    const executor = vi.fn(async () => {
      throw new Error("INSUFFICIENT_STOCK: Batch B01 short by 2 units");
    });

    const firstRun = await engine.processQueue(executor);
    expect(firstRun.processed).toBe(1);
    expect(firstRun.conflicts).toBe(1);
    expect(firstRun.conflictCount).toBe(1);
    expect(firstRun.pendingCount).toBe(0);
    expect(executor).toHaveBeenCalledTimes(1);

    // Subsequent sync run must NOT retry conflicted item
    const secondRun = await engine.processQueue(executor);
    expect(secondRun.processed).toBe(0);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(summaries).toHaveLength(2);
  });

  it("syncs pending items FIFO and deletes them upon success", async () => {
    const order: string[] = [];
    await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD,
      "11111111-1111-4111-8111-111111111111"
    );
    await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD,
      "22222222-2222-4222-8222-222222222222"
    );

    const summary = await engine.processQueue(async (item) => {
      order.push(item.idempotencyKey);
    });

    expect(summary.synced).toBe(2);
    expect(summary.pendingCount).toBe(0);
    expect(order).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(await db.syncQueue.count()).toBe(0);
  });

  it("moves permanent validation failures straight to failed without retrying", async () => {
    await engine.enqueue("create_sale_invoice", SAMPLE_INVOICE_PAYLOAD);
    const executor = vi.fn(async () => {
      throw new Error("INVALID_INPUT: Amount paid must be between 0 and grand total");
    });

    const firstRun = await engine.processQueue(executor);
    expect(firstRun.failed).toBe(1);
    expect(firstRun.failedCount).toBe(1);
    expect(firstRun.pendingCount).toBe(0);
    expect(executor).toHaveBeenCalledTimes(1);

    const secondRun = await engine.processQueue(executor);
    expect(secondRun.processed).toBe(0);
    expect(executor).toHaveBeenCalledTimes(1);
  });

  it("keeps queue pending without burning retries on transient network errors", async () => {
    await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD,
      "33333333-3333-4333-8333-333333333333"
    );
    await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD,
      "44444444-4444-4444-8444-444444444444"
    );

    const offlineExecutor = vi.fn(async () => {
      throw new Error("Failed to fetch");
    });

    const offlineRun = await engine.processQueue(offlineExecutor);
    expect(offlineExecutor).toHaveBeenCalledTimes(1);
    expect(offlineRun.synced).toBe(0);
    expect(offlineRun.failed).toBe(0);
    expect(offlineRun.pendingCount).toBe(2);
    expect(offlineRun.failedCount).toBe(0);

    const queuedAfterFailure = await db.syncQueue.toArray();
    expect(queuedAfterFailure.every((q) => q.retryCount === 0)).toBe(true);
    expect(queuedAfterFailure.every((q) => q.status === "pending")).toBe(true);

    const onlineRun = await engine.processQueue(async () => {});
    expect(onlineRun.synced).toBe(2);
    expect(onlineRun.pendingCount).toBe(0);
  });

  it("recovers rows stranded in syncing after a crash and processes them", async () => {
    const queued = await engine.enqueue(
      "create_sale_invoice",
      SAMPLE_INVOICE_PAYLOAD
    );
    await db.syncQueue.update(queued.id!, { status: "syncing" });

    const executor = vi.fn(async () => {});
    const summary = await engine.processQueue(executor);
    expect(summary.synced).toBe(1);
    expect(summary.pendingCount).toBe(0);
    expect(summary.failedCount).toBe(0);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(await db.syncQueue.count()).toBe(0);
  });
});
