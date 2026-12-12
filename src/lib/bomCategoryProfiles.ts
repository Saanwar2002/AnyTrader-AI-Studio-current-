/**
 * AnyTrader Supply Network — Phase 1: Category BOM Profile Engine
 *
 * Maps all 96+ AnyTrader service categories to one of 6 Admin-overridable BOM
 * archetypes so hardware merchants only appear for relevant trades, automotive
 * & appliance jobs surface parts suppliers, hire jobs use hire schedules, and
 * pure service categories stay completely uncluttered.
 */

export const BOM_PROFILE_TYPES = [
  "construction_supply",
  "automotive_parts",
  "made_to_measure",
  "event_lifestyle_supplies",
  "hire_and_logistics",
  "service_only",
] as const;

export type BomProfileType = (typeof BOM_PROFILE_TYPES)[number];

export type MerchantDomainType =
  | "builders_merchant"
  | "plumbing_heating"
  | "electrical_wholesaler"
  | "tile_bathroom_showroom"
  | "timber_landscaping"
  | "auto_parts_tyres"
  | "appliance_tech_parts"
  | "glazing_bespoke_fab"
  | "event_catering_decor"
  | "tool_plant_hire";

export interface BomProfileConfig {
  profile: BomProfileType;
  label: string;
  shortLabel: string;
  description: string;
  showBomTab: boolean;
  optionalConsumablesOnly: boolean;
  sectionTitle: string;
  sectionSubtitle: string;
  actionButtonLabel: string;
  allowMerchantComparison: boolean;
  allowShowroomPass: boolean;
  allowClickAndCollect: boolean;
  allowCourierDispatch: boolean;
  allowMerchantFleet: boolean;
  allowVehicleOrModelField: boolean;
  allowCustomDimensions: boolean;
  allowHireSchedule: boolean;
  allowedMerchantTypes: MerchantDomainType[];
}

export const BOM_PROFILE_CONFIGS: Record<BomProfileType, BomProfileConfig> = {
  construction_supply: {
    profile: "construction_supply",
    label: "Construction & Trade Supply (Full BOM)",
    shortLabel: "Full Trade BOM",
    description:
      "Full collaborative Bill of Materials with Technical vs Finish allowances, Showroom Visit Pass, Split Orders, Click & Collect, Courier & Merchant Fleet.",
    showBomTab: true,
    optionalConsumablesOnly: false,
    sectionTitle: "Materials & Supply Network (BOM)",
    sectionSubtitle:
      "Technical specs locked by tradesperson · Finish allowances editable by homeowner with 2–3h merchant prep.",
    actionButtonLabel: "Manage BOM & Order Materials",
    allowMerchantComparison: true,
    allowShowroomPass: true,
    allowClickAndCollect: true,
    allowCourierDispatch: true,
    allowMerchantFleet: true,
    allowVehicleOrModelField: false,
    allowCustomDimensions: false,
    allowHireSchedule: false,
    allowedMerchantTypes: [
      "builders_merchant",
      "plumbing_heating",
      "electrical_wholesaler",
      "tile_bathroom_showroom",
      "timber_landscaping",
    ],
  },
  automotive_parts: {
    profile: "automotive_parts",
    label: "Automotive, Appliance & Tech Parts",
    shortLabel: "Parts & Components",
    description:
      "Parts & Components list supporting vehicle registration, VIN, or appliance model numbers and matching motor factors / parts wholesalers.",
    showBomTab: true,
    optionalConsumablesOnly: false,
    sectionTitle: "Parts & Components List",
    sectionSubtitle:
      "OEM/aftermarket parts with vehicle reg or model compatibility check and local parts counter collection.",
    actionButtonLabel: "Manage Parts & Components",
    allowMerchantComparison: true,
    allowShowroomPass: false,
    allowClickAndCollect: true,
    allowCourierDispatch: true,
    allowMerchantFleet: false,
    allowVehicleOrModelField: true,
    allowCustomDimensions: false,
    allowHireSchedule: false,
    allowedMerchantTypes: ["auto_parts_tyres", "appliance_tech_parts", "electrical_wholesaler"],
  },
  made_to_measure: {
    profile: "made_to_measure",
    label: "Made-to-Measure & Bespoke Fabrication",
    shortLabel: "Bespoke / Spec Schedule",
    description:
      "Custom dimensions, finish selections, Showroom Visit Pass, and staged fabrication/site delivery rather than off-the-shelf counter pickup.",
    showBomTab: true,
    optionalConsumablesOnly: false,
    sectionTitle: "Specifications & Made-to-Order Schedule",
    sectionSubtitle:
      "Custom measurements, finish approvals, showroom verification, and direct fabricator delivery.",
    actionButtonLabel: "Review Spec & Finish Schedule",
    allowMerchantComparison: false,
    allowShowroomPass: true,
    allowClickAndCollect: false,
    allowCourierDispatch: false,
    allowMerchantFleet: true,
    allowVehicleOrModelField: false,
    allowCustomDimensions: true,
    allowHireSchedule: false,
    allowedMerchantTypes: ["glazing_bespoke_fab", "tile_bathroom_showroom", "builders_merchant"],
  },
  event_lifestyle_supplies: {
    profile: "event_lifestyle_supplies",
    label: "Event, Catering & Lifestyle Supplies",
    shortLabel: "Supplies & Allowances",
    description:
      "Supplies, ingredients, décor themes, and homeowner-provided item checklists with self-purchase receipt tracking.",
    showBomTab: true,
    optionalConsumablesOnly: false,
    sectionTitle: "Supplies, Ingredients & Décor List",
    sectionSubtitle:
      "Itemised event/lifestyle supplies, theme/dietary selections, and optional client-supplied items.",
    actionButtonLabel: "Manage Supplies List",
    allowMerchantComparison: false,
    allowShowroomPass: true,
    allowClickAndCollect: true,
    allowCourierDispatch: true,
    allowMerchantFleet: false,
    allowVehicleOrModelField: false,
    allowCustomDimensions: false,
    allowHireSchedule: false,
    allowedMerchantTypes: ["event_catering_decor"],
  },
  hire_and_logistics: {
    profile: "hire_and_logistics",
    label: "Hire, Plant, Scaffolding & Skip Schedule",
    shortLabel: "Hire & Equipment",
    description:
      "Equipment rental schedule tracking hire start/end dates, daily/weekly rates, refundable deposits, and permit requirements.",
    showBomTab: true,
    optionalConsumablesOnly: false,
    sectionTitle: "Hire & Equipment Schedule",
    sectionSubtitle:
      "Hire dates, equipment specs, permit requirements, and delivery/collection scheduling.",
    actionButtonLabel: "Manage Hire Schedule",
    allowMerchantComparison: false,
    allowShowroomPass: false,
    allowClickAndCollect: true,
    allowCourierDispatch: false,
    allowMerchantFleet: true,
    allowVehicleOrModelField: false,
    allowCustomDimensions: false,
    allowHireSchedule: true,
    allowedMerchantTypes: ["tool_plant_hire"],
  },
  service_only: {
    profile: "service_only",
    label: "Service-Only (Hide BOM by Default)",
    shortLabel: "Service Only",
    description:
      "Hides the merchant Bill of Materials UI to keep pure-labour, cleaning, advisory, and personal service jobs clutter-free.",
    showBomTab: false,
    optionalConsumablesOnly: true,
    sectionTitle: "Optional Consumables & Expenses",
    sectionSubtitle:
      "This is a service-only category. Add optional small consumables or expenses only if needed.",
    actionButtonLabel: "Add Optional Consumables",
    allowMerchantComparison: false,
    allowShowroomPass: false,
    allowClickAndCollect: false,
    allowCourierDispatch: false,
    allowMerchantFleet: false,
    allowVehicleOrModelField: false,
    allowCustomDimensions: false,
    allowHireSchedule: false,
    allowedMerchantTypes: [],
  },
};

const EXPLICIT_CATEGORY_BOM_MAP: Record<string, BomProfileType> = {
  // 1. Construction & Home Trades (Full BOM)
  plumbing: "construction_supply",
  electrical: "construction_supply",
  "building & construction": "construction_supply",
  "carpentry & joinery": "construction_supply",
  "painting & decorating": "construction_supply",
  roofing: "construction_supply",
  "refrigerator/ac & commercial hvac": "construction_supply",
  tiling: "construction_supply",
  "masonry & stonework": "construction_supply",
  "landscaping & garden": "construction_supply",
  "guttering & drainage": "construction_supply",
  "damp proofing & waterproofing": "construction_supply",
  "handyman / general": "construction_supply",
  locksmith: "construction_supply",
  "bathroom & kitchen fitting": "construction_supply",
  plastering: "construction_supply",
  "gas engineering": "construction_supply",
  "water treatment": "construction_supply",
  insulation: "construction_supply",
  "swimming pool & hot tub": "construction_supply",
  "accessibility & adaptations": "construction_supply",
  flooring: "construction_supply",
  "chimney & fireplace": "construction_supply",
  groundworks: "construction_supply",
  "pet home installations": "construction_supply",
  "garage & driveway": "construction_supply",
  "disaster recovery & restoration": "construction_supply",
  "fire safety, fire doors & passive protection": "construction_supply",
  "void property turnaround & tenancy refresh": "construction_supply",
  "hard surface repair & cosmetic resurfacing": "construction_supply",

  // 2. Automotive, Appliance & Tech Parts
  "vehicle repair & maintenance": "automotive_parts",
  "vehicle bodywork & cosmetic": "automotive_parts",
  "tyres, wheels & mobile tyre fitting": "automotive_parts",
  "appliance repair": "automotive_parts",
  "security systems": "automotive_parts",
  "aerial & satellite": "automotive_parts",
  "home network & av": "automotive_parts",
  "solar, heat pumps & renewable energy": "automotive_parts",
  "data & tech recovery": "automotive_parts",

  // 3. Made-to-Measure & Bespoke Fabrication
  "windows & doors": "made_to_measure",
  "glazing & glass": "made_to_measure",
  "curtains, blinds & shutters": "made_to_measure",
  "upholstery & soft furnishings": "made_to_measure",
  "metalwork & welding": "made_to_measure",
  "graphics & signages": "made_to_measure",
  "ready-mix concrete & tarmacadam surfacing": "made_to_measure",

  // 4. Event, Catering & Lifestyle Supplies
  "party planner": "event_lifestyle_supplies",
  "event management": "event_lifestyle_supplies",
  "event & production": "event_lifestyle_supplies",
  "bake n cake": "event_lifestyle_supplies",
  "interior design & home staging": "event_lifestyle_supplies",
  "tailoring, alterations & laundry services": "event_lifestyle_supplies",

  // 5. Hire, Plant, Scaffolding & Skip Logistics
  scaffolding: "hire_and_logistics",
  "waste & skip services": "hire_and_logistics",
  "tool & equipment hire": "hire_and_logistics",
  "plant & operated machinery hire": "hire_and_logistics",
  "van hire & commercial vehicle rental": "hire_and_logistics",
  removals: "hire_and_logistics",
  "home & domestic removals": "hire_and_logistics",
  "office & commercial removals": "hire_and_logistics",
  "specialist & heavy item removals": "hire_and_logistics",

  // 6. Service-Only (BOM hidden by default)
  "pest control": "service_only",
  "tree surgery & arboriculture": "service_only",
  "home cleaning": "service_only",
  "industrial & commercial cleaning": "service_only",
  "specialist cleaning": "service_only",
  "car detailing & valeting": "service_only",
  "asbestos removal & testing": "service_only",
  "surveying & architecture": "service_only",
  "pet services": "service_only",
  "veterinary & pet health": "service_only",
  "vehicle recovery & roadside": "service_only",
  "house & garden clearance": "service_only",
  "hazardous material removal": "service_only",
  "demolition & strip-out": "service_only",
  entertainers: "service_only",
  "ondemand & lifestyle": "service_only",
  "decluttering & home sorting": "service_only",
  "eco-home & healthy living": "service_only",
  "home help & personal errands": "service_only",
  "marketing & growing your business": "service_only",
  "online lessons & tutoring": "service_only",
  "logo, design & websites": "service_only",
  "admin & virtual assistant": "service_only",
  "health, fitness & wellbeing": "service_only",
  "beauty & mobile spa": "service_only",
  "care & home support": "service_only",
  "estate agent & landlord services": "service_only",
  "driving instructors": "service_only",
  "childcare & babysitting": "service_only",
  "legal services (solicitors)": "service_only",
  "financial services": "service_only",
  "holistic & alternative health": "service_only",
  "taxi & transport": "service_only",
  "courier, parcel & express delivery": "service_only",
  "general labour, trade mates & site helpers": "service_only",
  "security services, manned guarding & event security": "service_only",
  "education & coaching": "service_only",
  "financial & legal": "service_only",
  "creative & media": "service_only",
  "health & wellness": "service_only",
  "business & technical": "service_only",
};

export function isValidBomProfileType(raw: unknown): raw is BomProfileType {
  return (
    typeof raw === "string" &&
    (BOM_PROFILE_TYPES as readonly string[]).includes(raw.trim().toLowerCase())
  );
}

/**
 * Resolves the authoritative BOM profile for any AnyTrader category.
 * Precedence:
 * 1. Explicit Admin override (`categoryDoc.bomProfile`) stored in `platform_categories`
 * 2. Exact canonical category name mapping across all 96+ categories
 * 3. Safe keyword inference for newly added Admin categories
 * 4. Conservative fallback to `construction_supply` if trade-like, else `service_only`
 */
export function resolveCategoryBomProfile(
  categoryName?: string | null,
  explicitOverride?: string | null
): BomProfileConfig {
  if (explicitOverride && isValidBomProfileType(explicitOverride)) {
    return BOM_PROFILE_CONFIGS[explicitOverride.trim().toLowerCase() as BomProfileType];
  }

  const normalized = String(categoryName || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

  if (!normalized) {
    return BOM_PROFILE_CONFIGS.construction_supply;
  }

  // Handle slash-replaced Firestore doc IDs (e.g. "Handyman - General")
  const direct =
    EXPLICIT_CATEGORY_BOM_MAP[normalized] ||
    EXPLICIT_CATEGORY_BOM_MAP[normalized.replace(/\s*-\s*/g, " / ")];
  if (direct) {
    return BOM_PROFILE_CONFIGS[direct];
  }

  // Keyword inference for custom admin-created categories
  if (
    /(tyre|tire|mechanic|vehicle|car repair|bodywork|appliance|cctv|alarm|solar|heat pump|aerial|av\b)/i.test(
      normalized
    )
  ) {
    return BOM_PROFILE_CONFIGS.automotive_parts;
  }
  if (
    /(window|glaz|blind|shutter|curtain|upholster|weld|metalwork|signage|concrete|tarmac)/i.test(
      normalized
    )
  ) {
    return BOM_PROFILE_CONFIGS.made_to_measure;
  }
  if (/(hire|rental|skip|scaffold|removal|plant|machinery)/i.test(normalized)) {
    return BOM_PROFILE_CONFIGS.hire_and_logistics;
  }
  if (/(cake|cater|party|event|wedding|florist|tailor|staging|interior design)/i.test(normalized)) {
    return BOM_PROFILE_CONFIGS.event_lifestyle_supplies;
  }
  if (
    /(plumb|electr|build|carpent|joiner|paint|decor|roof|til|mason|landscap|garden|gutter|drain|damp|kitchen|bath|plaster|gas|boiler|floor|insul|fire door|handyman|locksmith|driveway|groundwork)/i.test(
      normalized
    )
  ) {
    return BOM_PROFILE_CONFIGS.construction_supply;
  }

  return BOM_PROFILE_CONFIGS.service_only;
}
