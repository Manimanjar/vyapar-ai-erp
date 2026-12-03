import Dexie, { type EntityTable } from "dexie";
import type {
  Batch,
  CommitPurchaseBillParams,
  CreateSaleInvoiceParams,
  Invoice,
  Party,
  Product,
  RecordPartyPaymentParams,
} from "@/types/database";
import type { SalesOrderInput } from "@/lib/validators/field";

export type SyncOperationType =
  | "create_sale_invoice"
  | "record_party_payment"
  | "commit_purchase_bill"
  | "sales_order";

export type SyncItemStatus = "pending" | "syncing" | "conflict" | "failed";

export type SyncPayload =
  | CreateSaleInvoiceParams
  | RecordPartyPaymentParams
  | CommitPurchaseBillParams
  | SalesOrderInput;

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
}

export class VyaparOfflineDB extends Dexie {
  products!: EntityTable<Product, "id">;
  batches!: EntityTable<Batch, "id">;
  parties!: EntityTable<Party, "id">;
  recentInvoices!: EntityTable<Invoice, "id">;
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
  }
}

export const offlineDb = new VyaparOfflineDB();

export function createDraftInvoiceNo(idempotencyKey: string): string {
  const cleanHex = idempotencyKey.replace(/-/g, "").slice(0, 6).toUpperCase();
  return `DRAFT-${cleanHex || "000000"}`;
}
