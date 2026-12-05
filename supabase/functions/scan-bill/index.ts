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
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("INVALID_BASE_URL");
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error("SSRF_BLOCKED");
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

  // Daily rate limit check
  const { data: shopRow } = await adminClient
    .from("shops")
    .select("daily_ai_scan_limit")
    .eq("id", shopId)
    .maybeSingle();

  const dailyLimit =
    typeof shopRow?.daily_ai_scan_limit === "number"
      ? shopRow.daily_ai_scan_limit
      : 20;

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { count: todayCount } = await adminClient
    .from("ai_scan_logs")
    .select("id", { count: "exact", head: true })
    .eq("shop_id", shopId)
    .gte("created_at", startOfDay.toISOString());

  if ((todayCount ?? 0) >= dailyLimit) {
    return jsonResponse(
      {
        error: "DAILY_SCAN_LIMIT_REACHED",
        message: `Daily AI scan limit (${dailyLimit}) reached for this shop.`,
      },
      429
    );
  }

  // Resolve BYOK or fallback AI config
  const { data: aiSettings } = await adminClient
    .from("shop_ai_settings")
    .select("base_url, model, encrypted_api_key, iv")
    .eq("shop_id", shopId)
    .maybeSingle();

  let apiKey = Deno.env.get("DEFAULT_AI_VISION_API_KEY")?.trim() ?? "";
  let baseUrl =
    Deno.env.get("DEFAULT_AI_VISION_BASE_URL")?.trim() || DEFAULT_BASE_URL;
  let model = Deno.env.get("DEFAULT_AI_VISION_MODEL")?.trim() || DEFAULT_MODEL;

  if (aiSettings?.encrypted_api_key && aiSettings?.iv) {
    const encSecret = Deno.env.get("APP_ENCRYPTION_KEY");
    if (!encSecret) {
      return jsonResponse({ error: "Encryption secret unavailable" }, 500);
    }
    try {
      apiKey = await decryptApiKey(
        aiSettings.encrypted_api_key,
        aiSettings.iv,
        encSecret
      );
      if (aiSettings.base_url) {
        baseUrl = validateBaseUrl(aiSettings.base_url);
      }
      if (aiSettings.model) {
        model = aiSettings.model;
      }
    } catch {
      return jsonResponse({ error: "INVALID_AI_CONFIG" }, 400);
    }
  } else {
    try {
      baseUrl = validateBaseUrl(baseUrl);
    } catch {
      return jsonResponse({ error: "INVALID_DEFAULT_BASE_URL" }, 500);
    }
  }

  if (!apiKey) {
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

  const visionRes = await fetch(`${baseUrl}/chat/completions`, {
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

  if (!visionRes.ok) {
    return jsonResponse(
      {
        error: "AI_PROVIDER_ERROR",
        message: "Vision provider returned an error while scanning the bill.",
      },
      502
    );
  }

  const completion = (await visionRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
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
    return jsonResponse(
      {
        error: "INVALID_AI_RESPONSE",
        message: "Could not parse structured invoice JSON from AI response.",
      },
      502
    );
  }

  await adminClient
    .from("ai_scan_logs")
    .insert({ shop_id: shopId, user_id: user.id });

  return jsonResponse(sanitizeBillResult(parsedJson), 200);
});
