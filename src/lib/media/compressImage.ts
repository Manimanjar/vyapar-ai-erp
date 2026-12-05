export interface CompressImageOptions {
  maxDimension?: number;
  quality?: number;
  mimeType?: "image/jpeg" | "image/webp";
}

export interface CompressedImageResult {
  dataUrl: string;
  base64: string;
  mimeType: string;
  sizeBytes: number;
}

export async function compressImageFile(
  file: File,
  options: CompressImageOptions = {}
): Promise<CompressedImageResult> {
  const maxDimension = options.maxDimension ?? 1600;
  const quality = options.quality ?? 0.78;
  const mimeType = options.mimeType ?? "image/jpeg";

  const imageUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to load image for compression"));
      el.src = imageUrl;
    });

    let width = img.naturalWidth;
    let height = img.naturalHeight;

    if (width > maxDimension || height > maxDimension) {
      if (width >= height) {
        height = Math.round((height * maxDimension) / width);
        width = maxDimension;
      } else {
        width = Math.round((width * maxDimension) / height);
        height = maxDimension;
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL(mimeType, quality);
    const base64 = dataUrl.split(",")[1] ?? "";
    const sizeBytes = Math.ceil((base64.length * 3) / 4);

    return { dataUrl, base64, mimeType, sizeBytes };
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}
