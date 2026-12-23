import { APP_VERSION } from "@/config/brand";

export interface VersionInfo {
  version: string;
  buildId: string;
  commit?: string;
  builtAt?: string;
}

export interface LocalVersion {
  version: string;
  buildId: string;
}

export interface UpdateCheckResult {
  updateAvailable: boolean;
  local: LocalVersion;
  remote: VersionInfo | null;
}

export const UPDATE_DISMISSED_STORAGE_KEY = "vyapar_update_dismissed_build";

export function getLocalVersion(): LocalVersion {
  const version = process.env.NEXT_PUBLIC_APP_VERSION || APP_VERSION;
  const buildId =
    process.env.NEXT_PUBLIC_BUILD_ID || `${version}-local`;
  return { version, buildId };
}

/**
 * Pure comparison used by the client and unit tests. A missing/invalid remote
 * payload never triggers an update prompt.
 */
function parseVersionParts(version: string): number[] {
  return version
    .replace(/^v/i, "")
    .split(".")
    .map((part) => {
      const numeric = parseInt(part.replace(/[^0-9].*$/, ""), 10);
      return Number.isFinite(numeric) ? numeric : 0;
    });
}

/**
 * Compare dotted semantic versions. Returns >0 when a is newer than b.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersionParts(a);
  const right = parseVersionParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l !== r) return l - r;
  }
  return 0;
}

export function isUpdateAvailable(
  local: LocalVersion,
  remote: unknown
): boolean {
  if (!remote || typeof remote !== "object") return false;
  const candidate = remote as Partial<VersionInfo>;
  const version =
    typeof candidate.version === "string" ? candidate.version.trim() : "";
  const buildId =
    typeof candidate.buildId === "string" ? candidate.buildId.trim() : "";
  if (!version || !buildId) return false;
  // Only newer versions (or a different build of the same version) should
  // prompt; a stale CDN/cached remote payload must never trigger a downgrade.
  const versionComparison = compareVersions(version, local.version.trim());
  if (versionComparison < 0) return false;
  if (versionComparison > 0) return true;
  return buildId !== local.buildId.trim();
}

export function parseVersionInfo(payload: unknown): VersionInfo | null {
  if (!payload || typeof payload !== "object") return null;
  const candidate = payload as Partial<VersionInfo>;
  const version =
    typeof candidate.version === "string" ? candidate.version.trim() : "";
  const buildId =
    typeof candidate.buildId === "string" ? candidate.buildId.trim() : "";
  if (!version || !buildId) return null;
  return {
    version,
    buildId,
    commit:
      typeof candidate.commit === "string" ? candidate.commit : undefined,
    builtAt:
      typeof candidate.builtAt === "string" ? candidate.builtAt : undefined,
  };
}

export async function fetchRemoteVersion(
  fetcher: typeof fetch = fetch,
  timeoutMs = 8000
): Promise<VersionInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(`/version.json?t=${Date.now()}`, {
      method: "GET",
      cache: "no-store",
      headers: {
        "Cache-Control": "no-cache",
        Pragma: "no-cache",
      },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    return parseVersionInfo(payload);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkForAppUpdate(
  fetcher: typeof fetch = fetch,
  local: LocalVersion = getLocalVersion()
): Promise<UpdateCheckResult> {
  const remote = await fetchRemoteVersion(fetcher);
  return {
    updateAvailable: isUpdateAvailable(local, remote),
    local,
    remote,
  };
}

export function isUpdateDismissedForSession(remoteBuildId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.sessionStorage.getItem(UPDATE_DISMISSED_STORAGE_KEY) ===
      remoteBuildId
    );
  } catch {
    return false;
  }
}

export function dismissUpdateForSession(remoteBuildId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      UPDATE_DISMISSED_STORAGE_KEY,
      remoteBuildId
    );
  } catch {
    // Storage can be unavailable in private/locked-down contexts.
  }
}
