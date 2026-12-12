/**
 * Phase B11 + Supply Network Phase 1 — Materials Tracker & Smart BOM Helpers
 *
 * Pure, unit-tested utilities shared across client UI and Express server:
 * - Canonical quoteScope detection (`labor_only` / `labour_only`)
 * - Penny-exact material subtotal, UK 20% VAT & All-Inclusive upgrade delta math
 * - 2–3 hour standard merchant prep lead-time & Urgent Priority Prep SLA calculator
 * - Bulky / heavy load detection for Homeowner Self-Collect advisories
 * - BOM order lifecycle state machine & tracker stage mapping
 * - Safe delivery window labeling & material input sanitization
 */

import { normalizeQuoteScope } from "./marketplaceContracts.ts";

export const BOM_ORDER_STATUSES = [
  "showroom_visit_pending",
  "ordered",
  "merchant_preparing",
  "ready_for_pickup",
  "out_for_delivery",
  "delivered",
  "collected",
  "self_purchased",
  "cancelled",
] as const;

export type BomOrderStatus = (typeof BOM_ORDER_STATUSES)[number];

export const BOM_FULFILLMENT_TYPES = [
  "click_and_collect",
  "homeowner_collect",
  "trader_collect",
  "courier_dispatch",
  "merchant_fleet",
] as const;

export type BomFulfillmentType = (typeof BOM_FULFILLMENT_TYPES)[number];

export type BomPrepUrgency = "standard" | "urgent";

export type BomItemClass = "technical_locked" | "homeowner_finish_allowance";

export type BomItemSelectionStatus =
  | "confirmed"
  | "selection_required"
  | "homeowner_edited"
  | "spec_approved"
  | "spec_flagged";

export type BomApprovalStatus =
  | "draft"
  | "homeowner_review"
  | "trader_spec_check"
  | "approved"
  | "changes_requested";

export type BomTrackerStage =
  | "processing"
  | "merchant_ready"
  | "out_for_delivery"
  | "delivered";

export function isLabourOnlyScope(quoteScope?: unknown): boolean {
  return normalizeQuoteScope(quoteScope) === "labor_only";
}

export function isAllInclusiveScopeValue(quoteScope?: unknown): boolean {
  const raw = String(quoteScope || "").trim().toLowerCase();
  return [
    "full_project",
    "materials_included",
    "complete_package",
    "full_package",
    "all_inclusive",
  ].includes(raw);
}

export function roundGbp(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}

export function isSelfCollectFulfillment(fulfillmentType?: string): boolean {
  const normalized = String(fulfillmentType || "").trim().toLowerCase();
  return (
    normalized === "click_and_collect" ||
    normalized === "homeowner_collect" ||
    normalized === "trader_collect"
  );
}

export function isDeliveryFulfillment(fulfillmentType?: string): boolean {
  const normalized = String(fulfillmentType || "").trim().toLowerCase();
  return normalized === "courier_dispatch" || normalized === "merchant_fleet";
}

export function normalizeBomFulfillmentType(raw?: unknown): BomFulfillmentType {
  const value = String(raw || "").trim().toLowerCase();
  if (
    value === "homeowner_collect" ||
    value === "trader_collect" ||
    value === "courier_dispatch" ||
    value === "merchant_fleet" ||
    value === "click_and_collect"
  ) {
    return value;
  }
  return "click_and_collect";
}

export function formatFulfillmentModeLabel(fulfillmentType?: string): string {
  switch (String(fulfillmentType || "").trim().toLowerCase()) {
    case "homeowner_collect":
      return "Homeowner Click & Collect";
    case "trader_collect":
      return "Tradesperson Click & Collect";
    case "courier_dispatch":
      return "AnyTrader Courier Delivery (Cat 84)";
    case "merchant_fleet":
      return "Merchant Fleet / Direct Delivery";
    case "click_and_collect":
    default:
      return "Click & Collect (Trade Counter)";
  }
}

export interface MerchantPrepWindowResult {
  prepUrgency: BomPrepUrgency;
  prepWindowMinMinutes: number;
  prepWindowMaxMinutes: number;
  estimatedReadyByIso: string;
  prepWindowLabel: string;
  doNotTravelNotice: string;
}

/**
 * Computes realistic upfront merchant preparation windows:
 * - Standard: 2–3 hours (120–180 mins) so busy branches have time to pick & pack
 * - Urgent: 30–60 minutes priority prep with urgent merchant alert
 */
export function computeMerchantPrepWindow(
  urgency: BomPrepUrgency = "standard",
  now: Date = new Date(),
  customStandardMinMinutes = 120,
  customStandardMaxMinutes = 180
): MerchantPrepWindowResult {
  const isUrgent = urgency === "urgent";
  const minMinutes = isUrgent ? 30 : Math.max(60, Math.min(360, Math.round(customStandardMinMinutes)));
  const maxMinutes = isUrgent
    ? 60
    : Math.max(minMinutes, Math.min(480, Math.round(customStandardMaxMinutes)));
  const etaDate = new Date(now.getTime() + maxMinutes * 60 * 1000);
  const etaTimeLabel = etaDate.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  if (isUrgent) {
    return {
      prepUrgency: "urgent",
      prepWindowMinMinutes: minMinutes,
      prepWindowMaxMinutes: maxMinutes,
      estimatedReadyByIso: etaDate.toISOString(),
      prepWindowLabel: "Urgently Required · Priority Prep (30–60 mins)",
      doNotTravelNotice: `Marked URGENT — merchant notified for priority packing. Please wait for Ready confirmation (target update by ${etaTimeLabel}) before travelling.`,
    };
  }

  const minHours = Math.round((minMinutes / 60) * 10) / 10;
  const maxHours = Math.round((maxMinutes / 60) * 10) / 10;
  return {
    prepUrgency: "standard",
    prepWindowMinMinutes: minMinutes,
    prepWindowMaxMinutes: maxMinutes,
    estimatedReadyByIso: etaDate.toISOString(),
    prepWindowLabel: `Standard Merchant Prep (${minHours}–${maxHours} hours)`,
    doNotTravelNotice: `Merchant notified — please do NOT travel to the branch yet. Allow ${minHours}–${maxHours} hours for packing; you will receive an update by ${etaTimeLabel} once ready.`,
  };
}

export function isPrepSlaOverdue(
  order: { status?: string; estimatedReadyByIso?: string | null },
  now: Date = new Date()
): boolean {
  const st = String(order?.status || "").trim().toLowerCase();
  if (st !== "ordered" && st !== "merchant_preparing") return false;
  if (!order?.estimatedReadyByIso) return false;
  const etaMs = Date.parse(order.estimatedReadyByIso);
  if (!Number.isFinite(etaMs)) return false;
  return now.getTime() > etaMs;
}

export interface BulkyLoadAdvisory {
  isBulky: boolean;
  reasons: string[];
  recommendedVehicle: "car_ok" | "estate_or_small_van" | "swb_or_luton_van" | "merchant_fleet_crane";
  warningMessage: string | null;
}

const BULKY_KEYWORD_RULES: Array<{ pattern: RegExp; reason: string; severity: number }> = [
  { pattern: /\b(pallet|bulk bag|tonne|ton bag|ready[- ]?mix|scaffolding)\b/i, reason: "Palletised or tonne-scale bulk load", severity: 3 },
  { pattern: /\b(plasterboard|osb|plywood|mdf|sheet|2\.4m|2400mm|worktop|countertop|bath\b|bathtub|shower enclosure|boiler|bi-?fold|patio door)\b/i, reason: "Oversized sheet/appliance item (2m+ length or bulky frame)", severity: 2 },
  { pattern: /\b(25\s?kg|20\s?kg|cement|sand|ballast|postcrete|brick|block|slab|paving|tile adhesive|levelling compound|porcelain tile)\b/i, reason: "Heavy bagged aggregates, adhesive, or masonry", severity: 2 },
  { pattern: /\b(radiator|timber|joist|batten|copper pipe|soil pipe|gutter|length|3m|3000mm|fence panel|decking)\b/i, reason: "Long rigid lengths (pipes, timber, or radiators)", severity: 1 },
];

/**
 * Detects heavy or oversized materials so homeowners selecting Self-Collect get a
 * clear vehicle advisory before committing to pick up in a passenger car.
 */
export function detectBulkyBomItems(
  items: Array<{ name?: string; quantity?: number; unit?: string; category?: string }>
): BulkyLoadAdvisory {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      isBulky: false,
      reasons: [],
      recommendedVehicle: "car_ok",
      warningMessage: null,
    };
  }

  const reasons = new Set<string>();
  let maxSeverity = 0;
  let totalUnits = 0;

  for (const item of items) {
    const text = `${item?.name || ""} ${item?.unit || ""} ${item?.category || ""}`;
    const qty = Math.max(1, Number(item?.quantity) || 1);
    totalUnits += qty;

    for (const rule of BULKY_KEYWORD_RULES) {
      if (rule.pattern.test(text)) {
        reasons.add(rule.reason);
        if (rule.severity > maxSeverity) maxSeverity = rule.severity;
      }
    }
    if (qty >= 10 && /(bag|box|sheet|board|panel|tile|slab|length)/i.test(text)) {
      reasons.add(`High quantity of heavy/bulky units (${qty}× ${item?.name || "items"})`);
      if (maxSeverity < 2) maxSeverity = 2;
    }
  }

  if (totalUnits >= 25 && maxSeverity === 0) {
    reasons.add(`Large multi-item basket (${totalUnits} total units)`);
    maxSeverity = 1;
  }

  if (maxSeverity === 0) {
    return {
      isBulky: false,
      reasons: [],
      recommendedVehicle: "car_ok",
      warningMessage: null,
    };
  }

  const reasonList = Array.from(reasons);
  if (maxSeverity >= 3) {
    return {
      isBulky: true,
      reasons: reasonList,
      recommendedVehicle: "merchant_fleet_crane",
      warningMessage:
        "Heavy palletised/bulk items detected — Merchant Fleet or Tail-Lift Van delivery strongly recommended over passenger car collection.",
    };
  }
  if (maxSeverity === 2) {
    return {
      isBulky: true,
      reasons: reasonList,
      recommendedVehicle: "swb_or_luton_van",
      warningMessage:
        "Contains oversized or heavy trade items (sheets, bags, or appliances) — van recommended, or switch to AnyTrader Courier Delivery.",
    };
  }
  return {
    isBulky: true,
    reasons: reasonList,
    recommendedVehicle: "estate_or_small_van",
    warningMessage:
      "Contains long lengths or multiple packs — estate car with folded seats, roof rack, or small van recommended.",
  };
}

export interface UpgradeDeltaResult {
  quoteScopeNormalized: "all_inclusive" | "labor_only";
  allowanceTotalGbp: number;
  actualPaidGbp: number;
  upgradeDeltaGbp: number;
  allowanceCreditGbp: number;
  excludeFromTraderInvoice: boolean;
}

/**
 * Computes fair All-Inclusive upgrade deltas & Labour-Only self-purchase exclusion
 * so homeowners are NEVER double-billed when paying a merchant/showroom directly.
 */
export function computeAllInclusiveUpgradeDelta(params: {
  allowanceTotalGbp: number;
  actualPaidGbp: number;
  quoteScope?: string;
}): UpgradeDeltaResult {
  const allowance = roundGbp(Math.max(0, Number(params.allowanceTotalGbp) || 0));
  const actual = roundGbp(Math.max(0, Number(params.actualPaidGbp) || 0));
  const allInclusive = isAllInclusiveScopeValue(params.quoteScope);

  if (allInclusive) {
    const upgradeDeltaGbp = roundGbp(Math.max(0, actual - allowance));
    const allowanceCreditGbp = roundGbp(Math.min(allowance, actual));
    return {
      quoteScopeNormalized: "all_inclusive",
      allowanceTotalGbp: allowance,
      actualPaidGbp: actual,
      upgradeDeltaGbp,
      allowanceCreditGbp,
      excludeFromTraderInvoice: true,
    };
  }

  return {
    quoteScopeNormalized: "labor_only",
    allowanceTotalGbp: allowance,
    actualPaidGbp: actual,
    upgradeDeltaGbp: 0,
    allowanceCreditGbp: 0,
    excludeFromTraderInvoice: true,
  };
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
  if (
    normalized === "delivered" ||
    normalized === "collected" ||
    normalized === "self_purchased"
  ) {
    return "delivered";
  }
  if (normalized === "out_for_delivery") return "out_for_delivery";
  if (normalized === "ready_for_pickup") return "merchant_ready";
  return "processing";
}

export function formatBomStatusLabel(status?: string): string {
  const normalized = String(status || "").trim().toLowerCase();
  switch (normalized) {
    case "showroom_visit_pending":
      return "Showroom Visit Pending";
    case "ordered":
      return "Sent to Merchant (Preparing)";
    case "merchant_preparing":
      return "Merchant Packing Order";
    case "ready_for_pickup":
      return "Ready for Counter Pick";
    case "out_for_delivery":
      return "Out for Delivery";
    case "delivered":
      return "Delivered to Site";
    case "collected":
      return "Collected at Counter";
    case "self_purchased":
      return "Self-Purchased In-Store";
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
    normalized === "self_purchased" ||
    normalized === "cancelled"
  );
}

/**
 * Returns the exact next valid forward status transitions for a BOM order
 * depending on fulfillment type (self-collect vs delivery).
 */
export function getAllowedNextBomStatuses(
  currentStatus?: string,
  fulfillmentType: BomFulfillmentType = "click_and_collect"
): BomOrderStatus[] {
  const normalized = String(currentStatus || "ordered").trim().toLowerCase();
  if (isTerminalBomStatus(normalized)) return [];

  if (normalized === "showroom_visit_pending") {
    return ["ordered", "self_purchased", "cancelled"];
  }

  if (isSelfCollectFulfillment(fulfillmentType)) {
    switch (normalized) {
      case "draft":
      case "ordered":
        return ["ready_for_pickup", "collected", "cancelled"];
      case "merchant_preparing":
        return ["ready_for_pickup", "collected", "cancelled"];
      case "ready_for_pickup":
        return ["collected", "cancelled"];
      default:
        return [];
    }
  }

  // courier_dispatch or merchant_fleet
  switch (normalized) {
    case "draft":
    case "ordered":
      return ["ready_for_pickup", "out_for_delivery", "cancelled"];
    case "merchant_preparing":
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

  if (normalized === "showroom_visit_pending") {
    return { status: "self_purchased", label: "Confirm Purchased In-Store" };
  }

  if (isSelfCollectFulfillment(fulfillmentType)) {
    if (normalized === "ordered" || normalized === "draft" || normalized === "merchant_preparing") {
      return { status: "ready_for_pickup", label: "Mark Ready at Counter" };
    }
    if (normalized === "ready_for_pickup") {
      return { status: "collected", label: "Confirm Collected at Counter" };
    }
    return null;
  }

  if (normalized === "ordered" || normalized === "draft" || normalized === "merchant_preparing") {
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
