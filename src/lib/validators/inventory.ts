import { z } from "zod";
import { isValidIsoDate } from "@/lib/date/localDate";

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
    .refine(
      (value) => isValidIsoDate(value),
      "Expiry date must be a valid YYYY-MM-DD date"
    )
    .nullable()
    .optional(),
  mrp: z.number().min(0),
  purchase_rate: z.number().min(0),
  sale_rate: z.number().min(0),
  qty_available_base: z.number().int().min(0, "Quantity cannot be negative"),
  is_active: z.boolean().default(true),
});

function requiredCsvNumber(message: string) {
  return z.preprocess((raw) => {
    if (raw === undefined || raw === null) return undefined;
    const text = String(raw).trim().replace(/,/g, "");
    return text === "" ? undefined : text;
  }, z.coerce.number().finite(message));
}

function optionalCsvBoolean() {
  return z.preprocess((raw) => {
    if (raw === undefined || raw === null) return undefined;
    const text = String(raw).trim().toLowerCase();
    if (text === "") return undefined;
    if (["true", "1", "yes", "y"].includes(text)) return true;
    if (["false", "0", "no", "n"].includes(text)) return false;
    return raw;
  }, z.boolean());
}

export const inventoryCsvRowSchema = z
  .object({
    name: z.string().trim().min(1, "Product name is required"),
    sku: z.string().trim().optional().default(""),
    barcode: z.string().trim().optional().default(""),
    hsn_code: z.string().trim().optional().default(""),
    category: z.string().trim().optional().default(""),
    salt_composition: z.string().trim().optional().default(""),
    gst_rate: requiredCsvNumber("GST rate is required").pipe(
      z.number().min(0, "GST rate must be >= 0").max(100, "GST rate must be <= 100")
    ),
    tax_mode: z
      .preprocess(
        (raw) => {
          const text = String(raw ?? "").trim().toLowerCase();
          return text === "" ? undefined : text;
        },
        z.enum(["inclusive", "exclusive"])
      )
      .default("exclusive"),
    pack_unit: z.string().trim().min(1).default("PACK"),
    loose_unit: z.string().trim().min(1).default("UNIT"),
    conversion_factor: requiredCsvNumber("Conversion factor is required").pipe(
      z.number().int("Conversion factor must be a whole number").min(1).max(10000)
    ),
    reorder_level_base: z.preprocess((raw) => {
      const text = String(raw ?? "").trim().replace(/,/g, "");
      return text === "" ? undefined : text;
    }, z.coerce.number().int().min(0).default(0)),
    is_public_catalog: optionalCsvBoolean().default(false),
    batch_no: z.string().trim().min(1, "Batch number is required"),
    expiry_date: z
      .string()
      .trim()
      .optional()
      .default("")
      .refine(
        (value) => value === "" || isValidIsoDate(value),
        "Expiry date must be a valid YYYY-MM-DD date"
      ),
    mrp: requiredCsvNumber("MRP is required").pipe(z.number().min(0)),
    purchase_rate: requiredCsvNumber("Purchase rate is required").pipe(
      z.number().min(0)
    ),
    sale_rate: requiredCsvNumber("Sale rate is required").pipe(
      z.number().min(0)
    ),
    qty_packs: requiredCsvNumber("qty_packs is required").pipe(
      z.number().int("qty_packs must be a whole number").min(0).max(1000000)
    ),
    loose_qty_base: z.preprocess((raw) => {
      const text = String(raw ?? "").trim().replace(/,/g, "");
      return text === "" ? undefined : text;
    }, z.coerce.number().int().min(0).max(1000000).default(0)),
  })
  .refine(
    (row) => row.qty_packs * row.conversion_factor + row.loose_qty_base > 0,
    {
      message: "Stock quantity must be greater than zero",
      path: ["qty_packs"],
    }
  );

export type ProductInput = z.infer<typeof productSchema>;
export type BatchInput = z.infer<typeof batchSchema>;
export type InventoryCsvRow = z.infer<typeof inventoryCsvRowSchema>;
