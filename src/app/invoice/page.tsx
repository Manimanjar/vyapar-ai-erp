"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Ban,
  Bluetooth,
  FileDown,
  MessageCircle,
  Printer,
} from "lucide-react";
import { RoleGuard } from "@/components/auth/RoleGuard";
import { ThermalReceipt } from "@/components/invoice/ThermalReceipt";
import { AppShell } from "@/components/layout/AppShell";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Table,
  ToastContainer,
  type ToastItem,
  type ToastType,
} from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { downloadGstInvoicePdf } from "@/lib/invoice/pdfGenerator";
import { buildUpiUri } from "@/lib/invoice/upiQr";
import { getIndianFYCode } from "@/lib/math/gstEngine";
import {
  isWebBluetoothSupported,
  printEscPosOverBluetooth,
} from "@/lib/printer/bluetoothPrinter";
import { buildEscPosReceipt } from "@/lib/printer/escpos";
import {
  buildWhatsAppReceiptUrl,
  getInvoiceAmountDue,
  getInvoiceDetail,
  voidInvoice,
  type InvoiceDetailData,
} from "@/lib/services/billingService";

function InvoiceDetailContent() {
  const searchParams = useSearchParams();
  const invoiceId = searchParams.get("id") ?? "";
  const { shop, roleAssignment } = useAuth();

  const [detail, setDetail] = useState<InvoiceDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const isOwnerOrAdmin =
    roleAssignment?.role === "owner" || roleAssignment?.role === "admin";

  const pushToast = useCallback((type: ToastType, message: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const load = useCallback(async () => {
    if (!shop || !invoiceId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await getInvoiceDetail(shop.id, invoiceId);
      setDetail(data);
    } catch {
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [shop, invoiceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shop || !detail) return;
    if (voidReason.trim().length < 3) {
      pushToast("error", "Please enter a valid void reason.");
      return;
    }

    setVoiding(true);
    try {
      const fyCode = getIndianFYCode(new Date(detail.invoice.invoice_date));
      const res = await voidInvoice(shop.id, detail.invoice.id, voidReason, fyCode);
      setVoidModalOpen(false);
      setVoidReason("");
      await load();
      pushToast("success", `Invoice voided. Credit Note ${res.credit_note_no} issued.`);
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to void invoice"
      );
    } finally {
      setVoiding(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <p className="text-sm text-slate-400">Loading invoice details...</p>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card title="Invoice Not Found">
        <Link
          href="/invoices/"
          className="text-sm text-indigo-400 hover:underline"
        >
          Back to Invoice History
        </Link>
      </Card>
    );
  }

  const { invoice, items, creditNotes } = detail;
  const shopSnap = invoice.shop_snapshot;
  const isQueuedDraft = invoice.id.startsWith("draft-");
  const amountDue = getInvoiceAmountDue(invoice).toFixed(2);
  const hasAmountDue = Number(amountDue) > 0;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/invoices/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Invoices
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={async () => {
              if (!isWebBluetoothSupported()) {
                pushToast(
                  "info",
                  "Web Bluetooth unavailable; opening Wi-Fi/System print."
                );
                window.print();
                return;
              }
              try {
                const upiId = shopSnap?.upi_id ?? shop?.upi_id;
                const sName = shopSnap?.name ?? shop?.name ?? "VyaparAI ERP";
                const bytes = buildEscPosReceipt({
                  paperWidth: shop?.printer_paper_width ?? 80,
                  shopName: sName,
                  shopGstin: shopSnap?.gstin ?? shop?.gstin,
                  shopPhone: shopSnap?.phone ?? shop?.phone,
                  invoiceNo: invoice.invoice_no,
                  invoiceDate: invoice.invoice_date,
                  partyName: invoice.party_name_snapshot,
                  items: items.map((it) => ({
                    name: it.product_name_snapshot,
                    qtyLabel: `${it.qty_base}${it.free_qty_base > 0 ? ` + ${it.free_qty_base} Free` : ""}`,
                    amount: Number(it.line_total).toFixed(2),
                  })),
                  subtotal: Number(invoice.subtotal).toFixed(2),
                  discountTotal: Number(invoice.discount_total).toFixed(2),
                  cgstTotal: Number(invoice.cgst_total).toFixed(2),
                  sgstTotal: Number(invoice.sgst_total).toFixed(2),
                  igstTotal: Number(invoice.igst_total).toFixed(2),
                  roundOff: Number(invoice.round_off).toFixed(2),
                  grandTotal: Number(invoice.grand_total).toFixed(2),
                  upiUri:
                    upiId && hasAmountDue
                      ? buildUpiUri({
                          upiId,
                          shopName: sName,
                          amount: amountDue,
                          invoiceNo: invoice.invoice_no,
                        })
                      : null,
                  showBrandFooter:
                    shopSnap?.show_brand_footer ??
                    shop?.show_brand_footer ??
                    true,
                });
                await printEscPosOverBluetooth(bytes);
                pushToast("success", "Sent to Bluetooth thermal printer.");
              } catch (err) {
                pushToast(
                  "error",
                  err instanceof Error ? err.message : "Bluetooth print failed"
                );
              }
            }}
          >
            <Bluetooth className="h-4 w-4" />
            Bluetooth Print
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => window.print()}
          >
            <Printer className="h-4 w-4" />
            Wi-Fi Thermal Print
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              void downloadGstInvoicePdf({
                shopName: shopSnap?.name ?? shop?.name ?? "VyaparAI ERP",
                shopGstin: shopSnap?.gstin ?? shop?.gstin,
                shopStateCode:
                  shopSnap?.state_code ?? shop?.state_code ?? "27",
                shopAddress: shopSnap?.address ?? shop?.address,
                shopPhone: shopSnap?.phone ?? shop?.phone,
                shopUpiId: shopSnap?.upi_id ?? shop?.upi_id,
                showBrandFooter:
                  shopSnap?.show_brand_footer ??
                  shop?.show_brand_footer ??
                  true,
                invoiceNo: invoice.invoice_no,
                invoiceDate: invoice.invoice_date,
                partyName: invoice.party_name_snapshot,
                partyGstin: invoice.party_gstin_snapshot,
                partyStateCode: invoice.party_state_code,
                items: items.map((it) => ({
                  name: it.product_name_snapshot,
                  hsn: it.hsn_snapshot ?? "—",
                  qtyLabel: `${it.qty_base}${it.free_qty_base > 0 ? ` + ${it.free_qty_base} Free` : ""}`,
                  rate: Number(it.unit_rate_base).toFixed(2),
                  taxableValue: Number(it.taxable_value).toFixed(2),
                  gstAmount: (
                    Number(it.cgst) +
                    Number(it.sgst) +
                    Number(it.igst)
                  ).toFixed(2),
                  lineTotal: Number(it.line_total).toFixed(2),
                })),
                subtotal: Number(invoice.subtotal).toFixed(2),
                discountTotal: Number(invoice.discount_total).toFixed(2),
                cgstTotal: Number(invoice.cgst_total).toFixed(2),
                sgstTotal: Number(invoice.sgst_total).toFixed(2),
                igstTotal: Number(invoice.igst_total).toFixed(2),
                roundOff: Number(invoice.round_off).toFixed(2),
                grandTotal: Number(invoice.grand_total).toFixed(2),
                amountPaid: Number(invoice.amount_paid),
              })
            }
          >
            <FileDown className="h-4 w-4" />
            A4 GST PDF
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              const url = buildWhatsAppReceiptUrl(
                null,
                shopSnap?.name ?? shop?.name ?? "VyaparAI ERP",
                invoice.invoice_no,
                invoice.grand_total,
                {
                  itemCount: items.length,
                  invoiceDate: invoice.invoice_date,
                  upiId: hasAmountDue
                    ? shopSnap?.upi_id ?? shop?.upi_id ?? null
                    : null,
                }
              );
              window.open(url, "_blank", "noopener,noreferrer");
            }}
          >
            <MessageCircle className="h-4 w-4" />
            WhatsApp Share
          </Button>
          {isOwnerOrAdmin &&
          !isQueuedDraft &&
          invoice.status === "posted" ? (
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={() => setVoidModalOpen(true)}
            >
              <Ban className="h-4 w-4" />
              Void &amp; Issue Credit Note
            </Button>
          ) : null}
        </div>
      </div>

      <Card
        title={invoice.invoice_no}
        description={`Date: ${invoice.invoice_date} • Payment: ${invoice.payment_mode.toUpperCase()}`}
        actions={
          <Badge
            tone={
              invoice.status === "posted"
                ? "emerald"
                : invoice.status === "voided"
                  ? "rose"
                  : "amber"
            }
          >
            {invoice.status.toUpperCase()}
          </Badge>
        }
      >
        <div className="grid gap-4 border-b border-slate-800 pb-4 text-xs sm:grid-cols-2">
          <div>
            <p className="font-semibold text-slate-300">Seller (Frozen Snapshot)</p>
            <p className="mt-1 text-sm font-bold text-white">
              {shopSnap?.name ?? shop?.name}
            </p>
            {shopSnap?.gstin ? <p>GSTIN: {shopSnap.gstin}</p> : null}
            <p>State Code: {shopSnap?.state_code ?? shop?.state_code}</p>
          </div>
          <div>
            <p className="font-semibold text-slate-300">Buyer</p>
            <p className="mt-1 text-sm font-bold text-white">
              {invoice.party_name_snapshot}
            </p>
            {invoice.party_gstin_snapshot ? (
              <p>GSTIN: {invoice.party_gstin_snapshot}</p>
            ) : null}
            {invoice.party_state_code ? (
              <p>State Code: {invoice.party_state_code}</p>
            ) : null}
          </div>
        </div>

        <div className="mt-4">
          <Table
            rows={items}
            rowKey={(it) => it.id}
            columns={[
              {
                key: "item",
                header: "Item",
                render: (it) => (
                  <div>
                    <p className="font-medium">{it.product_name_snapshot}</p>
                    <p className="text-xs text-slate-500">
                      HSN: {it.hsn_snapshot ?? "—"} • GST {it.gst_rate}%
                    </p>
                  </div>
                ),
              },
              {
                key: "qty",
                header: "Qty (Base)",
                align: "right",
                render: (it) =>
                  `${it.qty_base}${it.free_qty_base > 0 ? ` + ${it.free_qty_base} Free` : ""}`,
              },
              {
                key: "taxable",
                header: "Taxable",
                align: "right",
                render: (it) => `₹${Number(it.taxable_value).toFixed(2)}`,
              },
              {
                key: "tax",
                header: "GST",
                align: "right",
                render: (it) =>
                  `₹${(Number(it.cgst) + Number(it.sgst) + Number(it.igst)).toFixed(2)}`,
              },
              {
                key: "total",
                header: "Total",
                align: "right",
                render: (it) => `₹${Number(it.line_total).toFixed(2)}`,
              },
            ]}
          />
        </div>

        <dl className="mt-4 ml-auto max-w-xs space-y-1 text-xs">
          {Number(invoice.discount_total) > 0 ? (
            <div className="flex justify-between">
              <dt className="text-slate-400">Discount (included)</dt>
              <dd>₹{Number(invoice.discount_total).toFixed(2)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between">
            <dt className="text-slate-400">Taxable Subtotal</dt>
            <dd>₹{Number(invoice.subtotal).toFixed(2)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">CGST + SGST</dt>
            <dd>
              ₹{Number(invoice.cgst_total).toFixed(2)} + ₹
              {Number(invoice.sgst_total).toFixed(2)}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">IGST</dt>
            <dd>₹{Number(invoice.igst_total).toFixed(2)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Round Off</dt>
            <dd>₹{Number(invoice.round_off).toFixed(2)}</dd>
          </div>
          <div className="flex justify-between border-t border-slate-800 pt-2 text-base font-bold text-white">
            <dt>Grand Total</dt>
            <dd>₹{Number(invoice.grand_total).toFixed(2)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Amount Paid</dt>
            <dd>₹{Number(invoice.amount_paid).toFixed(2)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-400">Balance Due</dt>
            <dd>₹{amountDue}</dd>
          </div>
        </dl>
      </Card>

      {creditNotes.length > 0 ? (
        <Card title="Issued Credit Notes">
          {creditNotes.map((cn) => (
            <div key={cn.id} className="text-xs text-rose-300">
              <strong>{cn.credit_note_no}</strong> — ₹
              {Number(cn.total_amount).toFixed(2)} ({cn.reason})
            </div>
          ))}
        </Card>
      ) : null}

      <Modal
        open={voidModalOpen}
        onClose={() => setVoidModalOpen(false)}
        title={`Void ${invoice.invoice_no}`}
      >
        <form onSubmit={handleVoid} className="space-y-4">
          <p className="text-xs text-slate-400">
            Voiding restores exact stock quantities back to original batches and
            issues a sequential GST Credit Note.
          </p>
          <Input
            label="Mandatory Void Reason"
            required
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="Customer returned items / Billing error"
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setVoidModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={voiding}>
              Confirm Void &amp; Credit Note
            </Button>
          </div>
        </form>
      </Modal>

      <ThermalReceipt
        paperWidth={shop?.printer_paper_width ?? 80}
        shopName={shopSnap?.name ?? shop?.name ?? "VyaparAI ERP"}
        shopGstin={shopSnap?.gstin ?? shop?.gstin}
        shopPhone={shopSnap?.phone ?? shop?.phone}
        shopUpiId={shopSnap?.upi_id ?? shop?.upi_id}
        showBrandFooter={
          shopSnap?.show_brand_footer ?? shop?.show_brand_footer ?? true
        }
        invoiceNo={invoice.invoice_no}
        invoiceDate={invoice.invoice_date}
        partyName={invoice.party_name_snapshot}
        items={items.map((it) => ({
          name: it.product_name_snapshot,
          qtyLabel: `${it.qty_base}${it.free_qty_base > 0 ? ` + ${it.free_qty_base} Free` : ""}`,
          amount: Number(it.line_total).toFixed(2),
        }))}
        subtotal={Number(invoice.subtotal).toFixed(2)}
        discountTotal={Number(invoice.discount_total).toFixed(2)}
        cgstTotal={Number(invoice.cgst_total).toFixed(2)}
        sgstTotal={Number(invoice.sgst_total).toFixed(2)}
        igstTotal={Number(invoice.igst_total).toFixed(2)}
        roundOff={Number(invoice.round_off).toFixed(2)}
        grandTotal={Number(invoice.grand_total).toFixed(2)}
        amountPaid={Number(invoice.amount_paid)}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) =>
          setToasts((prev) => prev.filter((t) => t.id !== id))
        }
      />
    </div>
  );
}

export default function InvoiceDetailPage() {
  return (
    <RoleGuard allowedRoles={["owner", "admin", "cashier", "salesman"]}>
      <AppShell>
        <Suspense
          fallback={
            <Card>
              <p className="text-sm text-slate-400">Loading invoice...</p>
            </Card>
          }
        >
          <InvoiceDetailContent />
        </Suspense>
      </AppShell>
    </RoleGuard>
  );
}
