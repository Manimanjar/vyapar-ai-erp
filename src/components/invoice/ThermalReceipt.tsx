"use client";

import React, { useEffect, useState } from "react";
import { buildUpiUri, generateUpiQrDataUrl } from "@/lib/invoice/upiQr";

export interface ThermalReceiptProps {
  paperWidth: 58 | 80;
  shopName: string;
  shopGstin?: string | null;
  shopPhone?: string | null;
  shopUpiId?: string | null;
  showBrandFooter: boolean;
  invoiceNo: string;
  invoiceDate: string;
  partyName: string;
  items: Array<{ name: string; qtyLabel: string; amount: string }>;
  subtotal: string;
  discountTotal?: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  roundOff: string;
  grandTotal: string;
  amountPaid?: number;
}

export function ThermalReceipt({
  paperWidth,
  shopName,
  shopGstin,
  shopPhone,
  shopUpiId,
  showBrandFooter,
  invoiceNo,
  invoiceDate,
  partyName,
  items,
  subtotal,
  discountTotal,
  cgstTotal,
  sgstTotal,
  igstTotal,
  roundOff,
  grandTotal,
  amountPaid = 0,
}: ThermalReceiptProps) {
  const [qrUrl, setQrUrl] = useState<string>("");
  const outstanding = Math.max(
    0,
    Math.round((Number(grandTotal) - Number(amountPaid || 0)) * 100) / 100
  );
  const amountDue = Number.isFinite(outstanding) ? outstanding.toFixed(2) : "0.00";

  useEffect(() => {
    if (!shopUpiId || Number(amountDue) <= 0) {
      setQrUrl("");
      return;
    }
    let cancelled = false;
    const uri = buildUpiUri({
      upiId: shopUpiId,
      shopName,
      amount: amountDue,
      invoiceNo,
    });
    generateUpiQrDataUrl(uri)
      .then((url) => {
        if (!cancelled) setQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [shopUpiId, shopName, amountDue, invoiceNo]);

  return (
    <div
      className={`thermal-receipt-print hidden print:block mx-auto bg-white p-2 font-mono text-[11px] leading-tight text-black ${
        paperWidth === 58 ? "w-[58mm]" : "w-[80mm]"
      }`}
    >
      <div className="border-b border-dashed border-black pb-2 text-center">
        <p className="text-sm font-bold">{shopName}</p>
        {shopGstin ? <p>GSTIN: {shopGstin}</p> : null}
        {shopPhone ? <p>Ph: {shopPhone}</p> : null}
      </div>

      <div className="border-b border-dashed border-black py-1.5">
        <div className="flex justify-between">
          <span>Inv: {invoiceNo}</span>
          <span>{invoiceDate}</span>
        </div>
        <p>Party: {partyName}</p>
      </div>

      <div className="space-y-1 border-b border-dashed border-black py-1.5">
        {items.map((it, idx) => (
          <div key={`${it.name}-${idx}`}>
            <p className="truncate font-semibold">{it.name}</p>
            <div className="flex justify-between">
              <span>{it.qtyLabel}</span>
              <span>Rs.{it.amount}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-0.5 border-b border-dashed border-black py-1.5">
        <div className="flex justify-between">
          <span>Taxable Subtotal</span>
          <span>Rs.{subtotal}</span>
        </div>
        {discountTotal && Number(discountTotal) > 0 ? (
          <div className="flex justify-between">
            <span>Discount (incl.)</span>
            <span>Rs.{discountTotal}</span>
          </div>
        ) : null}
        {Number(cgstTotal) > 0 || Number(sgstTotal) > 0 ? (
          <>
            <div className="flex justify-between">
              <span>CGST</span>
              <span>Rs.{cgstTotal}</span>
            </div>
            <div className="flex justify-between">
              <span>SGST</span>
              <span>Rs.{sgstTotal}</span>
            </div>
          </>
        ) : null}
        {Number(igstTotal) > 0 ? (
          <div className="flex justify-between">
            <span>IGST</span>
            <span>Rs.{igstTotal}</span>
          </div>
        ) : null}
        {Number(roundOff) !== 0 ? (
          <div className="flex justify-between">
            <span>Round Off</span>
            <span>Rs.{roundOff}</span>
          </div>
        ) : null}
        <div className="flex justify-between pt-1 text-sm font-bold">
          <span>GRAND TOTAL</span>
          <span>Rs.{grandTotal}</span>
        </div>
        {Number(amountPaid) > 0 ? (
          <>
            <div className="flex justify-between">
              <span>Paid</span>
              <span>Rs.{Number(amountPaid).toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span>Balance Due</span>
              <span>Rs.{amountDue}</span>
            </div>
          </>
        ) : null}
      </div>

      {qrUrl ? (
        <div className="py-2 text-center">
          <p className="mb-1 text-[10px]">Scan to Pay via UPI</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrUrl}
            alt="UPI Payment QR"
            className="mx-auto h-24 w-24"
          />
        </div>
      ) : null}

      {showBrandFooter ? (
        <p className="pt-2 text-center text-[10px]">VyaparAI ERP • Mani PP</p>
      ) : null}
    </div>
  );
}
