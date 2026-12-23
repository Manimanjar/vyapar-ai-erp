const PIN_STORAGE_KEY = "vyapar_pin_config";
const PIN_FAILURE_KEY = "vyapar_pin_failures";
const PIN_LOCKED_KEY = "vyapar_pin_locked";
const PIN_LAST_ACTIVE_KEY = "vyapar_pin_last_active";

export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 30_000;
const PBKDF2_ITERATIONS = 210_000;

export interface StoredPinConfig {
  salt: string;
  hash: string;
  idleMinutes: number;
  algorithm?: "pbkdf2-sha256" | "sha256";
  iterations?: number;
}

export interface PinLockStatus {
  enabled: boolean;
  idleMinutes: number;
}

interface PinFailureState {
  count: number;
  lockedUntil: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPinLegacySha256(
  pin: string,
  salt: string
): Promise<string> {
  const encoded = new TextEncoder().encode(`${salt}:${pin}`);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

async function hashPinPbkdf2(
  pin: string,
  salt: string,
  iterations: number
): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: new TextEncoder().encode(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function readFailureState(): PinFailureState {
  if (typeof window === "undefined") {
    return { count: 0, lockedUntil: 0 };
  }
  const raw = window.localStorage.getItem(PIN_FAILURE_KEY);
  if (!raw) return { count: 0, lockedUntil: 0 };
  try {
    const parsed = JSON.parse(raw) as Partial<PinFailureState>;
    const count =
      typeof parsed.count === "number" && parsed.count > 0
        ? Math.floor(parsed.count)
        : 0;
    const lockedUntil =
      typeof parsed.lockedUntil === "number" && parsed.lockedUntil > 0
        ? parsed.lockedUntil
        : 0;
    if (lockedUntil > 0 && Date.now() >= lockedUntil) {
      window.localStorage.removeItem(PIN_FAILURE_KEY);
      return { count: 0, lockedUntil: 0 };
    }
    return { count, lockedUntil };
  } catch {
    return { count: 0, lockedUntil: 0 };
  }
}

function writeFailureState(state: PinFailureState): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(PIN_FAILURE_KEY, JSON.stringify(state));
}

function recordPinFailure(): void {
  const current = readFailureState();
  const nextCount = current.count + 1;
  const lockedUntil =
    nextCount >= PIN_MAX_ATTEMPTS ? Date.now() + PIN_LOCKOUT_MS : 0;
  writeFailureState({
    count: lockedUntil > 0 ? 0 : nextCount,
    lockedUntil,
  });
}

function resetPinFailures(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(PIN_FAILURE_KEY);
}

export function getPinLockoutRemainingMs(): number {
  const state = readFailureState();
  return Math.max(0, state.lockedUntil - Date.now());
}

export function getRemainingPinAttempts(): number {
  const state = readFailureState();
  return Math.max(0, PIN_MAX_ATTEMPTS - state.count);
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

async function writePinConfig(pin: string, idleMinutes: number): Promise<void> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = bytesToHex(saltBytes);
  const hash = await hashPinPbkdf2(pin, salt, PBKDF2_ITERATIONS);
  const config: StoredPinConfig = {
    salt,
    hash,
    idleMinutes: Math.max(1, Math.min(120, Math.floor(idleMinutes))),
    algorithm: "pbkdf2-sha256",
    iterations: PBKDF2_ITERATIONS,
  };
  window.localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(config));
}

export function getPinLastActiveAt(): number {
  if (typeof window === "undefined") return 0;
  const raw = window.localStorage.getItem(PIN_LAST_ACTIVE_KEY);
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function markPinActive(now: number = Date.now()): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PIN_LAST_ACTIVE_KEY, String(now));
  } catch {
    // Storage may be unavailable (private mode/quota).
  }
}

/** Persists the locked state so reload/new tabs cannot bypass the lock. */
export function setPinLockedPersisted(locked: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (locked) {
      window.localStorage.setItem(PIN_LOCKED_KEY, "1");
    } else {
      window.localStorage.removeItem(PIN_LOCKED_KEY);
      markPinActive();
    }
  } catch {
    // Ignore storage failures.
  }
}

export function isPinLockedPersisted(idleMinutes = 5): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.localStorage.getItem(PIN_LOCKED_KEY) === "1") return true;
    const lastActive = getPinLastActiveAt();
    if (lastActive <= 0) return false;
    const idleMs =
      Math.max(1, Math.min(120, Math.floor(idleMinutes || 5))) * 60 * 1000;
    return Date.now() - lastActive >= idleMs;
  } catch {
    return false;
  }
}

export const PIN_LOCK_STORAGE_KEY = PIN_LOCKED_KEY;

export async function setPinLock(
  pin: string,
  idleMinutes = 5
): Promise<void> {
  if (!/^\d{4}$/.test(pin)) {
    throw new Error("PIN must be exactly 4 digits");
  }
  await writePinConfig(pin, idleMinutes);
  resetPinFailures();
  setPinLockedPersisted(false);
  markPinActive();
}

export async function verifyPinLock(pin: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!/^\d{4}$/.test(pin)) return false;
  if (getPinLockoutRemainingMs() > 0) return false;
  const raw = window.localStorage.getItem(PIN_STORAGE_KEY);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as StoredPinConfig;
    const isPbkdf2 =
      parsed.algorithm === "pbkdf2-sha256" &&
      typeof parsed.iterations === "number" &&
      parsed.iterations > 0;
    const candidate = isPbkdf2
      ? await hashPinPbkdf2(pin, parsed.salt, parsed.iterations as number)
      : await hashPinLegacySha256(pin, parsed.salt);
    if (candidate !== parsed.hash) {
      recordPinFailure();
      return false;
    }
    resetPinFailures();
    if (!isPbkdf2) {
      // Transparently upgrade legacy salted-SHA-256 PIN hashes on successful
      // unlock without changing the user's PIN or idle timeout.
      await writePinConfig(pin, parsed.idleMinutes || 5);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearPinLock(): void {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(PIN_STORAGE_KEY);
    window.localStorage.removeItem(PIN_FAILURE_KEY);
    window.localStorage.removeItem(PIN_LOCKED_KEY);
    window.localStorage.removeItem(PIN_LAST_ACTIVE_KEY);
  }
}
