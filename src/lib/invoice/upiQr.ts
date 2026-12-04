import QRCode from "qrcode";

export interface UpiQrParams {
  upiId: string;
  shopName: string;
  amount: string | number;
  invoiceNo: string;
}

export function buildUpiUri({
  upiId,
  shopName,
  amount,
  invoiceNo,
}: UpiQrParams): string {
  const numAmount = Number(amount).toFixed(2);
  const pa = encodeURIComponent(upiId.trim());
  const pn = encodeURIComponent(shopName.trim());
  const tn = encodeURIComponent(`Inv ${invoiceNo}`);
  return `upi://pay?pa=${pa}&pn=${pn}&am=${numAmount}&cu=INR&tn=${tn}`;
}

export async function generateUpiQrDataUrl(upiUri: string): Promise<string> {
  return QRCode.toDataURL(upiUri, {
    width: 180,
    margin: 1,
    errorCorrectionLevel: "M",
  });
}
