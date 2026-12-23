"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Copy,
  MapPin,
  Plus,
  Receipt,
  Trash2,
  XCircle,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
  Tabs,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { calculateInvoiceTotals, toSafeNonNegativeInt } from "@/lib/math/gstEngine";
import { offlineDb } from "@/lib/offline/db";
import { syncEngine } from "@/lib/offline/syncEngine";
import { salesOrderSchema } from "@/lib/validators/field";
import {
  listInventoryWithBatches,
  syncInventoryFromSupabase,
  type InventoryProductSummary,
} from "@/lib/services/inventoryService";
import {
  listParties,
  syncPartiesFromSupabase,
} from "@/lib/services/partyService";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { OrderStatus, Party, SalesOrder } from "@/types/database";

export default function FieldOrdersPage() {
  const router = useRouter();
  const { shop, roleAssignment, user } = useAuth();
  const isOwnerOrAdmin =
    roleAssignment?.role === "owner" || roleAssignment?.role === "admin";

  const [tab, setTab] = useState<"book" | "inbox">(
    isOwnerOrAdmin ? "inbox" : "book"
  );
  const [parties, setParties] = useState<Party[]>([]);
  const [inventory, setInventory] = useState<InventoryProductSummary[]>([]);
  const [orders, setOrders] = useState<SalesOrder[]>([]);
  const [partyId, setPartyId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [orderItems, setOrderItems] = useState<
    Array<{ product_id: string; qty_base: number }>
  >([]);
  const [gps, setGps] = useState<{ lat: number; lng: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const loadData = useCallback(async () => {
    if (!shop) return;
    await Promise.all([
      syncInventoryFromSupabase(shop.id),
      syncPartiesFromSupabase(shop.id),
    ]);
    const [inv, pts] = await Promise.all([
      listInventoryWithBatches(shop.id),
      listParties(shop.id, "customer"),
    ]);
    setInventory(inv);
    setParties(pts);

    const supabase = getSupabaseClient();
    if (supabase) {
      const { data } = await supabase
        .from("sales_orders")
        .select("*")
        .eq("shop_id", shop.id)
        .order("created_at", { ascending: false })
        .limit(100);
      setOrders((data as SalesOrder[] | null) ?? []);
    }
  }, [shop]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === partyId) ?? null,
    [parties, partyId]
  );

  const handleCaptureGps = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      pushToast("info", "GPS not supported on this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        pushToast("success", "GPS location attached.");
      },
      () => {
        pushToast("info", "GPS permission denied; continuing without GPS.");
      },
      { timeout: 6000 }
    );
  };

  const handleCopyCatalogLink = async () => {
    if (!shop) return;
    const base =
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      (typeof window !== "undefined" ? window.location.origin : "");
    const url = `${base.replace(/\/$/, "")}/catalog/?shop=${shop.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      pushToast("success", "B2B Catalog link copied!");
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      pushToast("error", "Could not copy link. Copy it manually from the browser.");
    }
  };

  const estimateOrderTotal = (items: Array<{ product_id: string; qty_base: number }>): number => {
    if (!shop || items.length === 0) return 0;
    const lines = items.flatMap((item) => {
      const inv = inventory.find((i) => i.product.id === item.product_id);
      if (!inv) return [];
      const batch = inv.nearestValidBatch ?? inv.batches[0];
      const rate = batch?.sale_rate ?? batch?.mrp ?? 0;
      return [
        {
          qtyBase: item.qty_base,
          unitRateBase: rate,
          gstRate: inv.product.gst_rate,
          taxMode: inv.product.tax_mode,
        },
      ];
    });
    if (lines.length === 0) return 0;
    try {
      const totals = calculateInvoiceTotals(
        lines,
        shop.state_code,
        selectedParty?.state_code ?? shop.state_code
      );
      return Number(totals.grandTotal);
    } catch {
      return 0;
    }
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || orderItems.length === 0) return;

    const finalName = selectedParty?.name ?? customerName.trim();
    const finalPhone = selectedParty?.phone ?? (customerPhone.trim() || null);
    if (!finalName) {
      pushToast("error", "Select a party or enter customer name.");
      return;
    }

    const parsedOrder = salesOrderSchema.safeParse({
      shop_id: shop.id,
      order_source: "field_salesman" as const,
      party_id: selectedParty?.id ?? null,
      customer_name: finalName,
      customer_phone: finalPhone,
      items: orderItems,
      gps_lat: gps?.lat ?? null,
      gps_lng: gps?.lng ?? null,
    });
    if (!parsedOrder.success) {
      pushToast(
        "error",
        parsedOrder.error.issues[0]?.message ?? "Please review order items."
      );
      return;
    }
    const order = parsedOrder.data;
    const estimatedTotal = estimateOrderTotal(order.items);

    setSubmitting(true);
    try {
      const supabase = getSupabaseClient();
      const isOnline =
        typeof window !== "undefined" ? window.navigator.onLine : true;

      if (isOnline && supabase) {
        const { error } = await supabase.from("sales_orders").insert({
          shop_id: order.shop_id,
          order_source: order.order_source,
          party_id: order.party_id ?? null,
          customer_name: order.customer_name,
          customer_phone: order.customer_phone ?? null,
          items_json: order.items,
          estimated_total: estimatedTotal,
          status: "pending",
          gps_lat: order.gps_lat ?? null,
          gps_lng: order.gps_lng ?? null,
          created_by: user?.id ?? null,
        });
        if (error) {
          pushToast("error", error.message);
          return;
        }
        pushToast("success", "Field sales order submitted.");
      } else {
        await syncEngine.enqueue("sales_order", {
          ...order,
          estimated_total: estimatedTotal,
          created_by: user?.id ?? null,
        });
        pushToast("info", "Offline: Field order queued for sync.");
      }

      setOrderItems([]);
      setCustomerName("");
      setCustomerPhone("");
      await loadData();
    } finally {
      setSubmitting(false);
    }
  };

  const handleOrderStatus = async (orderId: string, status: OrderStatus) => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;
    if (!isOwnerOrAdmin) {
      pushToast("error", "Only owners or admins can approve or cancel orders.");
      return;
    }
    if (status !== "approved" && status !== "cancelled") {
      pushToast("error", "Only pending orders can be approved or cancelled here.");
      return;
    }
    const isOnline =
      typeof navigator === "undefined" ? true : navigator.onLine !== false;
    if (!isOnline) {
      pushToast(
        "error",
        "Connect to the internet to approve or cancel a field order."
      );
      return;
    }
    // Guard the transition so two devices cannot approve and cancel the same
    // order, or touch an order that has already been invoiced.
    const { data, error } = await supabase
      .from("sales_orders")
      .update({ status })
      .eq("id", orderId)
      .eq("shop_id", shop.id)
      .eq("status", "pending")
      .select("id");
    if (error) {
      pushToast("error", error.message);
      return;
    }
    if (!data || data.length === 0) {
      pushToast(
        "error",
        "This order was already updated or invoiced. Refresh and try again."
      );
      await loadData();
      return;
    }
    await loadData();
    pushToast("success", `Order marked ${status}.`);
  };

  const handleConvertToBill = async (order: SalesOrder) => {
    if (typeof window === "undefined") return;
    if (order.status !== "pending" && order.status !== "approved") {
      pushToast("error", "Only pending or approved orders can be billed.");
      return;
    }
    try {
      const queued = await offlineDb.syncQueue
        .where("operationType")
        .equals("create_sale_invoice")
        .toArray();
      const alreadyQueued = queued.some((q) => {
        const payload = q.payload as { p_source_order_id?: string | null };
        return payload.p_source_order_id === order.id;
      });
      if (alreadyQueued) {
        pushToast(
          "error",
          "This order already has a queued invoice. Sync it before billing again."
        );
        return;
      }
    } catch {
      // IndexedDB unavailable: continue with the server-side guard.
    }
    window.sessionStorage.setItem(
      "vyapar_pending_order_draft",
      JSON.stringify({
        sourceOrderId: order.id,
        partyId: order.party_id,
        customerName: order.customer_name,
        items: order.items_json,
      })
    );
    router.push("/billing/");
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin", "salesman"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Field Sales &amp; B2B Orders (eOrder)
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Book field orders offline/online or convert B2B catalog orders
                into GST bills.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleCopyCatalogLink()}
            >
              {copiedLink ? (
                <Check className="h-4 w-4" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              {copiedLink ? "Link Copied" : "Share B2B Catalog Link"}
            </Button>
          </div>

          <Tabs
            tabs={[
              ...(isOwnerOrAdmin
                ? [{ id: "inbox", label: `Orders Inbox (${orders.length})` }]
                : []),
              { id: "book", label: "Book Field Order" },
            ]}
            activeTab={tab}
            onChange={(id) => setTab(id as "book" | "inbox")}
          />

          {tab === "book" ? (
            <form onSubmit={handleSubmitOrder} className="space-y-4">
              <Card title="Customer & GPS Check-In">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Select
                    label="Saved Party (Optional)"
                    value={partyId}
                    onChange={(e) => setPartyId(e.target.value)}
                    options={[
                      { value: "", label: "New / Walk-in Party" },
                      ...parties.map((p) => ({
                        value: p.id,
                        label: `${p.name} (Bal: ₹${p.current_balance.toFixed(0)} / Limit: ₹${p.credit_limit.toFixed(0)})`,
                      })),
                    ]}
                  />
                  <div className="flex items-end">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={handleCaptureGps}
                    >
                      <MapPin className="h-4 w-4" />
                      {gps
                        ? `GPS: ${gps.lat.toFixed(4)}, ${gps.lng.toFixed(4)}`
                        : "Attach GPS Check-in"}
                    </Button>
                  </div>
                  {!selectedParty ? (
                    <>
                      <Input
                        label="Customer Name"
                        required
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                      />
                      <Input
                        label="Customer Phone"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                      />
                    </>
                  ) : null}
                </div>
              </Card>

              <Card
                title="Order Items"
                actions={
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const first = inventory[0];
                      if (!first) return;
                      setOrderItems((prev) => [
                        ...prev,
                        { product_id: first.product.id, qty_base: 1 },
                      ]);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Item
                  </Button>
                }
              >
                <div className="space-y-2">
                  {orderItems.map((it, idx) => (
                    <div
                      key={`${it.product_id}-${idx}`}
                      className="flex flex-wrap items-end gap-2"
                    >
                      <div className="min-w-[200px] flex-1">
                        <Select
                          label="Product"
                          value={it.product_id}
                          onChange={(e) =>
                            setOrderItems((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? { ...row, product_id: e.target.value }
                                  : row
                              )
                            )
                          }
                          options={inventory.map((inv) => ({
                            value: inv.product.id,
                            label: `${inv.product.name} (Avail: ${inv.totalValidQtyBase})`,
                          }))}
                        />
                      </div>
                      <div className="w-28">
                        <Input
                          label="Qty (Base)"
                          type="number"
                          min={1}
                          value={it.qty_base}
                          onChange={(e) =>
                            setOrderItems((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? {
                                      ...row,
                                      qty_base: Math.max(
                                        1,
                                        toSafeNonNegativeInt(e.target.value)
                                      ),
                                    }
                                  : row
                              )
                            )
                          }
                        />
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setOrderItems((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                      >
                        <Trash2 className="h-4 w-4 text-rose-400" />
                      </Button>
                    </div>
                  ))}
                </div>
                <div className="mt-4 flex justify-end">
                  <Button
                    type="submit"
                    loading={submitting}
                    disabled={orderItems.length === 0}
                  >
                    Submit Field Order
                  </Button>
                </div>
              </Card>
            </form>
          ) : (
            <div className="space-y-3">
              {orders.length === 0 ? (
                <Card>
                  <p className="text-sm text-slate-400">No orders yet.</p>
                </Card>
              ) : (
                orders.map((ord) => (
                  <Card
                    key={ord.id}
                    title={ord.customer_name}
                    description={`Source: ${ord.order_source} • ${ord.created_at.slice(0, 10)} • Items: ${ord.items_json.length}`}
                    actions={
                      <Badge
                        tone={
                          ord.status === "invoiced"
                            ? "emerald"
                            : ord.status === "cancelled"
                            ? "rose"
                            : "amber"
                        }
                      >
                        {ord.status.toUpperCase()}
                      </Badge>
                    }
                  >
                    <div className="flex flex-wrap justify-end gap-2">
                      {ord.status === "pending" && isOwnerOrAdmin ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              void handleOrderStatus(ord.id, "approved")
                            }
                          >
                            Approve
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            onClick={() =>
                              void handleOrderStatus(ord.id, "cancelled")
                            }
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Cancel
                          </Button>
                        </>
                      ) : null}
                      {ord.status === "pending" || ord.status === "approved" ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => handleConvertToBill(ord)}
                        >
                          <Receipt className="h-3.5 w-3.5" />
                          Convert to POS Bill
                        </Button>
                      ) : null}
                    </div>
                  </Card>
                ))
              )}
            </div>
          )}
        </div>
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) =>
            setToasts((prev) => prev.filter((t) => t.id !== id))
          }
        />
      </AppShell>
    </RoleGuard>
  );
}
