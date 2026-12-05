# VyaparAI ERP

![Engineered by Mani PP](https://img.shields.io/badge/Engineered%20by-Mani%20PP-4f46e5?style=for-the-badge)
![Version](https://img.shields.io/badge/Version-1.0.0-10b981?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-slate?style=for-the-badge)

**Offline-First GST Billing, Inventory & Business OS** — built on Next.js 15 Static Export, Dexie IndexedDB, Supabase PostgreSQL (ACID RPCs + RLS), and Capacitor Android.

---

## 6-in-1 Marg Consolidation Matrix

| Module | Route | Roles | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **Core POS & Invoices** | `/billing`, `/invoices`, `/invoice` | `owner`, `admin`, `cashier` | Offline-first billing, FEFO batch auto-pick, Split Pay, Credit Notes |
| **Smart FEFO Inventory** | `/inventory` | `owner`, `admin`, `staff` | Packs + Loose units, expired-batch lock, CSV bulk import/export |
| **AI Purchase Scanner** | `/purchases/scan` | `owner`, `admin`, `staff` | Encrypted BYOK Vision OCR, low-confidence grid, ₹0 Manual Entry |
| **eOwner & Insights** | `/dashboard`, `/insights`, `/khata`, `/reports` | `owner`, `admin` | Live KPIs, 7-day chart, WhatsApp UPI Khata, Reorder POs, GSTR-1 |
| **eOrder (Field Sales)** | `/field/orders` | `owner`, `admin`, `salesman` | Offline field booking, GPS check-in, 1-click Convert to POS Bill |
| **eDelivery & eRetail** | `/field/deliveries`, `/catalog` | `delivery` / Public | Route POD (photo + signature), public B2B catalog storefront |

---

## Barcode & Wireless Thermal Printing

- **Camera Scanner**: `html5-qrcode` supports EAN-13, EAN-8, UPC-A/E, Code-128, Code-39, and QR codes with torch & camera switching.
- **USB / Bluetooth Counter Gun**: Global keyboard-wedge listener (`useBarcodeScanner`) automatically adds scanned items to the POS cart.
- **58mm / 80mm ESC/POS Printing**: Web Bluetooth (`printEscPosOverBluetooth`) with native UPI QR codes, Wi-Fi/System `@media print` (`ThermalReceipt`), and A4 GST Tax Invoice PDFs (`jspdf`).

---

## Security Overview

- **Zero-Trust RLS & Immutability**: PostgreSQL triggers block tampering on `invoices`, `invoice_items`, `credit_notes`, `ledger_entries`, and `audit_logs`, and prevent non-owner role escalation on `users_roles`.
- **Frozen Invoice Snapshots**: Every posted invoice freezes `shop_snapshot` at billing time.
- **Encrypted BYOK AI Vault**: Custom AI keys are encrypted via `AES-GCM` (`APP_ENCRYPTION_KEY`) in `manage-ai-config` with strict HTTPS + private-IP SSRF blocking.
- **Device Privacy**: Optional 4-digit salted SHA-256 PIN lock + full IndexedDB/Storage wipe on logout.

---

## BYOK AI Key Setup (₹0 Free Tier)

1. Obtain a free API key from **Google AI Studio (Gemini)** or **OpenRouter** (free models).
2. Open **Settings → AI Config** inside VyaparAI ERP, choose your preset, paste the key, and save.
3. No key? Use **Manual Purchase Entry (₹0)** or **CSV Bulk Import** completely free and offline.

---

## Deployment Guide

### 1. Supabase Setup
Run the 4 SQL migrations in order in the Supabase SQL Editor:
1. `supabase/migrations/0001_core_schema.sql`
2. `supabase/migrations/0002_rls_and_rpcs.sql`
3. `supabase/migrations/0003_security_and_settings.sql`
4. `supabase/migrations/0004_team_storage_and_stock_rpc.sql`

Deploy Edge Functions & set `APP_ENCRYPTION_KEY`:
```bash
supabase secrets set APP_ENCRYPTION_KEY="your-strong-random-32-char-secret"
supabase functions deploy manage-ai-config
supabase functions deploy scan-bill
```

### 2. Cloudflare Pages (Static Export)
- **Build command**: `npm run build`
- **Output directory**: `out`
- **Environment variables**: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_APP_URL`
- Security headers in `public/_headers` are applied automatically.

### 3. Cloud Android APK Download
- Trigger `.github/workflows/build-android.yml` via **Actions → Build Android APK → Run workflow** (or push a `v*` tag).
- Download `VyaparAI-ERP-v1.0.0-ManiPP.apk` from the workflow artifacts or GitHub Releases.

---

**VyaparAI ERP v1.0.0** • Developed & Engineered by **Mani PP** • MIT License
