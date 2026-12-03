import {
  Boxes,
  Camera,
  FileSpreadsheet,
  ShieldCheck,
  Smartphone,
  Truck,
} from "lucide-react";
import {
  APP_NAME,
  APP_TAGLINE,
  APP_VERSION,
  COPYRIGHT,
  DEVELOPER_NAME,
} from "@/config/brand";

const MODULES = [
  {
    name: "Core POS & GST Billing",
    description: "Offline-first invoicing, HSN/SAC tax splits, and thermal receipts.",
    icon: FileSpreadsheet,
  },
  {
    name: "AI Invoice Scanner",
    description: "Automated purchase bill OCR and SKU batch extraction.",
    icon: Camera,
  },
  {
    name: "eOwner Analytics",
    description: "Real-time cashflow, margin, and stock aging insights.",
    icon: ShieldCheck,
  },
  {
    name: "eOrder B2B",
    description: "Field sales order capture with offline sync queue.",
    icon: Boxes,
  },
  {
    name: "eDelivery Dispatch",
    description: "Route-wise challan tracking and proof of delivery.",
    icon: Truck,
  },
  {
    name: "eRetail Storefront",
    description: "Direct-to-customer catalog and UPI order intake.",
    icon: Smartphone,
  },
] as const;

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-between px-6 py-12">
      <section>
        <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-300">
          <span>v{APP_VERSION}</span>
          <span>•</span>
          <span>Static Offline-First Scaffold</span>
        </div>

        <h1 className="text-4xl font-bold tracking-tight text-white sm:text-5xl">
          {APP_NAME}
        </h1>
        <p className="mt-3 max-w-2xl text-lg text-slate-300">{APP_TAGLINE}</p>

        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {MODULES.map((mod) => {
            const Icon = mod.icon;
            return (
              <div
                key={mod.name}
                className="rounded-xl border border-slate-800 bg-slate-900/70 p-5"
              >
                <Icon className="mb-3 h-6 w-6 text-indigo-400" />
                <h2 className="font-semibold text-white">{mod.name}</h2>
                <p className="mt-1 text-sm text-slate-400">{mod.description}</p>
              </div>
            );
          })}
        </div>
      </section>

      <footer className="mt-12 border-t border-slate-800 pt-6 text-xs text-slate-500">
        <p>
          {COPYRIGHT} • Built by {DEVELOPER_NAME}
        </p>
      </footer>
    </main>
  );
}
