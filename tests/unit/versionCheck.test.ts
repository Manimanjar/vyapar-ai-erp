import { describe, expect, it, vi } from "vitest";
import {
  checkForAppUpdate,
  fetchRemoteVersion,
  isUpdateAvailable,
  parseVersionInfo,
} from "@/lib/update/versionCheck";

const LOCAL = { version: "1.1.0", buildId: "1.1.0-abc123" };

describe("update version check", () => {
  it("does not prompt when version and build id match", () => {
    expect(
      isUpdateAvailable(LOCAL, { version: "1.1.0", buildId: "1.1.0-abc123" })
    ).toBe(false);
  });

  it("prompts when a new git build id is deployed even with the same version", () => {
    expect(
      isUpdateAvailable(LOCAL, { version: "1.1.0", buildId: "1.1.0-def456" })
    ).toBe(true);
  });

  it("never prompts for an older cached remote build", () => {
    expect(
      isUpdateAvailable(LOCAL, { version: "1.0.9", buildId: "1.0.9-zzz" })
    ).toBe(false);
  });

  it("prompts when the semantic version changes", () => {
    expect(
      isUpdateAvailable(LOCAL, { version: "1.2.0", buildId: "1.1.0-abc123" })
    ).toBe(true);
  });

  it("ignores missing or malformed remote payloads", () => {
    expect(isUpdateAvailable(LOCAL, null)).toBe(false);
    expect(isUpdateAvailable(LOCAL, undefined)).toBe(false);
    expect(isUpdateAvailable(LOCAL, "1.2.0")).toBe(false);
    expect(isUpdateAvailable(LOCAL, { version: "1.2.0" })).toBe(false);
    expect(isUpdateAvailable(LOCAL, { version: "", buildId: "x" })).toBe(false);
    expect(isUpdateAvailable(LOCAL, { version: "1.2.0", buildId: "  " })).toBe(
      false
    );
  });

  it("normalizes valid remote metadata", () => {
    expect(
      parseVersionInfo({
        version: " 1.2.0 ",
        buildId: " 1.2.0-abc ",
        commit: "abc",
        builtAt: "2026-12-23T00:00:00.000Z",
      })
    ).toEqual({
      version: "1.2.0",
      buildId: "1.2.0-abc",
      commit: "abc",
      builtAt: "2026-12-23T00:00:00.000Z",
    });
  });

  it("fetches version.json with no-store caching", async () => {
    const fetcher = vi.fn(async () => {
      return new Response(
        JSON.stringify({ version: "1.2.0", buildId: "1.2.0-def" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const remote = await fetchRemoteVersion(fetcher, 1000);
    expect(remote?.buildId).toBe("1.2.0-def");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const call = (fetcher as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(call[0]).toMatch(/^\/version\.json\?t=\d+$/);
    expect(call[1].cache).toBe("no-store");
  });

  it("returns null for HTTP errors and invalid JSON without throwing", async () => {
    const notFound = vi.fn(
      async () => new Response("not found", { status: 404 })
    ) as unknown as typeof fetch;
    expect(await fetchRemoteVersion(notFound, 1000)).toBeNull();

    const badJson = vi.fn(
      async () => new Response("<html>", { status: 200 })
    ) as unknown as typeof fetch;
    expect(await fetchRemoteVersion(badJson, 1000)).toBeNull();

    const rejected = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await fetchRemoteVersion(rejected, 1000)).toBeNull();
  });

  it("reports update availability from a remote fetch", async () => {
    const fetcher = vi.fn(async () => {
      return new Response(
        JSON.stringify({ version: "1.1.0", buildId: "1.1.0-newcommit" }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const result = await checkForAppUpdate(fetcher, LOCAL);
    expect(result.updateAvailable).toBe(true);
    expect(result.remote?.buildId).toBe("1.1.0-newcommit");
    expect(result.local).toEqual(LOCAL);
  });
});
