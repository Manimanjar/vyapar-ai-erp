import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { buildUpiUri, generateUpiQrDataUrl } from "@/lib/invoice/upiQr";

export interface PdfInvoiceItem {
  name: string;
  hsn: string;
  qtyLabel: string;
  rate: string;
  taxableValue: string;
  gstAmount: string;
  lineTotal: string;
}

export interface PdfInvoiceData {
  shopName: string;
  shopGstin?: string | null;
  shopStateCode: string;
  shopAddress?: string | null;
  shopPhone?: string | null;
  shopUpiId?: string | null;
  showBrandFooter: boolean;
  invoiceNo: string;
  invoiceDate: string;
  partyName: string;
  partyGstin?: string | null;
  partyStateCode?: string | null;
  items: PdfInvoiceItem[];
  subtotal: string;
  discountTotal?: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  roundOff: string;
  grandTotal: string;
  amountPaid?: number;
}

export async function downloadGstInvoicePdf(
  data: PdfInvoiceData
): Promise<void> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });

  doc.setProperties({
    title: `Tax Invoice ${data.invoiceNo}`,
    author: "Mani PP",
    creator: "VyaparAI ERP by Mani PP",
  });

  // Header
  doc.setFontSize(16);
  doc.text(data.shopName, 14, 18);
  doc.setFontSize(9);
  let y = 24;
  if (data.shopGstin) {
    doc.text(`GSTIN: ${data.shopGstin}`, 14, y);
    y += 5;
  }
  doc.text(`State Code: ${data.shopStateCode}`, 14, y);
  y += 5;
  if (data.shopPhone) {
    doc.text(`Phone: ${data.shopPhone}`, 14, y);
    y += 5;
  }
  if (data.shopAddress) {
    const addressLines = doc.splitTextToSize(data.shopAddress, 105) as string[];
    for (const line of addressLines.slice(0, 3)) {
      doc.text(line, 14, y);
      y += 4.5;
    }
  }

  doc.setFontSize(12);
  doc.text("TAX INVOICE", 196, 18, { align: "right" });
  doc.setFontSize(9);
  doc.text(`Invoice #: ${data.invoiceNo}`, 196, 24, { align: "right" });
  doc.text(`Date: ${data.invoiceDate}`, 196, 29, { align: "right" });

  y = Math.max(y + 4, 40);
  doc.line(14, y, 196, y);
  y += 6;

  doc.setFontSize(10);
  doc.text(`Bill To: ${data.partyName}`, 14, y);
  y += 5;
  doc.setFontSize(9);
  if (data.partyGstin) {
    doc.text(`Buyer GSTIN: ${data.partyGstin}`, 14, y);
    y += 5;
  }
  if (data.partyStateCode) {
    doc.text(`Place of Supply (State): ${data.partyStateCode}`, 14, y);
    y += 5;
  }

  autoTable(doc, {
    startY: y + 2,
    head: [["Item", "HSN", "Qty", "Rate", "Taxable", "GST", "Total"]],
    body: data.items.map((it) => [
      it.name,
      it.hsn,
      it.qtyLabel,
      it.rate,
      it.taxableValue,
      it.gstAmount,
      it.lineTotal,
    ]),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [79, 70, 229] },
  });

  const finalY =
    (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable
      ?.finalY ?? y + 30;

  const amountPaid = Number(data.amountPaid ?? 0);
  const amountDueNumber = Math.max(
    0,
    Math.round((Number(data.grandTotal) - amountPaid) * 100) / 100
  );
  const hasAmountDue = amountDueNumber > 0;
  const amountDue = amountDueNumber.toFixed(2);
  const summaryRows =
    (data.discountTotal && Number(data.discountTotal) > 0 ? 1 : 0) +
    (amountPaid > 0 ? 2 : 0) +
    4;
  const summaryHeight = summaryRows * 5 + 8 + (hasAmountDue ? 44 : 0);
  const pageBottom = 282;

  let summaryY = finalY + 8;
  if (summaryY + summaryHeight > pageBottom) {
    doc.addPage();
    summaryY = 20;
  }

  doc.setFontSize(9);
  doc.text(`Taxable Subtotal: Rs.${data.subtotal}`, 196, summaryY, {
    align: "right",
  });
  summaryY += 5;
  if (data.discountTotal && Number(data.discountTotal) > 0) {
    doc.text(`Discount (incl.): Rs.${data.discountTotal}`, 196, summaryY, {
      align: "right",
    });
    summaryY += 5;
  }
  doc.text(
    `CGST: Rs.${data.cgstTotal}  |  SGST: Rs.${data.sgstTotal}  |  IGST: Rs.${data.igstTotal}`,
    196,
    summaryY,
    { align: "right" }
  );
  summaryY += 5;
  doc.text(`Round Off: Rs.${data.roundOff}`, 196, summaryY, {
    align: "right",
  });
  summaryY += 6;
  doc.setFontSize(12);
  doc.text(`Grand Total: Rs.${data.grandTotal}`, 196, summaryY, {
    align: "right",
  });
  summaryY += 6;
  doc.setFontSize(9);
  if (amountPaid > 0) {
    doc.text(`Amount Paid: Rs.${amountPaid.toFixed(2)}`, 196, summaryY, {
      align: "right",
    });
    summaryY += 5;
    doc.text(`Balance Due: Rs.${amountDue}`, 196, summaryY, {
      align: "right",
    });
    summaryY += 5;
  }

  if (data.shopUpiId && hasAmountDue) {
    try {
      const upiUri = buildUpiUri({
        upiId: data.shopUpiId,
        shopName: data.shopName,
        amount: amountDue,
        invoiceNo: data.invoiceNo,
      });
      const qrDataUrl = await generateUpiQrDataUrl(upiUri);
      let qrY = summaryY + 2;
      if (qrY + 40 > pageBottom) {
        doc.addPage();
        qrY = 20;
      }
      doc.addImage(qrDataUrl, "PNG", 14, qrY, 30, 30);
      doc.setFontSize(8);
      doc.text(`Scan to Pay Rs.${amountDue} via UPI`, 14, qrY + 34);
    } catch {
      // Ignore QR embed failure
    }
  }

  if (data.showBrandFooter) {
    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i += 1) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.text("Generated by VyaparAI ERP • Mani PP", 105, 287, {
        align: "center",
      });
    }
  }

  doc.save(`${data.invoiceNo}.pdf`);
}
