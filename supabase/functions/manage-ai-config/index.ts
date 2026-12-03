import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};

const ALLOWED_PROVIDERS = new Set(["gemini", "openrouter", "groq", "custom"]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }

  return false;
}

function validateBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("INVALID_BASE_URL: Malformed URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("INVALID_BASE_URL: baseUrl must use https://");
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error("SSRF_BLOCKED: Private or loopback host is not allowed");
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
      return jsonResponse({ error: error.message }, 500);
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

    let safeBaseUrl: string | null = null;
    if (rawBaseUrl !== "") {
      try {
        safeBaseUrl = validateBaseUrl(rawBaseUrl);
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : "Invalid baseUrl" },
          400
        );
      }
    }

    let encryptedPayload: {
      encrypted_api_key?: string;
      iv?: string;
      key_last4?: string;
    } = {};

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
      return jsonResponse({ error: upsertError.message }, 500);
    }

    return jsonResponse({
      provider,
      baseUrl: safeBaseUrl,
      model,
      hasCustomKey: Boolean(encryptedPayload.encrypted_api_key),
      keyLast4: encryptedPayload.key_last4 ?? null,
      usingFallbackDefault: !encryptedPayload.encrypted_api_key,
    });
  }

  if (req.method === "DELETE") {
    const { error: updateError } = await adminClient
      .from("shop_ai_settings")
      .update({
        encrypted_api_key: null,
        iv: null,
        key_last4: null,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq("shop_id", shopId);

    if (updateError) {
      return jsonResponse({ error: updateError.message }, 500);
    }

    return jsonResponse({ cleared: true });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
});
