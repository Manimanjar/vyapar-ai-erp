"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Camera, CheckCircle2, Plus, Truck, XCircle } from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { SignaturePad } from "@/components/delivery/SignaturePad";
import { AppShell } from "@/components/layout/AppShell";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { compressImageFile } from "@/lib/media/compressImage";
import { getSupabaseClient } from "@/lib/supabase/client";
import type {
  Delivery,
  DeliveryStatus,
  Invoice,
  PaymentMode,
  UserRoleAssignment,
} from "@/types/database";

export default function DeliveriesPage() {
  const { shop, roleAssignment, user } = useAuth();
  const isOwnerOrAdmin =
    roleAssignment?.role === "owner" || roleAssignment?.role === "admin";

  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [deliveryUsers, setDeliveryUsers] = useState<UserRoleAssignment[]>([]);
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignInvoiceId, setAssignInvoiceId] = useState("");
  const [assignUserId, setAssignUserId] = useState("");
  const [assigning, setAssigning] = useState(false);

  const [activeDelivery, setActiveDelivery] = useState<Delivery | null>(null);
  const [collectedAmt, setCollectedAmt] = useState("0");
  const [collectionMode, setCollectionMode] = useState<PaymentMode>("cash");
  const [signatureData, setSignatureData] = useState<string | null>(null);
  const [podPhotoUrl, setPodPhotoUrl] = useState<string | null>(null);
  const [uploadingPod, setUploadingPod] = useState(false);
  const [updatingDeliveryId, setUpdatingDeliveryId] = useState<string | null>(
    null
  );
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const loadData = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    const [{ data: delData }, { data: invData }, { data: staffData }] =
      await Promise.all([
        supabase
          .from("deliveries")
          .select("*")
          .eq("shop_id", shop.id)
          .order("updated_at", { ascending: false }),
        supabase
          .from("invoices")
          .select("*")
          .eq("shop_id", shop.id)
          .eq("status", "posted")
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("users_roles")
          .select("*")
          .eq("shop_id", shop.id)
          .eq("role", "delivery")
          .eq("is_active", true),
      ]);

    setDeliveries((delData as Delivery[] | null) ?? []);
    setInvoices((invData as Invoice[] | null) ?? []);
    setDeliveryUsers((staffData as UserRoleAssignment[] | null) ?? []);
  }, [shop]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleAssignDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseClient();
    if (!supabase || !shop || !assignInvoiceId || !assignUserId) return;

    setAssigning(true);
    try {
      const { data: existingActive } = await supabase
        .from("deliveries")
        .select("id, status")
        .eq("shop_id", shop.id)
        .eq("invoice_id", assignInvoiceId)
        .in("status", ["assigned", "out_for_delivery", "delivered"])
        .maybeSingle();
      if (existingActive) {
        pushToast(
          "error",
          "This invoice already has an active or completed delivery."
        );
        return;
      }
      const { error } = await supabase.from("deliveries").insert({
        shop_id: shop.id,
        invoice_id: assignInvoiceId,
        delivery_user_id: assignUserId,
        status: "assigned",
      });
      if (error) {
        pushToast("error", error.message);
        return;
      }
      setAssignModalOpen(false);
      await loadData();
      pushToast("success", "Delivery assigned.");
    } finally {
      setAssigning(false);
    }
  };

  const handlePodUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    delivery: Delivery
  ) => {
    const file = e.target.files?.[0];
    const supabase = getSupabaseClient();
    if (!file || !supabase || !shop) return;

    setUploadingPod(true);
    try {
      const compressed = await compressImageFile(file, {
        maxDimension: 800,
        quality: 0.6,
        mimeType: "image/jpeg",
      });
      const res = await fetch(compressed.dataUrl);
      const blob = await res.blob();
      const path = `${shop.id}/${delivery.id}.jpg`;

      const { error } = await supabase.storage
        .from("pod-photos")
        .upload(path, blob, { contentType: "image/jpeg", upsert: true });

      if (error) {
        pushToast("error", error.message);
        return;
      }
      setPodPhotoUrl(path);
      pushToast("success", "POD photo compressed & uploaded.");
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error
          ? err.message
          : "Could not process or upload the POD photo."
      );
    } finally {
      setUploadingPod(false);
    }
  };

  const openCompletionModal = (delivery: Delivery) => {
    if (
      delivery.status !== "assigned" &&
      delivery.status !== "out_for_delivery"
    ) {
      pushToast(
        "error",
        "Only assigned or out-for-delivery jobs can be completed."
      );
      return;
    }
    setActiveDelivery(delivery);
    setCollectedAmt(String(delivery.amount_collected ?? 0));
    setCollectionMode(delivery.collection_mode === "upi" ? "upi" : "cash");
    setSignatureData(null);
    setPodPhotoUrl(delivery.pod_photo_url ?? null);
  };

  const closeCompletionModal = () => {
    setActiveDelivery(null);
    setCollectedAmt("0");
    setCollectionMode("cash");
    setSignatureData(null);
    setPodPhotoUrl(null);
  };

  // Progress transitions (assigned -> out_for_delivery) must only touch the
  // status column; they must never overwrite collection/POD fields captured
  // for a different visit.
  const handleAdvanceStatus = async (
    deliveryId: string,
    status: DeliveryStatus
  ) => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    setUpdatingDeliveryId(deliveryId);
    try {
      const { data, error } = await supabase
        .from("deliveries")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", deliveryId)
        .eq("shop_id", shop.id)
        .eq("status", "assigned")
        .select("id");

      if (error) {
        pushToast("error", error.message);
        return;
      }
      if (!data || data.length === 0) {
        pushToast(
          "error",
          "This delivery is no longer assigned to you or was already updated."
        );
        await loadData();
        return;
      }
      await loadData();
      pushToast("success", `Delivery marked ${status}.`);
    } finally {
      setUpdatingDeliveryId(null);
    }
  };

  const handleCompleteDelivery = async (
    deliveryId: string,
    status: "delivered" | "failed"
  ) => {
    const supabase = getSupabaseClient();
    if (!supabase || !shop) return;

    const entered = status === "delivered" ? Number(collectedAmt) : 0;
    if (
      status === "delivered" &&
      (collectedAmt.trim() === "" || !Number.isFinite(entered) || entered < 0)
    ) {
      pushToast("error", "Enter a valid collected amount (0 or more).");
      return;
    }
    const collected = Math.round(entered * 100) / 100;
    if (status === "delivered" && activeDelivery) {
      const invoice = invoices.find((i) => i.id === activeDelivery.invoice_id);
      if (invoice) {
        const due = Math.max(
          0,
          Number(invoice.grand_total) - Number(invoice.amount_paid)
        );
        if (collected > due + 0.005) {
          pushToast(
            "error",
            `Collected amount exceeds the invoice balance due (₹${due.toFixed(2)}).`
          );
          return;
        }
      }
    }

    setUpdatingDeliveryId(deliveryId);
    try {
      // Server-side complete_delivery re-validates status, collection mode,
      // balance due, POD path and signature size in one transaction.
      const { error } = await supabase.rpc("complete_delivery", {
        p_shop_id: shop.id,
        p_delivery_id: deliveryId,
        p_status: status,
        p_amount_collected: status === "delivered" ? collected : 0,
        p_collection_mode:
          status === "delivered" && collected > 0 ? collectionMode : null,
        p_pod_photo_url: status === "delivered" ? podPhotoUrl : null,
        p_pod_signature_data: status === "delivered" ? signatureData : null,
      });

      if (error) {
        pushToast("error", error.message);
        return;
      }

      closeCompletionModal();
      await loadData();
      pushToast("success", `Delivery marked ${status}.`);
    } finally {
      setUpdatingDeliveryId(null);
    }
  };

  return (
    <RoleGuard allowedRoles={["owner", "admin", "delivery"]}>
      <AppShell>
        <div className="mx-auto max-w-5xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Delivery Dispatch &amp; POD (eDelivery)
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Assign invoices to delivery staff, log Cash/UPI collections, and
                capture POD.
              </p>
            </div>
            {isOwnerOrAdmin ? (
              <Button
                type="button"
                size="sm"
                onClick={() => setAssignModalOpen(true)}
              >
                <Plus className="h-4 w-4" />
                Assign Delivery
              </Button>
            ) : null}
          </div>

          <div className="space-y-3">
            {deliveries.length === 0 ? (
              <Card>
                <p className="text-sm text-slate-400">
                  No deliveries assigned yet.
                </p>
              </Card>
            ) : (
              deliveries.map((del) => {
                const canManage =
                  isOwnerOrAdmin || del.delivery_user_id === user?.id;
                const isActiveDelivery =
                  del.status === "assigned" ||
                  del.status === "out_for_delivery";
                return (
                <Card
                  key={del.id}
                  title={`Delivery #${del.id.slice(0, 8)}`}
                  description={`Invoice: ${del.invoice_id.slice(0, 8)}… • Collected: ₹${Number(del.amount_collected).toFixed(2)}`}
                  actions={
                    <Badge
                      tone={
                        del.status === "delivered"
                          ? "emerald"
                          : del.status === "failed"
                          ? "rose"
                          : "amber"
                      }
                    >
                      {del.status.toUpperCase()}
                    </Badge>
                  }
                >
                  {canManage ? (
                    <div className="flex flex-wrap justify-end gap-2">
                      {del.status === "assigned" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          loading={updatingDeliveryId === del.id}
                          onClick={() =>
                            void handleAdvanceStatus(del.id, "out_for_delivery")
                          }
                        >
                          <Truck className="h-3.5 w-3.5" />
                          Out for Delivery
                        </Button>
                      ) : null}
                      {isActiveDelivery ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => openCompletionModal(del)}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Complete / POD
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
                );
              })
            )}
          </div>
        </div>

        {/* Assign Delivery Modal */}
        <Modal
          open={assignModalOpen}
          onClose={() => setAssignModalOpen(false)}
          title="Assign Delivery"
        >
          <form onSubmit={handleAssignDelivery} className="space-y-4">
            <Select
              label="Select Posted Invoice"
              value={assignInvoiceId}
              onChange={(e) => setAssignInvoiceId(e.target.value)}
              options={[
                { value: "", label: "Choose invoice..." },
                ...invoices.map((i) => ({
                  value: i.id,
                  label: `${i.invoice_no} — ${i.party_name_snapshot} (₹${Number(i.grand_total).toFixed(2)})`,
                })),
              ]}
            />
            <Select
              label="Assign Delivery Staff"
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
                onClick={() => setAssignModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" loading={assigning}>
                Assign
              </Button>
            </div>
          </form>
        </Modal>

        {/* Complete / POD Modal */}
        <Modal
          open={Boolean(activeDelivery)}
          onClose={closeCompletionModal}
          title="Proof of Delivery (POD)"
        >
          {activeDelivery ? (
            <div className="space-y-4">
              {(() => {
                const invoice = invoices.find(
                  (i) => i.id === activeDelivery.invoice_id
                );
                if (!invoice) return null;
                const due = Math.max(
                  0,
                  Number(invoice.grand_total) - Number(invoice.amount_paid)
                );
                return (
                  <p className="text-xs text-slate-400">
                    Invoice {invoice.invoice_no} • Balance due: ₹
                    {due.toFixed(2)}
                  </p>
                );
              })()}
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label="Amount Collected (₹)"
                  type="number"
                  step="0.01"
                  min={0}
                  value={collectedAmt}
                  onChange={(e) => setCollectedAmt(e.target.value)}
                />
                <Select
                  label="Collection Mode"
                  value={collectionMode}
                  onChange={(e) =>
                    setCollectionMode(e.target.value as PaymentMode)
                  }
                  options={[
                    { value: "cash", label: "Cash" },
                    { value: "upi", label: "UPI" },
                  ]}
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800">
                <Camera className="h-4 w-4" />
                <span>
                  {uploadingPod
                    ? "Uploading..."
                    : podPhotoUrl
                    ? "POD Photo Uploaded"
                    : "Capture / Upload POD Photo"}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handlePodUpload(e, activeDelivery)}
                  className="hidden"
                />
              </label>

              <SignaturePad key={activeDelivery.id} onChange={setSignatureData} />

              <div className="flex justify-between gap-2 pt-2">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  loading={updatingDeliveryId === activeDelivery.id}
                  onClick={() =>
                    void handleCompleteDelivery(activeDelivery.id, "failed")
                  }
                >
                  <XCircle className="h-4 w-4" />
                  Mark Failed
                </Button>
                <Button
                  type="button"
                  size="sm"
                  loading={updatingDeliveryId === activeDelivery.id}
                  onClick={() =>
                    void handleCompleteDelivery(activeDelivery.id, "delivered")
                  }
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Mark Delivered
                </Button>
              </div>
            </div>
          ) : null}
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
