import type React from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Boxes,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  LayoutDashboard,
  Receipt,
  ScanLine,
  Settings,
  Truck,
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
    href: "/dashboard/",
    label: "Dashboard",
    icon: LayoutDashboard,
    roles: ["owner", "admin"],
  },
  {
    href: "/billing/",
    label: "POS Billing",
    icon: Receipt,
    roles: ["owner", "admin", "cashier", "salesman"],
  },
  {
    href: "/invoices/",
    label: "Invoices",
    icon: FileText,
    roles: ["owner", "admin", "cashier", "salesman"],
  },
  {
    href: "/khata/",
    label: "Smart Khata",
    icon: BookOpen,
    roles: ["owner", "admin", "cashier", "salesman"],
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
    href: "/field/orders/",
    label: "eOrder (Field)",
    icon: ClipboardList,
    roles: ["owner", "admin", "salesman"],
  },
  {
    href: "/field/deliveries/",
    label: "eDelivery",
    icon: Truck,
    roles: ["owner", "admin", "delivery"],
  },
  {
    href: "/insights/",
    label: "Insights & AI",
    icon: BarChart3,
    roles: ["owner", "admin"],
  },
  {
    href: "/reports/",
    label: "GST & Backup",
    icon: FileSpreadsheet,
    roles: ["owner", "admin"],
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

/** Default landing route for each role after authentication. */
export function getRoleLandingPath(role: UserRole | null | undefined): string {
  switch (role) {
    case "owner":
    case "admin":
      return "/dashboard/";
    case "cashier":
      return "/billing/";
    case "staff":
      return "/inventory/";
    case "salesman":
      return "/field/orders/";
    case "delivery":
      return "/field/deliveries/";
    default:
      return "/settings/";
  }
}
