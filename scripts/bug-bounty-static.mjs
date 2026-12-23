#!/usr/bin/env node
import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const findings = [];

function addFinding(severity, layer, file, line, symptom) {
  findings.push({ severity, layer, file, line, symptom });
}

function walk(dir, extFilter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full, extFilter));
    } else if (!extFilter || extFilter(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function rel(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, "/");
}

// 1. Scan src/
const srcFiles = walk(path.join(ROOT, "src"), (n) =>
  /\.(ts|tsx|js|jsx)$/.test(n)
);

for (const file of srcFiles) {
  const content = fs.readFileSync(file, "utf8");
  const lines = content.split("\n");
  const rPath = rel(file);

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;
    if (/onClick=\{\(\)\s*=>\s*\{\s*\}\}/.test(lineText)) {
      addFinding("P2", "UI", rPath, lineNo, "Empty onClick handler");
    }
    if (/href=["']#["']/.test(lineText)) {
      addFinding("P2", "UI", rPath, lineNo, 'Dead href="#" link');
    }
    if (/\balert\s*\(/.test(lineText)) {
      addFinding("P3", "UI", rPath, lineNo, "Browser alert() call");
    }
    if (/\b(TODO|FIXME)\b/.test(lineText)) {
      addFinding("P3", "FE", rPath, lineNo, "Unresolved TODO/FIXME");
    }
    if (/:\s*any\b|\bas\s+any\b|<any>/.test(lineText)) {
      addFinding("P2", "FE", rPath, lineNo, "Explicit TypeScript any type");
    }
    if (/dangerouslySetInnerHTML/.test(lineText)) {
      addFinding("P1", "Security", rPath, lineNo, "dangerouslySetInnerHTML usage");
    }
    if (/AIza[0-9A-Za-z\-_]{30,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,}/.test(lineText)) {
      addFinding("P0", "Security", rPath, lineNo, "Hardcoded API key or token");
    }
  });

  if (content.includes("useSearchParams") && !content.includes("<Suspense")) {
    addFinding("P1", "FE", rPath, 1, "useSearchParams() without <Suspense>");
  }

  // Check raw float arithmetic in billing/math/analytics files
  if (
    rPath.includes("src/lib/math/") ||
    rPath.includes("src/lib/analytics/") ||
    rPath.includes("src/app/billing/")
  ) {
    lines.forEach((lineText, idx) => {
      if (
        /(grandTotal|subtotal|taxable|cgst|sgst|igst|amountPaid).*[+\-*/]\s*\d/.test(
          lineText
        ) &&
        !lineText.includes("Decimal")
      ) {
        addFinding(
          "P2",
          "FE",
          rPath,
          idx + 1,
          "Potential raw JS float arithmetic on monetary variable"
        );
      }
    });
  }
}

// 2. Audit SQL Migrations
const sqlFiles = walk(path.join(ROOT, "supabase/migrations"), (n) =>
  n.endsWith(".sql")
).sort();

const createdTables = new Set();
const rlsEnabledTables = new Set();

for (const file of sqlFiles) {
  const content = fs.readFileSync(file, "utf8");
  const rPath = rel(file);
  const lines = content.split("\n");

  for (const m of content.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+([a-zA-Z0-9_]+)/gi)) {
    createdTables.add(m[1]);
  }
  for (const m of content.matchAll(/ALTER TABLE\s+([a-zA-Z0-9_]+)\s+ENABLE ROW LEVEL SECURITY/gi)) {
    rlsEnabledTables.add(m[1]);
  }

  // Check SECURITY DEFINER functions for SET search_path = public
  const fnBlocks = content.split(/CREATE OR REPLACE FUNCTION\s+/i).slice(1);
  for (const block of fnBlocks) {
    const fnName = block.match(/^([a-zA-Z0-9_]+)/)?.[1] ?? "unknown";
    if (/SECURITY DEFINER/i.test(block) && !/SET search_path\s*=\s*public/i.test(block)) {
      addFinding(
        "P0",
        "SQL",
        rPath,
        1,
        `SECURITY DEFINER function ${fnName} missing SET search_path = public`
      );
    }
  }

  // Check for dynamic SQL EXECUTE in migrations
  lines.forEach((lineText, idx) => {
    if (/\bEXECUTE\s+['"]|\bEXECUTE\s+FORMAT/i.test(lineText)) {
      addFinding("P1", "SQL", rPath, idx + 1, "Dynamic SQL EXECUTE detected");
    }
  });
}

for (const tbl of createdTables) {
  if (!rlsEnabledTables.has(tbl)) {
    addFinding("P0", "SQL", "supabase/migrations", 1, `Table ${tbl} missing ENABLE ROW LEVEL SECURITY`);
  }
}

// 3. Audit Edge Functions
const edgeFiles = walk(path.join(ROOT, "supabase/functions"), (n) =>
  n.endsWith(".ts")
);

for (const file of edgeFiles) {
  const content = fs.readFileSync(file, "utf8");
  const rPath = rel(file);

  if (!content.includes("auth.getUser")) {
    addFinding("P0", "Security", rPath, 1, "Edge Function missing auth.getUser JWT verification");
  }
  if (!content.includes("users_roles")) {
    addFinding("P0", "Security", rPath, 1, "Edge Function missing users_roles RBAC check");
  }
  if (content.includes("fetch(") && !content.includes("redirect:")) {
    addFinding(
      "P2",
      "Security",
      rPath,
      1,
      "Outbound fetch() does not explicitly set redirect: 'manual' or 'error' (SSRF redirect bypass risk)"
    );
  }
  if (
    content.includes("AES-GCM") &&
    content.includes("encrypt(") &&
    !content.includes("getRandomValues")
  ) {
    addFinding("P0", "Security", rPath, 1, "AES-GCM encrypt without random IV");
  }
  if (rPath.includes("scan-bill")) {
    if (!content.includes("413")) {
      addFinding("P1", "BE", rPath, 1, "scan-bill missing 413 payload size cap");
    }
    if (!content.includes("429")) {
      addFinding("P1", "BE", rPath, 1, "scan-bill missing 429 rate limit");
    }
  }
}

// 4. Audit PWA, Headers, Capacitor, and Android workflow
const headersPath = path.join(ROOT, "public/_headers");
if (fs.existsSync(headersPath)) {
  const headers = fs.readFileSync(headersPath, "utf8");
  if (!headers.includes("X-Frame-Options: DENY")) {
    addFinding("P1", "Security", "public/_headers", 1, "Missing X-Frame-Options: DENY");
  }
  if (headers.includes("unsafe-inline")) {
    addFinding(
      "P2",
      "Security",
      "public/_headers",
      1,
      "CSP allows 'unsafe-inline' for scripts/styles (Next.js static export inline hydration scripts)"
    );
  }
}

const swPath = path.join(ROOT, "public/sw.js");
if (fs.existsSync(swPath)) {
  const sw = fs.readFileSync(swPath, "utf8");
  if (!sw.includes("supabase.co")) {
    addFinding("P0", "Security", "public/sw.js", 1, "Service Worker does not bypass supabase.co");
  }
}

const androidWfPath = path.join(ROOT, ".github/workflows/build-android.yml");
if (fs.existsSync(androidWfPath)) {
  const wf = fs.readFileSync(androidWfPath, "utf8");
  if (!wf.includes("allowBackup") || !wf.includes("usesCleartextTraffic")) {
    addFinding("P1", "CI", ".github/workflows/build-android.yml", 1, "Missing AndroidManifest security hardening");
  }
}

console.log(`Static & Security Audit complete: ${findings.length} finding(s).`);
for (const f of findings) {
  console.log(`[${f.severity}] (${f.layer}) ${f.file}:${f.line} — ${f.symptom}`);
}
const p0Count = findings.filter((f) => f.severity === "P0").length;
if (p0Count > 0) {
  console.error(`Static audit failed: ${p0Count} P0 finding(s) must be fixed.`);
  process.exit(1);
}
process.exit(0);
