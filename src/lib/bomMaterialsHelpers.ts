/**
 * Phase B11 — Materials Tracker & BOM One-Click Ordering Helpers
 *
 * Pure, unit-tested utilities shared across client UI and Express server:
 * - Canonical quoteScope detection (`labor_only` / `labour_only`)
 * - Penny-exact material subtotal & UK 20% VAT calculations
 * - BOM order lifecycle state machine & tracker stage mapping
 * - Safe delivery window labeling & material input sanitization
 */

import { normalizeQuoteScope } from "./marketplaceContracts.ts";

export const BOM_ORDER_STATUSES = [
  "ordered",
  "ready_for_pickup",
  "out_for_delivery",
  "delivered",
  "collected",
  "cancelled",
] as const;

export type BomOrderStatus = (typeof BOM_ORDER_STATUSES)[number];

export type BomFulfillmentType = "click_and_collect" | "courier_dispatch";

export type BomTrackerStage =
  | "processing"
  | "merchant_ready"
  | "out_for_delivery"
  | "delivered";

export function isLabourOnlyScope(quoteScope?: unknown): boolean {
  return normalizeQuoteScope(quoteScope) === "labor_only";
}

export function roundGbp(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}

export function sanitizeMaterialItemInput(input: {
  name: string;
  quantity?: number;
  unitCost?: number;
  supplier?: string;
}): {
  name: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  supplier?: string;
} | null {
  const name = String(input?.name || "").trim().slice(0, 180);
  if (!name) return null;
  const rawQty = Number(input?.quantity);
  const quantity = Number.isFinite(rawQty) ? Math.max(1, Math.min(10000, Math.round(rawQty))) : 1;
  const rawUnitCost = Number(input?.unitCost);
  const unitCost = Number.isFinite(rawUnitCost) ? roundGbp(Math.max(0, Math.min(100000, rawUnitCost))) : 0;
  const totalCost = roundGbp(quantity * unitCost);
  const supplier = typeof input?.supplier === "string" && input.supplier.trim()
    ? input.supplier.trim().slice(0, 120)
    : undefined;
  return { name, quantity, unitCost, totalCost, supplier };
}

export function computeItemsSubtotal(
  items: Array<{ quantity?: number; unitCost?: number; estimatedUnitPrice?: number; totalCost?: number }>
): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let sum = 0;
  for (const item of items) {
    const qty = Math.max(1, Number(item?.quantity) || 1);
    const unit = Number(item?.unitCost ?? item?.estimatedUnitPrice);
    if (Number.isFinite(unit) && unit >= 0) {
      sum += qty * unit;
    } else if (Number.isFinite(Number(item?.totalCost)) && Number(item?.totalCost) >= 0) {
      sum += Number(item.totalCost);
    }
  }
  return roundGbp(sum);
}

export function computeBomFinancialTotals(subtotalCost: number): {
  subtotalCost: number;
  vatAmount: number;
  totalAmount: number;
} {
  const safeSubtotal = roundGbp(Math.max(0, Number(subtotalCost) || 0));
  const vatAmount = roundGbp(safeSubtotal * 0.2);
  const totalAmount = roundGbp(safeSubtotal + vatAmount);
  return {
    subtotalCost: safeSubtotal,
    vatAmount,
    totalAmount,
  };
}

/**
 * Validates that a client-submitted merchant basketTotal aligns with the
 * itemized BOM subtotal within realistic UK trade discount tolerances
 * (up to 30% trade discount off base trade prices, or +5% rounding/surcharge).
 */
export function isBasketTotalConsistentWithItems(
  basketTotal: number,
  itemsSubtotal: number
): boolean {
  if (!Number.isFinite(basketTotal) || basketTotal <= 0) return false;
  if (!Number.isFinite(itemsSubtotal) || itemsSubtotal <= 0) return true;
  const minAllowed = roundGbp(itemsSubtotal * 0.70);
  const maxAllowed = roundGbp(itemsSubtotal * 1.05) + 0.05;
  return basketTotal >= minAllowed && basketTotal <= maxAllowed;
}

export function resolveScheduledDeliveryLabel(
  deliveryWindow?: string
): string {
  switch (deliveryWindow) {
    case "early_morning_0800":
      return "Tomorrow 08:00 AM";
    case "custom_slot":
      return "Today 12:00 PM (Midday)";
    case "asap_90min":
    default:
      return "ASAP (Within 90 mins)";
  }
}

export function mapBomStatusToTrackerStage(status?: string): BomTrackerStage {
  const normalized = String(status || "").trim().toLowerCase();
  if (normalized === "delivered" || normalized === "collected") return "delivered";
  if (normalized === "out_for_delivery") return "out_for_delivery";
  if (normalized === "ready_for_pickup") return "merchant_ready";
  return "processing";
}

export function formatBomStatusLabel(status?: string): string {
  const normalized = String(status || "").trim().toLowerCase();
  switch (normalized) {
    case "ordered":
      return "Order Processing";
    case "ready_for_pickup":
      return "Ready for Counter Pick";
    case "out_for_delivery":
      return "Out for Delivery";
    case "delivered":
      return "Delivered to Site";
    case "collected":
      return "Collected at Counter";
    case "cancelled":
      return "Cancelled";
    default:
      return "Order Placed";
  }
}

export function isTerminalBomStatus(status?: string): boolean {
  const normalized = String(status || "").trim().toLowerCase();
  return (
    normalized === "delivered" ||
    normalized === "collected" ||
    normalized === "cancelled"
  );
}

/**
 * Returns the exact next valid forward status transitions for a BOM order
 * depending on fulfillment type (`click_and_collect` vs `courier_dispatch`).
 */
export function getAllowedNextBomStatuses(
  currentStatus?: string,
  fulfillmentType: BomFulfillmentType = "click_and_collect"
): BomOrderStatus[] {
  const normalized = String(currentStatus || "ordered").trim().toLowerCase();
  if (isTerminalBomStatus(normalized)) return [];

  if (fulfillmentType === "click_and_collect") {
    switch (normalized) {
      case "draft":
      case "ordered":
        return ["ready_for_pickup", "collected", "cancelled"];
      case "ready_for_pickup":
        return ["collected", "cancelled"];
      default:
        return [];
    }
  }

  // courier_dispatch
  switch (normalized) {
    case "draft":
    case "ordered":
      return ["ready_for_pickup", "out_for_delivery", "cancelled"];
    case "ready_for_pickup":
      return ["out_for_delivery", "delivered", "cancelled"];
    case "out_for_delivery":
      return ["delivered", "cancelled"];
    default:
      return [];
  }
}

export function getNextPrimaryBomAction(
  currentStatus?: string,
  fulfillmentType: BomFulfillmentType = "click_and_collect"
): { status: BomOrderStatus; label: string } | null {
  const normalized = String(currentStatus || "ordered").trim().toLowerCase();
  if (isTerminalBomStatus(normalized)) return null;

  if (fulfillmentType === "click_and_collect") {
    if (normalized === "ordered" || normalized === "draft") {
      return { status: "ready_for_pickup", label: "Mark Ready at Counter" };
    }
    if (normalized === "ready_for_pickup") {
      return { status: "collected", label: "Confirm Collected at Counter" };
    }
    return null;
  }

  if (normalized === "ordered" || normalized === "draft") {
    return { status: "ready_for_pickup", label: "Mark Packed at Merchant" };
  }
  if (normalized === "ready_for_pickup") {
    return { status: "out_for_delivery", label: "Mark Out for Delivery" };
  }
  if (normalized === "out_for_delivery") {
    return { status: "delivered", label: "Confirm Delivered on Site" };
  }
  return null;
}
