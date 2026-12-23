export type UserRole =
  | "owner"
  | "admin"
  | "cashier"
  | "staff"
  | "salesman"
  | "delivery";

export type TaxMode = "inclusive" | "exclusive";

export type PartyType = "customer" | "supplier" | "both";

export type PaymentMode = "cash" | "upi" | "card" | "credit" | "split";

export type InvoiceStatus =
  | "posted"
  | "voided"
  | "pending"
  | "syncing"
  | "conflict"
  | "failed";

export type OrderStatus = "pending" | "approved" | "invoiced" | "cancelled";

export type DeliveryStatus =
  | "assigned"
  | "out_for_delivery"
  | "delivered"
  | "failed";

export type OrderSource = "field_salesman" | "b2b_catalog";

export interface Shop {
  id: string;
  name: string;
  slug: string;
  gstin: string | null;
  state_code: string;
  address: string | null;
  phone: string | null;
  upi_id: string | null;
  show_brand_footer: boolean;
  daily_ai_scan_limit: number;
  printer_paper_width: 58 | 80;
  auto_print_pos: boolean;
  invite_code?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShopSequence {
  shop_id: string;
  fy_code: string;
  invoice_prefix: string;
  last_invoice_no: number;
  last_credit_note_no: number;
}

export interface UserRoleAssignment {
  id: string;
  shop_id: string;
  user_id: string;
  role: UserRole;
  full_name: string;
  phone: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Party {
  id: string;
  shop_id: string;
  type: PartyType;
  name: string;
  phone: string | null;
  gstin: string | null;
  state_code: string | null;
  address: string | null;
  credit_limit: number;
  opening_balance: number;
  current_balance: number;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  shop_id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  hsn_code: string | null;
  category: string | null;
  salt_composition: string | null;
  tax_mode: TaxMode;
  gst_rate: number;
  pack_unit: string;
  loose_unit: string;
  conversion_factor: number;
  reorder_level_base: number;
  preferred_supplier_id: string | null;
  is_public_catalog: boolean;
  created_at: string;
  updated_at: string;
}

export interface Batch {
  id: string;
  shop_id: string;
  product_id: string;
  batch_no: string;
  expiry_date: string | null;
  mrp: number;
  purchase_rate: number;
  sale_rate: number;
  qty_available_base: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ShopSnapshot {
  name: string;
  gstin: string | null;
  state_code: string;
  address: string | null;
  phone: string | null;
  upi_id: string | null;
  show_brand_footer: boolean;
}

export interface Invoice {
  id: string;
  shop_id: string;
  invoice_no: string;
  draft_client_id: string | null;
  idempotency_key: string;
  party_id: string | null;
  party_name_snapshot: string;
  party_gstin_snapshot: string | null;
  party_state_code: string | null;
  shop_snapshot?: ShopSnapshot;
  invoice_date: string;
  subtotal: number;
  discount_total: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  round_off: number;
  grand_total: number;
  payment_mode: PaymentMode;
  amount_paid: number;
  status: InvoiceStatus;
  created_by: string;
  created_at: string;
}

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  product_id: string;
  batch_id: string;
  product_name_snapshot: string;
  hsn_snapshot: string | null;
  qty_base: number;
  free_qty_base: number;
  unit_rate_base: number;
  discount_percent: number;
  bill_discount_amount?: number;
  gst_rate: number;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  line_total: number;
}

export interface CreditNote {
  id: string;
  shop_id: string;
  credit_note_no: string;
  original_invoice_id: string;
  reason: string;
  total_amount: number;
  created_by: string;
  created_at: string;
}

export interface LedgerEntry {
  id: string;
  shop_id: string;
  party_id: string;
  ref_type: string;
  ref_id: string | null;
  debit: number;
  credit: number;
  running_balance: number;
  notes: string | null;
  created_by: string;
  created_at: string;
}

export interface SalesOrderItemPayload {
  product_id: string;
  qty_base: number;
  unit_rate?: number;
}

export interface SalesOrder {
  id: string;
  shop_id: string;
  order_source: OrderSource;
  party_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  items_json: SalesOrderItemPayload[];
  estimated_total: number;
  status: OrderStatus;
  gps_lat: number | null;
  gps_lng: number | null;
  created_by: string | null;
  created_at: string;
}

export interface Delivery {
  id: string;
  shop_id: string;
  invoice_id: string;
  delivery_user_id: string;
  status: DeliveryStatus;
  amount_collected: number;
  collection_mode: PaymentMode | null;
  pod_photo_url: string | null;
  pod_signature_data: string | null;
  gps_lat: number | null;
  gps_lng: number | null;
  updated_at: string;
}

export interface AiScanLog {
  id: string;
  shop_id: string;
  user_id: string;
  created_at: string;
}

export type JsonObject = { [key: string]: JsonValue };
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonObject
  | JsonValue[];

export interface AuditLog {
  id: string;
  shop_id: string;
  user_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  payload: JsonObject;
  created_at: string;
}

// ============================================================================
// RPC Payloads & Responses
// ============================================================================

export interface CreateSaleInvoiceItemInput {
  product_id: string;
  batch_id?: string | null;
  qty_base: number;
  free_qty_base?: number;
  unit_rate_base: number;
  discount_percent?: number;
  /** Offline snapshot fields: ignored by the RPC, used for exact local totals. */
  gst_rate?: number;
  tax_mode?: TaxMode;
  product_name?: string;
  hsn_code?: string | null;
  shop_state_code?: string;
}

export interface CreateSaleInvoiceParams {
  p_shop_id: string;
  p_idempotency_key: string;
  p_draft_client_id: string | null;
  p_party_id: string | null;
  p_party_name: string;
  p_party_gstin: string | null;
  p_party_state_code: string | null;
  p_invoice_date: string;
  p_fy_code: string;
  p_payment_mode: PaymentMode;
  p_amount_paid: number;
  p_round_off: number;
  p_bill_discount_type?: "percent" | "flat" | null;
  p_bill_discount_value?: number;
  p_items: CreateSaleInvoiceItemInput[];
  p_source_order_id?: string | null;
}

export interface CreateSaleInvoiceResult {
  invoice_id: string;
  invoice_no: string;
  grand_total: number;
  idempotent_replay: boolean;
}

export interface VoidInvoiceParams {
  p_shop_id: string;
  p_invoice_id: string;
  p_reason: string;
  p_fy_code: string;
}

export interface VoidInvoiceResult {
  credit_note_id: string;
  credit_note_no: string;
  voided_invoice_id: string;
}

export interface CommitPurchaseBillItemInput {
  product_id?: string | null;
  name?: string;
  sku?: string | null;
  barcode?: string | null;
  hsn_code?: string | null;
  category?: string | null;
  salt_composition?: string | null;
  tax_mode?: TaxMode;
  gst_rate?: number;
  pack_unit?: string;
  loose_unit?: string;
  conversion_factor?: number;
  batch_no: string;
  expiry_date?: string | null;
  mrp: number;
  purchase_rate: number;
  sale_rate: number;
  qty_packs: number;
  free_qty_base?: number;
  discount_percent?: number;
}

export interface CommitPurchaseBillParams {
  p_shop_id: string;
  p_supplier_id: string | null;
  p_bill_no: string;
  p_bill_total: number;
  p_items: CommitPurchaseBillItemInput[];
  p_idempotency_key?: string | null;
}

export interface CommitPurchaseBillResult {
  bill_no: string;
  items_processed: number;
}

export interface RecordPartyPaymentParams {
  p_shop_id: string;
  p_party_id: string;
  p_amount: number;
  p_is_receipt: boolean;
  p_payment_mode: PaymentMode;
  p_notes: string | null;
  p_idempotency_key?: string | null;
}

export interface RecordPartyPaymentResult {
  ledger_entry_id: string;
  running_balance: number;
}

export interface PublicCatalogProduct {
  id: string;
  name: string;
  pack_unit: string;
  gst_rate: number;
  sale_rate: number;
  mrp: number;
  in_stock: boolean;
  available_qty_base?: number;
}

export interface PublicCatalogResponse {
  shop: {
    name: string;
    phone: string | null;
  };
  products: PublicCatalogProduct[];
}

export interface SubmitB2bOrderParams {
  p_shop_slug: string;
  p_customer_name: string;
  p_customer_phone: string;
  p_items: Array<{
    product_id: string;
    qty_base: number;
  }>;
  p_gps_lat?: number | null;
  p_gps_lng?: number | null;
}

export interface SubmitB2bOrderResult {
  order_id: string;
  estimated_total: number;
  status: OrderStatus;
}

// ============================================================================
// AI Config Vault Types
// ============================================================================

export type AiProvider = "gemini" | "openrouter" | "groq" | "custom";

export interface AiConfigMetadata {
  provider: AiProvider;
  baseUrl: string | null;
  model: string;
  hasCustomKey: boolean;
  keyLast4: string | null;
  usingFallbackDefault: boolean;
}

export interface UpsertAiConfigPayload {
  shop_id: string;
  provider: AiProvider;
  baseUrl?: string | null;
  model: string;
  apiKey?: string;
}
