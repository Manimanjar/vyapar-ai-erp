# Developer Log (DEVLOG)

## 2026-12-03 — v0.1.0 Bootstrap

- **Scaffold**: Bootstrapped `VyaparAI ERP` with Next.js 15 App Router, TypeScript `strict: true`, Tailwind CSS v4, and `lucide-react`.
- **Static Export**: Configured `output: 'export'`, `images: { unoptimized: true }`, and `trailingSlash: true` in `next.config.ts`. Verified no `middleware.ts` or `src/app/api/**` routes exist.
- **Branding & Licensing**: Centralized app metadata in `src/config/brand.ts` and added MIT `LICENSE` for `Mani PP`.
- **Guardrails & CI**: Added `.gitignore`, `.env.example`, `ErrorBoundary`, `src/lib/errors.ts`, and GitHub Actions CI workflow (`.github/workflows/ci.yml`).

## 2026-12-03 — v0.2.0 ACID Postgres Schema, RLS & Core RPCs

- **Schema (`0001_core_schema.sql`)**: Defined 7 custom enums, 14 tables (`shops`, `shop_sequences`, `users_roles`, `parties`, `products`, `batches`, `invoices`, `invoice_items`, `credit_notes`, `ledger_entries`, `sales_orders`, `deliveries`, `ai_scan_logs`, `audit_logs`), and composite indexes.
- **RLS & RPCs (`0002_rls_and_rpcs.sql`)**: Enabled RLS across all tables, blocked `DELETE` on immutable ledger/invoice/credit-note/audit tables, and implemented atomic `SECURITY DEFINER` RPCs with FEFO batch allocation, idempotency replay, and gapless GST invoice numbering.
- **TypeScript Types (`src/types/database.ts`)**: Added strict interfaces for all tables, enums, and RPC input/output contracts.

## 2026-12-03 — v0.3.0 GST Math Engine, Validators & Offline Sync

- **GST Engine (`src/lib/math/gstEngine.ts`)**: Implemented `Decimal`-only tax calculations supporting inclusive/exclusive GST, CGST+SGST vs IGST, rupee round-off, pack/loose unit conversions, and Indian FY code calculation.
- **Zod Validators (`src/lib/validators/`)**: Added strict schemas for shop metadata, inventory/batches/CSV, billing/credit notes/payments, and field/B2B orders.
- **Offline Sync (`src/lib/offline/`)**: Implemented Dexie IndexedDB local caches + FIFO `syncQueue` with `idempotencyKey` deduplication and immediate `conflict` state transition on `INSUFFICIENT_STOCK` / `BATCH_EXPIRED`.
- **Testing & CI**: Added Vitest suite (`tests/unit/*.test.ts`) and wired `npm test` into `.github/workflows/ci.yml`.

## 2026-12-03 — v0.4.0 Security Hardening, Immutability & BYOK Vault

- **Database Hardening (`0003_security_and_settings.sql`)**: Froze `shop_snapshot` at billing time in `create_sale_invoice`, added `shop_ai_settings` (RLS enabled with zero direct client policies), added immutability triggers blocking tampering on `ledger_entries`, `audit_logs`, `credit_notes`, `invoice_items`, and posted `invoices`, added owner-only escalation guard on `users_roles`, and added 15-minute anti-spam rate limiting to `submit_b2b_order`.
- **Encrypted BYOK Edge Function (`manage-ai-config/index.ts`)**: Added JWT-authenticated, SSRF-guarded, `AES-GCM` encrypted AI provider configuration endpoint.
- **Types (`src/types/database.ts`)**: Added `ShopSnapshot`, printer settings, and AI config metadata contracts.

## 2026-12-03 — v0.4.5 Auth, 6-Role Shell, Invite Flow & Settings

- **Migrations (`0004_team_storage_and_stock_rpc.sql`)**: Added 8-char `invite_code` on `shops`, `regenerate_shop_invite_code`, `join_shop_by_invite_code`, `adjust_batch_stock`, and `pod-photos` private storage bucket policies.
- **UI Primitives & Shell**: Built `src/components/ui/*`, `AuthContext`, `RoleGuard`, `PinLockOverlay`, and `AppShell` with active-route registry (`src/config/navigation.ts`) and wired `Sync Now` button.
- **Screens**: Built `/login`, `/onboarding`, `/sync-conflicts`, `/settings`, and smart root `/` router with zero dead buttons or 404 nav links.

## 2026-12-04 — v0.5.0 Barcode Scanner, Party Service & FEFO Inventory

- **Barcode Infrastructure**: Added `BarcodeScannerModal` (`html5-qrcode` with torch/camera switch, beep, and stream teardown) and `useBarcodeScanner` keyboard-wedge hook.
- **Party & Inventory Services**: Added Supabase + Dexie sync services for `parties`, `products`, and `batches` with FEFO sorting and expiry classification.
- **Inventory UI & CSV**: Built `/inventory` (registered in `src/config/navigation.ts`) with Product/Batch modals, `QuickPartyModal`, `adjust_batch_stock` RPC integration, and Zod-validated CSV bulk import/export (`tests/unit/inventoryCsv.test.ts`).

## 2026-12-04 — v0.6.0 Offline POS Billing, Split Pay & Credit Notes

- **POS Billing (`/billing`)**: Wired `BarcodeScannerModal` + `useBarcodeScanner`, FEFO batch auto-selection, dual Packs+Loose `gstEngine` math, `QuickPartyModal`, credit limit badge, Split Payment validation, `vyapar_pending_order_draft` handoff, and Print/WhatsApp post-checkout modal.
- **Invoice History & Detail (`/invoices`, `/invoice`)**: Added searchable/filterable history and Suspense-wrapped `/invoice?id=<uuid>` detail screen with frozen `shop_snapshot` and `void_invoice_and_credit_note` RPC.

## 2026-12-04 — v0.6.5 Wireless Thermal Print, A4 GST PDF & UPI QR

- **ESC/POS & Web Bluetooth**: Added `escpos.ts` (58mm/80mm + native QR), `bluetoothPrinter.ts` (20-byte chunked BLE GATT writes), and `web-bluetooth.d.ts`.
- **PDF & Thermal Receipt**: Added `upiQr.ts`, `pdfGenerator.ts` (`Mani PP` metadata), and `ThermalReceipt.tsx`, wired into `/billing`, `/invoice`, and `/settings` (**Test Wireless Printer**).

## 2026-12-05 — v0.7.0 AI Purchase Bill Scanner & Manual Entry

- **Edge Function (`supabase/functions/scan-bill/index.ts`)**: Added JWT + role check, 5MB limit, daily `ai_scan_logs` quota enforcement, AES-GCM BYOK decryption + SSRF validation, and structured JSON extraction.
- **Purchase UI (`/purchases/scan`)**: Added client-side image compression (`compressImage.ts`), AI Scan + Manual Entry tabs, supplier resolution, low-confidence amber highlighting, and atomic `commit_purchase_bill` submission.

## 2026-12-05 — v0.8.0 Smart Khata, eOwner Dashboard & AI Reorder Engine

- **Smart Khata (`/khata`)**: Added receivables/payables tabs, `record_party_payment` RPC modal, `tel:` call links, and WhatsApp UPI payment reminders.
- **eOwner Dashboard (`/dashboard`)**: Added live KPI cards, 7-day sales bar chart, and `audit_logs` feed; updated `/` root router.
- **Insights & Reorder (`/insights`, `reorderEngine.ts`)**: Added expiry/low-stock alerts, 30-day velocity calculations, CSV export, and supplier-grouped WhatsApp POs (`tests/unit/reorderEngine.test.ts`).

## 2026-12-05 — v0.8.5 eOrder, eDelivery, eRetail & GSTR-1 Reports

- **eOrder (`/field/orders`)**: Added offline/online field order booking with GPS check-in, Owner/Admin inbox with 1-click POS handoff, and B2B catalog link sharing.
- **eDelivery (`/field/deliveries` & `/invoices`)**: Added delivery assignment modals, `SignaturePad`, and 800px compressed POD photo upload to `pod-photos`.
- **eRetail (`/catalog`)**: Added public query-param B2B storefront backed by `get_public_catalog` and `submit_b2b_order`.
- **Reports (`/reports`, `gstr1.ts`)**: Added GSTR-1 CSV/JSON export (`tests/unit/gstr1.test.ts`) and full shop JSON backup.

## 2026-12-05 — v1.0.0 Production Hardening, PWA & Cloud APK Release

- **Full-Repo Audit**: Verified zero empty `onClick` handlers, zero `alert()`, zero `href="#"`, zero `TODO`/`FIXME`/`any`, and `<Suspense>` wrapping on all `useSearchParams()` pages.
- **PWA & Security**: Added `manifest.json`, `sw.js`, `PwaRegister.tsx`, Cloudflare `public/_headers`, `keep-alive.yml`, and `npm audit` in `ci.yml`.
- **E2E & Cloud APK**: Added `playwright.config.ts`, `tests/e2e/smoke.spec.ts`, `capacitor.config.ts`, and `.github/workflows/build-android.yml`.
- **Docs & Versioning**: Bumped `APP_VERSION` to `1.0.0` and updated `README.md`.

## 2026-12-05 — v1.0.1 Bug Bounty Fixes & Offline PWA Hardening

- **BUG-001 to BUG-007**: Resolved SSRF redirect guard in `scan-bill`, real 30d/60d velocity & dead stock in `/insights`, offline `DRAFT-*` listing in `/invoices`, local `serve` devDependency, Node 24 CI opt-in, and full 17-route offline PWA precaching in `public/sw.js` + `PwaRegister.tsx`.

## 2026-12-23 — v1.1.1 Round 4–5 Audit Hardening & Live SQL Verification

- **Round 4**: Dexie v2 queue leases + idempotent RPCs (invoices, purchase bills, payments, B2B orders), offline billing snapshots, CSV rebuild with product reuse/idempotent chunks, PIN lock persistence/PBKDF2, PBKDF2 legacy upgrade, update prompt gating and buildId-scoped service worker caches, SSRF/allowlist hardening, delivery ledger RPC + unique active assignment, GSTR-1/backup pagination fixes.
- **Round 5**: Applied migration `0001`–`0008` on a fresh local PostgreSQL 18 cluster with a Supabase auth/storage shim and ran six transactional SQL/RLS suites (all passing); fixed zero-collection delivery completion, invoice guard transitions, purchase-bill reuse conversion factor, source-order ownership/idempotency, POD path policy, and explicit `service_role` grants; wired field-order `created_by` online/offline, walk-in name handoff to POS, delivery UI/state guards, insights inclusive windows/free qty, and Edge Function reservation release, host allowlists, payload validation, and error redaction.
