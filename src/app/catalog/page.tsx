"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Plus, ShoppingBag, Trash2 } from "lucide-react";
import { Badge, Button, Card, Input } from "@/components/ui";
import { APP_NAME, DEVELOPER_NAME } from "@/config/brand";
import { getSupabaseClient } from "@/lib/supabase/client";
import { publicB2bOrderSchema } from "@/lib/validators/field";
import type {
  PublicCatalogProduct,
  PublicCatalogResponse,
  SubmitB2bOrderResult,
} from "@/types/database";

function CatalogContent() {
  const searchParams = useSearchParams();
  const shopSlug = searchParams.get("shop")?.trim() ?? "";

  const [catalog, setCatalog] = useState<PublicCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [cart, setCart] = useState<
    Array<{ product: PublicCatalogProduct; qty: number }>
  >([]);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [orderResult, setOrderResult] = useState<SubmitB2bOrderResult | null>(
    null
  );

  const loadCatalog = useCallback(async () => {
    if (!shopSlug) {
      setError("Missing shop parameter in URL.");
      setLoading(false);
      return;
    }
    const supabase = getSupabaseClient();
    if (!supabase) {
      setError("Storefront is currently offline.");
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc(
        "get_public_catalog",
        { p_shop_slug: shopSlug }
      );
      if (rpcErr || !data) {
        setError(rpcErr?.message ?? "Shop catalog not found.");
        return;
      }
      setCatalog(data as PublicCatalogResponse);
    } finally {
      setLoading(false);
    }
  }, [shopSlug]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const catalogStock = (product: PublicCatalogProduct): number => {
    if (
      typeof product.available_qty_base === "number" &&
      Number.isFinite(product.available_qty_base)
    ) {
      return Math.max(0, Math.floor(product.available_qty_base));
    }
    return Number.MAX_SAFE_INTEGER;
  };

  const addToCart = (product: PublicCatalogProduct) => {
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id);
      if (idx >= 0) {
        const maxStock = catalogStock(product);
        return prev.map((c, i) =>
          i === idx ? { ...c, qty: Math.min(c.qty + 1, maxStock) } : c
        );
      }
      if (catalogStock(product) < 1) return prev;
      return [...prev, { product, qty: 1 }];
    });
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const parsed = publicB2bOrderSchema.safeParse({
      shop_slug: shopSlug,
      customer_name: customerName,
      customer_phone: customerPhone,
      items: cart.map((c) => ({ product_id: c.product.id, qty_base: c.qty })),
    });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid order details.");
      return;
    }

    setSubmitting(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc("submit_b2b_order", {
        p_shop_slug: parsed.data.shop_slug,
        p_customer_name: parsed.data.customer_name,
        p_customer_phone: parsed.data.customer_phone,
        p_items: parsed.data.items,
      });

      if (rpcErr || !data) {
        setError(rpcErr?.message ?? "Failed to submit order.");
        return;
      }

      setOrderResult(data as SubmitB2bOrderResult);
      setCart([]);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <p className="text-sm text-slate-400">Loading B2B catalog...</p>
      </Card>
    );
  }

  if (error && !catalog) {
    return <Card title="Catalog Unavailable">{error}</Card>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {catalog?.shop.name ?? APP_NAME}
          </h1>
          <p className="text-xs text-slate-400">
            B2B Smart Catalog {catalog?.shop.phone ? `• ${catalog.shop.phone}` : ""}
          </p>
        </div>
        <Badge tone="indigo">
          <ShoppingBag className="h-3.5 w-3.5" />
          {cart.length} items in order
        </Badge>
      </header>

      {orderResult ? (
        <Card title="Order Submitted Successfully">
          <div className="flex items-center gap-3 text-emerald-400">
            <CheckCircle2 className="h-6 w-6" />
            <div>
              <p className="font-semibold text-white">
                Order ID: {orderResult.order_id}
              </p>
              <p className="text-xs text-slate-400">
                Estimated Total: ₹{Number(orderResult.estimated_total).toFixed(2)}{" "}
                • Status: {orderResult.status}
              </p>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {(catalog?.products ?? []).map((prod) => {
          const inCartQty =
            cart.find((c) => c.product.id === prod.id)?.qty ?? 0;
          const stock = catalogStock(prod);
          const atStockCap = inCartQty >= stock;
          return (
            <Card key={prod.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-white">{prod.name}</p>
                  <p className="text-xs text-slate-400">
                    {prod.pack_unit} • GST {prod.gst_rate}% • MRP ₹
                    {Number(prod.mrp).toFixed(2)}
                  </p>
                  <p className="mt-1 text-sm font-bold text-indigo-400">
                    ₹{Number(prod.sale_rate).toFixed(2)}
                  </p>
                  {typeof prod.available_qty_base === "number" &&
                  prod.available_qty_base <= 10 ? (
                    <p className="mt-1 text-xs text-amber-400">
                      Only {stock} left
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!prod.in_stock || stock < 1 || atStockCap}
                  onClick={() => addToCart(prod)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {!prod.in_stock || stock < 1
                    ? "Out"
                    : atStockCap
                      ? "Max"
                      : "Add"}
                </Button>
              </div>
            </Card>
          );
        })}
      </div>

      {cart.length > 0 ? (
        <Card title="Submit B2B Order">
          <form onSubmit={handleSubmitOrder} className="space-y-4">
            <div className="space-y-2">
              {cart.map((c, idx) => (
                <div
                  key={c.product.id}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span>
                    {c.product.name} × {c.qty} {c.product.pack_unit}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setCart((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label="Your Shop / Name"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
              />
              <Input
                label="10-Digit Mobile"
                required
                maxLength={10}
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
              />
            </div>
            {error ? <p className="text-xs text-rose-400">{error}</p> : null}
            <Button type="submit" loading={submitting} className="w-full">
              Place B2B Order
            </Button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}

export default function PublicCatalogPage() {
  return (
    <main className="flex min-h-screen flex-col justify-between bg-slate-950 p-6 text-slate-100">
      <Suspense
        fallback={
          <div className="mx-auto max-w-4xl text-sm text-slate-400">
            Loading catalog...
          </div>
        }
      >
        <CatalogContent />
      </Suspense>
      <footer className="pt-8 text-center text-xs text-slate-500">
        Powered by {APP_NAME} • {DEVELOPER_NAME}
      </footer>
    </main>
  );
}
