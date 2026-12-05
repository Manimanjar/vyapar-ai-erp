import type React from "react";
import {
  AlertTriangle,
  Boxes,
  FileText,
  Receipt,
  ScanLine,
  Settings,
} from "lucide-react";
import type { UserRole } from "@/types/database";

export interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: UserRole[];
}

export const NAV_ITEMS: NavItem[] = [
  {
    href: "/billing/",
    label: "POS Billing",
    icon: Receipt,
    roles: ["owner", "admin", "cashier"],
  },
  {
    href: "/invoices/",
    label: "Invoices",
    icon: FileText,
    roles: ["owner", "admin", "cashier"],
  },
  {
    href: "/inventory/",
    label: "Inventory",
    icon: Boxes,
    roles: ["owner", "admin", "staff"],
  },
  {
    href: "/purchases/scan/",
    label: "Purchase Scan",
    icon: ScanLine,
    roles: ["owner", "admin", "staff"],
  },
  {
    href: "/sync-conflicts/",
    label: "Sync Conflicts",
    icon: AlertTriangle,
    roles: ["owner", "admin", "cashier", "staff", "salesman"],
  },
  {
    href: "/settings/",
    label: "Settings",
    icon: Settings,
    roles: ["owner", "admin", "cashier", "staff", "salesman", "delivery"],
  },
];
