const PIN_STORAGE_KEY = "vyapar_pin_config";

export interface StoredPinConfig {
  salt: string;
  hash: string;
  idleMinutes: number;
}

export interface PinLockStatus {
  enabled: boolean;
  idleMinutes: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPinWithSalt(pin: string, salt: string): Promise<string> {
  const encoded = new TextEncoder().encode(`${salt}:${pin}`);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

export function getPinConfig(): PinLockStatus {
  if (typeof window === "undefined") {
    return { enabled: false, idleMinutes: 5 };
  }
  const raw = window.localStorage.getItem(PIN_STORAGE_KEY);
  if (!raw) {
    return { enabled: false, idleMinutes: 5 };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPinConfig>;
    if (typeof parsed.hash === "string" && typeof parsed.salt === "string") {
      return {
        enabled: true,
        idleMinutes:
          typeof parsed.idleMinutes === "number" && parsed.idleMinutes >= 1
            ? parsed.idleMinutes
            : 5,
      };
    }
  } catch {
    return { enabled: false, idleMinutes: 5 };
  }
  return { enabled: false, idleMinutes: 5 };
}

export async function setPinLock(
  pin: string,
  idleMinutes = 5
): Promise<void> {
  if (!/^\d{4}$/.test(pin)) {
    throw new Error("PIN must be exactly 4 digits");
  }
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = bytesToHex(saltBytes);
  const hash = await hashPinWithSalt(pin, salt);
  const config: StoredPinConfig = {
    salt,
    hash,
    idleMinutes: Math.max(1, Math.min(120, Math.floor(idleMinutes))),
  };
  window.localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(config));
}

export async function verifyPinLock(pin: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const raw = window.localStorage.getItem(PIN_STORAGE_KEY);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as StoredPinConfig;
    const candidate = await hashPinWithSalt(pin, parsed.salt);
    return candidate === parsed.hash;
  } catch {
    return false;
  }
}

export function clearPinLock(): void {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(PIN_STORAGE_KEY);
  }
}
