import { z } from "zod";
import { GSTIN_REGEX, INDIAN_STATE_CODE_REGEX } from "@/lib/validators/shop";
import { isValidIsoDate } from "@/lib/date/localDate";

export const invoiceLineInputSchema = z.object({
  product_id: z.string().uuid(),
  batch_id: z.string().uuid().nullable().optional(),
  qty_base: z.number().int().positive("Quantity must be greater than zero"),
  free_qty_base: z.number().int().min(0).default(0),
  unit_rate_base: z.number().min(0),
  discount_percent: z.number().min(0).max(100).default(0),
});

export const createInvoicePayloadSchema = z.object({
  shop_id: z.string().uuid(),
  idempotency_key: z.string().uuid(),
  draft_client_id: z.string().trim().max(64).nullable().optional(),
  party_id: z.string().uuid().nullable().optional(),
  party_name: z.string().trim().min(1, "Party name is required").max(150),
  party_gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(GSTIN_REGEX, "Invalid GSTIN")
    .nullable()
    .optional(),
  party_state_code: z
    .string()
    .trim()
    .regex(INDIAN_STATE_CODE_REGEX, "Invalid state code")
    .nullable()
    .optional(),
  invoice_date: z
    .string()
    .refine((value) => isValidIsoDate(value), "Invoice date must be a valid date"),
  fy_code: z.string().regex(/^\d{2}-\d{2}$/),
  payment_mode: z.enum(["cash", "upi", "card", "credit", "split"]),
  amount_paid: z.number().min(0).max(9999999999),
  round_off: z.number().min(-1).max(1).default(0),
  bill_discount_type: z.enum(["percent", "flat"]).nullable().optional(),
  bill_discount_value: z.number().min(0).max(9999999999).optional(),
  items: z
    .array(invoiceLineInputSchema)
    .min(1, "Invoice must include at least one item")
    .max(200, "Invoice cannot contain more than 200 line items"),
});

export const creditNotePayloadSchema = z.object({
  shop_id: z.string().uuid(),
  invoice_id: z.string().uuid(),
  reason: z.string().trim().min(3, "Void reason is required").max(300),
  fy_code: z.string().regex(/^\d{2}-\d{2}$/),
});

export const partyPaymentPayloadSchema = z.object({
  shop_id: z.string().uuid(),
  party_id: z.string().uuid(),
  amount: z.number().positive("Payment amount must be positive"),
  is_receipt: z.boolean(),
  payment_mode: z.enum(["cash", "upi", "card", "credit", "split"]),
  notes: z.string().trim().max(250).nullable().optional(),
});

export type CreateInvoicePayload = z.infer<typeof createInvoicePayloadSchema>;
export type CreditNotePayload = z.infer<typeof creditNotePayloadSchema>;
export type PartyPaymentPayload = z.infer<typeof partyPaymentPayloadSchema>;
