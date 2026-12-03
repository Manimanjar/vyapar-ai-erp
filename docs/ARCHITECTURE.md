# VyaparAI ERP Architecture

## 1. 6-in-1 Marg Consolidation Overview

VyaparAI ERP consolidates six core business workflows into a single offline-first static web and Capacitor Android application:

1. **Core POS**: GST-compliant billing, HSN/SAC tax splits, batch/expiry tracking, thermal printing.
2. **AI Scanner**: Camera/upload OCR for purchase invoices, SKU matching, and batch entry.
3. **eOwner**: Real-time owner dashboard for cashflow, receivables, and stock aging.
4. **eOrder**: B2B field sales order capture with offline queue support.
5. **eDelivery**: Route dispatch, challan tracking, and proof-of-delivery capture.
6. **eRetail**: Customer-facing storefront and UPI order intake.

```mermaid
flowchart TD
    subgraph Client["Offline-First Client (Next.js Static Export / Android)"]
        POS["Core POS"]
        SCAN["AI Scanner"]
        OWN["eOwner"]
        ORD["eOrder"]
        DEL["eDelivery"]
        RET["eRetail"]
        DEC["decimal.js Financial Engine"]
        IDB[("IndexedDB Local Store + Outbox")]
    end

    subgraph Sync["Sync & Conflict Resolution"]
        QUEUE["Background Sync Worker"]
        CONF["Sync Conflicts Queue"]
    end

    subgraph Backend["Supabase PostgreSQL + Edge"]
        RPC["ACID PostgreSQL RPCs"]
        RLS["Row-Level Security (RLS)"]
        DB[("PostgreSQL Ledger & Inventory")]
    end

    POS & SCAN & OWN & ORD & DEL & RET --> DEC
    DEC --> IDB
    IDB --> QUEUE
    QUEUE -->|Online| RPC
    RPC -->|Version / Stock Mismatch| CONF
    CONF -->|Manual / Policy Resolution| IDB
    RPC --> RLS --> DB
```

## 2. Offline IndexedDB & Sync Conflicts Flow

- All mutations (invoices, stock adjustments, payments) are written first to **IndexedDB** with a monotonically increasing client sequence and idempotency key.
- When connectivity is available, the sync worker pushes pending outbox entries to Supabase PostgreSQL RPCs.
- If a server-side constraint or version check fails (e.g., concurrent stock depletion), the record is routed to **Sync Conflicts** for deterministic or user-assisted resolution without blocking local POS operations.

## 3. ACID PostgreSQL RPCs

- Inventory deductions, GST ledger postings, and invoice numbering execute inside atomic PostgreSQL `SECURITY DEFINER` / RLS-enforced RPC transactions.
- Partial writes are rolled back automatically on constraint violations.

## 4. Financial Precision (`decimal.js`)

- All currency, GST (CGST/SGST/IGST), discount, and rounding calculations use `decimal.js` rather than IEEE-754 floating-point arithmetic to prevent penny drift.

## 5. Security Model

- **Static Export**: No server-side secrets or Next.js API routes; all client-side env vars are strictly `NEXT_PUBLIC_*`.
- **Supabase RLS**: Every table enforces tenant/organization isolation via Row-Level Security policies.
- **Keystore & Env Hygiene**: `.env*` files, build artifacts, and Android signing keystores (`*.jks`, `*.keystore`) are excluded from version control.
