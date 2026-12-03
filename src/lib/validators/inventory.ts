import { z } from "zod";

export const productSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(150),
  sku: z.string().trim().max(64).nullable().optional(),
  barcode: z.string().trim().max(64).nullable().optional(),
  hsn_code: z.string().trim().max(16).nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  salt_composition: z.string().trim().max(160).nullable().optional(),
  tax_mode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  gst_rate: z.number().min(0).max(100),
  pack_unit: z.string().trim().min(1).max(20).default("PACK"),
  loose_unit: z.string().trim().min(1).max(20).default("UNIT"),
  conversion_factor: z.number().int().min(1, "Conversion factor must be >= 1"),
  reorder_level_base: z.number().int().min(0).default(0),
  preferred_supplier_id: z.string().uuid().nullable().optional(),
  is_public_catalog: z.boolean().default(false),
});

export const batchSchema = z.object({
  product_id: z.string().uuid(),
  batch_no: z.string().trim().min(1, "Batch number is required").max(64),
  expiry_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expiry date must be YYYY-MM-DD")
    .nullable()
    .optional(),
  mrp: z.number().min(0),
  purchase_rate: z.number().min(0),
  sale_rate: z.number().min(0),
  qty_available_base: z.number().int().min(0, "Quantity cannot be negative"),
  is_active: z.boolean().default(true),
});

export const inventoryCsvRowSchema = z.object({
  name: z.string().trim().min(1),
  sku: z.string().trim().optional().default(""),
  hsn_code: z.string().trim().optional().default(""),
  gst_rate: z.coerce.number().min(0).max(100),
  tax_mode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  pack_unit: z.string().trim().min(1).default("PACK"),
  loose_unit: z.string().trim().min(1).default("UNIT"),
  conversion_factor: z.coerce.number().int().min(1).default(1),
  batch_no: z.string().trim().min(1),
  expiry_date: z.string().trim().optional().default(""),
  mrp: z.coerce.number().min(0),
  purchase_rate: z.coerce.number().min(0),
  sale_rate: z.coerce.number().min(0),
  qty_packs: z.coerce.number().int().min(0),
});

export type ProductInput = z.infer<typeof productSchema>;
export type BatchInput = z.infer<typeof batchSchema>;
export type InventoryCsvRow = z.infer<typeof inventoryCsvRowSchema>;
