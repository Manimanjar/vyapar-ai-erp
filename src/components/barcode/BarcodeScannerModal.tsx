"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { Camera, Flashlight, Keyboard, RefreshCw } from "lucide-react";
import { Button, Input, Modal } from "@/components/ui";

export interface BarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  title?: string;
}

const SUPPORTED_FORMATS = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.QR_CODE,
];

function playBeep(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
  } catch {
    // Ignore audio context restrictions
  }
}

export function BarcodeScannerModal({
  open,
  onClose,
  onDetected,
  title = "Scan Barcode / QR",
}: BarcodeScannerModalProps) {
  const readerId = useId().replace(/:/g, "_");
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const onDetectedRef = useRef(onDetected);
  const onCloseRef = useRef(onClose);
  onDetectedRef.current = onDetected;
  onCloseRef.current = onClose;

  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>(
    []
  );
  const [cameraIndex, setCameraIndex] = useState(0);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [error, setError] = useState("");
  const [manualCode, setManualCode] = useState("");

  const stopScanner = useCallback(async () => {
    const instance = scannerRef.current;
    if (!instance) return;
    scannerRef.current = null;
    try {
      if (instance.isScanning) {
        await instance.stop();
      }
      instance.clear();
    } catch {
      // Ignore cleanup errors on unmount
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const finishWithCode = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      playBeep();
      onDetectedRef.current(code);
      void stopScanner().then(() => onCloseRef.current());
    },
    [stopScanner]
  );

  useEffect(() => {
    if (!open) {
      void stopScanner();
      return;
    }

    setManualCode("");
    setError("");
    let cancelled = false;
    let handled = false;

    const start = async () => {
      let localInstance: Html5Qrcode | null = null;
      try {
        const available = await Html5Qrcode.getCameras();
        if (cancelled) return;
        if (available.length === 0) {
          setError(
            "No camera found on this device. Enter the barcode manually below."
          );
          return;
        }
        setCameras(available);
        const chosen = available[cameraIndex % available.length] ?? available[0];
        localInstance = new Html5Qrcode(readerId, {
          formatsToSupport: SUPPORTED_FORMATS,
          verbose: false,
        });
        // If the modal closed while getCameras() was resolving, do not attach
        // the instance (an orphaned stream would break the next open).
        if (cancelled) {
          try {
            localInstance.clear();
          } catch {
            // ignore
          }
          return;
        }
        scannerRef.current = localInstance;

        await localInstance.start(
          chosen.id,
          { fps: 12, qrbox: { width: 250, height: 150 } },
          (decodedText) => {
            if (cancelled || handled) return;
            handled = true;
            playBeep();
            onDetectedRef.current(decodedText);
            void stopScanner().then(() => onCloseRef.current());
          },
          () => {
            // Ignore per-frame decode misses
          }
        );

        if (cancelled) {
          // Closed while the camera was starting: release the track and
          // detach so the next open can acquire the camera cleanly.
          if (scannerRef.current === localInstance) {
            scannerRef.current = null;
          }
          try {
            if (localInstance.isScanning) await localInstance.stop();
            localInstance.clear();
          } catch {
            // ignore cleanup errors
          }
          return;
        }

        try {
          const capabilities =
            localInstance.getRunningTrackCameraCapabilities();
          const torch = capabilities.torchFeature();
          setTorchSupported(torch.isSupported());
        } catch {
          setTorchSupported(false);
        }
      } catch (err) {
        if (localInstance && scannerRef.current === localInstance) {
          scannerRef.current = null;
          try {
            if (localInstance.isScanning) await localInstance.stop();
            localInstance.clear();
          } catch {
            // ignore cleanup errors
          }
        }
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to access device camera. Enter the barcode manually below."
          );
        }
      }
    };

    void start();

    return () => {
      cancelled = true;
      void stopScanner();
    };
  }, [open, cameraIndex, readerId, stopScanner]);

  const handleToggleTorch = async () => {
    const instance = scannerRef.current;
    if (!instance) return;
    try {
      const capabilities = instance.getRunningTrackCameraCapabilities();
      const torch = capabilities.torchFeature();
      if (torch.isSupported()) {
        const next = !torchOn;
        await torch.apply(next);
        setTorchOn(next);
      }
    } catch {
      // Ignore unsupported torch errors
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = manualCode.trim();
    if (!code) {
      setError("Enter a barcode, SKU, or loose item code.");
      return;
    }
    finishWithCode(code);
  };

  const handleClose = () => {
    void stopScanner().then(() => onCloseRef.current());
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={title}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {cameras.length > 1 ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setCameraIndex((i) => i + 1)}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Switch Camera
              </Button>
            ) : null}
            {torchSupported ? (
              <Button
                type="button"
                variant={torchOn ? "primary" : "secondary"}
                size="sm"
                onClick={() => void handleToggleTorch()}
              >
                <Flashlight className="h-3.5 w-3.5" />
                {torchOn ? "Torch On" : "Torch"}
              </Button>
            ) : null}
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={handleClose}>
            Cancel
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div
          id={readerId}
          className="min-h-[240px] w-full overflow-hidden rounded-xl bg-slate-950"
        />
        {error ? (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </p>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-slate-400">
            <Camera className="h-3.5 w-3.5" />
            Point camera at EAN-13, EAN-8, UPC, Code-128, Code-39, or QR code.
          </p>
        )}

        <form
          onSubmit={handleManualSubmit}
          className="flex items-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800"
        >
          <div className="flex-1">
            <Input
              id="manual-barcode-input"
              label="Or enter code manually"
              placeholder="Barcode / SKU / loose item code"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              autoComplete="off"
            />
          </div>
          <Button type="submit" variant="secondary">
            <Keyboard className="h-4 w-4" />
            Add Code
          </Button>
        </form>
      </div>
    </Modal>
  );
}
