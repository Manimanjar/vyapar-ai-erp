"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { RefreshCw, Search, Truck } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  Table,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { listInvoices } from "@/lib/services/billingService";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { Invoice, InvoiceStatus, UserRoleAssignment } from "@/types/database";

export default function InvoicesHistoryPage() {
  const { shop, roleAssignment } = useAuth();
  const isOwnerOrAdmin =
    roleAssignment?.role === "owner" || roleAssignment?.role === "admin";

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [deliveryUsers, setDeliveryUsers] = useState<UserRoleAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | InvoiceStatus>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [assignTarget, setAssignTarget] = useState<Invoice | null>(null);
  const [assignUserId, setAssignUserId] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const load = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    try {
      const data = await listInvoices(shop.id);
      setInvoices(data);
      const supabase = getSupabaseClient();
      if (supabase && isOwnerOrAdmin) {
        const { data: staff } = await supabase
          .from("users_roles")
          .select("*")
          .eq("shop_id", shop.id)
          .eq("role", "delivery")
          .eq("is_active", true);
        setDeliveryUsers((staff as UserRoleAssignment[] | null) ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [shop, isOwnerOrAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAssignDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseClient();
    if (!supabase || !shop || !assignTarget || !assignUserId) return;

    setAssigning(true);
    try {
      const { error } = await supabase.from("deliveries").insert({
        shop_id: shop.id,
        invoice_id: assignTarget.id,
        delivery_user_id: assignUserId,
        status: "assigned",
      });
      if (error) {
        pushToast("error", error.message);
        return;
      }
      setAssignTarget(null);
      setAssignUserId("");
      pushToast("success", `Delivery assigned for ${assignTarget.invoice_no}.`);
    } finally {
      setAssigning(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter !== "all" && inv.status !== statusFilter) return false;
      if (dateFrom && inv.invoice_date < dateFrom) return false;
      if (dateTo && inv.invoice_date > dateTo) return false;
      if (!q) return true;
      return (
        inv.invoice_no.toLowerCase().includes(q) ||
        inv.party_name_snapshot.toLowerCase().includes(q)
      );
    });
  }, [invoices, query, statusFilter, dateFrom, dateTo]);

  return (
    <RoleGuard allowedRoles={["owner", "admin", "cashier", "salesman"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Invoice History
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Search posted &amp; voided GST bills, inspect snapshots, or
                assign deliveries.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void load()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>

          <Card>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="relative sm:col-span-2">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search invoice no or party name..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <Select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as "all" | InvoiceStatus)
                }
                options={[
                  { value: "all", label: "All Statuses" },
                  { value: "posted", label: "Posted" },
                  { value: "voided", label: "Voided" },
                  { value: "pending", label: "Pending Sync" },
                  { value: "syncing", label: "Syncing" },
                  { value: "conflict", label: "Conflict" },
                  { value: "failed", label: "Failed" },
                ]}
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>
            </div>
          </Card>

          {loading ? (
            <Card>
              <p className="text-sm text-slate-400">Loading invoices...</p>
            </Card>
          ) : (
            <Table
              rows={filtered}
              rowKey={(inv) => inv.id}
              emptyMessage="No invoices match your filters."
              columns={[
                {
                  key: "invoice_no",
                  header: "Invoice #",
                  render: (inv) => (
                    <Link
                      href={`/invoice/?id=${inv.id}`}
                      className="font-semibold text-indigo-500 hover:underline dark:text-indigo-400"
                    >
                      {inv.invoice_no}
                    </Link>
                  ),
                },
                {
                  key: "date",
                  header: "Date",
                  render: (inv) => inv.invoice_date,
                },
                {
                  key: "party",
                  header: "Party",
                  render: (inv) => inv.party_name_snapshot,
                },
                {
                  key: "mode",
                  header: "Payment",
                  render: (inv) => (
                    <span className="uppercase text-xs">{inv.payment_mode}</span>
                  ),
                },
                {
                  key: "total",
                  header: "Grand Total",
                  align: "right",
                  render: (inv) => (
                    <span className="font-semibold">
                      ₹{Number(inv.grand_total).toFixed(2)}
                    </span>
                  ),
                },
                {
                  key: "status",
                  header: "Status",
                  render: (inv) => (
                    <Badge
                      tone={
                        inv.status === "posted"
                          ? "emerald"
                          : inv.status === "voided"
                            ? "rose"
                            : "amber"
                      }
                    >
                      {inv.status.toUpperCase()}
                    </Badge>
                  ),
                },
                {
                  key: "actions",
                  header: "Delivery",
                  align: "right",
                  render: (inv) =>
                    isOwnerOrAdmin &&
                    inv.status === "posted" &&
                    !inv.id.startsWith("draft-") ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => setAssignTarget(inv)}
                      >
                        <Truck className="h-3.5 w-3.5" />
                        Assign
                      </Button>
                    ) : null,
                },
              ]}
            />
          )}
        </div>

        <Modal
          open={Boolean(assignTarget)}
          onClose={() => setAssignTarget(null)}
          title={
            assignTarget
              ? `Assign Delivery — ${assignTarget.invoice_no}`
              : "Assign Delivery"
          }
        >
          <form onSubmit={handleAssignDelivery} className="space-y-4">
            <Select
              label="Delivery Staff"
              value={assignUserId}
              onChange={(e) => setAssignUserId(e.target.value)}
              options={[
                { value: "", label: "Choose delivery member..." },
                ...deliveryUsers.map((u) => ({
                  value: u.user_id,
                  label: u.full_name,
                })),
              ]}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setAssignTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={assigning}>
                Assign Delivery
              </Button>
            </div>
          </form>
        </Modal>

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
