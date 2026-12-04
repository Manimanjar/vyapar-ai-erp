const PRINTER_SERVICE_UUIDS = [
  "000018f0-0000-1000-8000-00805f9b34fb",
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
  "49535343-fe7d-4ae5-8fa9-9fafd205e455",
];

export function isWebBluetoothSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.bluetooth !== "undefined"
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function printEscPosOverBluetooth(
  payload: Uint8Array
): Promise<void> {
  if (!navigator.bluetooth) {
    throw new Error("WEB_BLUETOOTH_UNAVAILABLE");
  }

  const device = await navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: PRINTER_SERVICE_UUIDS,
  });

  if (!device.gatt) {
    throw new Error("Selected Bluetooth device does not support GATT.");
  }

  const server = await device.gatt.connect();
  try {
    let targetChar: {
      writeValue: (v: BufferSource) => Promise<void>;
      writeValueWithoutResponse?: (v: BufferSource) => Promise<void>;
      properties: { write: boolean; writeWithoutResponse: boolean };
    } | null = null;

    for (const uuid of PRINTER_SERVICE_UUIDS) {
      try {
        const service = await server.getPrimaryService(uuid);
        const chars = await service.getCharacteristics();
        const writable = chars.find(
          (c) => c.properties.write || c.properties.writeWithoutResponse
        );
        if (writable) {
          targetChar = writable;
          break;
        }
      } catch {
        // Try next known printer service UUID
      }
    }

    if (!targetChar) {
      throw new Error("No writable thermal printer characteristic found.");
    }

    const CHUNK_SIZE = 20;
    for (let offset = 0; offset < payload.length; offset += CHUNK_SIZE) {
      const chunk = payload.slice(offset, offset + CHUNK_SIZE);
      if (
        targetChar.properties.writeWithoutResponse &&
        targetChar.writeValueWithoutResponse
      ) {
        await targetChar.writeValueWithoutResponse(chunk);
      } else {
        await targetChar.writeValue(chunk);
      }
      await sleep(20);
    }
  } finally {
    if (server.connected) {
      server.disconnect();
    }
  }
}
