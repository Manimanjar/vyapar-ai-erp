# Changelog

All notable changes to **VyaparAI ERP** by **Mani PP** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-03

### Added
- Initialized Next.js 15 (App Router, TypeScript strict mode) with Tailwind CSS v4 and `lucide-react`.
- Configured `next.config.ts` for offline-capable static export (`output: 'export'`, `images: { unoptimized: true }`, `trailingSlash: true`).
- Excluded `supabase/functions` in `tsconfig.json` to isolate Deno edge functions from Next.js typechecks.
- Added centralized branding in `src/config/brand.ts` (`Mani PP`, `in.manipp.vyaparaierp`, `VyaparAI ERP`).
- Added MIT `LICENSE` credited to `Mani PP` and `"author": "Mani PP"` in `package.json`.
- Added `.gitignore`, `.env.example`, global `ErrorBoundary`, and standardized `src/lib/errors.ts`.
- Added `docs/ARCHITECTURE.md`, `docs/DEVLOG.md`, and `.github/workflows/ci.yml`.
