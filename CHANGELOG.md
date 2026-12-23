# Changelog

All notable changes to **VyaparAI ERP** by **Mani PP** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.2] - 2026-12-23

### Changed
- **Release Version**: Bumped app version to `1.1.2` across `package.json`, `package-lock.json`, `src/config/brand.ts`, `next.config.ts`, `public/sw.js`, and `README.md` after completing all Round 4–5 fixes and live PostgreSQL verification.
- **Docs**: README migration instructions now include `0008_idempotency_rls_delivery_and_purchase_upgrades.sql`; `version.json` buildId uses the new release commit so installed clients receive the in-app update prompt.

## [1.1.1] - 2026-12-23

### Added
- **SQL Migration `0008_idempotency_rls_delivery_and_purchase_upgrades.sql`**: idempotency replay for sale invoices, purchase bills, party payments, and B2B orders; atomic `reserve_ai_scan` daily quota; `complete_delivery` RPC that posts collection ledger/party balance/invoice `amount_paid`; `create_sale_invoice` locks the idempotency key before sequence allocation and atomically marks `p_source_order_id` invoiced; `commit_purchase_bill` reuses products by barcode/SKU/name, persists reorder/catalog metadata, and allows free-only lines; RLS/immutability hardening, unique active delivery per invoice, salesman Khata ledger read, POD upload scoping.
- **Tests**: loose barcode 12-char codes with legacy 8-char resolution, GSTR-1 free-qty + CSV formula neutralization, update downgrade protection.

### Fixed
- **Auth / Session**: membership lookup errors no longer bounce users to onboarding; request tokens prevent stale role races; offline cached session survives refresh failure; multi-shop switching; atomic onboarding via `create_shop_for_owner` with compensating cleanup fallback; role-specific landing routes; password `minLength` only on signup.
- **PIN Lock / Update Flow**: lock state persists across reload/tabs, locks background DOM as inert, z-index above update prompt, 210k PBKDF2 iterations, PIN change/disable requires current PIN, admin-only security tab; **Update Now** probes server reachability before clearing caches and uses a unique cache-buster.
- **PWA / Service Worker**: buildId-scoped caches, network-first navigations/RSC/JSON with offline fallback, precache of routes + Next static chunks, version.json/SW bypass.
- **Offline Sync**: Dexie v2 lease-based queue claims, transient network failures release all claimed items back to pending; strict network detection; deterministic client UUIDs for replay-safe inserts; queued purchase/payment idempotency keys.
- **Billing / Invoices**: per-line tax snapshots for offline totals, frozen submitted receipt snapshot, amount-due calculations on receipts/PDF/thermal/QR/WhatsApp, draft status handling, discount shown as inclusive (no double subtraction), thermal Unicode fallback and PDF overflow pagination.
- **Inventory / Purchases / Validation**: CSV import rewrite (BOM, header validation, metadata, loose remainder stock, exact server bill total, stable per-chunk idempotency/resume), real calendar date validation, loose barcode Code-39 sanitization, scanner stream cleanup, safe purchase scan totals/AI date mapping, image EXIF orientation handling.
- **Deliveries / Orders / Reports / Analytics**: delivery completion uses `complete_delivery` RPC with duplicate-assignment guard; field orders guard pending transitions and duplicate queued billing; backup exports `invoice_items` through invoice-id chunks; dashboard gross margin uses real invoice lines/batch cost; GSTR-1 HSN includes free qty and CSV formula injection is neutralized; `fetchAllRows` handles server-capped short pages.
- **Deliveries / Field Orders / POS / Insights (Round 5)**: zero-collection completion works for already-paid invoices; failed deliveries no longer expose Complete/POD; completion validates ownership, active state, balance due, collection mode, POD path and signature size; field orders persist `created_by` online and offline with owner/admin-only status actions; walk-in field-order customer names carry into POS billing (with missing-item warning); insights use inclusive 30/60-day windows including free quantity.
- **SQL RPC/RLS Hardening (Round 5)**: `create_sale_invoice` blocks walk-in credit/partial payment and locks source-order ownership with advisory-serialized idempotency; `commit_purchase_bill` preserves conversion factors on product reuse; invoice mutation guard allows only narrow internal source-order/delivery transitions; POD storage policies require strict UUID paths and reject traversal; explicit `service_role` RPC grants; full migration chain `0001`–`0008` verified on live PostgreSQL 18 with six SQL/RLS integration suites.

### Security
- **Edge Functions**: SSRF DNS resolution + private/reserved IPv4/IPv6 blocking and standard HTTPS port enforcement in AI config and scan-bill; outbound hosts restricted to built-in provider allowlists plus `ALLOWED_AI_BASE_HOSTS` / per-provider env allowlists; credentials/query/fragment rejected; AI key retention/provider-change checks and fail-closed incomplete-key handling; scan quota reserved atomically and released on every provider/config error path; malformed `shop_id`/MIME/base64/size payloads rejected and internal DB errors redacted.
- **Static Audit**: `scripts/bug-bounty-static.mjs` now exits non-zero on any P0 finding.
- **Android CI**: version env exported; invalid deploy-supabase flags removed.

## [1.1.0] - 2026-12-23

### Added
- **In-App Update Detection & Prompt**: Builds write `public/version.json` (`version`, `buildId`, `commit`, `builtAt`) via `scripts/generate-version.mjs` and inline `NEXT_PUBLIC_APP_VERSION` / `NEXT_PUBLIC_BUILD_ID`. Open clients poll on mount, focus, visibility change, reconnect, and every 5 minutes; `UpdatePrompt` offers **Update Now** (unregister service workers, clear caches, cache-busted reload) or **Later** (per build/session).
- **Shared Local Business Date Helpers** (`src/lib/date/localDate.ts`): `toLocalDateIso`, `localDaysAgoIso`, `firstDayOfLocalMonthIso`.
- **Supabase Pagination Helpers** (`src/lib/supabase/fetchAll.ts`): `fetchAllRows` / `chunkArray` to read past the 1,000-row API cap and avoid oversized `.in()` filters.
- **SQL Migration `0007_purchase_bill_hardening.sql`**: validates and hardens `commit_purchase_bill` (row discounts, server-derived totals, malformed input guards) and `submit_b2b_order` (duplicate products, strict qty, live stock checks); exposes `available_qty_base` in `get_public_catalog`.

### Fixed
- **Business Dates (BUG-021)**: Replaced UTC `toISOString().slice(0, 10)` across billing, dashboard, insights, inventory export, reports, settings print, and `inventoryService` with local-calendar dates so IST night-time entries land on the correct day.
- **Reports & Full Backup (BUG-022)**: Paginated invoice/item/party/product/ledger exports, chunked `invoice_items` lookups, surfaced export errors, and included `invoice_items`, `sales_orders`, `deliveries`, and `shop_sequences` in full shop backups.
- **GSTR-1 CSV (BUG-023)**: Proper RFC-4180 escaping for commas, quotes, and newlines.
- **Smart Khata (BUG-024)**: Derives receipt/payout direction from party type with explicit selector for `both`, validates finite positive amounts, guards race conditions on party switching, and shows local ledger dates.
- **Deliveries (BUG-025)**: Status-only `out_for_delivery` action no longer opens the completion flow; completion modal state resets, validates collected amount, and only writes collection/POD fields for `delivered`; signature pad is keyed per delivery.
- **Field Orders (BUG-026)**: Handles clipboard rejection, validates orders with Zod, persists and displays server-consistent `estimated_total`, and uses safe non-negative integer quantity input.
- **Purchase Scan & RPC (BUG-027)**: Safe numeric parsing of AI output, NaN-safe qty/free inputs, clears stale product match on name edits, exposes Discount %, validates rows, converts free packs to base units, and sends `discount_percent`; server RPC now applies row discounts and rejects mismatched bill totals.
- **Offline Sync & Auto-Sync (BUG-028)**: Transient connectivity failures return items to `pending` without consuming retries and stop the pass; `AppShell` auto-drains the queue on mount, reconnect, and new enqueue.
- **Settings (BUG-029)**: Invite-code clipboard failures are handled; member role/active updates are scoped to `shop_id`; AI config load/save/reset handle non-JSON/error responses and unknown providers.
- **Catalog Cart Caps (BUG-031)**: Public catalog stocks are capped at available quantity with low-stock hints and a `1,000,000` max-order-qty validator.
- **POD Validator (BUG-032)**: `deliveryUpdateSchema.pod_photo_url` accepts both Supabase storage paths and HTTPS URLs while rejecting traversal.

### Security
- **PIN Lock Hardening (BUG-030)**: New PINs use salted PBKDF2-SHA256 (120,000 iterations); legacy SHA-256 hashes transparently upgrade after unlock; 5 wrong attempts trigger a 30-second cooldown reflected in `PinLockOverlay`.
- **SQL Hardening (0007)**: `commit_purchase_bill` now bounds every quantity/rate/GST/discount field and derives bill totals server-side; `submit_b2b_order` enforces unique products, strict 10-digit mobile, and available non-expired stock.

## [1.0.2] - 2026-12-23

### Added
- **Bill-Level Discount (Auto-Adjusting)**: POS bill discount by percent or flat amount; allocated proportionally across positive-net lines (last line absorbs rounding) in both the client GST engine and server `create_sale_invoice`, reflected in thermal/ESC-POS/PDF receipts, invoice detail, and WhatsApp share.
- **Printable Loose-Item Barcode Labels**: Deterministic `VY<uuid8>` codes with pure-TS Code-39 SVG encoding (`src/lib/barcode/looseBarcode.ts`, `src/components/barcode/BarcodeLabel.tsx`) and printable label sheets from `/inventory`.
- **Offline-First Parties & Inventory**: `upsert_product`, `add_batch`, and `create_party` queue operations with sync preservation of pending local rows and idempotent offline invoice submission.
- **Manual Barcode Entry**: Scanner modal works without a camera and ignores hardware-wedge keystrokes typed inside text inputs.

### Fixed
- Rewrote `create_sale_invoice` (migration `0006`) with server-authoritative totals, bill-discount allocation, FEFO free-quantity stock splits, strict input bounds, and `amount_paid <= grand_total` validation.
- Per-shop idempotency and case-insensitive per-shop barcode uniqueness; tightened onboarding bootstrap RLS with `can_bootstrap_shop` and added admin-only deliveries INSERT policy.
- Hardened `submit_b2b_order` to reject malformed items and non-catalog/expired/out-of-stock batches.
- Recovered sync queue rows stranded in `syncing` after a crash, surfaced failed-sync counts in `AppShell`, and restored local stock when discarding an offline invoice.
- Fixed free-quantity labels on invoice detail and clamped quantity/discount/paid inputs in POS.

## [1.0.1] - 2026-12-05

### Fixed
- **BUG-007 (Offline PWA Navigation)**: Updated `public/sw.js` to precache all 17 exported routes and handle offline navigations, updated `src/components/PwaRegister.tsx` to allow `localhost`/`127.0.0.1`, and updated `tests/e2e/bug-bounty.spec.ts` to await active Service Worker control before testing offline navigation.
- **BUG-001 (SSRF Redirect Guard)**: Added `redirect: "error"` to outbound AI fetch in `supabase/functions/scan-bill/index.ts`.
- **BUG-003 (30-Day Sales Velocity & Dead Stock)**: Wired real 30-day & 60-day `invoice_items` aggregation into `/insights` (`src/app/insights/page.tsx`).
- **BUG-004 (Offline Draft Visibility)**: Included pending/conflicted `syncQueue` drafts in `listInvoices` (`src/lib/services/billingService.ts`).
- **BUG-006 & CI Warnings**: Added `serve` to `devDependencies`, updated `playwright.config.ts` (`npx --no-install serve`), and enabled `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true` across all GitHub Actions workflows.

## [1.0.0] - 2026-12-05

### Added
- **PWA Offline Shell**: Added `public/manifest.json`, SVG app icons (`public/icons/`), versioned Service Worker (`public/sw.js` bypassing Supabase endpoints), and `src/components/PwaRegister.tsx`.
- **Cloudflare Pages Security & Keep-Alive**: Added `public/_headers` (CSP, `X-Frame-Options: DENY`, `Permissions-Policy`), `.github/workflows/keep-alive.yml` (5-day Supabase ping), and `npm audit` reporting in `.github/workflows/ci.yml`.
- **Playwright E2E Smoke Suite**: Added `playwright.config.ts` and `tests/e2e/smoke.spec.ts`.
- **Cloud-Only Android APK Workflow**: Added `capacitor.config.ts` (`in.manipp.vyaparaierp`) and `.github/workflows/build-android.yml` with manifest hardening and APK signing.
- **Release Polish**: Bumped `APP_VERSION` to `1.0.0` in `src/config/brand.ts` and rewrote `README.md`.

## [0.8.5] - 2026-12-05

### Added
- Built Field Sales & B2B Orders (`/field/orders`, eOrder) with offline/online order booking, GPS check-in, Owner/Admin inbox (Approve/Cancel/**Convert to POS Bill** via `vyapar_pending_order_draft`), and **Share B2B Catalog Link**.
- Built Delivery Mode & Assignment (`/field/deliveries`, eDelivery) + **Assign Delivery** modal in `/invoices`, Cash/UPI collection logging, HTML Canvas `SignaturePad`, and compressed POD photo upload to `pod-photos` Supabase Storage.
- Built Public B2B Smart Catalog (`/catalog?shop=<slug>` wrapped in `<Suspense>`, eRetail) calling `get_public_catalog` and `submit_b2b_order`.
- Built GST Reports & Full Shop Backup (`/reports`, `src/lib/analytics/gstr1.ts`) with B2B/B2C/HSN GSTR-1 CSV/JSON export and timestamped shop JSON backup.
- Updated `src/config/navigation.ts`, `src/app/page.tsx` (`salesman` & `delivery` routing), and added `tests/unit/gstr1.test.ts`.

## [0.8.0] - 2026-12-05

### Added
- Built Smart Khata (`/khata`, `src/app/khata/page.tsx`) with Customer Receivables & Supplier Payables tabs, `QuickPartyModal`, `record_party_payment` RPC ledger timeline, 1-tap `tel:` dial, and WhatsApp UPI payment reminders.
- Built Owner Command Center (`/dashboard`, `src/app/dashboard/page.tsx`) with live Today's Sales, Est. Gross Profit, Stock Valuation, Pending Field/B2B Orders & Deliveries cards, 7-day sales bar chart, and recent `audit_logs` feed. Updated root `/` router for `owner`/`admin`.
- Built Alerts & AI Reorder Engine (`/insights`, `src/app/insights/page.tsx` + `src/lib/analytics/reorderEngine.ts`) with 30/60/90d expiry, expired, low-stock, and supplier-grouped WhatsApp/CSV Purchase Order drafts.
- Registered `/dashboard/`, `/khata/`, and `/insights/` in `src/config/navigation.ts` and added `tests/unit/reorderEngine.test.ts`.

## [0.7.0] - 2026-12-05

### Added
- Added Deno Edge Function `supabase/functions/scan-bill/index.ts` with 5MB payload limit (`413`), daily shop rate limiting (`429`), encrypted BYOK key decryption with SSRF protection, and fallback Vision AI support.
- Added canvas image compressor `src/lib/media/compressImage.ts` (1600px/0.78 for bills; 800px/0.60 for POD).
- Built `/purchases/scan` (`src/app/purchases/scan/page.tsx`) with AI Camera/Image Scan & Manual Purchase Entry tabs, inline missing-key/quota fallback alert, `QuickPartyModal` supplier creation, low-confidence verification grid, and atomic `commit_purchase_bill` RPC integration.
- Registered `/purchases/scan/` in `src/config/navigation.ts`.

## [0.6.5] - 2026-12-04

### Added
- Added Web Bluetooth TypeScript declarations (`src/types/web-bluetooth.d.ts`), 58mm/80mm ESC/POS builder (`src/lib/printer/escpos.ts`), and chunked BLE printer driver (`src/lib/printer/bluetoothPrinter.ts`).
- Added dynamic UPI QR generator (`src/lib/invoice/upiQr.ts`), A4 GST Tax Invoice PDF generator (`src/lib/invoice/pdfGenerator.ts` via `jspdf` + `jspdf-autotable`), and `@media print` `ThermalReceipt` component (`src/components/invoice/ThermalReceipt.tsx`).
- Wired Bluetooth Print, Wi-Fi Thermal Print, A4 GST PDF, and WhatsApp Share into `/billing` and `/invoice`, and wired **Test Wireless Printer** into `/settings`.
- Added unit tests in `tests/unit/escpos.test.ts`.

## [0.6.0] - 2026-12-04

### Added
- Built offline-first POS Billing (`/billing`, `src/app/billing/page.tsx`) with camera & USB/BT barcode gun support, FEFO batch selection, Packs + Loose dual inputs, Credit Limit warning, Split Payment validation, Order-to-Bill `sessionStorage` handoff, and post-checkout Print / WhatsApp Share / View Invoice / New Bill modal.
- Built Billing & Invoice service (`src/lib/services/billingService.ts`) supporting online `create_sale_invoice` RPC and offline Dexie `syncQueue` fallback.
- Built Invoice History (`/invoices`) and query-param Invoice Detail (`/invoice?id=<uuid>` wrapped in `<Suspense>`) with frozen `shop_snapshot` display and Owner/Admin **Void & Issue Credit Note** (`void_invoice_and_credit_note` RPC).
- Registered `/billing/` and `/invoices/` in `src/config/navigation.ts`.

## [0.5.0] - 2026-12-04

### Added
- Added reusable camera (`src/components/barcode/BarcodeScannerModal.tsx` via `html5-qrcode`) and USB/Bluetooth keyboard-wedge (`src/hooks/useBarcodeScanner.ts`) barcode scanning.
- Added Party service (`src/lib/services/partyService.ts`) and reusable `QuickPartyModal` (`src/components/parties/QuickPartyModal.tsx`).
- Added Smart FEFO Inventory service (`src/lib/services/inventoryService.ts`) with dynamic expiry status (`EXPIRED`, `EXPIRING_30/60/90`, `HEALTHY`, `LOW_STOCK`).
- Built `/inventory` screen (`src/app/inventory/page.tsx`) with camera/gun search, filter chips, Add/Edit Product modal, FEFO Batch modal with `adjust_batch_stock` RPC & expired batch lock, and CSV Import/Export (`src/lib/inventory/csv.ts`, `src/components/inventory/CsvImportModal.tsx`).
- Added unit tests in `tests/unit/inventoryCsv.test.ts`.

## [0.4.5] - 2026-12-03

### Added
- Added `supabase/migrations/0004_team_storage_and_stock_rpc.sql` with shop `invite_code`, `regenerate_shop_invite_code`, `join_shop_by_invite_code`, `adjust_batch_stock`, and private `pod-photos` storage bucket RLS.
- Added `@supabase/supabase-js` client (`src/lib/supabase/client.ts`) with graceful missing-env handling.
- Added Tailwind UI primitives in `src/components/ui/` (`Badge`, `Button`, `Card`, `Input`, `Modal`, `Select`, `Table`, `Tabs`, `ToastContainer`).
- Added `AuthContext`, `RoleGuard`, `PinLockOverlay`, and salted SHA-256 local PIN lock (`src/lib/auth/pinLock.ts`) with full local wipe on logout.
- Added responsive 6-role `AppShell` (`src/components/layout/AppShell.tsx`) with active route registry (`src/config/navigation.ts`), live Online/Offline pill, and working Sync Now button (`src/lib/offline/supabaseExecutor.ts`).
- Built `/login`, `/onboarding` (Create Shop & Join via Invite Code), `/sync-conflicts`, `/settings` (Shop & Printer, AI BYOK Vault, Team & Roles, Security PIN, About Mani PP), and smart root router `/`.

## [0.4.0] - 2026-12-03

### Added
- Added `supabase/migrations/0003_security_and_settings.sql` with `shop_snapshot` on `invoices`, printer settings on `shops`, service-role-only `shop_ai_settings` vault, immutability triggers on `ledger_entries`/`audit_logs`/`credit_notes`/`invoices`/`invoice_items`, anti-privilege-escalation trigger on `users_roles`, and 15-minute phone rate limiting on `submit_b2b_order`.
- Added Deno Edge Function `supabase/functions/manage-ai-config/index.ts` with JWT + owner/admin verification, SSRF-guarded `baseUrl` validation, and `AES-GCM` API key encryption.
- Updated `src/types/database.ts` with `ShopSnapshot`, printer settings, and AI config metadata types.

## [0.3.0] - 2026-12-03

### Added
- Added `decimal.js` GST & pack/loose financial math engine in `src/lib/math/gstEngine.ts` (`toBaseUnits`, `formatBaseUnits`, `calculateLineItem`, `calculateInvoiceTotals`, `getIndianFYCode`).
- Added strict Zod validators in `src/lib/validators/{shop,inventory,billing,field}.ts` for GSTIN, state codes, UPI IDs, inventory CSV rows, invoices, credit notes, payments, and field/B2B orders.
- Added Dexie.js IndexedDB store (`src/lib/offline/db.ts`) and conflict-safe FIFO sync engine (`src/lib/offline/syncEngine.ts`).
- Added Vitest configuration (`vitest.config.ts`) and unit tests in `tests/unit/{gstEngine,validators,syncEngine}.test.ts`.
- Updated `.github/workflows/ci.yml` to run `npm test`.

## [0.2.0] - 2026-12-03

### Added
- Added core PostgreSQL schema in `supabase/migrations/0001_core_schema.sql` with custom enums, `NUMERIC(12,2)` monetary columns, integer base-unit inventory, and lookup indexes.
- Added Row-Level Security policies (`user_has_shop_role`), DELETE blocks on financial/audit tables, and atomic `SECURITY DEFINER` RPCs (`create_sale_invoice`, `void_invoice_and_credit_note`, `commit_purchase_bill`, `record_party_payment`, `get_public_catalog`, `submit_b2b_order`) in `supabase/migrations/0002_rls_and_rpcs.sql`.
- Added strict TypeScript database and RPC types in `src/types/database.ts`.

## [0.1.0] - 2026-12-03

### Added
- Initialized Next.js 15 (App Router, TypeScript strict mode) with Tailwind CSS v4 and `lucide-react`.
- Configured `next.config.ts` for offline-capable static export (`output: 'export'`, `images: { unoptimized: true }`, `trailingSlash: true`).
- Excluded `supabase/functions` in `tsconfig.json` to isolate Deno edge functions from Next.js typechecks.
- Added centralized branding in `src/config/brand.ts` (`Mani PP`, `in.manipp.vyaparaierp`, `VyaparAI ERP`).
- Added MIT `LICENSE` credited to `Mani PP` and `"author": "Mani PP"` in `package.json`.
- Added `.gitignore`, `.env.example`, global `ErrorBoundary`, and standardized `src/lib/errors.ts`.
- Added `docs/ARCHITECTURE.md`, `docs/DEVLOG.md`, and `.github/workflows/ci.yml`.
