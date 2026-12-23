import {
  createDraftInvoiceNo,
  offlineDb,
  type SyncOperationType,
  type SyncPayload,
  type SyncQueueItem,
  type VyaparOfflineDB,
} from "@/lib/offline/db";

export interface SyncSummary {
  processed: number;
  synced: number;
  conflicts: number;
  failed: number;
  pendingCount: number;
  conflictCount: number;
  failedCount: number;
}

export interface SyncExecutionError {
  code?: string;
  message: string;
}

export type SyncExecutor = (item: SyncQueueItem) => Promise<void>;

export type SyncStateListener = (summary: SyncSummary) => void;

const CONFLICT_ERROR_CODES = new Set([
  "INSUFFICIENT_STOCK",
  "BATCH_EXPIRED",
  "EXPIRED_BATCH",
]);

const PERMANENT_ERROR_CODES = new Set([
  "INVALID_INPUT",
  "NOT_FOUND",
  "UNAUTHORIZED",
  "PRIVILEGE_ESCALATION",
  "ALREADY_VOIDED",
  "IMMUTABLE_RECORD",
  "DUPLICATE_BARCODE",
  "RATE_LIMIT_EXCEEDED",
]);

const TRANSIENT_NETWORK_PATTERNS = [
  "failed to fetch",
  "networkerror",
  "network request failed",
  "load failed",
  "fetch failed",
  "timeout",
  "timed out",
  "offline",
  "socket",
  "econn",
  "enotfound",
  "supabase client is not configured",
];

const LEASE_MS = 60_000;

function isTransientNetworkError(message: string, code?: string): boolean {
  // Postgres/PostgREST error codes are reliable signals that the server
  // processed the request and rejected it for a business reason.
  if (code && /^[0-9A-Z]{5}$/.test(code)) return false;
  const msg = message.toLowerCase();
  return TRANSIENT_NETWORK_PATTERNS.some((pattern) => msg.includes(pattern));
}

function extractErrorDetails(error: unknown): {
  code: string;
  message: string;
} {
  if (error instanceof Error) {
    const rawMsg = error.message;
    for (const conflictCode of CONFLICT_ERROR_CODES) {
      if (rawMsg.includes(conflictCode)) {
        return { code: conflictCode, message: rawMsg };
      }
    }
    for (const permanentCode of PERMANENT_ERROR_CODES) {
      if (rawMsg.includes(permanentCode)) {
        return { code: permanentCode, message: rawMsg };
      }
    }
    const maybeCode = (error as { code?: unknown }).code;
    return {
      code: typeof maybeCode === "string" ? maybeCode : "SYNC_ERROR",
      message: rawMsg,
    };
  }
  if (typeof error === "object" && error !== null) {
    const record = error as { code?: unknown; message?: unknown };
    const message =
      typeof record.message === "string" ? record.message : "Unknown sync error";
    for (const knownCode of [
      ...Array.from(CONFLICT_ERROR_CODES),
      ...Array.from(PERMANENT_ERROR_CODES),
    ]) {
      if (message.includes(knownCode)) {
        return { code: knownCode, message };
      }
    }
    const code =
      typeof record.code === "string" ? record.code : "SYNC_ERROR";
    return { code, message };
  }
  return { code: "SYNC_ERROR", message: String(error) };
}

export class OfflineSyncEngine {
  private readonly db: VyaparOfflineDB;
  private readonly maxRetries: number;
  private readonly listeners = new Set<SyncStateListener>();
  private isProcessing = false;

  constructor(db: VyaparOfflineDB = offlineDb, maxRetries = 5) {
    this.db = db;
    this.maxRetries = maxRetries;
  }

  subscribe(listener: SyncStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitState(summary: SyncSummary): void {
    for (const listener of this.listeners) {
      listener(summary);
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent<SyncSummary>("vyapar:sync-state", { detail: summary })
      );
    }
  }

  async enqueue(
    operationType: SyncOperationType,
    payload: SyncPayload,
    idempotencyKey: string = crypto.randomUUID()
  ): Promise<SyncQueueItem> {
    const item: SyncQueueItem = {
      idempotencyKey,
      draftInvoiceNo: createDraftInvoiceNo(idempotencyKey),
      operationType,
      payload,
      status: "pending",
      errorCode: null,
      errorMessage: null,
      retryCount: 0,
      createdAt: Date.now(),
    };

    // Atomic check-and-insert so two tabs cannot enqueue the same key twice.
    let insertedId: number | null = null;
    await this.db.transaction("rw", this.db.syncQueue, async () => {
      const existing = await this.db.syncQueue
        .where("idempotencyKey")
        .equals(idempotencyKey)
        .first();
      if (existing) return;
      try {
        const rawId = await this.db.syncQueue.add(item);
        insertedId = typeof rawId === "number" ? rawId : Number(rawId);
      } catch (err: unknown) {
        if (
          err instanceof Error &&
          (err.name === "ConstraintError" ||
            err.message.toLowerCase().includes("constraint"))
        ) {
          return;
        }
        throw err;
      }
    });

    if (insertedId === null) {
      const existing = await this.db.syncQueue
        .where("idempotencyKey")
        .equals(idempotencyKey)
        .first();
      if (existing) return existing;
      throw new Error("Failed to enqueue offline operation");
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("vyapar:sync-enqueued"));
    }
    return { ...item, id: insertedId };
  }

  async getCounts(): Promise<{
    pendingCount: number;
    conflictCount: number;
    failedCount: number;
  }> {
    const pendingOnly = await this.db.syncQueue
      .where("status")
      .equals("pending")
      .count();
    const syncing = await this.db.syncQueue
      .where("status")
      .equals("syncing")
      .count();
    const conflictCount = await this.db.syncQueue
      .where("status")
      .equals("conflict")
      .count();
    const failedCount = await this.db.syncQueue
      .where("status")
      .equals("failed")
      .count();
    return {
      pendingCount: pendingOnly + syncing,
      conflictCount,
      failedCount,
    };
  }

  /**
   * Claims pending work (and stale leases from crashed tabs) atomically so
   * concurrent tabs never process or reset each other's in-flight items.
   */
  private async claimItems(ownerId: string): Promise<SyncQueueItem[]> {
    const now = Date.now();
    const claimed: SyncQueueItem[] = [];
    await this.db.transaction("rw", this.db.syncQueue, async () => {
      const candidates = await this.db.syncQueue.toArray();
      const claimable = candidates
        .filter((item) => {
          if (item.id === undefined) return false;
          if (item.status === "pending") return true;
          if (item.status !== "syncing") return false;
          // Reclaim rows whose prior lease expired (or legacy rows with no lease).
          return !item.leaseUntil || item.leaseUntil < now;
        })
        .sort((a, b) => a.createdAt - b.createdAt);

      for (const item of claimable) {
        if (item.id === undefined) continue;
        await this.db.syncQueue.update(item.id, {
          status: "syncing",
          leaseOwner: ownerId,
          leaseUntil: now + LEASE_MS,
        });
        claimed.push({
          ...item,
          status: "syncing",
          leaseOwner: ownerId,
          leaseUntil: now + LEASE_MS,
        });
      }
    });
    return claimed;
  }

  private async updateIfOwned(
    item: SyncQueueItem,
    ownerId: string,
    changes: Partial<SyncQueueItem>
  ): Promise<void> {
    if (item.id === undefined) return;
    await this.db.transaction("rw", this.db.syncQueue, async () => {
      const current = await this.db.syncQueue.get(item.id as number);
      if (!current || current.leaseOwner !== ownerId) return;
      await this.db.syncQueue.update(item.id as number, changes);
    });
  }

  private async deleteIfOwned(
    item: SyncQueueItem,
    ownerId: string
  ): Promise<void> {
    if (item.id === undefined) return;
    await this.db.transaction("rw", this.db.syncQueue, async () => {
      const current = await this.db.syncQueue.get(item.id as number);
      if (!current || current.leaseOwner !== ownerId) return;
      await this.db.syncQueue.delete(item.id as number);
    });
  }

  async processQueue(executor: SyncExecutor): Promise<SyncSummary> {
    if (this.isProcessing) {
      const counts = await this.getCounts();
      return {
        processed: 0,
        synced: 0,
        conflicts: 0,
        failed: 0,
        ...counts,
      };
    }

    this.isProcessing = true;
    let processed = 0;
    let synced = 0;
    let conflicts = 0;
    let failed = 0;

    try {
      const ownerId = `tab-${crypto.randomUUID()}`;
      const pendingItems = await this.claimItems(ownerId);

      for (const item of pendingItems) {
        if (item.id === undefined) {
          continue;
        }
        processed += 1;

        try {
          await executor(item);
          await this.deleteIfOwned(item, ownerId);
          synced += 1;
        } catch (err: unknown) {
          const { code, message } = extractErrorDetails(err);

          // Connectivity loss is not a per-item failure: return this item to
          // pending without burning a retry and stop draining the queue until
          // the next online/enqueue trigger. Otherwise a single offline pass
          // over the whole queue would permanently fail every pending item.
          if (isTransientNetworkError(message, code)) {
            await this.updateIfOwned(item, ownerId, {
              status: "pending",
              leaseOwner: null,
              leaseUntil: null,
              errorCode: code,
              errorMessage: message,
            });
            // Release any other rows claimed in this pass so they do not sit
            // stranded in "syncing" until their lease expires.
            for (const other of pendingItems) {
              if (other.id === item.id) continue;
              await this.updateIfOwned(other, ownerId, {
                status: "pending",
                leaseOwner: null,
                leaseUntil: null,
              });
            }
            break;
          }

          const isConflict =
            CONFLICT_ERROR_CODES.has(code) ||
            Array.from(CONFLICT_ERROR_CODES).some((c) => message.includes(c));

          if (isConflict) {
            await this.updateIfOwned(item, ownerId, {
              status: "conflict",
              leaseOwner: null,
              leaseUntil: null,
              errorCode: code,
              errorMessage: message,
            });
            conflicts += 1;
          } else {
            const isPermanent = PERMANENT_ERROR_CODES.has(code);
            const nextRetry = isPermanent
              ? this.maxRetries
              : item.retryCount + 1;
            const nextStatus =
              isPermanent || nextRetry >= this.maxRetries
                ? "failed"
                : "pending";
            await this.updateIfOwned(item, ownerId, {
              status: nextStatus,
              leaseOwner: null,
              leaseUntil: null,
              errorCode: code,
              errorMessage: message,
              retryCount: nextRetry,
            });
            if (nextStatus === "failed") {
              failed += 1;
            }
          }
        }
      }

      const counts = await this.getCounts();
      const summary: SyncSummary = {
        processed,
        synced,
        conflicts,
        failed,
        ...counts,
      };
      this.emitState(summary);
      return summary;
    } finally {
      this.isProcessing = false;
    }
  }
}

export const syncEngine = new OfflineSyncEngine();
