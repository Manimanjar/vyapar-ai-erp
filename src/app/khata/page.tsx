"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IndianRupee,
  MessageCircle,
  Phone,
  Plus,
  Search,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { AppShell } from "@/components/layout/AppShell";
import { QuickPartyModal } from "@/components/parties/QuickPartyModal";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  Table,
  Tabs,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { toLocalDateIso } from "@/lib/date/localDate";
import { buildUpiUri } from "@/lib/invoice/upiQr";
import {
  listParties,
  syncPartiesFromSupabase,
} from "@/lib/services/partyService";
import { getSupabaseClient } from "@/lib/supabase/client";
import type { LedgerEntry, Party, PaymentMode } from "@/types/database";

export default function KhataPage() {
  const { shop, roleAssignment } = useAuth();
  const [parties, setParties] = useState<Party[]>([]);
  const [tab, setTab] = useState<"customer" | "supplier">("customer");
  const [search, setSearch] = useState("");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [selectedParty, setSelectedParty] = useState<Party | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState<PaymentMode>("cash");
  const [payNotes, setPayNotes] = useState("");
  const [payDirection, setPayDirection] = useState<"receipt" | "payout">("receipt");
  const [recordingPay, setRecordingPay] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const ledgerRequestRef = useRef(0);

  const canRecordPayment =
    roleAssignment?.role === "owner" ||
    roleAssignment?.role === "admin" ||
    roleAssignment?.role === "cashier";

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const loadParties = useCallback(async () => {
    if (!shop) return;
    await syncPartiesFromSupabase(shop.id);
    const list = await listParties(shop.id);
    setParties(list);
  }, [shop]);

  useEffect(() => {
    void loadParties();
  }, [loadParties]);

  const defaultDirectionFor = (party: Party): "receipt" | "payout" =>
    party.type === "supplier" ? "payout" : "receipt";

  const openPartyDetail = async (party: Party) => {
    const requestId = ledgerRequestRef.current + 1;
    ledgerRequestRef.current = requestId;
    setSelectedParty(party);
    setLedger([]);
    setPayAmount("");
    setPayNotes("");
    setPayMode("cash");
    setPayDirection(defaultDirectionFor(party));
    const supabase = getSupabaseClient();
    if (!supabase || !shop) {
      return;
    }
    const { data, error } = await supabase
      .from("ledger_entries")
      .select("*")
      .eq("shop_id", shop.id)
      .eq("party_id", party.id)
      .order("created_at", { ascending: false })
      .limit(50);
    if (requestId !== ledgerRequestRef.current) return;
    if (error) {
      setLedger([]);
      return;
    }
    setLedger((data as LedgerEntry[] | null) ?? []);
  };

  const closePartyDetail = () => {
    ledgerRequestRef.current += 1;
    setSelectedParty(null);
    setLedger([]);
  };

  // Direction is always derived from the party's role in the ledger:
  // customers can only record receipts, suppliers can only record payouts,
  // and "both" parties explicitly choose per transaction.
  const isReceipt =
    selectedParty?.type === "customer"
      ? true
      : selectedParty?.type === "supplier"
      ? false
      : payDirection === "receipt";

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || !selectedParty) return;
    const supabase = getSupabaseClient();
    if (!supabase) {
      pushToast("error", "Recording payments requires an online connection.");
      return;
    }

    const entered = Number(payAmount);
    if (!Number.isFinite(entered) || entered <= 0) {
      pushToast("error", "Enter a valid positive amount.");
      return;
    }
    const amt = Math.round(entered * 100) / 100;
    if (amt <= 0) {
      pushToast("error", "Enter a valid positive amount.");
      return;
    }

    setRecordingPay(true);
    try {
      const { error } = await supabase.rpc("record_party_payment", {
        p_shop_id: shop.id,
        p_party_id: selectedParty.id,
        p_amount: amt,
        p_is_receipt: isReceipt,
        p_payment_mode: payMode,
        p_notes: payNotes.trim() || null,
        p_idempotency_key: crypto.randomUUID(),
      });

      if (error) {
        pushToast("error", error.message);
        return;
      }

      setPayAmount("");
      setPayNotes("");
      await loadParties();
      await openPartyDetail(selectedParty);
      pushToast(
        "success",
        isReceipt ? "Payment receipt recorded in ledger." : "Supplier payout recorded in ledger."
      );
    } finally {
      setRecordingPay(false);
    }
  };

  const buildReminderUrl = (party: Party): string => {
    const due = Math.abs(party.current_balance).toFixed(2);
    const upiLine = shop?.upi_id
      ? `\nPay via UPI: ${buildUpiUri({
          upiId: shop.upi_id,
          shopName: shop.name,
          amount: due,
          invoiceNo: "KHATA",
        })}`
      : "";
    const msg = encodeURIComponent(
      `Hello ${party.name}, friendly payment reminder from ${shop?.name ?? "VyaparAI Shop"} for ₹${due}.${upiLine}`
    );
    const digits = (party.phone ?? "").replace(/\D/g, "").slice(-10);
    return digits.length === 10
      ? `https://wa.me/91${digits}?text=${msg}`
      : `https://wa.me/?text=${msg}`;
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return parties.filter((p) => {
      const matchesType = p.type === tab || p.type === "both";
      if (!matchesType) return false;
      if (overdueOnly) {
        if (tab === "customer" && p.current_balance <= 0) return false;
        if (tab === "supplier" && p.current_balance >= 0) return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.phone?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [parties, tab, overdueOnly, search]);

  return (
    <RoleGuard allowedRoles={["owner", "admin", "cashier", "salesman"]}>
      <AppShell>
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                Smart Khata &amp; Quick-Call
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Track customer receivables, supplier payables, and send 1-tap
                UPI reminders.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setQuickAddOpen(true)}
            >
              <Plus className="h-4 w-4" />
              Add Party
            </Button>
          </div>

          <Tabs
            tabs={[
              { id: "customer", label: "Customer Receivables" },
              { id: "supplier", label: "Supplier Payables" },
            ]}
            activeTab={tab}
            onChange={(id) => setTab(id as "customer" | "supplier")}
          />

          <Card>
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search party by name or phone..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  checked={overdueOnly}
                  onChange={(e) => setOverdueOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Due / Overdue Only</span>
              </label>
            </div>
          </Card>

          <Table
            rows={filtered}
            rowKey={(p) => p.id}
            emptyMessage="No parties found."
            columns={[
              {
                key: "name",
                header: "Party",
                render: (p) => (
                  <div>
                    <p className="font-medium">{p.name}</p>
                    <p className="text-xs text-slate-500">
                      {p.phone ?? "No phone"}
                    </p>
                  </div>
                ),
              },
              {
                key: "balance",
                header: "Balance",
                align: "right",
                render: (p) => (
                  <Badge
                    tone={
                      p.current_balance > 0
                        ? "amber"
                        : p.current_balance < 0
                        ? "rose"
                        : "emerald"
                    }
                  >
                    ₹{Math.abs(p.current_balance).toFixed(2)}
                  </Badge>
                ),
              },
              {
                key: "actions",
                header: "Quick Actions",
                align: "right",
                render: (p) => (
                  <div className="flex justify-end gap-2">
                    {p.phone ? (
                      <a
                        href={`tel:${p.phone}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                    ) : null}
                    <a
                      href={buildReminderUrl(p)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Remind
                    </a>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void openPartyDetail(p)}
                    >
                      Ledger
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </div>

        <Modal
          open={Boolean(selectedParty)}
          onClose={closePartyDetail}
          title={selectedParty ? `Ledger — ${selectedParty.name}` : "Ledger"}
        >
          {selectedParty ? (
            <div className="space-y-4">
              {canRecordPayment ? (
                <form
                  onSubmit={handleRecordPayment}
                  className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-indigo-300">
                      {isReceipt
                        ? "Record Payment Receipt"
                        : "Record Supplier Payout"}
                    </p>
                    {selectedParty.type === "both" ? (
                      <Select
                        label="Direction"
                        value={payDirection}
                        onChange={(e) =>
                          setPayDirection(
                            e.target.value === "payout" ? "payout" : "receipt"
                          )
                        }
                        options={[
                          { value: "receipt", label: "Receipt from Party" },
                          { value: "payout", label: "Payout to Party" },
                        ]}
                      />
                    ) : null}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Input
                      label="Amount (₹)"
                      type="number"
                      step="0.01"
                      min={0.01}
                      required
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                    <Select
                      label="Mode"
                      value={payMode}
                      onChange={(e) =>
                        setPayMode(e.target.value as PaymentMode)
                      }
                      options={[
                        { value: "cash", label: "Cash" },
                        { value: "upi", label: "UPI" },
                        { value: "card", label: "Card" },
                      ]}
                    />
                    <Input
                      label="Notes"
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                      placeholder="Ref / UTR"
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" loading={recordingPay}>
                      <IndianRupee className="h-3.5 w-3.5" />
                      Record Payment
                    </Button>
                  </div>
                </form>
              ) : null}

              <div className="max-h-60 space-y-2 overflow-y-auto">
                {ledger.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No ledger entries yet.
                  </p>
                ) : (
                  ledger.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 p-2.5 text-xs"
                    >
                      <div>
                        <p className="font-medium text-white">
                          {entry.notes ?? entry.ref_type}
                        </p>
                        <p className="text-slate-500">
                          {toLocalDateIso(new Date(entry.created_at))}
                        </p>
                      </div>
                      <div className="text-right">
                        {entry.debit > 0 ? (
                          <p className="text-amber-400">
                            +₹{Number(entry.debit).toFixed(2)}
                          </p>
                        ) : (
                          <p className="text-emerald-400">
                            -₹{Number(entry.credit).toFixed(2)}
                          </p>
                        )}
                        <p className="text-slate-500">
                          Bal: ₹{Number(entry.running_balance).toFixed(2)}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </Modal>

        {shop ? (
          <QuickPartyModal
            open={quickAddOpen}
            onClose={() => setQuickAddOpen(false)}
            shopId={shop.id}
            defaultType={tab}
            onCreated={(party) => {
              setParties((prev) => [...prev, party]);
              pushToast("success", `${party.name} added.`);
            }}
          />
        ) : null}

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
