import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
const DEFAULT_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_MODEL = "gemini-2.5-flash";

const BUILTIN_PROVIDER_HOSTS: Record<string, string[]> = {
  gemini: ["generativelanguage.googleapis.com"],
  openrouter: ["openrouter.ai"],
  groq: ["api.groq.com"],
};

const PROVIDER_DEFAULT_BASE_URLS: Record<string, string> = {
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

function getAllowedAiHosts(provider: string | null): Set<string> {
  const hosts = new Set<string>(envHostList("ALLOWED_AI_BASE_HOSTS"));
  if (provider === null) {
    // Default deployment endpoint: allow the documented built-in providers
    // plus deployment-configured extra hosts.
    for (const list of Object.values(BUILTIN_PROVIDER_HOSTS)) {
      for (const host of list) hosts.add(host);
    }
    return hosts;
  }
  for (const host of envHostList(`ALLOWED_AI_HOSTS_${provider.toUpperCase()}`)) {
    hosts.add(host);
  }
  for (const host of BUILTIN_PROVIDER_HOSTS[provider] ?? []) {
    hosts.add(host);
  }
  return hosts;
}

interface ScannedBillItem {
  name: string;
  batchNo: string;
  expiryDate: string;
  hsnCode: string;
  qtyPacks: number;
  freeQtyPacks: number;
  mrp: number;
  purchaseRate: number;
  gstRate: number;
  discountPercent: number;
  confidence: number;
}

interface ScannedBillResult {
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  invoiceDate: string;
  items: ScannedBillItem[];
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
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  const mappedDotted = host.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedDotted) return isBlockedIpv4(mappedDotted[1]);
  if (host.startsWith("::ffff:")) return true;
  const firstHextet = host.split(":")[0];
  if (firstHextet) {
    const value = parseInt(firstHextet, 16);
    if (Number.isFinite(value)) {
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
  return isBlockedIpv4(host) || isBlockedIpv6(host);
}

function isIpLiteralHost(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

async function validateBaseUrl(
  rawUrl: string,
  provider: string | null
): Promise<string> {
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
    throw new Error("INVALID_BASE_URL: credentials are not allowed");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("INVALID_BASE_URL: query strings and fragments are not allowed");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error("INVALID_BASE_URL: only standard HTTPS port is allowed");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const allowedHosts = getAllowedAiHosts(provider);
  if (!allowedHosts.has(host)) {
    throw new Error(
      `SSRF_BLOCKED: Host is not allowlisted${provider ? ` for provider ${provider}` : ""}`
    );
  }
  if (isBlockedHostLiteral(host)) {
    throw new Error("SSRF_BLOCKED: Private or loopback host is not allowed");
  }
  if (
    !isIpLiteralHost(host) &&
    typeof Deno !== "undefined" &&
    typeof Deno.resolveDns === "function"
  ) {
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

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function decryptApiKey(
  encryptedB64: string,
  ivB64: string,
  secret: string
): Promise<string> {
  const hashBuffer = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  const key = await crypto.subtle.importKey(
    "raw",
    hashBuffer,
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  const plainBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(ivB64) },
    key,
    fromBase64(encryptedB64)
  );
  return new TextDecoder().decode(plainBuffer);
}

function sanitizeBillResult(raw: unknown): ScannedBillResult {
  const obj =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : {};
  const rawItems = Array.isArray(obj.items) ? obj.items : [];

  const items: ScannedBillItem[] = rawItems.map((entry) => {
    const it =
      typeof entry === "object" && entry !== null
        ? (entry as Record<string, unknown>)
        : {};
    return {
      name: typeof it.name === "string" ? it.name.trim() : "",
      batchNo: typeof it.batchNo === "string" ? it.batchNo.trim() : "",
      expiryDate: typeof it.expiryDate === "string" ? it.expiryDate.trim() : "",
      hsnCode: typeof it.hsnCode === "string" ? it.hsnCode.trim() : "",
      qtyPacks: Math.max(0, Math.floor(Number(it.qtyPacks) || 0)),
      freeQtyPacks: Math.max(0, Math.floor(Number(it.freeQtyPacks) || 0)),
      mrp: Math.max(0, Number(it.mrp) || 0),
      purchaseRate: Math.max(0, Number(it.purchaseRate) || 0),
      gstRate: Math.max(0, Math.min(100, Number(it.gstRate) || 0)),
      discountPercent: Math.max(
        0,
        Math.min(100, Number(it.discountPercent) || 0)
      ),
      confidence: Math.max(0, Math.min(1, Number(it.confidence) || 0)),
    };
  });

  return {
    supplierName:
      typeof obj.supplierName === "string" ? obj.supplierName.trim() : "",
    supplierGstin:
      typeof obj.supplierGstin === "string"
        ? obj.supplierGstin.trim().toUpperCase()
        : "",
    invoiceNo: typeof obj.invoiceNo === "string" ? obj.invoiceNo.trim() : "",
    invoiceDate:
      typeof obj.invoiceDate === "string" ? obj.invoiceDate.trim() : "",
    items,
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (contentLength > MAX_PAYLOAD_BYTES) {
    return jsonResponse({ error: "PAYLOAD_TOO_LARGE" }, 413);
  }

  const rawBody = await req.text();
  if (new TextEncoder().encode(rawBody).length > MAX_PAYLOAD_BYTES) {
    return jsonResponse({ error: "PAYLOAD_TOO_LARGE" }, 413);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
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

  let parsedBody: { shop_id?: string; imageBase64?: string; mimeType?: string };
  try {
    parsedBody = JSON.parse(rawBody) as {
      shop_id?: string;
      imageBase64?: string;
      mimeType?: string;
    };
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  const shopId = parsedBody.shop_id?.trim() ?? "";
  const imageBase64 = parsedBody.imageBase64?.trim() ?? "";
  const mimeType = parsedBody.mimeType?.trim() || "image/jpeg";

  if (!shopId || !imageBase64) {
    return jsonResponse(
      { error: "shop_id and imageBase64 are required" },
      400
    );
  }
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      shopId
    )
  ) {
    return jsonResponse({ error: "Invalid shop_id" }, 400);
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    return jsonResponse({ error: "Unsupported image mime type" }, 400);
  }
  if (
    imageBase64.length > MAX_PAYLOAD_BYTES ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)
  ) {
    return jsonResponse({ error: "Invalid imageBase64 payload" }, 400);
  }

  const { data: roleRow } = await adminClient
    .from("users_roles")
    .select("role")
    .eq("shop_id", shopId)
    .eq("user_id", user.id)
    .eq("is_active", true)
    .in("role", ["owner", "admin", "staff"])
    .maybeSingle();

  if (!roleRow) {
    return jsonResponse({ error: "Forbidden" }, 403);
  }

  // Atomic quota reservation: locks the shop row, counts today's UTC scans
  // and inserts the log in one transaction so parallel requests cannot race
  // past daily_ai_scan_limit.
  const { data: quotaData, error: quotaError } = await adminClient.rpc(
    "reserve_ai_scan",
    { p_shop_id: shopId, p_user_id: user.id }
  );
  if (quotaError) {
    return jsonResponse({ error: "Could not reserve AI scan quota" }, 500);
  }
  const quota = (quotaData ?? {}) as {
    allowed?: boolean;
    used?: number;
    limit?: number;
    log_id?: string;
  };
  if (!quota.allowed) {
    return jsonResponse(
      {
        error: "DAILY_SCAN_LIMIT_REACHED",
        message: `Daily AI scan limit (${quota.limit ?? 0}) reached for this shop.`,
      },
      429
    );
  }
  const scanLogId = typeof quota.log_id === "string" ? quota.log_id : null;
  const releaseReservation = async () => {
    if (!scanLogId) return;
    try {
      const { error } = await adminClient
        .from("ai_scan_logs")
        .delete()
        .eq("id", scanLogId);
      if (error) {
        console.error("Failed to release AI scan reservation:", error.message);
      }
    } catch (err) {
      console.error("Failed to release AI scan reservation:", err);
    }
  };

  // Resolve BYOK or fallback AI config
  const { data: aiSettings } = await adminClient
    .from("shop_ai_settings")
    .select("provider, base_url, model, encrypted_api_key, iv")
    .eq("shop_id", shopId)
    .maybeSingle();

  let apiKey = Deno.env.get("DEFAULT_AI_VISION_API_KEY")?.trim() ?? "";
  let baseUrl =
    Deno.env.get("DEFAULT_AI_VISION_BASE_URL")?.trim() || DEFAULT_BASE_URL;
  let model = Deno.env.get("DEFAULT_AI_VISION_MODEL")?.trim() || DEFAULT_MODEL;

  if (aiSettings?.encrypted_api_key && !aiSettings?.iv) {
    await releaseReservation();
    return jsonResponse(
      {
        error: "INVALID_AI_CONFIG",
        message: "Stored AI key is incomplete; re-save it in Settings.",
      },
      400
    );
  }

  if (aiSettings?.encrypted_api_key && aiSettings?.iv) {
    const encSecret = Deno.env.get("APP_ENCRYPTION_KEY");
    if (!encSecret) {
      await releaseReservation();
      return jsonResponse({ error: "Encryption secret unavailable" }, 500);
    }
    try {
      apiKey = await decryptApiKey(
        aiSettings.encrypted_api_key,
        aiSettings.iv,
        encSecret
      );
      const storedProvider =
        typeof aiSettings.provider === "string" && aiSettings.provider.trim()
          ? aiSettings.provider.trim()
          : "custom";
      if (aiSettings.base_url) {
        baseUrl = await validateBaseUrl(aiSettings.base_url, storedProvider);
      } else if (PROVIDER_DEFAULT_BASE_URLS[storedProvider]) {
        baseUrl = await validateBaseUrl(
          PROVIDER_DEFAULT_BASE_URLS[storedProvider],
          storedProvider
        );
      } else {
        throw new Error("INVALID_BASE_URL: Custom provider requires a base URL");
      }
      if (aiSettings.model) {
        model = aiSettings.model;
      }
    } catch {
      await releaseReservation();
      return jsonResponse({ error: "INVALID_AI_CONFIG" }, 400);
    }
  } else {
    try {
      baseUrl = await validateBaseUrl(baseUrl, null);
    } catch {
      await releaseReservation();
      return jsonResponse({ error: "INVALID_DEFAULT_BASE_URL" }, 500);
    }
  }

  if (!apiKey) {
    await releaseReservation();
    return jsonResponse(
      {
        error: "MISSING_AI_KEY",
        message: "No AI vision API key configured for this shop.",
      },
      400
    );
  }

  const prompt = [
    "Extract this Indian GST purchase invoice into strict JSON with keys:",
    "supplierName (string), supplierGstin (string), invoiceNo (string), invoiceDate (YYYY-MM-DD),",
    "items (array of { name, batchNo, expiryDate (YYYY-MM-DD), hsnCode, qtyPacks, freeQtyPacks, mrp, purchaseRate, gstRate, discountPercent, confidence (0..1) }).",
    "Return ONLY valid JSON without markdown fences.",
  ].join(" ");

  let visionRes: Response;
  try {
    visionRes = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: { url: `data:${mimeType};base64,${imageBase64}` },
              },
            ],
          },
        ],
      }),
    });
  } catch (err) {
    console.error("Vision provider request failed:", err);
    await releaseReservation();
    return jsonResponse(
      {
        error: "AI_PROVIDER_ERROR",
        message: "Could not reach the vision provider while scanning the bill.",
      },
      502
    );
  }

  if (!visionRes.ok) {
    await releaseReservation();
    return jsonResponse(
      {
        error: "AI_PROVIDER_ERROR",
        message: "Vision provider returned an error while scanning the bill.",
      },
      502
    );
  }

  let completion: {
    choices?: Array<{ message?: { content?: string } }>;
  };
  try {
    completion = (await visionRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
  } catch (err) {
    console.error("Vision provider returned invalid JSON:", err);
    await releaseReservation();
    return jsonResponse(
      {
        error: "INVALID_AI_RESPONSE",
        message: "Vision provider returned an unreadable response.",
      },
      502
    );
  }
  const content = completion.choices?.[0]?.message?.content ?? "{}";
  const cleaned = content
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    await releaseReservation();
    return jsonResponse(
      {
        error: "INVALID_AI_RESPONSE",
        message: "Could not parse structured invoice JSON from AI response.",
      },
      502
    );
  }

  return jsonResponse(sanitizeBillResult(parsedJson), 200);
});
