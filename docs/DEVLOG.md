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
