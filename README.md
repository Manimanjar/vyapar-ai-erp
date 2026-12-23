# VyaparAI ERP

[![Engineered by Mani PP](https://img.shields.io/badge/Engineered%20by-Mani%20PP-4f46e5?style=flat-square)](https://github.com/Manimanjar/vyapar-ai-erp)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald?style=flat-square)](LICENSE)
[![Version](https://img.shields.io/badge/Version-1.1.2-slate?style=flat-square)](CHANGELOG.md)

**Offline-First GST Billing, Inventory & Business OS** — built on Next.js 15 static export, Dexie.js IndexedDB, `decimal.js`, Supabase PostgreSQL, and Capacitor Android.

---

## 6-in-1 Marg Consolidation Matrix

| Module | Route | Roles | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **Core POS & GST** | `/billing`, `/invoices`, `/invoice` | `owner`, `admin`, `cashier` | Offline-first billing, FEFO batching, Packs+Loose, Bill Discount, Split Pay, Credit Notes, Printable Loose-Item Barcode Labels |
| **AI Bill Scanner** | `/purchases/scan` | `owner`, `admin`, `staff` | Encrypted BYOK Vision OCR, low-confidence grid, ₹0 Manual Entry |
| **eOwner** | `/dashboard`, `/insights`, `/reports`, `/khata` | `owner`, `admin` | Live KPIs, 7-day chart, 30/60/90d expiry & AI reorder POs, GSTR-1 CSV/JSON, Smart Khata |
| **eOrder** | `/field/orders` | `owner`, `admin`, `salesman` | Offline field booking, GPS check-in, 1-click **Convert to POS Bill** |
| **eDelivery** | `/field/deliveries` | `owner`, `admin`, `delivery` | Invoice assignment, Cash/UPI collection, Canvas signature, 800px POD photo upload |
| **eRetail** | `/catalog?shop=<slug>` | Public (No login) | Rate-limited B2B storefront (`get_public_catalog` & `submit_b2b_order`) |

---

## Barcode & Wireless Printer Guide

- **Camera / Manual Barcode**: Built on `html5-qrcode` (EAN-13, EAN-8, UPC-A/E, Code-128, Code-39, QR) with torch, camera switch, and manual code entry when no camera is available.
- **Loose-Item Barcode Labels**: Products without a printed barcode get a deterministic `VY<8 hex>` Code-39 label (printable 2-up/3-up sheet from `/inventory`); the same code scans into POS and stock search. Barcode, SKU, and label code all resolve to the product.
- **USB / Bluetooth Counter Gun**: Global keyboard-wedge listener (`useBarcodeScanner.ts`) works automatically on `/inventory` and `/billing`.
- **Wireless Thermal Printing**:
  - **Bluetooth ESC/POS** (`58mm` / `80mm`) via Web Bluetooth GATT + native UPI QR printing.
  - **Wi-Fi / System Thermal Print** (`@media print` fallback) + **A4 GST Tax Invoice PDF** (`jspdf` + `jspdf-autotable`).
  - Test your printer anytime from **Settings → Shop & Printer → Test Wireless Printer**.

---

## Security & Privacy Architecture

- **ACID PostgreSQL & Immutability**: `0003_security_and_settings.sql` freezes `shop_snapshot` on every posted invoice and blocks `UPDATE`/`DELETE` on `ledger_entries`, `audit_logs`, `credit_notes`, and `invoice_items`.
- **Anti-Privilege Escalation**: Only an active `owner` can assign or modify `owner`/`admin` roles.
- **BYOK AI Vault**: Custom API keys are `AES-GCM` encrypted in `shop_ai_settings` (service-role only) with strict `https://` SSRF validation.
- **In-App Update Prompt (v1.1.1+)**: Every build writes a fresh `version.json` (`version`, `commit`, `buildId`, `builtAt`) into the exported site. Open clients check it on launch, focus, reconnect, and every 5 minutes; when a new build is detected a modal offers **Update Now** (unregisters the service worker, clears caches, and hard-reloads). **Later** dismisses only for that build/session.
- **Device Privacy**: Optional 4-digit PIN Lock stored as a salted PBKDF2-SHA256 hash (legacy SHA-256 hashes transparently upgrade on next unlock), idle auto-lock, and a 30-second cooldown after 5 wrong attempts. Logout performs a full `Dexie.delete()` + `localStorage` wipe.

---

## Zero-Cost Deployment Guide

### 1. Supabase Setup
1. Create a free Supabase project and run migrations `0001` through `0008` in order from `supabase/migrations/`:
   - `0001_core_schema.sql`
   - `0002_rls_and_rpcs.sql`
   - `0003_security_and_settings.sql`
   - `0004_team_storage_and_stock_rpc.sql`
   - `0005_onboarding_rpc.sql`
   - `0006_audit_hardening_and_bill_discount.sql`
   - `0007_purchase_bill_hardening.sql` (purchase bill discount/total verification + hardened B2B order stock checks)
   - `0008_idempotency_rls_delivery_and_purchase_upgrades.sql` (idempotent RPCs, delivery ledger completion, unique active deliveries, POD path policies, RLS hardening)
2. Deploy Edge Functions (`manage-ai-config`, `scan-bill`) and set Edge Secret:
   - `APP_ENCRYPTION_KEY`: strong random 32+ char secret for AES-GCM BYOK encryption.
   - Optional fallback secrets: `DEFAULT_AI_VISION_API_KEY`, `DEFAULT_AI_VISION_BASE_URL`, `DEFAULT_AI_VISION_MODEL`.
   - AI outbound hosts are strictly allowlisted (Gemini, OpenRouter, Groq). To use a custom OpenAI-compatible host, set `ALLOWED_AI_BASE_HOSTS` (comma-separated hostnames, e.g. `llm.example.com`) or per-provider `ALLOWED_AI_HOSTS_CUSTOM` on the Edge Functions.

### 2. BYOK AI Key Setup (₹0 Free Tier)
- In **Settings → AI Config**, choose **Google AI Studio / Gemini Free** (`gemini-2.5-flash`) or **OpenRouter Free**, paste your free API key, and click **Save AI Configuration**.

### 3. Cloudflare Pages (₹0 Static Hosting)
- Connect `Manimanjar/vyapar-ai-erp` to Cloudflare Pages:
  - **Build command**: `npm run build` (runs `scripts/generate-version.mjs` first, then `next build` static export)
  - **Output directory**: `out`
  - **Environment variables**: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_APP_URL`.
- `public/_headers` automatically applies strict CSP, `X-Frame-Options: DENY`, and `Permissions-Policy`.
- Pushing a new commit produces a new `buildId`, so already-open clients show the **Update Available** dialog on their next check.

### 4. Android APK (Cloud-Only Build)
- Trigger **Actions → Build Android APK** (`workflow_dispatch`) or push a `v*` tag (e.g., `v1.0.0`) to download `VyaparAI-ERP-v1.0.0-ManiPP.apk` from GitHub Releases / Workflow Artifacts.

---

Developed & Engineered by **Mani PP** • Package ID: `in.manipp.vyaparaierp` • MIT License
