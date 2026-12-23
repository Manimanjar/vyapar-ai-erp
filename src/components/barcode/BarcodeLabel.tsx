"use client";

import React from "react";
import { encodeCode39 } from "@/lib/barcode/looseBarcode";

export interface BarcodeSvgProps {
  value: string;
  className?: string;
}

/**
 * Pure-SVG Code-39 barcode renderer for in-store loose-item labels. Uses a
 * crisp viewBox so it scales cleanly both on screen and on printed sheets.
 */
export function BarcodeSvg({ value, className }: BarcodeSvgProps) {
  const barcode = encodeCode39(value);
  const quiet = 10;
  return (
    <svg
      viewBox={`0 0 ${barcode.width} ${barcode.height}`}
      role="img"
      aria-label={`Barcode ${barcode.value}`}
      className={className ?? "h-12 w-full"}
      preserveAspectRatio="none"
    >
      <rect
        x={0}
        y={0}
        width={barcode.width}
        height={barcode.height}
        fill="#ffffff"
      />
      {barcode.bars.map((bar, idx) => (
        <rect
          key={`${bar.x}-${idx}`}
          x={bar.x}
          y={0}
          width={bar.width}
          height={barcode.height}
          fill="#000000"
        />
      ))}
      <rect
        x={0}
        y={0}
        width={quiet}
        height={barcode.height}
        fill="#ffffff"
      />
    </svg>
  );
}

export interface BarcodeLabelSheetProps {
  productName: string;
  code: string;
  unitLabel?: string;
  priceLabel?: string;
  copies: number;
}

/** Printable sheet of in-store Code-39 labels (for loose grains/daal/pulses). */
export function BarcodeLabelSheet({
  productName,
  code,
  unitLabel,
  priceLabel,
  copies,
}: BarcodeLabelSheetProps) {
  const safeCopies = Math.min(48, Math.max(1, Math.floor(copies || 1)));
  // Show exactly what the Code-39 bars encode so scanning the label always
  // yields the printed code.
  const encodedCode = encodeCode39(code).value;
  return (
    <div className="label-sheet-print grid grid-cols-2 gap-2 bg-white p-3 text-black sm:grid-cols-3 print:grid-cols-2">
      {Array.from({ length: safeCopies }).map((_, idx) => (
        <div
          key={idx}
          className="flex flex-col items-center justify-center gap-1 rounded border border-dashed border-black/40 px-2 py-2 text-center"
        >
          <p className="line-clamp-2 text-[10px] leading-tight font-semibold">
            {productName}
          </p>
          <BarcodeSvg value={code} className="h-11 w-full" />
          <p className="font-mono text-[10px] tracking-[0.12em]">{encodedCode}</p>
          <div className="flex w-full items-center justify-between text-[8px] leading-none">
            <span>{unitLabel ?? ""}</span>
            <span>{priceLabel ?? ""}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
