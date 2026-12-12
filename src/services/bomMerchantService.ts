import { auth, db, collection, doc, setDoc, getDoc, updateDoc, serverTimestamp, query, where, onSnapshot } from "@/src/firebase";
import { calculateMaterialMerchantAffiliateCommission, MaterialMerchantAffiliateBreakdown } from "./stripeIntegrationService";
import { getApiUrl } from "@/src/lib/apiUrl";

import type {
  BomFulfillmentType,
  BomItemClass,
  BomItemSelectionStatus,
  BomOrderStatus,
  BomPrepUrgency,
  BulkyLoadAdvisory,
} from "@/src/lib/bomMaterialsHelpers";

export interface BOMItemVariantSelection {
  colourOrFinish?: string;
  sizeOrDimension?: string;
  brandOrRange?: string;
  skuOrCode?: string;
  productUrl?: string;
  notes?: string;
}

export interface BOMItem {
  id: string;
  name: string;
  sku?: string;
  category: "Plumbing & Heating" | "Electrical" | "Building & Timber" | "Fixings & Consumables" | "Tiling & Flooring" | "Decorating" | "Tools & PPE" | "General";
  quantity: number;
  unit: string; // "units" | "lengths (2m)" | "packs" | "tubs (20kg)" | "rolls" | "meters" | "boxes"
  unitCost: number; // Trade price
  retailCost: number; // Retail price
  totalCost: number;
  suggestedSupplier: string;
  compatibilityNotes?: string;
  technicalConstraints?: string;
  stockStatus: "in_stock_1hr" | "in_stock_today" | "next_day_delivery" | "low_stock";
  isPassportComponent?: boolean;
  // Phase 1 Collaborative BOM & Category-Specific Fields
  itemClass?: BomItemClass;
  selectionStatus?: BomItemSelectionStatus;
  allowanceBudgetGbp?: number;
  selectedVariant?: BOMItemVariantSelection;
  neededByDate?: string;
  supplyGroup?: "phase_1_rough_in" | "phase_2_finishes" | "variation_addon";
  selfSuppliedByHomeowner?: boolean;
  specFlagReason?: string | null;
  vehicleRegOrModel?: string;
  customDimensions?: string;
  hireStartDate?: string;
  hireEndDate?: string;
}

export interface MerchantBranch {
  name: string;
  brand: string;
  address: string;
  distanceMiles: number;
  openHours: string;
  clickAndCollectSpeed: string;
  phone: string;
}

export interface MerchantQuoteComparison {
  merchantId?: string;
  isPartnerMerchant?: boolean;
  assistMode?: "partner_live" | "self_purchase_assist";
  accuracyScore?: number;
  completedOrders?: number;
  prepWindowLabel?: string;
  supportsUrgentPrep?: boolean;
  merchantName: string;
  brand: string;
  logoColor: string;
  badge: string;
  distanceMiles: number;
  branchAddress: string;
  openHours: string;
  basketTotal: number;
  retailTotal: number;
  tradeSavingsAmount: number;
  tradeSavingsPercent: number;
  inStockCount: number;
  totalItems: number;
  pickSpeed: string;
  affiliateBreakdown: MaterialMerchantAffiliateBreakdown;
  isBestPrice?: boolean;
  isClosest?: boolean;
  isSpecialistPick?: boolean;
  specialistBadgeText?: string;
}

export interface CourierDispatchDetails {
  vanType: "small_van" | "swb_transit" | "lwb_luton";
  vanTypeLabel: string;
  deliveryWindow: "asap_90min" | "early_morning_0800" | "custom_slot";
  scheduledTime: string;
  pickupBranch: string;
  pickupAddress: string;
  deliveryAddress: string;
  estimatedDistanceMiles: number;
  courierFee: number;
  platformCommission: number;
  driverPayout: number;
  status:
    | "held_until_ready"
    | "searching_driver"
    | "driver_assigned"
    | "picked_up"
    | "unassigned"
    | "assigned"
    | "at_merchant"
    | "in_transit"
    | "delivered";
  dispatchHoldState?: "held_until_ready" | "published";
  linkedCourierJobId?: string;
  publishedAt?: string;
  pickedUpAt?: string;
  deliveredAt?: string;
  podPhotoUrl?: string | null;
  bayReference?: string;
  driverId?: string;
  driverName?: string;
  driverPhone?: string;
  vehiclePlate?: string;
  trackingCode?: string;
  notes?: string;
}

export interface BOMOrderRecord {
  id: string;
  jobId: string;
  jobTitle: string;
  tradespersonId: string;
  tradespersonName?: string;
  homeownerId?: string;
  homeownerName?: string;
  propertyId?: string;
  orderSequence?: number;
  phaseLabel?: string;
  neededByDate?: string | null;
  items: BOMItem[];
  itemCount: number;
  selectedMerchant: string;
  merchantBranch?: string;
  subtotalCost: number;
  allowanceTotalGbp?: number;
  tradeDiscountAmount: number;
  vatAmount: number;
  totalAmount: number;
  affiliateCommissionEarned: number;
  fulfillmentType: BomFulfillmentType;
  authorizedCollectorRole?: "homeowner" | "tradesperson" | "delegate";
  authorizedCollectorName?: string;
  collectorDelegateName?: string | null;
  handoverPin?: string;
  pickupReferenceCode: string;
  pickupBarcode: string;
  visitPassCode?: string;
  showroomTechnicalRules?: string[];
  showroomNotes?: string | null;
  prepUrgency?: BomPrepUrgency;
  urgentReason?: string | null;
  urgentMerchantAlertQueued?: boolean;
  prepWindowMinMinutes?: number;
  prepWindowMaxMinutes?: number;
  estimatedReadyByIso?: string | null;
  prepWindowLabel?: string;
  doNotTravelUntilReady?: boolean;
  doNotTravelNotice?: string;
  bulkyLoadAdvisory?: BulkyLoadAdvisory;
  paidDirectlyInStore?: boolean;
  actualAmountPaidGbp?: number;
  receiptReference?: string | null;
  receiptUrl?: string | null;
  chosenVariantsSummary?: string | null;
  upgradeDeltaGbp?: number;
  upgradeDeltaPaid?: boolean;
  upgradeDeltaPaidAt?: string | null;
  allowanceCreditGbp?: number;
  onSiteConfirmed?: boolean;
  onSiteConfirmedAt?: string | null;
  onSiteNote?: string | null;
  // Phase 2 Stripe Escrow, Inspection Window & Fair Line-Item Settlement Fields
  bomOrderPaid?: boolean;
  paidAmountGbp?: number;
  paidAt?: string | null;
  paidByUid?: string | null;
  paidByRole?: string | null;
  vatInvoiceRecipientName?: string | null;
  vatInvoiceRecipientRole?: string | null;
  escrowStatus?:
    | "unfunded"
    | "held_in_escrow"
    | "inspection_window"
    | "partial_hold"
    | "released"
    | "refunded";
  settlementStatus?: string;
  inspectionWindowStartsAt?: string | null;
  inspectionWindowEndsAt?: string | null;
  inspectionConfirmedAt?: string | null;
  heldAmountGbp?: number;
  undisputedReleaseAmountGbp?: number;
  releasedAmountGbp?: number;
  refundedAmountGbp?: number;
  openDisputeCount?: number;
  hasCatastrophicHold?: boolean;
  // Phase 3 Partner Merchant Fulfillment, Substitute Proposal & Connect Payout Fields
  merchantId?: string | null;
  isPartnerMerchant?: boolean;
  bayReference?: string | null;
  merchantNotes?: string | null;
  merchantPayoutStatus?: string | null;
  merchantStripeTransferId?: string | null;
  pendingSubstitute?: {
    id: string;
    originalItemId: string;
    originalItemName: string;
    proposedName: string;
    proposedSku: string;
    unitPriceDeltaGbp: number;
    reason: string;
    proposedAt: string;
    status: "pending" | "approved" | "declined";
    respondedAt?: string | null;
    responseNote?: string | null;
  } | null;
  partialReadySummary?: {
    readyItemIds: string[];
    backorderedItemIds: string[];
    backorderEtaNote?: string;
    updatedAt: string;
  } | null;
  // Phase 4 Mid-Job Urgent Variation & Post-Job Leftovers
  isUrgentVariation?: boolean;
  variationReason?: string | null;
  variationApprovalStatus?: string | null;
  leftovers?: Array<{
    id: string;
    itemId?: string | null;
    itemName: string;
    sku?: string | null;
    leftoverQuantity: number;
    unit: string;
    unitCost: number;
    estimatedValueGbp: number;
    disposition: "return_requested" | "stored_as_spare";
    returnStatus?: string | null;
    storageLocation?: string | null;
    notes?: string | null;
    recordedAt: string;
  }>;
  courierDetails?: CourierDispatchDetails;
  vatInvoiceNumber: string;
  paymentSource: "homeowner_materials_escrow" | "trader_trade_credit" | "stripe_card";
  status: "draft" | BomOrderStatus;
  propertyPassportSynced: boolean;
  syncedComponentsCount?: number;
  courierDispatchWarning?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BomLineDisputeRecord {
  id: string;
  orderId: string;
  jobId?: string | null;
  homeownerId?: string | null;
  tradespersonId?: string | null;
  merchantName: string;
  raisedByUid: string;
  itemId?: string | null;
  itemName: string;
  affectedQuantity: number;
  reason: "wrong_item" | "damaged" | "missing_qty" | "not_delivered" | "catastrophic_defect";
  description: string;
  photoProofUrl?: string | null;
  holdType: "line_item_partial" | "full_order";
  disputedAmountGbp: number;
  isMicroDispute: boolean;
  microDisputeThresholdGbp: number;
  recommendedActions: Array<"refund_without_return" | "free_replacement" | "dismiss_and_release">;
  status: "open" | "resolved";
  resolution?: "refund_without_return" | "free_replacement" | "dismiss_and_release" | null;
  resolutionNote?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BomSettlementConfigClient {
  microDisputeThresholdGbp: number;
  inspectionWindowHours: number;
  preStartReadinessHours: number;
  autoReleaseEnabled: boolean;
  defaultSupplierCommissionRate: number;
  updatedAt?: string;
  updatedBy?: string;
}

/**
 * Default Trade Merchants Catalog & Specialist Categories
 */
export const TRADE_MERCHANTS = [
  {
    name: "Screwfix Trade",
    brand: "Screwfix" as const,
    logoColor: "bg-blue-600",
    badge: "1-Min Counter Pick",
    defaultDistance: 0.8,
    branchName: "Screwfix Trade Counter (Central Branch)",
    address: "Unit 3 Trade Park, Station Road",
    openHours: "Mon-Fri 06:30 - 20:00 • Sat 07:00 - 18:00",
    pickSpeed: "Ready in 1 min",
    discountRate: 0.08,
    specialistFor: ["Fixings & Consumables", "Electrical", "Plumbing & Heating", "Tools & PPE"]
  },
  {
    name: "Toolstation",
    brand: "Toolstation" as const,
    logoColor: "bg-red-600",
    badge: "Lowest Consumables Price",
    defaultDistance: 1.2,
    branchName: "Toolstation Trade Counter",
    address: "Unit 8 Industrial Estate, High Way",
    openHours: "Mon-Fri 07:00 - 19:00 • Sat 07:00 - 17:00",
    pickSpeed: "Ready in 5 mins",
    discountRate: 0.09,
    specialistFor: ["Fixings & Consumables", "Decorating", "Plumbing & Heating"]
  },
  {
    name: "Travis Perkins",
    brand: "Travis Perkins" as const,
    logoColor: "bg-amber-600",
    badge: "Timber & Heavy Building Specialist",
    defaultDistance: 1.9,
    branchName: "Travis Perkins Builders Merchant",
    address: "West Wharf Way, Trade Central",
    openHours: "Mon-Fri 07:00 - 17:00 • Sat 08:00 - 12:00",
    pickSpeed: "Ready in 15 mins (Yard Ready)",
    discountRate: 0.12,
    specialistFor: ["Building & Timber", "Tiling & Flooring"]
  },
  {
    name: "City Plumbing",
    brand: "City Plumbing" as const,
    logoColor: "bg-emerald-700",
    badge: "Boiler & Heating Parts Specialist",
    defaultDistance: 2.1,
    branchName: "City Plumbing Supplies & PTS",
    address: "Plumbing Hub, 14 Commerce Rd",
    openHours: "Mon-Fri 07:00 - 17:00 • Sat 08:00 - 12:00",
    pickSpeed: "Ready in 10 mins",
    discountRate: 0.14,
    specialistFor: ["Plumbing & Heating"]
  },
  {
    name: "B&Q TradePoint",
    brand: "B&Q TradePoint" as const,
    logoColor: "bg-orange-600",
    badge: "Open 7 Days & Late Evenings",
    defaultDistance: 2.4,
    branchName: "B&Q TradePoint Hub",
    address: "Retail Park, Junction 4",
    openHours: "Mon-Sat 07:00 - 20:00 • Sun 10:00 - 16:00",
    pickSpeed: "Ready in 15 mins",
    discountRate: 0.07,
    specialistFor: ["Decorating", "Tiling & Flooring", "Building & Timber"]
  },
  {
    name: "Jewson",
    brand: "Jewson" as const,
    logoColor: "bg-blue-800",
    badge: "Aggregates & Sheet Materials",
    defaultDistance: 3.1,
    branchName: "Jewson Builders Merchant",
    address: "Docklands Yard, Pier 5",
    openHours: "Mon-Fri 07:00 - 17:00",
    pickSpeed: "Ready in 20 mins",
    discountRate: 0.11,
    specialistFor: ["Building & Timber"]
  }
];

/**
 * Step 1: AI Bill of Materials (BOM) Extraction
 * Calls server endpoint or uses smart domain-specific UK trade fallback
 */
export async function extractBillOfMaterials(params: {
  jobTitle?: string;
  category?: string;
  description?: string;
  quoteMessage?: string;
  quoteMaterialList?: string[];
  propertyPassportSpecs?: {
    boilerBrand?: string;
    boilerModel?: string;
    boilerAge?: string;
    roofCondition?: string;
    epcRating?: string;
    componentRegistry?: any;
    address?: any;
  };
}): Promise<BOMItem[]> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken();
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(getApiUrl("/api/job/extract-bom"), {
      method: "POST",
      headers,
      body: JSON.stringify(params)
    });

    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data.items) && data.items.length > 0) {
        return data.items.map((item: any, idx: number) => ({
          id: item.id || `bom_ai_${Date.now()}_${idx}`,
          name: item.name || item.item || "Standard Material",
          sku: item.sku || `SKU-${Math.floor(100000 + Math.random() * 900000)}`,
          category: item.category || inferBOMCategory(item.name || params.category),
          quantity: Math.max(1, parseInt(item.quantity) || 1),
          unit: item.unit || "units",
          unitCost: parseFloat(item.unitCost) || 18.50,
          retailCost: parseFloat(item.retailCost) || (parseFloat(item.unitCost) ? parseFloat(item.unitCost) * 1.25 : 24.00),
          totalCost: (parseFloat(item.unitCost) || 18.50) * (Math.max(1, parseInt(item.quantity) || 1)),
          suggestedSupplier: item.suggestedSupplier || "Screwfix Trade",
          compatibilityNotes: item.compatibilityNotes || (params.propertyPassportSpecs?.boilerModel ? `Compatible with ${params.propertyPassportSpecs.boilerBrand || ''} ${params.propertyPassportSpecs.boilerModel}` : undefined),
          stockStatus: item.stockStatus || "in_stock_1hr",
          isPassportComponent: !!item.isPassportComponent
        }));
      }
    }
  } catch (err) {
    console.warn("AI BOM Extraction server call failed, using intelligent fallback rules:", err);
  }

  // Domain-specific realistic UK fallback BOM based on Job Category & Specs
  return generateFallbackBOM(params);
}

function inferBOMCategory(text: string = ""): BOMItem["category"] {
  const t = text.toLowerCase();
  if (t.includes("boiler") || t.includes("pipe") || t.includes("valve") || t.includes("radiator") || t.includes("tap") || t.includes("plumb") || t.includes("drain")) {
    return "Plumbing & Heating";
  }
  if (t.includes("wire") || t.includes("socket") || t.includes("fuse") || t.includes("cable") || t.includes("light") || t.includes("electr")) {
    return "Electrical";
  }
  if (t.includes("timber") || t.includes("wood") || t.includes("brick") || t.includes("cement") || t.includes("plasterboard") || t.includes("stud")) {
    return "Building & Timber";
  }
  if (t.includes("tile") || t.includes("grout") || t.includes("adhesive") || t.includes("floor") || t.includes("underlay")) {
    return "Tiling & Flooring";
  }
  if (t.includes("paint") || t.includes("brush") || t.includes("filler") || t.includes("primer") || t.includes("sandpaper")) {
    return "Decorating";
  }
  if (t.includes("screw") || t.includes("fixing") || t.includes("sealant") || t.includes("silicone") || t.includes("bolt") || t.includes("anchor")) {
    return "Fixings & Consumables";
  }
  return "General";
}

function generateFallbackBOM(params: {
  jobTitle?: string;
  category?: string;
  description?: string;
  propertyPassportSpecs?: any;
}): BOMItem[] {
  const title = (params.jobTitle || "").toLowerCase();
  const desc = (params.description || "").toLowerCase();
  const cat = (params.category || "").toLowerCase();
  const boilerSpec = params.propertyPassportSpecs?.boilerBrand ? `${params.propertyPassportSpecs.boilerBrand} ${params.propertyPassportSpecs.boilerModel || ''}` : "Standard System";

  if (cat.includes("plumb") || title.includes("boiler") || title.includes("radiator") || title.includes("leak")) {
    return [
      {
        id: `bom_fallback_1`,
        name: "15mm Angled TRV Thermostatic Radiator Valve & Lockshield Pack",
        sku: "SFX-59104",
        category: "Plumbing & Heating",
        quantity: 4,
        unit: "packs",
        unitCost: 14.50,
        retailCost: 19.99,
        totalCost: 58.00,
        suggestedSupplier: "City Plumbing",
        compatibilityNotes: `Fits standard 15mm copper piping (${boilerSpec})`,
        stockStatus: "in_stock_1hr",
        isPassportComponent: true
      },
      {
        id: `bom_fallback_2`,
        name: "15mm Copper Pipe (2 Metre Length - BS EN 1057)",
        sku: "SFX-83141",
        category: "Plumbing & Heating",
        quantity: 3,
        unit: "lengths (2m)",
        unitCost: 8.20,
        retailCost: 11.50,
        totalCost: 24.60,
        suggestedSupplier: "Screwfix Trade",
        compatibilityNotes: "UK Water Regs Part G Compliant",
        stockStatus: "in_stock_1hr"
      },
      {
        id: `bom_fallback_3`,
        name: "Fernox Total Filter TF1 Magnetic System Protector + Inhibitor F1 (500ml)",
        sku: "CP-78210",
        category: "Plumbing & Heating",
        quantity: 1,
        unit: "units",
        unitCost: 89.00,
        retailCost: 115.00,
        totalCost: 89.00,
        suggestedSupplier: "City Plumbing",
        compatibilityNotes: `Warranty requirement for ${boilerSpec}`,
        stockStatus: "in_stock_1hr",
        isPassportComponent: true
      },
      {
        id: `bom_fallback_4`,
        name: "Professional PTFE Thread Seal Tape & 15mm Brass Compression Fittings Pack",
        sku: "TS-39411",
        category: "Fixings & Consumables",
        quantity: 2,
        unit: "packs",
        unitCost: 6.50,
        retailCost: 9.00,
        totalCost: 13.00,
        suggestedSupplier: "Toolstation",
        compatibilityNotes: "WRAS Approved brass fittings",
        stockStatus: "in_stock_1hr"
      }
    ];
  }

  if (cat.includes("tile") || title.includes("bathroom") || title.includes("shower") || title.includes("kitchen")) {
    return [
      {
        id: `bom_fallback_t1`,
        name: "Rapid-Set Flexible Wall & Floor Tile Adhesive (Grey, 20kg)",
        sku: "TP-99214",
        category: "Tiling & Flooring",
        quantity: 3,
        unit: "tubs (20kg)",
        unitCost: 19.80,
        retailCost: 26.50,
        totalCost: 59.40,
        suggestedSupplier: "Travis Perkins",
        compatibilityNotes: "BS 5385 Part 1 Compliant for wetrooms",
        stockStatus: "in_stock_1hr"
      },
      {
        id: `bom_fallback_t2`,
        name: "Mapei Ultracolor Plus Flexible Anti-Mould Grout (Manhattan Grey, 5kg)",
        sku: "SFX-44219",
        category: "Tiling & Flooring",
        quantity: 2,
        unit: "packs",
        unitCost: 15.20,
        retailCost: 19.99,
        totalCost: 30.40,
        suggestedSupplier: "Screwfix Trade",
        compatibilityNotes: "Water repellent with DropEffect technology",
        stockStatus: "in_stock_1hr",
        isPassportComponent: true
      },
      {
        id: `bom_fallback_t3`,
        name: "Everbuild Forever White Anti-Bacterial Sanitary Silicone Sealant (310ml)",
        sku: "TS-10842",
        category: "Fixings & Consumables",
        quantity: 2,
        unit: "units",
        unitCost: 7.40,
        retailCost: 10.50,
        totalCost: 14.80,
        suggestedSupplier: "Toolstation",
        compatibilityNotes: "10 Year Mould Shield Protection",
        stockStatus: "in_stock_1hr"
      }
    ];
  }

  if (cat.includes("electr") || title.includes("socket") || title.includes("fuse") || title.includes("light")) {
    return [
      {
        id: `bom_fallback_e1`,
        name: "MK 2-Gang 13A Double Switched Socket Outlets (White, Pack of 5)",
        sku: "SFX-11234",
        category: "Electrical",
        quantity: 2,
        unit: "packs",
        unitCost: 22.50,
        retailCost: 29.99,
        totalCost: 45.00,
        suggestedSupplier: "Screwfix Trade",
        compatibilityNotes: "BS 1363-2 IET 18th Edition Certified",
        stockStatus: "in_stock_1hr",
        isPassportComponent: true
      },
      {
        id: `bom_fallback_e2`,
        name: "2.5mm² Twin & Earth Cable 6242Y (50m Drum)",
        sku: "TS-90214",
        category: "Electrical",
        quantity: 1,
        unit: "rolls",
        unitCost: 44.00,
        retailCost: 56.00,
        totalCost: 44.00,
        suggestedSupplier: "Toolstation",
        compatibilityNotes: "BASEC Approved copper conductor",
        stockStatus: "in_stock_1hr"
      },
      {
        id: `bom_fallback_e3`,
        name: "Wago 221 Compact Splicing Wire Connectors Assortment Box (50 Pcs)",
        sku: "SFX-33012",
        category: "Fixings & Consumables",
        quantity: 1,
        unit: "boxes",
        unitCost: 16.80,
        retailCost: 21.50,
        totalCost: 16.80,
        suggestedSupplier: "Screwfix Trade",
        compatibilityNotes: "Maintenance-free connection BS 7671",
        stockStatus: "in_stock_1hr"
      }
    ];
  }

  // General building default
  return [
    {
      id: `bom_fallback_g1`,
      name: "Treated C16 Structural Timber (47mm x 100mm x 2.4m Lengths)",
      sku: "TP-55219",
      category: "Building & Timber",
      quantity: 6,
      unit: "lengths (2m)",
      unitCost: 11.20,
      retailCost: 15.80,
      totalCost: 67.20,
      suggestedSupplier: "Travis Perkins",
      compatibilityNotes: "FSC Certified Kiln Dried structural timber",
      stockStatus: "in_stock_1hr"
    },
    {
      id: `bom_fallback_g2`,
      name: "TurboGold High Performance Multi-Purpose Screws (5.0 x 70mm, Tub of 500)",
      sku: "SFX-66120",
      category: "Fixings & Consumables",
      quantity: 1,
      unit: "tubs (20kg)",
      unitCost: 14.99,
      retailCost: 19.50,
      totalCost: 14.99,
      suggestedSupplier: "Screwfix Trade",
      compatibilityNotes: "Double countersunk with anti-split thread",
      stockStatus: "in_stock_1hr"
    },
    {
      id: `bom_fallback_g3`,
      name: "Gorilla Heavy Duty Construction Grab Adhesive (290ml)",
      sku: "TS-88421",
      category: "Fixings & Consumables",
      quantity: 2,
      unit: "units",
      unitCost: 8.50,
      retailCost: 11.90,
      totalCost: 17.00,
      suggestedSupplier: "Toolstation",
      compatibilityNotes: "All-weather instant grab formula",
      stockStatus: "in_stock_1hr"
    }
  ];
}

/**
 * Step 2: Multi-Merchant Price & Proximity Comparison Engine
 */
export function compareMerchantsForBOM(
  items: BOMItem[],
  postcodeArea: string = "SW1"
): MerchantQuoteComparison[] {
  const baseTradeSubtotal = items.reduce((sum, item) => sum + item.totalCost, 0);
  const baseRetailSubtotal = items.reduce((sum, item) => sum + (item.retailCost * item.quantity), 0);

  const comparisons: MerchantQuoteComparison[] = TRADE_MERCHANTS.map((merchant, idx) => {
    // Apply merchant-specific catalog variance & trade discount
    const discountMultiplier = 1 - merchant.discountRate;
    const basketTotal = Math.round(baseTradeSubtotal * discountMultiplier * 100) / 100;
    const retailTotal = Math.round(baseRetailSubtotal * 100) / 100;
    const tradeSavingsAmount = Math.max(0, Math.round((retailTotal - basketTotal) * 100) / 100);
    const tradeSavingsPercent =
      retailTotal > 0 ? Math.round((tradeSavingsAmount / retailTotal) * 100) : 0;

    const affiliateBreakdown = calculateMaterialMerchantAffiliateCommission(
      basketTotal,
      merchant.name,
      items.length
    );

    // Calculate specialist match
    const primaryCategory = items[0]?.category;
    const isSpecialist = Boolean(primaryCategory && merchant.specialistFor.includes(primaryCategory));

    // Distance calculation simulation
    const distanceMiles = Math.round((merchant.defaultDistance + (idx * 0.3)) * 10) / 10;

    return {
      merchantName: merchant.name,
      brand: merchant.brand,
      logoColor: merchant.logoColor,
      badge: merchant.badge,
      distanceMiles,
      branchAddress: `${merchant.branchName}, ${postcodeArea} Postcode Hub`,
      openHours: merchant.openHours,
      basketTotal,
      retailTotal,
      tradeSavingsAmount,
      tradeSavingsPercent,
      inStockCount: Math.max(0, Math.min(items.length, items.length - (idx === 3 && items.length > 1 ? 1 : 0))),
      totalItems: items.length,
      pickSpeed: merchant.pickSpeed,
      affiliateBreakdown,
      isSpecialistPick: isSpecialist,
      specialistBadgeText: isSpecialist ? `Top Pick for ${primaryCategory}` : undefined
    };
  });

  // Sort and flag best prices & closest safely
  const sorted = [...comparisons].sort((a, b) => a.basketTotal - b.basketTotal);
  const lowestPrice = sorted[0]?.basketTotal ?? 0;
  const closestDistance =
    comparisons.length > 0 ? Math.min(...comparisons.map(c => c.distanceMiles)) : 0;

  return comparisons.map(c => ({
    ...c,
    isBestPrice: comparisons.length > 0 && c.basketTotal === lowestPrice,
    isClosest: comparisons.length > 0 && c.distanceMiles === closestDistance
  }));
}

/**
 * Step 3: Courier Delivery Quote Calculator (Category 84 Van Fleet)
 */
export function calculateCourierDispatchQuote(params: {
  vanType: "small_van" | "swb_transit" | "lwb_luton";
  distanceMiles: number;
  deliveryWindow: "asap_90min" | "early_morning_0800" | "custom_slot";
}): {
  courierFee: number;
  platformCommission: number;
  driverPayout: number;
  vanTypeLabel: string;
} {
  let baseFee = 18.00; // Small Van base
  let vanTypeLabel = "Small Van (Combo / Caddy / Partner)";

  if (params.vanType === "swb_transit") {
    baseFee = 28.00;
    vanTypeLabel = "SWB Transit / Vivaro (Plasterboard & Aggregates)";
  } else if (params.vanType === "lwb_luton") {
    baseFee = 42.00;
    vanTypeLabel = "LWB Luton / Tail Lift (Bulky Pallets & Timber)";
  }

  // Mileage surcharge (£1.50/mile after 3 miles)
  const extraMiles = Math.max(0, params.distanceMiles - 3);
  const mileageSurcharge = Math.round(extraMiles * 1.50 * 100) / 100;

  // Window surcharge (ASAP 90 min rush is +£6)
  const windowSurcharge = params.deliveryWindow === "asap_90min" ? 6.00 : 0.00;

  const totalFee = Math.round((baseFee + mileageSurcharge + windowSurcharge) * 100) / 100;
  const platformCommission = Math.round(totalFee * 0.12 * 100) / 100; // 12% AnyTrader cut
  const driverPayout = Math.round((totalFee - platformCommission) * 100) / 100;

  return {
    courierFee: totalFee,
    platformCommission,
    driverPayout,
    vanTypeLabel
  };
}

/**
 * Step 4: Persist BOM Order Record & Sync with TradeOS Financials + Property Passport
 */
export async function createBOMOrder(params: {
  jobId?: string;
  jobTitle: string;
  tradespersonId: string;
  tradespersonName?: string;
  homeownerId?: string;
  homeownerName?: string;
  propertyId?: string;
  items: BOMItem[];
  selectedMerchant: MerchantQuoteComparison;
  fulfillmentType: BomFulfillmentType;
  prepUrgency?: BomPrepUrgency;
  urgentReason?: string;
  phaseLabel?: string;
  neededByDate?: string;
  authorizedCollectorName?: string;
  authorizedCollectorRole?: "homeowner" | "tradesperson" | "delegate";
  collectorDelegateName?: string;
  courierDetails?: CourierDispatchDetails;
  paymentSource: "homeowner_materials_escrow" | "trader_trade_credit" | "stripe_card";
  idempotencyKey?: string;
}): Promise<BOMOrderRecord> {
  if (!auth.currentUser) {
    throw new Error("Authentication required to place a TradeOS materials order.");
  }

  const idempotencyKey =
    params.idempotencyKey ||
    `bom_${(params.jobId || "standalone").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}_${Date.now()}`;

  try {
    // 1. Persist BOM order, link parent Job, and sync Property Passport atomically on the server
    const token = await auth.currentUser.getIdToken();
    const orderRes = await fetch(getApiUrl("/api/bom/orders"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...(params.jobId ? { jobId: params.jobId } : {}),
        jobTitle: params.jobTitle,
        ...(params.homeownerId ? { homeownerId: params.homeownerId } : {}),
        homeownerName: params.homeownerName,
        ...(params.propertyId ? { propertyId: params.propertyId } : {}),
        items: params.items,
        selectedMerchant: {
          ...(params.selectedMerchant.merchantId
            ? { merchantId: params.selectedMerchant.merchantId }
            : {}),
          ...(params.selectedMerchant.isPartnerMerchant
            ? { isPartnerMerchant: true }
            : {}),
          brand: params.selectedMerchant.brand,
          merchantName: params.selectedMerchant.merchantName,
          branchAddress: params.selectedMerchant.branchAddress,
          basketTotal: params.selectedMerchant.basketTotal,
          tradeSavingsAmount: params.selectedMerchant.tradeSavingsAmount,
          affiliateBreakdown: {
            affiliateCommissionAmount: params.selectedMerchant.affiliateBreakdown.affiliateCommissionAmount,
          },
        },
        fulfillmentType: params.fulfillmentType,
        prepUrgency: params.prepUrgency || "standard",
        ...(params.urgentReason ? { urgentReason: params.urgentReason } : {}),
        ...(params.phaseLabel ? { phaseLabel: params.phaseLabel } : {}),
        ...(params.neededByDate ? { neededByDate: params.neededByDate } : {}),
        ...(params.authorizedCollectorName ? { authorizedCollectorName: params.authorizedCollectorName } : {}),
        ...(params.authorizedCollectorRole ? { authorizedCollectorRole: params.authorizedCollectorRole } : {}),
        ...(params.collectorDelegateName ? { collectorDelegateName: params.collectorDelegateName } : {}),
        courierDetails: params.courierDetails,
        paymentSource: params.paymentSource,
        idempotencyKey,
      }),
    });
    const orderJson = await orderRes.json().catch(() => ({}));
    if (!orderRes.ok || !orderJson?.order) {
      throw new Error(orderJson?.error || `Failed to place BOM order (${orderRes.status})`);
    }
    const persistedOrder: BOMOrderRecord = orderJson.order;

    // 2. Phase 2 Just-in-Time Courier Dispatch:
    // Category 84 courier jobs are NO LONGER published immediately at checkout while the merchant
    // still needs 2–3 hours to pick & pack. The server holds `courierDetails.dispatchHoldState =
    // "held_until_ready"` and auto-publishes the Category 84 courier job as soon as the order
    // transitions to `ready_for_pickup`.
    return persistedOrder;
  } catch (err) {
    console.error("Failed to place BOM order:", err);
    throw err;
  }
}

/**
 * Fetches an existing persisted BOM Order record from Firestore (participant-scoped read).
 */
export async function fetchBOMOrderById(orderId: string): Promise<BOMOrderRecord | null> {
  if (!orderId) return null;
  try {
    const snap = await getDoc(doc(db, "bom_orders", orderId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<BOMOrderRecord, "id">) };
  } catch (err) {
    console.warn("Unable to load persisted BOM order:", err);
    return null;
  }
}

/**
 * Persists a forward fulfillment status transition via server-authoritative API
 * and synchronizes the parent Job's `bomStatus` atomically.
 */
export async function updateBOMOrderStatus(
  orderId: string,
  status: BOMOrderRecord["status"],
  note?: string
): Promise<{ success: boolean; status: BOMOrderRecord["status"]; updatedAt: string }> {
  if (!auth.currentUser) {
    throw new Error("Authentication required to update materials order status.");
  }
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/status`),
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ status, ...(note ? { note } : {}) }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to update materials order status.");
  }
  return {
    success: true,
    status: data.status,
    updatedAt: data.updatedAt,
  };
}

/**
 * Step 4B: Property Passport Digital Twin Component Sync (P5-01 Server-Authoritative)
 * Calls POST /api/bom/orders/:orderId/sync-passport so tradespeople, homeowners, and
 * admins can idempotently register installed parts & maintenance logs on the linked
 * Property Passport without failing Firestore owner-only client rules.
 */
export async function syncBOMToPropertyPassport(
  propertyId: string,
  _items: BOMItem[],
  orderId: string
): Promise<number> {
  if (!orderId || !auth.currentUser) {
    return 0;
  }
  try {
    const token = await auth.currentUser.getIdToken();
    const res = await fetch(
      getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/sync-passport`),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(propertyId ? { propertyId } : {}),
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      throw new Error(data?.error || `Failed to sync BOM to Property Passport (${res.status})`);
    }
    return Number(data.syncedCount || 0);
  } catch (err) {
    console.error("Failed to sync BOM to Property Passport:", err);
    return 0;
  }
}

/**
 * Loads all split child BOM orders linked to a job (`job.bomOrderIds` or fallback `job.bomOrderId`).
 */
export async function fetchBOMOrdersByIds(orderIds: string[]): Promise<BOMOrderRecord[]> {
  const uniqueIds = Array.from(new Set(orderIds.filter((id) => typeof id === "string" && id.trim())));
  if (uniqueIds.length === 0) return [];
  const loaded = await Promise.all(uniqueIds.map((id) => fetchBOMOrderById(id)));
  return loaded
    .filter((o): o is BOMOrderRecord => Boolean(o))
    .sort((a, b) => (a.orderSequence || 0) - (b.orderSequence || 0));
}

/**
 * Supply Network Phase 1: Save collaborative BOM draft (triggers Trader Spec Check on homeowner edits).
 */
export async function saveCollaborativeBomDraft(
  jobId: string,
  items: BOMItem[],
  revisionNote?: string
): Promise<{
  success: boolean;
  items: BOMItem[];
  subtotalGbp: number;
  bomApprovalStatus: string;
  bomRevisionVersion: number;
}> {
  if (!auth.currentUser) throw new Error("Authentication required to save materials draft.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/draft-update`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ items, ...(revisionNote ? { revisionNote } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to save BOM draft.");
  }
  return data;
}

/**
 * Supply Network Phase 1: Tradesperson 1-tap technical compatibility spec check.
 */
export async function submitTraderBomSpecCheck(
  jobId: string,
  payload: {
    decision: "approve_no_change" | "approve_with_labour_variation" | "flag_incompatible";
    labourVariationGbp?: number;
    note?: string;
    flaggedItemIds?: string[];
    flaggedReasonsByItemId?: Record<string, string>;
  }
): Promise<{
  success: boolean;
  bomApprovalStatus: string;
  items: BOMItem[];
}> {
  if (!auth.currentUser) throw new Error("Authentication required for BOM spec check.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/spec-check`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to submit BOM technical spec check.");
  }
  return data;
}

/**
 * Supply Network Phase 1: Generate a Digital Showroom / Branch Visit Pass (hold without paying yet).
 */
export async function createShowroomVisitPass(
  jobId: string,
  payload: {
    items: BOMItem[];
    preferredShowroomName?: string;
    showroomAddress?: string;
    phaseLabel?: string;
    neededByDate?: string;
    technicalRules?: string[];
    notes?: string;
  }
): Promise<BOMOrderRecord> {
  if (!auth.currentUser) throw new Error("Authentication required to create Showroom Visit Pass.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/showroom-pass`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.order) {
    throw new Error(data?.error || "Failed to generate Showroom Visit Pass.");
  }
  return data.order;
}

/**
 * Supply Network Phase 1: Record Homeowner In-Store Self-Purchase + Receipt Sync.
 */
export async function recordSelfPurchasedBomOrder(
  orderId: string,
  payload: {
    merchantName: string;
    actualAmountPaidGbp: number;
    receiptReference?: string;
    receiptUrl?: string;
    chosenVariantsSummary?: string;
    items?: BOMItem[];
    confirmOnSiteImmediately?: boolean;
  }
): Promise<{
  success: boolean;
  orderId: string;
  status: "self_purchased";
  upgradeDeltaGbp: number;
  allowanceCreditGbp: number;
  propertyPassportSynced: boolean;
  onSiteConfirmed: boolean;
}> {
  if (!auth.currentUser) throw new Error("Authentication required to log self-purchase.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/self-purchase`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to record in-store self-purchase.");
  }
  return data;
}

/**
 * Supply Network Phase 1: Confirm Materials Are Safely On Site (2-step handover).
 */
export async function confirmBomMaterialsOnSite(
  orderId: string,
  payload?: { note?: string; photoUrl?: string }
): Promise<{ success: boolean; orderId: string; onSiteConfirmed: boolean; onSiteConfirmedAt: string }> {
  if (!auth.currentUser) throw new Error("Authentication required to confirm materials on site.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/confirm-on-site`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to confirm materials on site.");
  }
  return data;
}

/**
 * Supply Network Phase 2: Create a real Stripe Checkout session to fund a BOM order
 * (or pay a showroom finish Upgrade Delta) with server-authoritative GBP amounts.
 */
export async function createBomStripeCheckoutSession(
  orderId: string,
  options?: { paymentKind?: "order_full" | "upgrade_delta"; returnPath?: string }
): Promise<{
  url: string;
  sessionId: string;
  amountGbp: number;
  vatInvoiceRecipientName: string;
  paymentKind: "order_full" | "upgrade_delta";
}> {
  if (!auth.currentUser) throw new Error("Authentication required to fund materials order.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/checkout-session`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        paymentKind: options?.paymentKind || "order_full",
        ...(options?.returnPath ? { returnPath: options.returnPath } : {}),
      }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || "Failed to initialize Stripe Checkout for this materials order.");
  }
  return {
    ...data,
    amountGbp: Number(data.chargeAmountGbp ?? data.amountGbp ?? 0),
  };
}

/**
 * Supply Network Phase 2: Upgrade an uncollected self-collect BOM order to Express Category 84 Courier.
 */
export async function switchBomOrderToExpressCourier(
  orderId: string,
  payload?: { vanType?: "small_van" | "swb_van" | "lwb_van" | "luton_tail_lift"; deliveryAddress?: string; notes?: string }
): Promise<{
  success: boolean;
  orderId: string;
  courierFeeGbp: number;
  publishedImmediately: boolean;
  linkedCourierJobId?: string;
}> {
  if (!auth.currentUser) throw new Error("Authentication required to switch to express courier.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/switch-to-express-courier`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload || {}),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to switch order to express courier.");
  }
  return data;
}

/**
 * Supply Network Phase 2: Buyer 1-tap "All Good — Release Merchant Funds" confirmation.
 */
export async function confirmBomInspection(orderId: string): Promise<{
  success: boolean;
  orderId: string;
  releasedAmountGbp: number;
  heldAmountGbp: number;
  settlementStatus: string;
}> {
  if (!auth.currentUser) throw new Error("Authentication required to confirm inspection.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/confirm-inspection`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to release merchant funds.");
  }
  return data;
}

/**
 * Supply Network Phase 2: Flag a specific line-item issue (Fair Partial Line-Item Hold).
 */
export async function flagBomLineItemIssue(
  orderId: string,
  payload: {
    itemId?: string;
    itemName?: string;
    affectedQuantity?: number;
    reason: "wrong_item" | "damaged" | "missing_qty" | "not_delivered" | "catastrophic_defect";
    description: string;
    photoProofUrl?: string | null;
  }
): Promise<{
  success: boolean;
  disputeId: string;
  orderId: string;
  holdType: "line_item_partial" | "full_order";
  disputedAmountGbp: number;
  undisputedReleaseAmountGbp: number;
  isMicroDispute: boolean;
  microDisputeThresholdGbp: number;
}> {
  if (!auth.currentUser) throw new Error("Authentication required to report a line-item issue.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/line-disputes`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to log BOM line-item issue.");
  }
  return data;
}

/**
 * Supply Network Phase 2: Fetch open & resolved line-item disputes for a BOM order.
 */
export async function fetchBomLineDisputes(orderId: string): Promise<BomLineDisputeRecord[]> {
  if (!auth.currentUser || !orderId) return [];
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/line-disputes`),
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return [];
  return Array.isArray(data?.disputes) ? data.disputes : [];
}

/**
 * Supply Network Phase 2: Resolve a BOM line-item dispute (Refund Without Return, Free Replacement, Dismiss & Release).
 */
export async function resolveBomLineDispute(
  disputeId: string,
  payload: {
    resolution: "refund_without_return" | "free_replacement" | "dismiss_and_release";
    note?: string;
  }
): Promise<{
  success: boolean;
  disputeId: string;
  orderId: string;
  resolution: "refund_without_return" | "free_replacement" | "dismiss_and_release";
  refundedGbp: number;
  releasedGbp: number;
}> {
  if (!auth.currentUser) throw new Error("Authentication required to resolve dispute.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/line-disputes/${encodeURIComponent(disputeId)}/resolve`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to resolve line-item dispute.");
  }
  return data;
}

/**
 * Supply Network Phase 2: Fetch & Save Admin BOM Settlement Policy (micro-dispute threshold, 24h window, etc.)
 */
export async function fetchBomSettlementConfig(): Promise<BomSettlementConfigClient> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/admin/bom/settlement-config"), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.config) {
    throw new Error(data?.error || "Failed to load BOM settlement policy.");
  }
  return data.config;
}

export async function saveBomSettlementConfig(
  payload: Partial<BomSettlementConfigClient>
): Promise<BomSettlementConfigClient> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/admin/bom/settlement-config"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.config) {
    throw new Error(data?.error || "Failed to save BOM settlement policy.");
  }
  return data.config;
}

// ============================================================================
// Supply Network Phase 3: Partner Merchant Directory, Portal & Magic-Link APIs
// ============================================================================

export interface PublicRankedPartnerMerchantClient {
  merchantId: string;
  businessName: string;
  brand: string;
  branchName: string;
  address: string;
  postcode: string;
  openHours: string;
  merchantTypes: string[];
  supportedBomProfiles: string[];
  distanceMiles: number;
  prepWindowMinMinutes: number;
  prepWindowMaxMinutes: number;
  prepWindowLabel: string;
  supportsUrgentPrep: boolean;
  urgentPrepMaxMinutes: number;
  accuracyScore: number;
  completedOrders: number;
  matchedSkuCount: number;
  totalItems: number;
  estimatedBasketTotalGbp: number;
  rankScore: number;
  isPartnerMerchant: true;
  assistMode: "partner_live";
}

export interface TradeMerchantClientRecord {
  id: string;
  businessName: string;
  brand: string;
  branchName: string;
  address: string;
  postcode: string;
  merchantTypes: string[];
  supportedBomProfiles: string[];
  prepWindowMinMinutes: number;
  prepWindowMaxMinutes: number;
  supportsUrgentPrep: boolean;
  urgentPrepMaxMinutes: number;
  commissionRate: number;
  contactEmail: string;
  contactPhone: string;
  openHours: string;
  ownerUid?: string | null;
  status: "pending_verification" | "active" | "suspended";
  stripeConnectAccountId?: string | null;
  payoutsEnabled?: boolean;
  totalOrders: number;
  completedOrders: number;
  disputedOrders: number;
  accuracyScore: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface MerchantFulfillmentActionInput {
  action:
    | "accept_order"
    | "propose_substitute"
    | "mark_partial_ready"
    | "mark_ready_for_pickup"
    | "confirm_handover";
  readyInMinutes?: number;
  bayReference?: string;
  note?: string;
  handoverPin?: string;
  substitute?: {
    originalItemId: string;
    proposedName: string;
    proposedSku?: string;
    unitPriceDeltaGbp?: number;
    reason: string;
  };
  partialReady?: {
    readyItemIds: string[];
    backorderedItemIds: string[];
    backorderEtaNote?: string;
  };
}

export async function fetchRankedPartnerMerchants(params: {
  postcode?: string;
  category?: string;
  bomProfile?: string;
  items?: Array<{ name?: string; quantity?: number; unitCost?: number; retailCost?: number }>;
}): Promise<PublicRankedPartnerMerchantClient[]> {
  if (!auth.currentUser) return [];
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/bom/partner-merchants"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return [];
  return Array.isArray(data?.merchants) ? data.merchants : [];
}

export async function respondToBomSubstituteProposal(
  orderId: string,
  payload: { proposalId: string; decision: "approve" | "decline"; note?: string }
): Promise<{ success: boolean; decision: "approve" | "decline" }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/substitute-response`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to respond to merchant substitute.");
  }
  return data;
}

export async function fetchMerchantPortalDashboard(): Promise<{
  merchant: TradeMerchantClientRecord | null;
  allMerchants?: TradeMerchantClientRecord[];
  stats: {
    urgentActiveCount: number;
    standardActiveCount: number;
    readyForPickupCount: number;
    completedCount: number;
    accuracyScore: number;
    totalPaidOutGbp: number;
    pendingPayoutGbp: number;
  };
  urgentOrders: Record<string, any>[];
  standardOrders: Record<string, any>[];
  completedOrders: Record<string, any>[];
  recentPayouts: Record<string, any>[];
  openRfqs?: Record<string, any>[];
}> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/merchant/portal"), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Failed to load Merchant Counter Portal.");
  }
  return data;
}

export async function registerLocalPartnerMerchant(payload: {
  businessName: string;
  brand?: string;
  branchName: string;
  address: string;
  postcode: string;
  merchantTypes: string[];
  prepWindowMinMinutes?: number;
  prepWindowMaxMinutes?: number;
  supportsUrgentPrep?: boolean;
  urgentPrepMaxMinutes?: number;
  contactEmail: string;
  contactPhone: string;
  openHours?: string;
}): Promise<TradeMerchantClientRecord> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/merchant/register"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.merchant) {
    throw new Error(data?.error || "Failed to submit partner merchant registration.");
  }
  return data.merchant;
}

export async function createMerchantConnectOnboardingLink(
  merchantId?: string
): Promise<{ onboardingUrl: string; stripeConnectAccountId: string }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/merchant/connect-onboarding"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(merchantId ? { merchantId } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.onboardingUrl) {
    throw new Error(data?.error || "Failed to create Stripe Connect onboarding link.");
  }
  return data;
}

export async function submitMerchantFulfillmentAction(
  orderId: string,
  payload: MerchantFulfillmentActionInput
): Promise<Record<string, any>> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/merchant/orders/${encodeURIComponent(orderId)}/action`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to update merchant fulfillment action.");
  }
  return data;
}

export async function fetchMagicLinkOrderContext(token: string): Promise<{
  verified: true;
  merchantName: string;
  merchantId: string;
  expiresAt: string;
  order: Record<string, any>;
}> {
  const res = await fetch(
    getApiUrl(`/api/merchant/magic/${encodeURIComponent(token)}`),
    { method: "GET" }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.verified) {
    throw new Error(data?.error || "Invalid or expired merchant fulfillment link.");
  }
  return data;
}

export async function submitMagicLinkFulfillmentAction(
  token: string,
  payload: MerchantFulfillmentActionInput
): Promise<Record<string, any>> {
  const res = await fetch(
    getApiUrl(`/api/merchant/magic/${encodeURIComponent(token)}/action`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to complete fulfillment action.");
  }
  return data;
}

export async function fetchAdminTradeMerchants(): Promise<TradeMerchantClientRecord[]> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/admin/merchants"), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Failed to load partner merchants directory.");
  }
  return Array.isArray(data?.merchants) ? data.merchants : [];
}

export async function saveAdminTradeMerchant(
  payload: Record<string, any>
): Promise<TradeMerchantClientRecord> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl("/api/admin/merchants"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.merchant) {
    throw new Error(data?.error || "Failed to save partner merchant.");
  }
  return data.merchant;
}

export async function updateAdminTradeMerchantStatus(
  merchantId: string,
  payload: { status: "pending_verification" | "active" | "suspended"; commissionRate?: number }
): Promise<TradeMerchantClientRecord> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/admin/merchants/${encodeURIComponent(merchantId)}/status`),
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.merchant) {
    throw new Error(data?.error || "Failed to update merchant status.");
  }
  return data.merchant;
}

// ============================================================================
// Supply Network Phase 4: Local Auto-RFQ, Urgent Variations & Leftovers APIs
// ============================================================================

export interface BomRfqQuoteClient {
  id: string;
  rfqId: string;
  merchantId: string;
  merchantName: string;
  branchName: string;
  branchAddress: string;
  distanceMiles: number;
  accuracyScore: number;
  confirmedBasketTotalGbp: number;
  vatAmountGbp: number;
  totalIncVatGbp: number;
  stockStatus: "all_in_stock" | "partial_stock" | "substitutes_proposed";
  prepEtaMinutes: number;
  priceValidUntil: string;
  isExpired?: boolean;
  notes?: string | null;
  substituteNotes?: string | null;
  status: string;
  submittedAt: string;
}

export interface BomRfqClient {
  id: string;
  jobId: string;
  jobTitle: string;
  category: string;
  postcode: string;
  items: BOMItem[];
  itemCount: number;
  estimatedSubtotalGbp: number;
  prepUrgency: "standard" | "urgent";
  fulfillmentType: BomFulfillmentType;
  invitedMerchants: Array<{
    merchantId: string;
    merchantName: string;
    branchName: string;
    distanceMiles: number;
    accuracyScore: number;
    status: string;
  }>;
  status: string;
  quoteDeadlineAt: string;
  selectedQuoteId?: string | null;
  createdOrderId?: string | null;
  quotes?: BomRfqQuoteClient[];
  createdAt: string;
}

export async function broadcastBomAutoRfq(
  jobId: string,
  payload: {
    items: BOMItem[];
    prepUrgency?: "standard" | "urgent";
    fulfillmentType?: BomFulfillmentType;
    postcode?: string;
    category?: string;
    bomProfile?: string;
    responseWindowMinutes?: number;
    notes?: string;
  }
): Promise<{ success: boolean; rfq: BomRfqClient; invitedCount: number }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/rfq`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to broadcast local Auto-RFQ.");
  }
  return data;
}

export async function fetchJobBomRfqs(jobId: string): Promise<BomRfqClient[]> {
  if (!auth.currentUser || !jobId) return [];
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/rfqs`), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return [];
  return Array.isArray(data?.rfqs) ? data.rfqs : [];
}

export async function submitMerchantRfqQuote(
  rfqId: string,
  payload: {
    merchantId?: string;
    confirmedBasketTotalGbp: number;
    stockStatus: "all_in_stock" | "partial_stock" | "substitutes_proposed";
    prepEtaMinutes: number;
    priceValidMinutes?: number;
    notes?: string;
    substituteNotes?: string;
  }
): Promise<{ success: boolean; quote: BomRfqQuoteClient }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/bom/rfqs/${encodeURIComponent(rfqId)}/quotes`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to submit live RFQ quote.");
  }
  return data;
}

export async function selectWinningBomRfqQuote(
  rfqId: string,
  quoteId: string,
  payload?: {
    fulfillmentType?: BomFulfillmentType;
    prepUrgency?: "standard" | "urgent";
    paymentSource?: "homeowner_materials_escrow" | "trader_trade_credit" | "stripe_card";
  }
): Promise<{ success: boolean; order: BOMOrderRecord }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(
      `/api/bom/rfqs/${encodeURIComponent(rfqId)}/quotes/${encodeURIComponent(quoteId)}/select`
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload || {}),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to select winning quote.");
  }
  return data;
}

export async function refreshExpiredBomRfqQuote(
  rfqId: string,
  quoteId: string
): Promise<{ success: boolean; newDeadlineAt: string }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(
      `/api/bom/rfqs/${encodeURIComponent(rfqId)}/quotes/${encodeURIComponent(quoteId)}/refresh`
    ),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to request price refresh.");
  }
  return data;
}

export async function fetchRfqMagicLinkContext(token: string): Promise<{
  verified: true;
  rfqId: string;
  merchantId: string;
  merchantName: string;
  expiresAt: string;
  rfq: Record<string, any>;
  existingQuote: Record<string, any> | null;
}> {
  const res = await fetch(getApiUrl(`/api/merchant/rfq-magic/${encodeURIComponent(token)}`));
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.verified) {
    throw new Error(data?.error || "Invalid or expired RFQ quote link.");
  }
  return data;
}

export async function submitRfqMagicLinkQuote(
  token: string,
  payload: {
    confirmedBasketTotalGbp: number;
    stockStatus: "all_in_stock" | "partial_stock" | "substitutes_proposed";
    prepEtaMinutes: number;
    priceValidMinutes?: number;
    notes?: string;
    substituteNotes?: string;
  }
): Promise<{ success: boolean; quote: Record<string, any> }> {
  const res = await fetch(getApiUrl(`/api/merchant/rfq-magic/${encodeURIComponent(token)}/quote`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to submit live quote.");
  }
  return data;
}

export async function setJobBomContingencyCap(
  jobId: string,
  payload: { enabled: boolean; contingencyCapGbp: number }
): Promise<{
  success: boolean;
  bomContingencyEnabled: boolean;
  bomContingencyCapGbp: number;
  bomContingencySpentGbp: number;
}> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/contingency-cap`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to save contingency cap.");
  }
  return data;
}

export async function createUrgentVariationBom(
  jobId: string,
  payload: {
    reason: string;
    items: BOMItem[];
    selectedMerchant: {
      merchantId?: string;
      isPartnerMerchant?: boolean;
      brand: string;
      merchantName: string;
      branchAddress?: string;
      basketTotal: number;
    };
    fulfillmentType?: BomFulfillmentType;
    prepUrgency?: "standard" | "urgent";
    paymentSource?: "homeowner_materials_escrow" | "trader_trade_credit" | "stripe_card";
  }
): Promise<{
  success: boolean;
  mode: "auto_approved_order_created" | "pending_homeowner_approval";
  variationId: string;
  variationTotalIncVatGbp: number;
  remainingContingencyGbp: number;
  order?: BOMOrderRecord;
}> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/urgent-variation`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to create urgent mid-job variation.");
  }
  return data;
}

export async function respondToUrgentVariationBom(
  jobId: string,
  payload: { variationId: string; decision: "approve" | "decline"; note?: string }
): Promise<{ success: boolean; decision: "approve" | "decline"; order?: BOMOrderRecord }> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(
    getApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/bom/urgent-variation/respond`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to respond to urgent variation.");
  }
  return data;
}

export async function recordBomLeftoverMaterial(
  orderId: string,
  payload: {
    itemId?: string;
    itemName: string;
    sku?: string;
    leftoverQuantity: number;
    unit: string;
    unitCost: number;
    disposition: "return_requested" | "stored_as_spare";
    storageLocation?: string;
    notes?: string;
  }
): Promise<{
  success: boolean;
  leftover: NonNullable<BOMOrderRecord["leftovers"]>[number];
  passportUpdated: boolean;
}> {
  if (!auth.currentUser) throw new Error("Authentication required.");
  const token = await auth.currentUser.getIdToken();
  const res = await fetch(getApiUrl(`/api/bom/orders/${encodeURIComponent(orderId)}/leftovers`), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || "Failed to record leftover material.");
  }
  return data;
}




