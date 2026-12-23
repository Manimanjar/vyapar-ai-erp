# Changelog

All notable changes to **VyaparAI ERP** by **Mani PP** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
