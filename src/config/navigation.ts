import type React from "react";
import { AlertTriangle, Settings } from "lucide-react";
import type { UserRole } from "@/types/database";

export interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: UserRole[];
}

export const NAV_ITEMS: NavItem[] = [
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
