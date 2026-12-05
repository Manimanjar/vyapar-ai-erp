# VyaparAI ERP — Adversarial Bug Bounty Audit Log

**Audit Date:** 2026-12-05  
**Scope:** Full static, SQL/RLS, Edge Function, PWA/CSP, and Playwright E2E audit (`v1.0.0`)  
**Rule:** Zero source files (`src/`, `supabase/`, `public/`) were modified during this audit.

## Automated Checks Executed Locally
- `node scripts/bug-bounty-static.mjs` — Completed (3 static findings logged below; 1 false positive on `scan-bill` decrypt-only AES-GCM).
- `npm test` (`vitest run`) — Passed (7 test files, 17 tests).
- `npx tsc --noEmit` — Passed (0 errors).
- `npm run lint` (`eslint src/ tests/`) — Passed (0 errors).
- `npm run build` & Playwright (`tests/e2e/bug-bounty.spec.ts`) — Delegated to `.github/workflows/bug-bounty-audit.yml` (`ubuntu-latest`) due to `android/arm64` missing `@next/swc-android-arm64` and minimal local disk policy (no local Chromium install).

---

## Discovered Issues & Security Findings

| Bug ID | Severity (P0/P1/P2/P3) | Layer (UI/FE/BE/SQL/Security/CI) | File & Line | Symptom / Loophole | Repro Steps | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-001** | P2 | Security | `supabase/functions/scan-bill/index.ts:304` | Outbound `fetch(\`\${baseUrl}/chat/completions\`)` does not set `redirect: "error"` or `"manual"`, creating a potential SSRF redirect bypass if a custom HTTPS endpoint returns a `302` to a private IP. | Configure a custom `baseUrl` on `https://` that responds with `302 Location: http://169.254.169.254/...` and trigger `scan-bill`. | Open |
| **BUG-002** | P2 | Security | `public/_headers:6` | `Content-Security-Policy` includes `'unsafe-inline'` for `script-src` and `style-src` to support Next.js static export inline scripts, reducing XSS defense-in-depth. | Inspect `public/_headers` line 6. | Open (Accepted for static export) |
| **BUG-003** | P2 | FE | `src/app/insights/page.tsx:76` | `computeReorderSuggestions(inventory, [], suppliers, 15)` passes an empty `sales30d` array instead of aggregating 30-day `invoice_items` sales velocity from Supabase, so UI velocity defaults to `0`. | Open `/insights` → Reorder POs tab; observe suggested packs are computed solely from `reorder_level_base`. | Open |
| **BUG-004** | P2 | FE | `src/lib/services/billingService.ts:66-87` | Offline checkout queues into `syncQueue` (`DRAFT-XXXXXX`) and deducts `batches`, but does not insert a temporary draft row into `offlineDb.recentInvoices`, so `/invoices` does not list offline drafts until synced. | Go offline, complete a bill on `/billing`, then navigate to `/invoices`. | Open |
| **BUG-005** | P3 | Security | `public/_headers:6` | Custom BYOK AI endpoints (`openrouter.ai`, `api.groq.com`, `generativelanguage.googleapis.com`) are called server-side via Edge Functions (good), but if any client-side fallback is ever added, `connect-src` only allows `*.supabase.co`. | Inspect `public/_headers` `connect-src`. | Informational |
| **BUG-006** | P3 | CI | `playwright.config.ts:10` | `webServer` uses `npx serve out -l 4173`; in CI without global `serve`, `npx` may prompt or download `serve` on each run unless `serve` is in `devDependencies`. | Run `npx playwright test` in a fresh CI container. | Open |

---

## Manual Hardware Checks Required
The following hardware-dependent workflows cannot be verified in headless CI and require manual testing on a physical Android device:
1. **Physical Phone Camera Barcode Scanning**: Test `BarcodeScannerModal` (`html5-qrcode`) with EAN-13, Code-128, and QR codes under low-light conditions, verifying torch toggle, camera switch, audio beep, and clean camera stream release on modal close.
2. **Real BLE Thermal Printer**: Pair a 58mm and 80mm Bluetooth ESC/POS thermal printer via Web Bluetooth (`printEscPosOverBluetooth`) from `/settings` (**Test Wireless Printer**) and `/billing` (**Bluetooth Print**), verifying character wrapping (32 vs 48 chars), 20-byte chunked writes, and scannable native UPI QR output.
3. **USB / Bluetooth Counter Barcode Gun**: Connect a physical HID keyboard-wedge scanner and verify `useBarcodeScanner` captures rapid keystrokes ending in `Enter` on `/inventory` and `/billing` without interfering with normal human typing.
