# VyaparAI ERP — Adversarial Bug Bounty Audit Log

**Audit Date:** 2026-12-05  
**Resolution Date:** 2026-12-05 (`v1.0.1`)  
**Scope:** Full static, SQL/RLS, Edge Function, PWA/CSP, and Playwright E2E audit

---

## Discovered Issues & Resolution Status

| Bug ID | Severity (P0/P1/P2/P3) | Layer (UI/FE/BE/SQL/Security/CI) | File & Line | Symptom / Loophole | Repro Steps | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-001** | P2 | Security | `supabase/functions/scan-bill/index.ts:322` | Outbound `fetch(\`\${baseUrl}/chat/completions\`)` lacked explicit `redirect: "error"`, risking SSRF redirect bypass. | Configure a custom `https://` endpoint returning a `302` redirect to a private IP. | **FIXED** (`redirect: "error"` enforced) |
| **BUG-002** | P2 | Security | `public/_headers:6` | `Content-Security-Policy` includes `'unsafe-inline'` for Next.js static export inline hydration scripts. | Inspect `public/_headers` line 6. | **ACCEPTED** (Required for Next.js static `output: 'export'` hydration) |
| **BUG-003** | P2 | FE | `src/app/insights/page.tsx:76` | `computeReorderSuggestions(inventory, [], suppliers, 15)` passed empty `sales30d`, ignoring real 30-day velocity and 60-day dead stock. | Open `/insights` → Reorder POs tab. | **FIXED** (Queries 30d/60d `invoice_items` and feeds `sales30d` + Dead Stock 60d tab) |
| **BUG-004** | P2 | FE | `src/lib/services/billingService.ts:96` | Offline checkout queued `DRAFT-XXXXXX` in `syncQueue` but `/invoices` did not display pending/conflicted offline drafts. | Go offline, post a bill on `/billing`, open `/invoices`. | **FIXED** (`listInvoices` prepends offline `syncQueue` drafts) |
| **BUG-005** | P3 | Security | `public/_headers:6` | `connect-src` restricts browser requests to `'self'` and `*.supabase.co`. | Inspect `public/_headers`. | **ACCEPTED** (Intentional; BYOK AI calls run server-side via Edge Functions) |
| **BUG-006** | P3 | CI | `playwright.config.ts:11` | `npx serve` downloaded `serve@14.2.8` on every CI run with `npm warn exec`. | Run `npx playwright test` in fresh CI. | **FIXED** (`serve` added to `devDependencies` + `npx --no-install serve`) |
| **BUG-007** | P1 | PWA / E2E | `public/sw.js`, `src/components/PwaRegister.tsx`, `tests/e2e/bug-bounty.spec.ts` | Offline hard-navigation to `/sync-conflicts/` failed with `net::ERR_INTERNET_DISCONNECTED` because `sw.js` only precached 5 routes and `PwaRegister.tsx` skipped `127.0.0.1` HTTP. | Go offline after `/login/` and `page.goto("/sync-conflicts/")`. | **FIXED** (Precached all 17 routes, enabled localhost SW registration, and awaited `navigator.serviceWorker.ready` + controller in E2E) |
| **BUG-008** | P1 | UI / Mobile | `src/components/ui/Modal.tsx:39` | Dialog container lacked `max-h-[90vh] overflow-y-auto`, causing tall multi-field modals (e.g., `Add Product`) to overflow `375x812` mobile viewports and push `Cancel`/`Save` buttons off-screen. | Open `/inventory/` on `375x812` mobile and tap `Add Product`. | **FIXED** (`max-h-[90vh] overflow-y-auto` added to `Modal`) |
| **BUG-009** | P1 | FE / Auth | `src/app/settings/page.tsx:382-390` | `useEffect` checked `!isAdminOrOwner` before `roleAssignment` finished loading, snapping Owner/Admin users off `Shop & Printer` to `Security & PIN` on initial render. | Open `/settings/` on a fresh load as Owner/Admin. | **FIXED** (Guarded `roleAssignment && !isAdminOrOwner` before redirecting tabs) |

---

## Final Audit Scorecard
- **Static & Security Scan (`node scripts/bug-bounty-static.mjs`)**: 0 P0/P1 findings (only accepted Next.js static CSP `'unsafe-inline'` note).
- **Unit Tests (`vitest run`)**: 7/7 test files, 17/17 tests passing.
- **TypeScript (`tsc --noEmit`)**: 0 errors.
- **ESLint (`eslint src/ tests/`)**: 0 errors.
- **Playwright E2E + Interactive Mobile QA (`bug-bounty.spec.ts` + `human-qa-full.spec.ts`)**: 5/5 tests passing on GitHub Actions (`Bug Bounty Adversarial Audit` #11) across all 17 routes, XSS/offline checks, and 11 interactive modules.
- **GitHub Actions CI**: Node 24 opt-in (`FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`) applied across all 4 workflows.

---

## Manual Hardware Checks Required
1. **Physical Phone Camera Barcode Scanning**: Test `BarcodeScannerModal` (`html5-qrcode`) with EAN-13, Code-128, and QR codes under low-light conditions, verifying torch toggle, camera switch, audio beep, and stream teardown.
2. **Real BLE Thermal Printer**: Pair a 58mm and 80mm Bluetooth ESC/POS thermal printer via Web Bluetooth (`printEscPosOverBluetooth`) from `/settings` (**Test Wireless Printer**) and `/billing` (**Bluetooth Print**).
3. **USB / Bluetooth Counter Barcode Gun**: Connect a physical HID keyboard-wedge scanner and verify `useBarcodeScanner` captures rapid keystrokes ending in `Enter` on `/inventory` and `/billing`.
