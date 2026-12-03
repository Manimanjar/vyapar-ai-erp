import type { SyncQueueItem } from "@/lib/offline/db";
import type { SyncExecutor } from "@/lib/offline/syncEngine";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { SalesOrderInput } from "@/lib/validators/field";
import type {
  CommitPurchaseBillParams,
  CreateSaleInvoiceParams,
  RecordPartyPaymentParams,
} from "@/types/database";

export const executeSyncItemWithSupabase: SyncExecutor = async (
  item: SyncQueueItem
): Promise<void> => {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase client is not configured");
  }

  if (item.operationType === "create_sale_invoice") {
    const p = item.payload as CreateSaleInvoiceParams;
    const { error } = await supabase.rpc("create_sale_invoice", p);
    if (error) {
      throw new Error(error.message);
    }
    return;
  }

  if (item.operationType === "record_party_payment") {
    const p = item.payload as RecordPartyPaymentParams;
    const { error } = await supabase.rpc("record_party_payment", p);
    if (error) {
      throw new Error(error.message);
    }
    return;
  }

  if (item.operationType === "commit_purchase_bill") {
    const p = item.payload as CommitPurchaseBillParams;
    const { error } = await supabase.rpc("commit_purchase_bill", p);
    if (error) {
      throw new Error(error.message);
    }
    return;
  }

  if (item.operationType === "sales_order") {
    const p = item.payload as SalesOrderInput;
    const { error } = await supabase.from("sales_orders").insert({
      shop_id: p.shop_id,
      order_source: p.order_source,
      party_id: p.party_id ?? null,
      customer_name: p.customer_name,
      customer_phone: p.customer_phone ?? null,
      items_json: p.items,
      estimated_total: 0,
      status: "pending",
      gps_lat: p.gps_lat ?? null,
      gps_lng: p.gps_lng ?? null,
    });
    if (error) {
      throw new Error(error.message);
    }
  }
};
