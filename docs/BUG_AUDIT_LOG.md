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

## Deep Audit Round 2 — Billing, Offline Sync & Barcode Workflows (2026-12-23, `v1.0.2`)

| Bug ID | Severity | Layer | File | Symptom / Gap | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-010** | P1 | Offline Sync | `src/lib/services/inventoryService.ts`, `partyService.ts` | Refreshing server inventory/parties deleted offline-created or offline-edited local rows still waiting in `syncQueue`; offline product/batch saves failed instead of queueing. | **FIXED** (pending local rows win over server copies; product/batch/party ops queued) |
| **BUG-011** | P1 | SQL | `supabase/migrations/0006_audit_hardening_and_bill_discount.sql` | `create_sale_invoice` inserted `qty_base = 0` rows for free FEFO spill (violating CHECK) and could inflate paid quantities; `amount_paid` bounds and inputs were not validated. | **FIXED** (rewritten server-authoritative RPC with paid/free chunk splits, bill discount, bounds) |
| **BUG-012** | P1 | Billing | `src/app/billing/page.tsx`, `src/lib/math/gstEngine.ts` | Bill-level discount was missing from POS, DB, receipts, PDF, invoice detail, and WhatsApp share. | **FIXED** (percent/flat bill discount with proportional allocation end-to-end) |
| **BUG-013** | P1 | Offline Billing | `src/lib/services/billingService.ts` | Double-tap/retry of offline checkout could queue duplicate invoices and deduct local batch stock twice. | **FIXED** (idempotency check before local deduction/enqueue) |
| **BUG-014** | P1 | Barcode | `src/lib/barcode/looseBarcode.ts`, `src/components/barcode/BarcodeLabel.tsx`, `inventory/page.tsx` | Loose/unpackaged items had no scannable code or printable label. | **FIXED** (stable `VY<uuid8>` Code-39 labels + printable sheets; barcode/SKU/label resolution) |
| **BUG-015** | P2 | Scanner | `src/hooks/useBarcodeScanner.ts`, `BarcodeScannerModal.tsx` | Global wedge listener captured digits while typing in inputs; camera failure blocked manual entry. | **FIXED** (ignore editable targets; manual code entry fallback) |
| **BUG-016** | P2 | SQL / Security | `0006_audit_hardening_and_bill_discount.sql` | Onboarding policies allowed any authenticated user to claim an existing shop; missing deliveries INSERT policy; global barcode/idempotency uniqueness leaked across shops. | **FIXED** (created_by ownership check, admin delivery insert, per-shop indexes) |
| **BUG-017** | P2 | SQL | `0006_audit_hardening_and_bill_discount.sql` | `submit_b2b_order` priced orders from expired/out-of-stock or non-public batches and accepted malformed items/phone. | **FIXED** (validates object shape, qty, name/phone, active non-expired in-stock batches) |
| **BUG-018** | P2 | Offline Sync | `src/lib/offline/syncEngine.ts`, `AppShell.tsx`, `sync-conflicts/page.tsx` | Queue rows stuck in `syncing` after a crash never retried; failed syncs were not surfaced; discarding a queued invoice did not restore local stock. | **FIXED** (recover stranded rows, failed-count badge, stock restoration on discard) |
| **BUG-019** | P2 | SQL / Security | `0006_audit_hardening_and_bill_discount.sql` | `shops` updates were not guarded, allowing non-owner admins to alter slug/scan limits and any update to change id/creator or clear the invite code. | **FIXED** (`guard_shop_update` trigger with owner-only slug/scan-limit changes) |
| **BUG-020** | P3 | POS / Invoice | `src/app/billing/page.tsx`, `src/app/invoice/page.tsx` | Negative/NaN quantity, rate, and discount inputs were accepted; invoice labels hid free quantities. | **FIXED** (safe decimal parsing, clamps, stock caps, free-qty labels) |

### Round 2 Verification
- **TypeScript (`tsc --noEmit`)**: 0 errors.
- **ESLint (`eslint src tests`)**: 0 errors.
- **Vitest**: 11/11 test files, 35/35 tests passing (new: `billingOffline`, `inventoryService`, `looseBarcode`, `syncInventoryPreserve`).
- **Static & Security Audit (`node scripts/bug-bounty-static.mjs`)**: 1 accepted P2 (CSP `'unsafe-inline'`).
- **Next.js static export build**: 20/20 pages generated.
- **Playwright E2E**: extended `tests/e2e/human-qa-full.spec.ts` for loose label sheet, manual barcode entry, bill-discount auto-adjust, and checkout; runtime execution requires a Playwright Chromium binary (not installed in this environment).
- **Not verified live**: migration `0006` on a live Postgres/Supabase instance and physical Android/Bluetooth thermal printer hardware.

---

## Deep Audit Round 3 — Clean Sweep, Update Prompt & Hardening (2026-12-23, `v1.1.0`)

| Bug ID | Severity | Layer | File | Symptom / Gap | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-021** | P1 | FE / Dates | `src/lib/date/localDate.ts`, billing/dashboard/insights/inventory/reports/settings pages | UTC `toISOString().slice(0,10)` produced the previous day for IST entries before 05:30, misdating bills, reports, dashboard charts, and export filenames. | **FIXED** (shared local-calendar helpers used everywhere) |
| **BUG-022** | P1 | Reports / Backup | `src/app/reports/page.tsx`, `src/lib/supabase/fetchAll.ts` | Supabase queries capped at 1,000 rows silently truncated GSTR-1, ledger exports, and full backups; full backup omitted `invoice_items`, `sales_orders`, `deliveries`, `shop_sequences`; errors were swallowed. | **FIXED** (paginated reads, chunked `.in()` lookups, error alert, complete backup) |
| **BUG-023** | P2 | Analytics / Export | `src/lib/analytics/gstr1.ts` | GSTR-1 CSV did not escape commas/quotes/newlines in party names, corrupting columns. | **FIXED** (RFC-4180 field escaping + unit test) |
| **BUG-024** | P1 | Khata | `src/app/khata/page.tsx` | Supplier/customer ledgers could record payment in the wrong direction; NaN/negative amounts accepted; switching parties mid-load could show stale ledger. | **FIXED** (party-type direction, explicit selector for `both`, finite positive amounts, request-ref guard, local ledger dates) |
| **BUG-025** | P1 | Deliveries | `src/app/field/deliveries/page.tsx` | Marking `out_for_delivery` routed through completion modal; stale POD/signature/collection state persisted across deliveries; `failed` deliveries could write collection/POD data; invalid collected amounts accepted. | **FIXED** (status-only advance path, reset modal state, validate amount, delivered-only POD/collection fields, keyed signature pad) |
| **BUG-026** | P1 | Field Orders | `src/app/field/orders/page.tsx`, `src/lib/offline/supabaseExecutor.ts`, `src/lib/validators/field.ts` | Clipboard rejections unhandled; order payloads not validated; estimated total ignored `calculateInvoiceTotals` / not persisted; qty input could be unsafe. | **FIXED** (safe clipboard, Zod validation, shared GST total engine, persisted `estimated_total`, safe integer qty) |
| **BUG-027** | P1 | Purchases / SQL | `src/app/purchases/scan/page.tsx`, `supabase/migrations/0007_purchase_bill_hardening.sql` | AI numeric fields could parse to NaN; row discount % hidden/ignored; free packs not converted to base units; RPC trusted client `p_bill_total` and ignored `discount_percent`. | **FIXED** (safe parsing, visible discount input, row validation, base-unit free qty, hardened RPC with server-computed total) |
| **BUG-028** | P1 | Offline Sync | `src/lib/offline/syncEngine.ts`, `src/components/layout/AppShell.tsx` | A single offline sync pass burned a retry on every queued item and could permanently fail the whole queue; queue did not auto-sync on app open/online/enqueue. | **FIXED** (transient network errors keep items pending without retry burn and stop pass; AppShell auto-drains on mount/online/enqueue) |
| **BUG-029** | P2 | Settings | `src/app/settings/page.tsx` | Invite-code copy rejection unhandled; member updates were not scoped to `shop_id`; non-JSON AI config responses could crash; unknown provider metadata could crash preset lookup; admins could edit owner/disabled role UI. | **FIXED** (try/catch toasts, shop-scoped updates, guarded JSON/preset handling, role-safe controls) |
| **BUG-030** | P1 | Security / PIN | `src/lib/auth/pinLock.ts`, `src/components/auth/PinLockOverlay.tsx` | 4-digit PIN had no brute-force throttling and used fast salted SHA-256. | **FIXED** (PBKDF2-SHA256 120k iterations, transparent legacy upgrade, 5-attempt/30s lockout in UI) |
| **BUG-031** | P2 | Catalog | `src/app/catalog/page.tsx`, `src/types/database.ts`, `0007_purchase_bill_hardening.sql` | Public catalog allowed adding unlimited quantity regardless of stock. | **FIXED** (`available_qty_base` exposed, cart capped, low-stock label, max qty validator) |
| **BUG-032** | P2 | Validation | `src/lib/validators/field.ts` | `deliveryUpdateSchema.pod_photo_url` required a URL but app stores relative Supabase storage paths. | **FIXED** (accepts safe storage path or HTTP(S) URL, rejects traversal) |
| **BUG-033** | P1 | PWA / Release | `scripts/generate-version.mjs`, `next.config.ts`, `src/lib/update/versionCheck.ts`, `src/components/UpdatePrompt.tsx` | Installed/offline-first clients had no way to detect newly pushed builds or refresh caches. | **FIXED** (`version.json` + `buildId` polling on launch/focus/online/5min, modal **Update Now** clears SW/caches and reloads) |

### Round 3 Verification
- **TypeScript (`tsc --noEmit`)**: 0 errors.
- **ESLint (`eslint src tests`)**: 0 errors.
- **Vitest**: 13/13 test files, 50/50 tests passing (added `localDate`, `versionCheck`, GSTR-1 CSV escaping, sync transient-network, validator coverage).
- **Static & Security Audit (`node scripts/bug-bounty-static.mjs`)**: 1 accepted P2 (CSP `'unsafe-inline'` for Next.js static hydration).
- **Next.js static export build**: 20/20 pages generated, `out/version.json` matches inlined `NEXT_PUBLIC_BUILD_ID`.
- **Not verified live**: migrations `0006`/`0007` on a live Postgres/Supabase instance, physical Android/Bluetooth thermal printer hardware, and Playwright Chromium E2E runtime.

---

## Adversarial Audit Round 4 — Deep Bug Hunt Fixes (2026-12-23, `v1.1.1`)

| Bug ID | Severity | Layer | File | Symptom / Gap | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-034** | P0 | Offline Sync | `src/lib/offline/db.ts`, `syncEngine.ts`, `supabaseExecutor.ts` | Queue replays could duplicate invoices/parties/products/batches after ambiguous timeouts; concurrent tabs could process the same item. | **FIXED** (Dexie v2 lease claims, deterministic UUIDs/idempotency RPCs, unique idempotency keys) |
| **BUG-035** | P1 | Offline Billing | `billingService.ts`, `billing/page.tsx`, `invoice/page.tsx` | Offline invoice totals ignored per-line GST mode and shop state; receipt/QR/WhatsApp totals could disagree after submit. | **FIXED** (per-line snapshots, frozen submitted snapshot, amount-due everywhere) |
| **BUG-036** | P1 | Inventory / CSV | `inventory/csv.ts`, `CsvImportModal.tsx`, `0008` | CSV import lost metadata/loose remainder, computed wrong bill total, and duplicated products on retry; blank numeric cells silently became 0. | **FIXED** (header/BOM validation, metadata columns, exact bill total, product reuse RPC, stable chunk idempotency/resume) |
| **BUG-037** | P1 | Purchases / Scan | `purchases/scan/page.tsx`, barcode helpers, `compressImage.ts` | NaN totals, stale idempotency keys across edits, orphan camera streams, EXIF-rotated bills, 8-char collision-prone loose labels. | **FIXED** (safe parsing, key reset, stream cleanup, orientation-aware compression, 12-char Code-39 labels + legacy resolution) |
| **BUG-038** | P1 | Auth / PIN | `AuthContext.tsx`, `pinLock.ts`, `PinLockOverlay.tsx`, onboarding/login | Membership errors looked like "no role" and bounced to onboarding; PIN lock bypassable via reload/tab; PIN change did not require current PIN. | **FIXED** (context error gate, request tokens, offline snapshot, persisted lock + inert background, current-PIN verification, admin-only security) |
| **BUG-039** | P1 | Deliveries / Orders / Backup | `field/deliveries`, `field/orders`, `reports/page.tsx`, `0008` | Delivery completion updated status only (no ledger/balance/amount_paid); duplicate assignments; orders could be invoiced twice or backup missed `invoice_items`. | **FIXED** (`complete_delivery` RPC, unique active delivery, pending guards, chunked item backup) |
| **BUG-040** | P1 | Edge Security | `manage-ai-config`, `scan-bill`, `0008` | SSRF via DNS/redirect, quota race past daily limit, key reset quirks, unvalidated provider switches. | **FIXED** (DNS resolution private IP blocks, atomic quota reservation + release, retained-key/provider checks, default reset) |
| **BUG-041** | P1 | Release / Update | `versionCheck.ts`, `UpdatePrompt.tsx`, `sw.js`, workflows | Update prompt could follow stale remote/downgrade; offline update attempt cleared app cache; SW reused old shell and cached RSC/JSON stale. | **FIXED** (semver/downgrade guard, reachability probe, buildId cache namespace, network-first RSC/JSON, version bump) |
| **BUG-042** | P2 | Reports / Dashboard | `gstr1.ts`, `fetchAll.ts`, `dashboard/page.tsx` | GSTR-1 HSN omitted free qty and CSV allowed formula injection; pagination stopped on server-capped short pages; dashboard profit was hard-coded 18%. | **FIXED** (free qty included, formula neutralized, advance by returned rows, real margin from invoice lines vs batch cost) |
| **BUG-043** | P2 | Tooling | `scripts/bug-bounty-static.mjs` | Static security audit always exited 0 even with P0 findings. | **FIXED** (non-zero exit when any P0 exists) |

### Round 4 Verification
- TypeScript, ESLint, Vitest, static audit, and Next static export build results are recorded in the handoff/final report for `v1.1.1`.
- **Live SQL**: migration `0008` was subsequently applied and verified on a fresh local PostgreSQL 18 instance in Round 5 below.
- **Not verified live**: physical Android/Bluetooth thermal hardware and Playwright Chromium runtime.

---

## Residual Audit Round 5 — Live SQL/RLS Verification & Edge/UI Fixes (2026-12-23, `v1.1.1`)

| Bug ID | Severity | Layer | File | Symptom / Gap | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-044** | P1 | Deliveries / SQL | `supabase/migrations/0008...sql`, `src/app/field/deliveries/page.tsx` | `complete_delivery` could not complete an already-paid invoice with zero collection; `failed` deliveries still offered Complete/POD; status advance/completion had no ownership/state/balance guards; collection mode, POD path and signature payloads were unvalidated. | **FIXED** (skip invoice update at zero collection, active-only modal/buttons, owner/admin/delivery scoping, due preview + cap, cash/UPI/card mode and POD/signature validation) |
| **BUG-045** | P1 | Field Orders / RLS | `src/app/field/orders/page.tsx`, `src/lib/offline/db.ts`, `src/lib/offline/supabaseExecutor.ts` | Online inserts and offline queue payloads omitted `created_by`; non-admin users still saw approve/cancel controls. | **FIXED** (explicit `created_by` online + offline queue, owner/admin guards in UI and handler, status database-guarded updates) |
| **BUG-046** | P1 | POS Billing | `src/app/billing/page.tsx` | Converting a walk-in field order to a bill discarded `customerName`, falling back to "Walk-in Cash"; missing draft items did not warn the cashier. | **FIXED** (walk-in customer name field/prefill/totals snapshot, clear on party select/new bill, missing-item error toast) |
| **BUG-047** | P1 | SQL / Security | `supabase/migrations/0008...sql` | `create_sale_invoice` accepted walk-in credit/underpayment, unlocked source-order ownership, and replayed idempotency after touching orders; `commit_purchase_bill` broke barcode/SKU/name reuse when conversion factor changed; invoice update guard blocked internal delivery source-order transitions; POD policies accepted traversal/legacy non-UUID paths; `service_role` lacked EXECUTE grants. | **FIXED** (walk-in payment/credit checks, `FOR UPDATE` source-order ownership, advisory-locked idempotency replay, conversion-factor preservation, narrow GUC-scoped internal invoice updates, strict UUID/traversal POD policies, explicit grants) |
| **BUG-048** | P1 | Edge Functions | `supabase/functions/scan-bill/index.ts`, `supabase/functions/manage-ai-config/index.ts` | Scan quota reservations leaked on provider/config errors; provider network/JSON failures were uncaught; outbound hosts were not restricted to an allowlist; incomplete stored keys fell back to server default key; malformed `shop_id`, payload sizes and DB error messages were not validated/redacted. | **FIXED** (reservation release on every error path, built-in + env host allowlist, fail-closed incomplete key, UUID/MIME/base64/length checks, query/hash-free HTTPS URLs, generic client errors) |
| **BUG-049** | P2 | Analytics / Insights | `src/app/insights/page.tsx` | 30/60-day analysis windows were off by one day and velocity omitted free quantities. | **FIXED** (inclusive 30/60 calendar-day cutoffs and `qty_base + free_qty_base` velocity) |

### Round 5 Verification
- **Live PostgreSQL 18 SQL/RLS suites**: fresh cluster with Supabase shim, migrations `0001`–`0008` applied cleanly with `ON_ERROR_STOP=1`; six transactional integration suites (`test_a`–`test_f`) passed covering invoice idempotency/stock/ledger, purchase-bill commit/reuse/rollback, payment/B2B/quota RPCs, delivery completion/overpayment/zero-collection/tamper guards, cross-shop RLS/POD/storage/immutability policies, and collection-mode/POD/signature validation.
- **Gates**: TypeScript, ESLint, Vitest, static security audit, and Next.js static export build were rerun clean after these fixes.
- **Not verified locally**: browser-driven Playwright E2E (Playwright reports the Android platform unsupported and no Chromium binary is installed), production Supabase Edge Function runtime, and physical Android/Bluetooth thermal hardware.

---

## Final Audit Scorecard
- **Static & Security Scan (`node scripts/bug-bounty-static.mjs`)**: 0 P0/P1 findings (only accepted Next.js static CSP `'unsafe-inline'` note).
- **Unit Tests (`vitest run`)**: 13/13 test files, 52/52 tests passing.
- **SQL/RLS Integration**: 6/6 live PostgreSQL 18 suites passing against migrations `0001`–`0008`.
- **TypeScript (`tsc --noEmit`)**: 0 errors.
- **ESLint (`eslint src tests`)**: 0 errors.
- **Playwright E2E + Interactive Mobile QA (`bug-bounty.spec.ts` + `human-qa-full.spec.ts`)**: 5/5 tests passing on GitHub Actions (`Bug Bounty Adversarial Audit` #11) across all 17 routes, XSS/offline checks, and 11 interactive modules. Local headless Chromium is unavailable on the Android/Termux host.
- **GitHub Actions CI**: Node 24 opt-in (`FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`) applied across all 4 workflows.

---

## Manual Hardware Checks Required
1. **Physical Phone Camera Barcode Scanning**: Test `BarcodeScannerModal` (`html5-qrcode`) with EAN-13, Code-128, and QR codes under low-light conditions, verifying torch toggle, camera switch, audio beep, and stream teardown.
2. **Real BLE Thermal Printer**: Pair a 58mm and 80mm Bluetooth ESC/POS thermal printer via Web Bluetooth (`printEscPosOverBluetooth`) from `/settings` (**Test Wireless Printer**) and `/billing` (**Bluetooth Print**).
3. **USB / Bluetooth Counter Barcode Gun**: Connect a physical HID keyboard-wedge scanner and verify `useBarcodeScanner` captures rapid keystrokes ending in `Enter` on `/inventory` and `/billing`.
