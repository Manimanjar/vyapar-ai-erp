# Developer Log (DEVLOG)

## 2026-12-03 — v0.1.0 Bootstrap

- **Scaffold**: Bootstrapped `VyaparAI ERP` with Next.js 15 App Router, TypeScript `strict: true`, Tailwind CSS v4, and `lucide-react`.
- **Static Export**: Configured `output: 'export'`, `images: { unoptimized: true }`, and `trailingSlash: true` in `next.config.ts`. Verified no `middleware.ts` or `src/app/api/**` routes exist.
- **Branding & Licensing**: Centralized app metadata in `src/config/brand.ts` and added MIT `LICENSE` for `Mani PP`.
- **Guardrails & CI**: Added `.gitignore`, `.env.example`, `ErrorBoundary`, `src/lib/errors.ts`, and GitHub Actions CI workflow (`.github/workflows/ci.yml`).
