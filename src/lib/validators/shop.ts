import { z } from "zod";

export const GSTIN_REGEX =
  /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export const INDIAN_STATE_CODE_REGEX = /^(0[1-9]|[1-2][0-9]|3[0-8])$/;

export const UPI_ID_REGEX = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

export const shopSchema = z.object({
  name: z.string().trim().min(2, "Shop name must be at least 2 characters").max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, or hyphens"),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(GSTIN_REGEX, "Invalid 15-character Indian GSTIN")
    .nullable()
    .optional(),
  state_code: z
    .string()
    .trim()
    .regex(INDIAN_STATE_CODE_REGEX, "State code must be a valid 2-digit Indian state code (01-38)"),
  address: z.string().trim().max(300).nullable().optional(),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, "Phone must be a valid 10-digit Indian mobile number")
    .nullable()
    .optional(),
  upi_id: z
    .string()
    .trim()
    .regex(UPI_ID_REGEX, "Invalid UPI ID format (e.g., shop@upi)")
    .nullable()
    .optional(),
  show_brand_footer: z.boolean().default(true),
  daily_ai_scan_limit: z.number().int().min(0).max(5000).default(50),
});

export type ShopInput = z.infer<typeof shopSchema>;
