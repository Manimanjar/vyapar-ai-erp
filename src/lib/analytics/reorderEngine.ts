import Decimal from "decimal.js";
import type { InventoryProductSummary } from "@/lib/services/inventoryService";
import type { Party } from "@/types/database";

export interface SaleVelocityInput {
  productId: string;
  qtyBaseSold30d: number;
}

export interface ReorderSuggestion {
  productId: string;
  productName: string;
  sku: string | null;
  packUnit: string;
  conversionFactor: number;
  currentValidBase: number;
  reorderLevelBase: number;
  dailyVelocityBase: number;
  suggestedOrderPacks: number;
  preferredSupplierId: string | null;
  preferredSupplierName: string;
  preferredSupplierPhone: string | null;
}

export interface SupplierPurchaseOrderGroup {
  supplierId: string | null;
  supplierName: string;
  supplierPhone: string | null;
  items: ReorderSuggestion[];
  whatsappUrl: string;
}

export function computeReorderSuggestions(
  inventory: InventoryProductSummary[],
  sales30d: SaleVelocityInput[],
  suppliers: Party[],
  targetDaysCover = 15
): ReorderSuggestion[] {
  const velocityMap = new Map<string, number>();
  for (const s of sales30d) {
    velocityMap.set(
      s.productId,
      (velocityMap.get(s.productId) ?? 0) + Math.max(0, s.qtyBaseSold30d)
    );
  }

  const supplierMap = new Map<string, Party>();
  for (const sup of suppliers) {
    supplierMap.set(sup.id, sup);
  }

  const suggestions: ReorderSuggestion[] = [];

  for (const item of inventory) {
    const sold30 = velocityMap.get(item.product.id) ?? 0;
    const dailyVelocity = new Decimal(sold30)
      .dividedBy(30)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();

    const projectedNeedBase = Math.ceil(dailyVelocity * targetDaysCover);
    const targetStockBase = Math.max(
      item.product.reorder_level_base,
      projectedNeedBase
    );
    const deficitBase = targetStockBase - item.totalValidQtyBase;

    if (deficitBase <= 0 && !item.isLowStock) {
      continue;
    }

    const effectiveDeficit = Math.max(deficitBase, item.product.conversion_factor);
    const suggestedOrderPacks = Math.max(
      1,
      Math.ceil(effectiveDeficit / item.product.conversion_factor)
    );

    const sup = item.product.preferred_supplier_id
      ? supplierMap.get(item.product.preferred_supplier_id) ?? null
      : null;

    suggestions.push({
      productId: item.product.id,
      productName: item.product.name,
      sku: item.product.sku,
      packUnit: item.product.pack_unit,
      conversionFactor: item.product.conversion_factor,
      currentValidBase: item.totalValidQtyBase,
      reorderLevelBase: item.product.reorder_level_base,
      dailyVelocityBase: dailyVelocity,
      suggestedOrderPacks,
      preferredSupplierId: sup?.id ?? null,
      preferredSupplierName: sup?.name ?? "Unassigned Supplier",
      preferredSupplierPhone: sup?.phone ?? null,
    });
  }

  return suggestions;
}

export function groupReorderBySupplier(
  suggestions: ReorderSuggestion[],
  shopName: string
): SupplierPurchaseOrderGroup[] {
  const groups = new Map<string, ReorderSuggestion[]>();

  for (const s of suggestions) {
    const key = s.preferredSupplierId ?? "UNASSIGNED";
    const list = groups.get(key) ?? [];
    list.push(s);
    groups.set(key, list);
  }

  const result: SupplierPurchaseOrderGroup[] = [];

  for (const [, items] of groups.entries()) {
    const first = items[0];
    if (!first) continue;

    const lines = items.map(
      (it, idx) =>
        `${idx + 1}. ${it.productName} — ${it.suggestedOrderPacks} ${it.packUnit}`
    );
    const text = encodeURIComponent(
      `Purchase Order from ${shopName}\n\n${lines.join("\n")}\n\nPlease confirm availability & rates.`
    );
    const digits = (first.preferredSupplierPhone ?? "")
      .replace(/\D/g, "")
      .slice(-10);
    const whatsappUrl =
      digits.length === 10
        ? `https://wa.me/91${digits}?text=${text}`
        : `https://wa.me/?text=${text}`;

    result.push({
      supplierId: first.preferredSupplierId,
      supplierName: first.preferredSupplierName,
      supplierPhone: first.preferredSupplierPhone,
      items,
      whatsappUrl,
    });
  }

  return result;
}

export function exportReorderToCsv(suggestions: ReorderSuggestion[]): string {
  const header =
    "Product,SKU,Current Valid Base,Daily Velocity,Suggested Packs,Pack Unit,Supplier";
  const rows = suggestions.map((s) =>
    [
      `"${s.productName.replace(/"/g, '""')}"`,
      s.sku ?? "",
      s.currentValidBase,
      s.dailyVelocityBase,
      s.suggestedOrderPacks,
      s.packUnit,
      `"${s.preferredSupplierName.replace(/"/g, '""')}"`,
    ].join(",")
  );
  return `${header}\n${rows.join("\n")}\n`;
}
