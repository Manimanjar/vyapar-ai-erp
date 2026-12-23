import Dexie, { type EntityTable } from "dexie";
import type {
  Batch,
  CommitPurchaseBillParams,
  CreateSaleInvoiceParams,
  CreditNote,
  Invoice,
  InvoiceItem,
  Party,
  Product,
  RecordPartyPaymentParams,
} from "@/types/database";
import type { SalesOrderInput } from "@/lib/validators/field";
import type { BatchInput, ProductInput } from "@/lib/validators/inventory";
import type { PartyType } from "@/types/database";

export type SyncOperationType =
  | "create_sale_invoice"
  | "record_party_payment"
  | "commit_purchase_bill"
  | "sales_order"
  | "upsert_product"
  | "add_batch"
  | "create_party";

export type SyncItemStatus = "pending" | "syncing" | "conflict" | "failed";

export interface UpsertProductPayload {
  shop_id: string;
  product_id: string;
  data: ProductInput;
}

export interface AddBatchPayload {
  shop_id: string;
  batch_id: string;
  data: BatchInput;
  /** Increment mode is used when the batch already exists server-side. */
  mode?: "insert" | "merge";
}

export interface CreatePartyPayload {
  shop_id: string;
  party_id: string;
  type: PartyType;
  name: string;
  phone: string | null;
  gstin: string | null;
  state_code: string | null;
  address: string | null;
  credit_limit: number;
  opening_balance: number;
}

export interface SalesOrderQueuePayload extends SalesOrderInput {
  /** Client-generated UUID so retries reconcile the same row. */
  order_id?: string;
  /** Creator attribution; RLS enforces null or the signed-in user. */
  created_by?: string | null;
}

export type SyncPayload =
  | CreateSaleInvoiceParams
  | RecordPartyPaymentParams
  | CommitPurchaseBillParams
  | SalesOrderQueuePayload
  | UpsertProductPayload
  | AddBatchPayload
  | CreatePartyPayload;

export interface SyncQueueItem {
  id?: number;
  idempotencyKey: string;
  draftInvoiceNo: string;
  operationType: SyncOperationType;
  payload: SyncPayload;
  status: SyncItemStatus;
  errorCode: string | null;
  errorMessage: string | null;
  retryCount: number;
  createdAt: number;
  /** Cross-tab processing lease; prevents another tab resetting in-flight work. */
  leaseOwner?: string | null;
  leaseUntil?: number | null;
}

export class VyaparOfflineDB extends Dexie {
  products!: EntityTable<Product, "id">;
  batches!: EntityTable<Batch, "id">;
  parties!: EntityTable<Party, "id">;
  recentInvoices!: EntityTable<Invoice, "id">;
  invoiceItems!: EntityTable<InvoiceItem, "id">;
  creditNotes!: EntityTable<CreditNote, "id">;
  syncQueue!: EntityTable<SyncQueueItem, "id">;

  constructor(dbName = "vyapar_ai_erp_offline") {
    super(dbName);
    this.version(1).stores({
      products: "id, shop_id, name, sku, barcode",
      batches: "id, shop_id, product_id, batch_no, expiry_date",
      parties: "id, shop_id, type, name, phone",
      recentInvoices: "id, shop_id, invoice_no, idempotency_key, invoice_date",
      syncQueue: "++id, idempotencyKey, status, operationType, createdAt",
    });
    this.version(2)
      .stores({
        products: "id, shop_id, name, sku, barcode",
        batches: "id, shop_id, product_id, batch_no, expiry_date",
        parties: "id, shop_id, type, name, phone",
        recentInvoices: "id, shop_id, invoice_no, idempotency_key, invoice_date",
        invoiceItems: "id, invoice_id, product_id",
        creditNotes: "id, original_invoice_id, shop_id",
        syncQueue:
          "++id, &idempotencyKey, status, operationType, createdAt, leaseUntil",
      })
      .upgrade(async (tx) => {
        // De-duplicate legacy queue rows before the unique index is applied.
        const table = tx.table("syncQueue");
        const all = (await table.toArray()) as SyncQueueItem[];
        const seen = new Set<string>();
        const duplicates: number[] = [];
        for (const item of all) {
          if (seen.has(item.idempotencyKey) && item.id !== undefined) {
            duplicates.push(item.id);
          } else {
            seen.add(item.idempotencyKey);
          }
        }
        if (duplicates.length > 0) {
          await table.bulkDelete(duplicates);
        }
      });
  }
}

export const offlineDb = new VyaparOfflineDB();

export function createDraftInvoiceNo(idempotencyKey: string): string {
  const cleanHex = idempotencyKey.replace(/-/g, "").slice(0, 6).toUpperCase();
  return `DRAFT-${cleanHex || "000000"}`;
}
