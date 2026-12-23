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
    let source: CanvasImageSource;
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === "function") {
      // Browsers apply EXIF orientation by default ("from-image"), keeping
      // rotated phone photos upright in the compressed output.
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      source = bitmap;
      width = bitmap.width;
      height = bitmap.height;
    } else {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () =>
          reject(new Error("Failed to load image for compression"));
        el.src = imageUrl;
      });
      source = img;
      width = img.naturalWidth;
      height = img.naturalHeight;
    }

    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      throw new Error("Image has invalid dimensions");
    }

    if (width > maxDimension || height > maxDimension) {
      if (width >= height) {
        height = Math.round((height * maxDimension) / width);
        width = maxDimension;
      } else {
        width = Math.round((width * maxDimension) / height);
        height = maxDimension;
      }
    }
    if (width <= 0 || height <= 0) {
      throw new Error("Image has invalid dimensions");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }
    ctx.drawImage(source, 0, 0, width, height);
    if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
      source.close();
    }

    const dataUrl = canvas.toDataURL(mimeType, quality);
    if (!dataUrl.startsWith(`data:${mimeType};base64,`)) {
      throw new Error("Failed to encode compressed image");
    }
    const base64 = dataUrl.split(",")[1] ?? "";
    if (!base64) {
      throw new Error("Failed to encode compressed image");
    }
    const sizeBytes = Math.ceil((base64.length * 3) / 4);

    return { dataUrl, base64, mimeType, sizeBytes };
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}
