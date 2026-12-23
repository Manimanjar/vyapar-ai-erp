import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};

const ALLOWED_PROVIDERS = new Set(["gemini", "openrouter", "groq", "custom"]);

const BUILTIN_PROVIDER_HOSTS: Record<string, string[]> = {
  gemini: ["generativelanguage.googleapis.com"],
  openrouter: ["openrouter.ai"],
  groq: ["api.groq.com"],
};

const DEFAULT_PROVIDER_BASE_URLS: Record<string, string> = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
};

function envHostList(name: string): string[] {
  return (Deno.env.get(name) ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function getAllowedAiHosts(provider: string): Set<string> {
  const hosts = new Set<string>([
    ...envHostList("ALLOWED_AI_BASE_HOSTS"),
    ...envHostList(`ALLOWED_AI_HOSTS_${provider.toUpperCase()}`),
  ]);
  for (const host of BUILTIN_PROVIDER_HOSTS[provider] ?? []) {
    hosts.add(host);
  }
  return hosts;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function isBlockedIpv4(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => !Number.isFinite(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true; // multicast/reserved/broadcast
  return false;
}

function isBlockedIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:7f00:1) and compatible forms.
  const mappedDotted = host.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedDotted) return isBlockedIpv4(mappedDotted[1]);
  if (host.startsWith("::ffff:")) return true;
  const firstHextet = host.split(":")[0];
  if (firstHextet) {
    const value = parseInt(firstHextet, 16);
    if (Number.isFinite(value)) {
      // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast,
      // 2001:db8::/32 documentation, 64:ff9b::/96 NAT64.
      if ((value & 0xfe00) === 0xfc00) return true;
      if ((value & 0xffc0) === 0xfe80) return true;
      if ((value & 0xff00) === 0xff00) return true;
      if (value === 0x2001 && host.startsWith("2001:db8:")) return true;
      if (host.startsWith("64:ff9b:")) return true;
    }
  }
  return false;
}

function isBlockedHostLiteral(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain")
  ) {
    return true;
  }
  if (isBlockedIpv4(host)) return true;
  if (isBlockedIpv6(host)) return true;
  return false;
}

function isIpLiteralHost(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

async function validateBaseUrl(rawUrl: string, provider: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("INVALID_BASE_URL: Malformed URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("INVALID_BASE_URL: baseUrl must use https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("INVALID_BASE_URL: credentials are not allowed in baseUrl");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("INVALID_BASE_URL: query strings and fragments are not allowed in baseUrl");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error("INVALID_BASE_URL: only the standard HTTPS port is allowed");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const allowedHosts = getAllowedAiHosts(provider);
  if (!allowedHosts.has(host)) {
    throw new Error(
      `SSRF_BLOCKED: Host is not allowlisted for provider ${provider}. ` +
        "Configure ALLOWED_AI_BASE_HOSTS for custom endpoints."
    );
  }
  if (isBlockedHostLiteral(host)) {
    throw new Error("SSRF_BLOCKED: Private or loopback host is not allowed");
  }
  if (!isIpLiteralHost(host) && typeof Deno !== "undefined" && typeof Deno.resolveDns === "function") {
    let resolved: string[] = [];
    try {
      const [aRecords, aaaaRecords] = await Promise.all([
        Deno.resolveDns(host, "A").catch(() => [] as string[]),
        Deno.resolveDns(host, "AAAA").catch(() => [] as string[]),
      ]);
      resolved = [...aRecords, ...aaaaRecords];
    } catch {
      resolved = [];
    }
    if (resolved.length === 0) {
      throw new Error("INVALID_BASE_URL: host could not be resolved");
    }
    for (const address of resolved) {
      if (isBlockedHostLiteral(address)) {
        throw new Error("SSRF_BLOCKED: Host resolves to a private address");
      }
    }
  }
  return parsed.toString().replace(/\/$/, "");
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const hashBuffer = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(secret)
  );
  return crypto.subtle.importKey(
    "raw",
    hashBuffer,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

async function encryptApiKey(
  plaintext: string,
  secret: string
): Promise<{ encrypted: string; iv: string; last4: string }> {
  const key = await deriveAesKey(secret);
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ivBytes },
    key,
    encoded
  );

  return {
    encrypted: toBase64(new Uint8Array(cipherBuffer)),
    iv: toBase64(ivBytes),
    last4: plaintext.slice(-4),
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const encryptionSecret = Deno.env.get("APP_ENCRYPTION_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Server configuration missing" }, 500);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing bearer token" }, 401);
  }
  const jwt = authHeader.slice(7);

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  const {
    data: { user },
    error: authError,
  } = await adminClient.auth.getUser(jwt);

  if (authError || !user) {
    return jsonResponse({ error: "Invalid or expired token" }, 401);
  }

  const url = new URL(req.url);
  let shopId = url.searchParams.get("shop_id");
  let body: Record<string, unknown> = {};

  if (req.method === "POST" || req.method === "DELETE") {
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    if (!shopId && typeof body.shop_id === "string") {
      shopId = body.shop_id;
    }
  }

  if (!shopId) {
    return jsonResponse({ error: "shop_id is required" }, 400);
  }
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      shopId
    )
  ) {
    return jsonResponse({ error: "Invalid shop_id" }, 400);
  }

  const { data: roleRow, error: roleError } = await adminClient
    .from("users_roles")
    .select("role")
    .eq("shop_id", shopId)
    .eq("user_id", user.id)
    .eq("is_active", true)
    .in("role", ["owner", "admin"])
    .maybeSingle();

  if (roleError || !roleRow) {
    return jsonResponse(
      { error: "Forbidden: owner or admin role required" },
      403
    );
  }

  if (req.method === "GET") {
    const { data, error } = await adminClient
      .from("shop_ai_settings")
      .select("provider, base_url, model, key_last4, encrypted_api_key")
      .eq("shop_id", shopId)
      .maybeSingle();

    if (error) {
      console.error("Failed to load AI config:", error.message);
      return jsonResponse({ error: "Could not load AI configuration" }, 500);
    }

    if (!data) {
      return jsonResponse({
        provider: "gemini",
        baseUrl: null,
        model: "gemini-2.5-flash",
        hasCustomKey: false,
        keyLast4: null,
        usingFallbackDefault: true,
      });
    }

    const hasCustomKey = Boolean(data.encrypted_api_key);
    return jsonResponse({
      provider: data.provider,
      baseUrl: data.base_url,
      model: data.model,
      hasCustomKey,
      keyLast4: data.key_last4,
      usingFallbackDefault: !hasCustomKey,
    });
  }

  if (req.method === "POST") {
    const provider =
      typeof body.provider === "string" ? body.provider.trim() : "";
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const rawBaseUrl =
      typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
    const rawApiKey =
      typeof body.apiKey === "string" ? body.apiKey.trim() : "";

    if (!ALLOWED_PROVIDERS.has(provider)) {
      return jsonResponse({ error: "Invalid AI provider" }, 400);
    }
    if (!model) {
      return jsonResponse({ error: "Model name is required" }, 400);
    }
    if (model.length > 200) {
      return jsonResponse({ error: "Model name is too long" }, 400);
    }
    if (rawBaseUrl.length > 500) {
      return jsonResponse({ error: "Base URL is too long" }, 400);
    }
    if (rawApiKey.length > 4096) {
      return jsonResponse({ error: "API key is too long" }, 400);
    }

    let safeBaseUrl: string | null = null;
    const requestedBaseUrl =
      rawBaseUrl || DEFAULT_PROVIDER_BASE_URLS[provider] || "";
    if (requestedBaseUrl === "") {
      return jsonResponse(
        {
          error:
            "Base URL is required for custom providers. Add the host to ALLOWED_AI_BASE_HOSTS on the server.",
        },
        400
      );
    }
    try {
      safeBaseUrl = await validateBaseUrl(requestedBaseUrl, provider);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Invalid baseUrl" },
        400
      );
    }

    const { data: existing, error: existingError } = await adminClient
      .from("shop_ai_settings")
      .select("provider, base_url, model, encrypted_api_key, iv, key_last4")
      .eq("shop_id", shopId)
      .maybeSingle();
    if (existingError) {
      console.error("Failed to read existing AI config:", existingError.message);
      return jsonResponse({ error: "Could not load AI configuration" }, 500);
    }

    let encryptedPayload: {
      encrypted_api_key?: string;
      iv?: string;
      key_last4?: string;
    } = {};
    let retainsExistingKey = false;

    if (rawApiKey !== "") {
      if (!encryptionSecret) {
        return jsonResponse(
          { error: "APP_ENCRYPTION_KEY secret is not configured" },
          500
        );
      }
      const { encrypted, iv, last4 } = await encryptApiKey(
        rawApiKey,
        encryptionSecret
      );
      encryptedPayload = {
        encrypted_api_key: encrypted,
        iv,
        key_last4: last4,
      };
    } else if (existing?.encrypted_api_key) {
      if (!existing.iv) {
        return jsonResponse(
          { error: "Existing API key is incomplete; please enter the API key again" },
          400
        );
      }
      const rawPreviousBaseUrl =
        typeof existing.base_url === "string" && existing.base_url.trim()
          ? existing.base_url.trim()
          : DEFAULT_PROVIDER_BASE_URLS[existing.provider] ?? null;
      const previousBaseUrl = rawPreviousBaseUrl
        ? rawPreviousBaseUrl.replace(/\/$/, "")
        : null;
      const providerChanged = existing.provider !== provider;
      const baseUrlChanged = previousBaseUrl !== safeBaseUrl;
      if (providerChanged || baseUrlChanged) {
        return jsonResponse(
          {
            error:
              "API key is required when changing the AI provider or base URL",
          },
          400
        );
      }
      // Blank apiKey keeps the existing encrypted key while updating model etc.
      retainsExistingKey = true;
      encryptedPayload = {
        encrypted_api_key: existing.encrypted_api_key,
        iv: existing.iv,
        key_last4: existing.key_last4,
      };
    }

    const { error: upsertError } = await adminClient
      .from("shop_ai_settings")
      .upsert(
        {
          shop_id: shopId,
          provider,
          base_url: safeBaseUrl,
          model,
          ...encryptedPayload,
          updated_by: user.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "shop_id" }
      );

    if (upsertError) {
      console.error("Failed to save AI config:", upsertError.message);
      return jsonResponse({ error: "Could not save AI configuration" }, 500);
    }

    const hasCustomKey = Boolean(
      encryptedPayload.encrypted_api_key || retainsExistingKey
    );
    return jsonResponse({
      provider,
      baseUrl: safeBaseUrl,
      model,
      hasCustomKey,
      keyLast4: encryptedPayload.key_last4 ?? existing?.key_last4 ?? null,
      usingFallbackDefault: !hasCustomKey,
    });
  }

  if (req.method === "DELETE") {
    const { error: updateError } = await adminClient
      .from("shop_ai_settings")
      .update({
        provider: "gemini",
        base_url: null,
        model: "gemini-2.5-flash",
        encrypted_api_key: null,
        iv: null,
        key_last4: null,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq("shop_id", shopId);

    if (updateError) {
      console.error("Failed to reset AI config:", updateError.message);
      return jsonResponse({ error: "Could not reset AI configuration" }, 500);
    }

    return jsonResponse({
      cleared: true,
      provider: "gemini",
      baseUrl: null,
      model: "gemini-2.5-flash",
      hasCustomKey: false,
      keyLast4: null,
      usingFallbackDefault: true,
    });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
});
