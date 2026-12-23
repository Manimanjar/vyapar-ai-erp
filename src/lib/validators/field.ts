import { z } from "zod";

export const orderItemSchema = z.object({
  product_id: z.string().uuid(),
  qty_base: z
    .number()
    .int()
    .positive("Order quantity must be positive")
    .max(1000000, "Order quantity is too large"),
});

export const salesOrderSchema = z.object({
  shop_id: z.string().uuid(),
  order_source: z.enum(["field_salesman", "b2b_catalog"]),
  party_id: z.string().uuid().nullable().optional(),
  customer_name: z.string().trim().min(1).max(150),
  customer_phone: z.string().trim().max(20).nullable().optional(),
  items: z.array(orderItemSchema).min(1),
  estimated_total: z.number().min(0).default(0),
  gps_lat: z.number().min(-90).max(90).nullable().optional(),
  gps_lng: z.number().min(-180).max(180).nullable().optional(),
});

export const deliveryUpdateSchema = z.object({
  delivery_id: z.string().uuid(),
  status: z.enum(["assigned", "out_for_delivery", "delivered", "failed"]),
  amount_collected: z.number().min(0).default(0),
  collection_mode: z.enum(["cash", "upi", "card", "credit", "split"]).nullable().optional(),
  pod_photo_url: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
      (value) =>
        /^https?:\/\//i.test(value) ||
        /^[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/.test(value),
      "Invalid POD photo path or URL"
    )
    .nullable()
    .optional(),
  pod_signature_data: z.string().nullable().optional(),
  gps_lat: z.number().min(-90).max(90).nullable().optional(),
  gps_lng: z.number().min(-180).max(180).nullable().optional(),
});

export const publicB2bOrderSchema = z.object({
  shop_slug: z.string().trim().min(2).max(60),
  customer_name: z.string().trim().min(2, "Customer name is required").max(150),
  customer_phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, "Valid 10-digit mobile number required"),
  items: z.array(orderItemSchema).min(1, "Select at least one item"),
  gps_lat: z.number().min(-90).max(90).nullable().optional(),
  gps_lng: z.number().min(-180).max(180).nullable().optional(),
});

export type SalesOrderInput = z.infer<typeof salesOrderSchema>;
export type DeliveryUpdateInput = z.infer<typeof deliveryUpdateSchema>;
export type PublicB2bOrderInput = z.infer<typeof publicB2bOrderSchema>;
