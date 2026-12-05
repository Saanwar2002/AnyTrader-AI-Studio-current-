/**
 * AnyTrader Multi-Role Bookkeeping Core (Pure Module — Shared Client & Server)
 *
 * Zero Node/Firebase SDK imports. Enforces:
 * - Role-based eligibility (Strictly AnyTrader; blocks Homeowners & AnyRoller)
 * - Tier & 1-Month (30-Day) Paid-Tier Trial + Top-Tier Unlimited policy
 * - UK HMRC Tax Year (6 April – 5 April) & MTD-aligned Quarters
 * - HMRC SA103 / SA105 / Agency Category Registry
 * - HMRC Cumulative Mileage Allowance Engine (45p -> 25p car/van; 24p motorcycle)
 * - Agency Operating vs Recharged-to-Landlord accounting separation math
 * - Formula-safe CSV export & Accountant Pack Profit & Loss aggregation
 */

import {
  isAnyRollerDriverAccount,
  isConsultancyAccount,
  isPropertyBusinessAccount,
  isTradeProviderAccount,
  type AccountRoleLike,
} from "./accountRoles";
import {
  isTerminalSubscriptionStatus,
  resolveEffectiveTraderTier,
  type CanonicalTraderTierKey,
} from "./billingSubscriptionHelpers";
import { hasActiveSiteVisitSubscription } from "./siteVisitEntitlements";
import {
  estimateUkSoleTraderTaxReserve,
  type UkTaxEstimatorResult,
} from "./ukTaxEstimator";

export type BookkeepingRoleGroup =
  | "trades"
  | "consultancy"
  | "landlord"
  | "agency_property"
  | "ineligible";

export type BookkeepingEntryType = "income" | "expense" | "mileage";

export type BookkeepingEntrySource =
  | "manual"
  | "auto_platform_invoice"
  | "auto_site_visit_invoice"
  | "auto_consultancy_invoice"
  | "auto_consultancy_project_expense"
  | "auto_platform_commission"
  | "auto_platform_subscription"
  | "auto_platform_addon";

export type BookkeepingLinkType =
  | "general"
  | "platform_job"
  | "site_visit"
  | "consultancy_project"
  | "property";

export type BookkeepingPaymentMethod =
  | "bank_transfer"
  | "card"
  | "cash"
  | "trade_account"
  | "stripe_platform"
  | "other";

export type BookkeepingAccountingTreatment =
  | "agency_operating"
  | "client_disbursement";

export type BookkeepingRechargeStatus = "na" | "pending" | "settled";

export type BookkeepingVehicleType = "car_van" | "motorcycle";

export type BookkeepingPeriodPreset =
  | "monthly"
  | "quarterly"
  | "tax_year"
  | "custom";

export interface BookkeepingCategorySpec {
  code: string;
  label: string;
  hmrcBox: string;
  entryType: "income" | "expense";
  roleGroups: BookkeepingRoleGroup[];
  description: string;
}

export interface BookkeepingEntry {
  id: string;
  ownerUid: string;
  createdByUid?: string;
  roleGroup: BookkeepingRoleGroup;
  entryType: BookkeepingEntryType;
  source: BookkeepingEntrySource;
  isAutoSynced: boolean;
  isReadOnly: boolean;
  taxYear: string; // e.g. "2026-27"
  entryDate: string; // YYYY-MM-DD
  counterpartyName: string; // Supplier (expense) or Client/Payer (income)
  description: string;
  notes?: string;
  categoryCode: string;
  categoryLabel?: string;
  grossAmountGbp: number;
  vatAmountGbp: number;
  netAmountGbp: number;
  paymentMethod: BookkeepingPaymentMethod;
  isAllowableForTax: boolean;
  accountingTreatment: BookkeepingAccountingTreatment;
  rechargeStatus: BookkeepingRechargeStatus;
  linkType: BookkeepingLinkType;
  linkedJobId?: string | null;
  linkedSiteVisitId?: string | null;
  linkedProjectId?: string | null;
  linkedPropertyId?: string | null;
  linkedLabel?: string | null;
  sourceRefId?: string | null;
  // Mileage fields
  vehicleType?: BookkeepingVehicleType;
  originLabel?: string;
  destinationLabel?: string;
  isRoundTrip?: boolean;
  singleWayMiles?: number;
  miles?: number;
  cumulativeTaxYearMilesBefore?: number;
  appliedRateSummary?: string;
  // Receipt / Remittance evidence
  receiptStoragePath?: string | null;
  receiptMimeType?: string | null;
  receiptOriginalName?: string | null;
  receiptUploadedAt?: string | null;
  aiExtractionUsed?: boolean;
  aiConfidence?: "high" | "medium" | "low" | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface BookkeepingAdminConfig {
  enabled: boolean;
  trialDays: number;
  monthlyAddonPriceGbp: number;
  enabledRoleGroups: BookkeepingRoleGroup[];
  landlordProCountsAsTopTierForPrivateLandlord: boolean;
}

export const DEFAULT_BOOKKEEPING_ADMIN_CONFIG: BookkeepingAdminConfig = {
  enabled: true,
  trialDays: 30,
  monthlyAddonPriceGbp: 9.99,
  enabledRoleGroups: ["trades", "consultancy", "landlord", "agency_property"], // All 4 AnyTrader phases live
  landlordProCountsAsTopTierForPrivateLandlord: false,
};

export type BookkeepingIncludedVia =
  | "platinum"
  | "site_visit_team"
  | "gotham_saas"
  | "landlord_pro"
  | null;

export interface BookkeepingAccessEvaluation {
  eligible: boolean;
  phaseLive: boolean;
  ineligibleReason: string | null;
  roleGroup: BookkeepingRoleGroup;
  roleGroupLabel: string;
  tierKey: string;
  tierLabel: string;
  topTierLabel: string;
  includedVia: BookkeepingIncludedVia;
  isTopTierUnlimited: boolean;
  hasPaidAddonSubscription: boolean;
  addonCancelAtPeriodEnd: boolean;
  addonCurrentPeriodEnd: string | null;
  monthlyAddonPriceGbp: number;
  canSubscribeAddon: boolean;
  isPaidMiddleOrBottomTier: boolean;
  isEntitled: boolean;
  isTrial: boolean;
  trialConsumed: boolean;
  canStartTrial: boolean;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialDaysRemaining: number;
  isReadOnlyArchive: boolean;
  canWrite: boolean;
  canExport: boolean;
  canReadHistorical: boolean;
  lockReason:
    | "not_eligible"
    | "phase_not_launched"
    | "upgrade_required"
    | "trial_not_started"
    | "trial_expired"
    | "subscription_inactive"
    | null;
  upgradeRoute: string;
}

export const BOOKKEEPING_TRIAL_DAYS_DEFAULT = 30;
export const BOOKKEEPING_ADDON_PRICE_GBP_DEFAULT = 9.99;
export const HMRC_CAR_VAN_FIRST_BAND_MILES = 10000;
export const HMRC_CAR_VAN_HIGH_RATE_GBP = 0.45;
export const HMRC_CAR_VAN_LOW_RATE_GBP = 0.25;
export const HMRC_MOTORCYCLE_RATE_GBP = 0.24;

export const BOOKKEEPING_EXPENSE_CATEGORIES: readonly BookkeepingCategorySpec[] = [
  {
    code: "materials_stock",
    label: "Materials, Parts & Stock",
    hmrcBox: "SA103 Box 17 (Cost of goods)",
    entryType: "expense",
    roleGroups: ["trades", "landlord", "agency_property"],
    description: "Timber, boilers, fittings, consumables, electrical parts, and job stock.",
  },
  {
    code: "subcontractors",
    label: "Subcontractors & Site Labour",
    hmrcBox: "SA103 Box 18 (Construction/Subcontractors)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "agency_property"],
    description: "CIS subcontractors, trade mates, site helpers, and specialist sub-consultants.",
  },
  {
    code: "vehicle_fuel",
    label: "Van, Fuel & Vehicle Running Costs",
    hmrcBox: "SA103 Box 20 (Car, van & travel)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "agency_property"],
    description: "Diesel, petrol, van insurance, servicing, parking, tolls, and ULEZ charges.",
  },
  {
    code: "hmrc_mileage",
    label: "HMRC Business Mileage Allowance",
    hmrcBox: "SA103 Box 20 (Simplified Mileage)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "45p/mile first 10,000 UK tax-year miles, 25p/mile thereafter (24p motorcycle).",
  },
  {
    code: "tools_equipment",
    label: "Tools, Plant & Equipment",
    hmrcBox: "SA103 Box 22 (Repairs & Renewals / Capital)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy"],
    description: "Power tools, ladders, test meters, plant hire, and equipment repairs.",
  },
  {
    code: "software_subscriptions",
    label: "Software, Subscriptions & Platform Tools",
    hmrcBox: "SA103 Box 23 (Phone, fax, stationery & office)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "AnyTrader subscriptions, Site Visit Pro, phone bills, accounting & trade apps.",
  },
  {
    code: "platform_marketing",
    label: "Platform Fees, Commissions & Marketing",
    hmrcBox: "SA103 Box 24 (Advertising & business entertainment)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "AnyTrader escrow commissions, boosts, featured ads, portals, and lead fees.",
  },
  {
    code: "insurance_certs",
    label: "Trade Insurance, Gas Safe / NICEIC & Accreditations",
    hmrcBox: "SA103 Box 28 (Other allowable / Insurance)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "Public liability, professional indemnity, Gas Safe, NICEIC, CP12 & memberships.",
  },
  {
    code: "workwear_ppe",
    label: "Workwear & PPE",
    hmrcBox: "SA103 Box 28 (Protective clothing)",
    entryType: "expense",
    roleGroups: ["trades"],
    description: "Safety boots, hi-vis jackets, branded workwear, helmets, and protective gear.",
  },
  {
    code: "premises_yard",
    label: "Yard, Storage, Office & Utilities",
    hmrcBox: "SA103 Box 21 (Rent, rates, power & insurance)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "agency_property"],
    description: "Lock-up rent, storage unit, workshop utilities, or business office rent.",
  },
  {
    code: "property_repairs",
    label: "Property Repairs & Maintenance",
    hmrcBox: "SA105 Box 25 (Property repairs & maintenance)",
    entryType: "expense",
    roleGroups: ["landlord", "agency_property"],
    description: "Allowable repairs, boiler servicing, electrical fixes, roof repairs, and contractor maintenance.",
  },
  {
    code: "property_rates_insurance",
    label: "Landlord Insurance, Ground Rent & Service Charges",
    hmrcBox: "SA105 Box 24 (Rent, rates, insurance & ground rents)",
    entryType: "expense",
    roleGroups: ["landlord"],
    description: "Landlord buildings/contents insurance, ground rent, leasehold service charges, and void council tax.",
  },
  {
    code: "property_management_letting_fees",
    label: "Letting Agent, Management & Tenant-Find Fees",
    hmrcBox: "SA105 Box 26 (Legal, management & other professional fees)",
    entryType: "expense",
    roleGroups: ["landlord"],
    description: "Monthly letting agency commission, tenant-find fees, referencing, and inventory check-in/out fees.",
  },
  {
    code: "property_compliance_certs",
    label: "CP12 Gas Safety, EICR, EPC & Property Licensing",
    hmrcBox: "SA105 Box 25 / Box 29 (Compliance & statutory certificates)",
    entryType: "expense",
    roleGroups: ["landlord", "agency_property"],
    description: "Annual Gas Safety CP12, 5-year EICR electrical inspections, EPC assessments, and selective/HMO licences.",
  },
  {
    code: "property_utilities_voids",
    label: "Void Utilities, Cleaning & Domestic Items Replacement",
    hmrcBox: "SA105 Box 24 / Box 28 (Property running costs & replacements)",
    entryType: "expense",
    roleGroups: ["landlord"],
    description: "End-of-tenancy cleaning, void-period gas/electric/water bills, and like-for-like white goods replacements.",
  },
  {
    code: "property_finance_s24",
    label: "Residential Finance & Mortgage Interest (Section 24)",
    hmrcBox: "SA105 Box 44 (Residential finance costs — 20% credit)",
    entryType: "expense",
    roleGroups: ["landlord"],
    description: "Tracked separately for UK Section 24 basic-rate 20% tax credit calculation (excluded from operating P&L).",
  },
  {
    code: "client_software_licenses",
    label: "SaaS Tools, Cloud Hosting & Client Licences",
    hmrcBox: "SA103 Box 23 (Phone, fax, stationery & office)",
    entryType: "expense",
    roleGroups: ["consultancy"],
    description: "Design/dev SaaS, Zoom, CRM, cloud hosting, project tools, and client licences.",
  },
  {
    code: "professional_indemnity",
    label: "Professional Indemnity & Liability Insurance",
    hmrcBox: "SA103 Box 28 (Other allowable / Insurance)",
    entryType: "expense",
    roleGroups: ["consultancy", "agency_property"],
    description: "Professional indemnity, cyber cover, public liability, and errors & omissions insurance.",
  },
  {
    code: "client_travel_subsistence",
    label: "Client Travel, Rail, Flights & Accommodation",
    hmrcBox: "SA103 Box 20 (Car, van & travel)",
    entryType: "expense",
    roleGroups: ["consultancy", "trades", "agency_property"],
    description: "Train tickets, flights, hotels, taxis, and allowable subsistence for client engagements.",
  },
  {
    code: "cpd_training_memberships",
    label: "CPD Training, Courses & Professional Memberships",
    hmrcBox: "SA103 Box 28 (Other allowable business expenses)",
    entryType: "expense",
    roleGroups: ["consultancy", "trades", "agency_property"],
    description: "Continuing professional development, conferences, chartered body dues, and reference books.",
  },
  {
    code: "home_office_coworking",
    label: "Home Office, Coworking & Studio / Venue Rent",
    hmrcBox: "SA103 Box 21 (Rent, rates, power & insurance)",
    entryType: "expense",
    roleGroups: ["consultancy"],
    description: "Coworking desks, studio hire, event venue hire, and allowable use-of-home office costs.",
  },
  {
    code: "agency_portal_listing_fees",
    label: "Property Portals, Referencing, AML & Client Money Protection",
    hmrcBox: "SA103 Box 24 / CT600 (Agency Marketing & Compliance)",
    entryType: "expense",
    roleGroups: ["agency_property"],
    description: "Rightmove/Zoopla/OnTheMarket portal feeds, tenant referencing, AML checks, and CMP/redress fees.",
  },
  {
    code: "agency_staff_branch_costs",
    label: "Branch Overheads, Signage Boards & Agency Operations",
    hmrcBox: "SA103 Box 21 / CT600 (Premises & Operating Overheads)",
    entryType: "expense",
    roleGroups: ["agency_property"],
    description: "To-Let/For-Sale board erections, key management, branch utilities, stationery, and office overheads.",
  },
  {
    code: "legal_professional",
    label: "Accountancy, Legal & Dispute Fees",
    hmrcBox: "SA103 Box 27 (Accountancy, legal & professional)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "Accountant fees, legal advice, and non-refunded dispute mediation stakes.",
  },
  {
    code: "other_allowable",
    label: "Other Allowable Business Expenses",
    hmrcBox: "SA103 Box 29 (Other business expenses)",
    entryType: "expense",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "Waste disposal, skip hire, training courses, and other allowable costs.",
  },
] as const;

export const BOOKKEEPING_INCOME_CATEGORIES: readonly BookkeepingCategorySpec[] = [
  {
    code: "platform_job_income",
    label: "AnyTrader Platform Job Income",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["trades", "consultancy"],
    description: "Auto-synced paid invoices from AnyTrader platform jobs & escrow releases.",
  },
  {
    code: "site_visit_income",
    label: "Site Visit & TradeOS Invoice Income",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["trades", "consultancy"],
    description: "Auto-synced paid private invoices from Site Visit Pro & TradeOS.",
  },
  {
    code: "private_job_cash_bank",
    label: "Private Off-Platform Job (Bank / Cash / Card)",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["trades", "consultancy"],
    description: "Direct private jobs paid by bank transfer, card reader, or cash outside AnyTrader.",
  },
  {
    code: "callout_diagnostic",
    label: "Call-Out, Survey & Diagnostic Fee",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["trades", "consultancy"],
    description: "Paid site surveys, emergency call-outs, fault-finding, and inspection fees.",
  },
  {
    code: "maintenance_retainer",
    label: "Maintenance Contract / Retainer",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["trades", "consultancy", "agency_property"],
    description: "Recurring maintenance contracts, commercial retainers, or management retainers.",
  },
  {
    code: "materials_reimbursement",
    label: "Materials Resale / Customer Reimbursement",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["trades"],
    description: "Parts or materials billed directly to a customer outside an AnyTrader invoice.",
  },
  {
    code: "rental_income",
    label: "Tenant Rental Income",
    hmrcBox: "SA105 Box 20 (Total rents & property income)",
    entryType: "income",
    roleGroups: ["landlord"],
    description: "Monthly residential, HMO, or commercial rent receipts linked per property or unit.",
  },
  {
    code: "deposit_retention_dilapidations",
    label: "Deposit Retention & Tenant Dilapidations Recovery",
    hmrcBox: "SA105 Box 20 (Other property income)",
    entryType: "income",
    roleGroups: ["landlord"],
    description: "Agreed tenancy deposit deductions retained to cover end-of-tenancy damage or unpaid rent.",
  },
  {
    code: "parking_garage_ancillary_rent",
    label: "Garage, Parking & Ancillary Property Income",
    hmrcBox: "SA105 Box 20 (Total rents & property income)",
    entryType: "income",
    roleGroups: ["landlord"],
    description: "Separate garage/parking lets, utility recharges, or service charge recoveries from tenants.",
  },
  {
    code: "agency_commission_fee",
    label: "Agency Management & Letting Commission",
    hmrcBox: "SA103 Box 15 / CT600 (Agency Turnover)",
    entryType: "income",
    roleGroups: ["agency_property"],
    description: "Letting fees, tenant-find fees, monthly management commissions, and tenancy renewal fees.",
  },
  {
    code: "agency_sales_commission",
    label: "Property Sales & Commercial Brokerage Commission",
    hmrcBox: "SA103 Box 15 / CT600 (Agency Turnover)",
    entryType: "income",
    roleGroups: ["agency_property"],
    description: "Residential sales commission, commercial leasing fees, and buyer acquisition fees.",
  },
  {
    code: "block_service_charge_mgmt",
    label: "Block Management & Service Charge Admin Fees",
    hmrcBox: "SA103 Box 15 / CT600 (Management Turnover)",
    entryType: "income",
    roleGroups: ["agency_property"],
    description: "Per-unit block management fees, RTM/RMC administration fees, and housing management contracts.",
  },
  {
    code: "developer_project_fee",
    label: "Development Management & Recharge Admin Fee",
    hmrcBox: "SA103 Box 15 / CT600 (Project Turnover)",
    entryType: "income",
    roleGroups: ["agency_property"],
    description: "Development project management fees, refurbishment oversight fees, and contractor coordination fees.",
  },
  {
    code: "consultancy_project_income",
    label: "AnyTrader Consultancy & Project Invoice",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["consultancy"],
    description: "Auto-synced paid invoices from AnyTrader Consultancy engagements & projects.",
  },
  {
    code: "consultancy_session_fee",
    label: "1-to-1 Session, Coaching or Advisory Fee",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["consultancy"],
    description: "Direct consulting sessions, workshops, coaching calls, or day-rate engagements.",
  },
  {
    code: "consultancy_retainer",
    label: "Monthly Advisory / Consultancy Retainer",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["consultancy"],
    description: "Recurring monthly advisory, strategy, production, or agency retainers.",
  },
  {
    code: "consultancy_milestone_fee",
    label: "Off-Platform Project / Milestone Fee",
    hmrcBox: "SA103 Box 15 (Turnover)",
    entryType: "income",
    roleGroups: ["consultancy"],
    description: "Fixed-fee project deliverables or event production fees billed outside AnyTrader.",
  },
  {
    code: "other_business_income",
    label: "Other Business Income",
    hmrcBox: "SA103 Box 16 (Other business income)",
    entryType: "income",
    roleGroups: ["trades", "consultancy", "landlord", "agency_property"],
    description: "Scrap metal rebates, supplier cashback, insurance payouts, or miscellaneous income.",
  },
] as const;

/**
 * Maps legacy ConsultancyProjects free-text `expenses` category labels into canonical UK SA103 categories
 * without mutating any legacy Firestore documents.
 */
export function mapLegacyConsultancyCategoryToHmrc(rawCategory?: string | null): string {
  const clean = String(rawCategory || "").trim().toLowerCase();
  if (!clean) return "other_allowable";
  if (/(travel|train|rail|flight|hotel|taxi|uber|airfare|subsistence|mileage|parking)/.test(clean)) {
    return "client_travel_subsistence";
  }
  if (/(software|saas|subscription|cloud|hosting|domain|license|licence|app|zoom|figma|adobe)/.test(clean)) {
    return "client_software_licenses";
  }
  if (/(venue|studio|office|cowork|desk|room hire|utility|utilities|\brent\b)/.test(clean)) {
    return "home_office_coworking";
  }
  if (/(insurance|indemnity|liability|pi cover)/.test(clean)) {
    return "professional_indemnity";
  }
  if (/(subcontract|sub-consult|freelanc|crew|contractor|dj|cater|supplier|vendor|staff|labour|labor)/.test(clean)) {
    return "subcontractors";
  }
  if (/(marketing|advert|promo|sponsor|social|print|branding)/.test(clean)) {
    return "platform_marketing";
  }
  if (/(legal|accountant|accountancy|solicitor|audit|bookkeep)/.test(clean)) {
    return "legal_professional";
  }
  if (/(training|course|cpd|conference|seminar|membership|book|cert)/.test(clean)) {
    return "cpd_training_memberships";
  }
  if (/(equip|laptop|camera|mic|audio|lighting|gear|hardware|tool)/.test(clean)) {
    return "tools_equipment";
  }
  if (/(fuel|petrol|diesel|van|car)/.test(clean)) {
    return "vehicle_fuel";
  }
  return "other_allowable";
}

export function roundGbp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function getBookkeepingCategoryLabel(
  code: string,
  entryType?: BookkeepingEntryType
): string {
  const clean = String(code || "").trim().toLowerCase();
  if (entryType === "income") {
    const found = BOOKKEEPING_INCOME_CATEGORIES.find((c) => c.code === clean);
    if (found) return found.label;
  }
  const exp = BOOKKEEPING_EXPENSE_CATEGORIES.find((c) => c.code === clean);
  if (exp) return exp.label;
  const inc = BOOKKEEPING_INCOME_CATEGORIES.find((c) => c.code === clean);
  if (inc) return inc.label;
  return clean ? clean.replace(/_/g, " ") : "Uncategorized";
}

export function getBookkeepingCategoriesForRole(
  roleGroup: BookkeepingRoleGroup,
  entryType: "income" | "expense"
): BookkeepingCategorySpec[] {
  const source =
    entryType === "income"
      ? BOOKKEEPING_INCOME_CATEGORIES
      : BOOKKEEPING_EXPENSE_CATEGORIES;
  const effectiveRole: BookkeepingRoleGroup =
    roleGroup === "ineligible" ? "trades" : roleGroup;
  return source.filter((c) => c.roleGroups.includes(effectiveRole));
}

export function isValidBookkeepingCategoryCode(
  code: string,
  entryType: BookkeepingEntryType
): boolean {
  const clean = String(code || "").trim().toLowerCase();
  if (entryType === "mileage") return clean === "hmrc_mileage";
  const pool =
    entryType === "income"
      ? BOOKKEEPING_INCOME_CATEGORIES
      : BOOKKEEPING_EXPENSE_CATEGORIES;
  return pool.some((c) => c.code === clean);
}

/**
 * Resolves the canonical AnyTrader Bookkeeping role group.
 * Strictly excludes standard Homeowners, AnyRoller Drivers/Passengers, Anonymous & Disabled accounts.
 */
export function resolveBookkeepingRoleGroup(
  profile?: (AccountRoleLike & Record<string, any>) | null
): BookkeepingRoleGroup {
  if (!profile) return "ineligible";
  if (profile.isAnonymous === true || profile.isDisabled === true) {
    return "ineligible";
  }

  const role = String(profile.role || "").trim().toLowerCase();
  const activeRole = String(profile.activeRole || "").trim().toLowerCase();
  const portal = String(profile.portal || "").trim().toLowerCase();

  // Hard AnyRoller & non-business homeowner exclusion
  if (
    portal === "rides" ||
    role === "driver" ||
    role === "fleet_driver" ||
    role === "passenger" ||
    activeRole === "driver" ||
    activeRole === "passenger" ||
    (isAnyRollerDriverAccount(profile) && !isTradeProviderAccount(profile) && !isConsultancyAccount(profile))
  ) {
    return "ineligible";
  }

  const hasExplicitLandlordIdentity = Boolean(
    role === "landlord" ||
      profile.isLandlord === true ||
      profile.isLandlordPro === true ||
      profile.hasLandlordPro === true ||
      String(profile.homeownerTierId || "").trim().toLowerCase() === "landlord" ||
      String(profile.tier || "").trim().toLowerCase() === "landlord" ||
      String(profile.subscriptionType || "").trim().toLowerCase() === "landlord"
  );

  if ((role === "homeowner" || role === "customer") && !hasExplicitLandlordIdentity) {
    return "ineligible";
  }

  if (isTradeProviderAccount(profile)) {
    return "trades";
  }

  if (isConsultancyAccount(profile) || role === "consultant") {
    return "consultancy";
  }

  if (
    isPropertyBusinessAccount(profile) ||
    hasExplicitLandlordIdentity ||
    role === "estate_agent" ||
    role === "property_manager"
  ) {
    const bizCat = String(profile.businessCategory || "").trim().toLowerCase();
    const isExplicitAgencyProfile =
      role === "estate_agent" ||
      role === "property_manager" ||
      [
        "estate_agency",
        "letting_agency",
        "block_management",
        "commercial_property",
        "housing_association",
        "property_developer",
      ].includes(bizCat);
    if (isExplicitAgencyProfile) {
      return "agency_property";
    }
    if (
      hasExplicitLandlordIdentity ||
      bizCat === "private_landlord" ||
      bizCat === "portfolio_landlord"
    ) {
      return "landlord";
    }
    return "agency_property";
  }

  return "ineligible";
}

export function getRoleGroupDisplayLabel(roleGroup: BookkeepingRoleGroup): string {
  switch (roleGroup) {
    case "trades":
      return "Trades & Field Services";
    case "consultancy":
      return "Consultancy & Professional Services";
    case "landlord":
      return "Landlord Portfolio";
    case "agency_property":
      return "Estate Agency & Property Management";
    default:
      return "Standard Account";
  }
}

export function parseBookkeepingTimestampMs(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    const obj = value as any;
    if (typeof obj.toMillis === "function") {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof obj.toDate === "function") {
      const ms = obj.toDate().getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof obj.seconds === "number") return obj.seconds * 1000;
    if (typeof obj._seconds === "number") return obj._seconds * 1000;
  }
  return null;
}

export function resolveBookkeepingAdminConfig(
  globalConfig?: Record<string, any> | null
): BookkeepingAdminConfig {
  const cfg = globalConfig?.paidAddons?.bookkeeping || {};
  const rawTrialDays = Number(cfg.trialDays);
  const trialDays =
    Number.isFinite(rawTrialDays) && rawTrialDays >= 7 && rawTrialDays <= 90
      ? Math.floor(rawTrialDays)
      : DEFAULT_BOOKKEEPING_ADMIN_CONFIG.trialDays;

  const rawAddonPrice = Number(cfg.monthlyAddonPriceGbp ?? cfg.price);
  const monthlyAddonPriceGbp =
    Number.isFinite(rawAddonPrice) && rawAddonPrice >= 1 && rawAddonPrice <= 199
      ? roundGbp(rawAddonPrice)
      : DEFAULT_BOOKKEEPING_ADMIN_CONFIG.monthlyAddonPriceGbp;

  const validRoles: BookkeepingRoleGroup[] = [
    "trades",
    "consultancy",
    "landlord",
    "agency_property",
  ];
  const enabledRoleGroups = Array.isArray(cfg.enabledRoleGroups)
    ? cfg.enabledRoleGroups.filter((r: unknown): r is BookkeepingRoleGroup =>
        validRoles.includes(r as BookkeepingRoleGroup)
      )
    : DEFAULT_BOOKKEEPING_ADMIN_CONFIG.enabledRoleGroups;

  return {
    enabled: cfg.enabled !== false,
    trialDays,
    monthlyAddonPriceGbp,
    enabledRoleGroups:
      enabledRoleGroups.length > 0
        ? enabledRoleGroups
        : DEFAULT_BOOKKEEPING_ADMIN_CONFIG.enabledRoleGroups,
    landlordProCountsAsTopTierForPrivateLandlord: Boolean(
      cfg.landlordProCountsAsTopTierForPrivateLandlord
    ),
  };
}

/**
 * Canonical Server & Client Entitlement Evaluator enforcing the Owner's Tier Policy:
 * - Top Tiers (Platinum Enterprise, Site Visit Team £79/mo, Gotham B2B): Included FREE Forever, Unlimited
 * - Standalone Bookkeeping Add-On (£9.99/mo): Unlimited access for any lower-tier eligible AnyTrader user
 * - Bottom & Middle Paid Tiers (Silver, Gold, Site Visit Solo £19/mo, Site Visit Pro £39/mo):
 *   1-Month (30-Day) one-time Free Trial -> Read-Only HMRC Archive on expiry (unlock via £9.99/mo Add-On or Top Tier)
 * - Free / Unpaid Tiers (Free Explorer / PAYG): Subscribe for £9.99/mo Add-On or upgrade to Top Tier
 */
export function evaluateBookkeepingAccess(
  profile?: Record<string, any> | null,
  globalConfig?: Record<string, any> | null,
  nowMs: number = Date.now()
): BookkeepingAccessEvaluation {
  const adminCfg = resolveBookkeepingAdminConfig(globalConfig);
  const roleGroup = resolveBookkeepingRoleGroup(profile);
  const roleGroupLabel = getRoleGroupDisplayLabel(roleGroup);

  if (roleGroup === "ineligible") {
    return {
      eligible: false,
      phaseLive: false,
      ineligibleReason:
        "AnyTrader Bookkeeping is exclusively available for AnyTrader business, trade, consultancy, and property profiles.",
      roleGroup,
      roleGroupLabel,
      tierKey: "none",
      tierLabel: "Not Eligible",
      topTierLabel: "Platinum Enterprise or Site Visit Team",
      includedVia: null,
      isTopTierUnlimited: false,
      hasPaidAddonSubscription: false,
      addonCancelAtPeriodEnd: false,
      addonCurrentPeriodEnd: null,
      monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
      canSubscribeAddon: false,
      isPaidMiddleOrBottomTier: false,
      isEntitled: false,
      isTrial: false,
      trialConsumed: false,
      canStartTrial: false,
      trialStartedAt: null,
      trialEndsAt: null,
      trialDaysRemaining: 0,
      isReadOnlyArchive: false,
      canWrite: false,
      canExport: false,
      canReadHistorical: false,
      lockReason: "not_eligible",
      upgradeRoute: "/billing",
    };
  }

  const phaseLive =
    adminCfg.enabled && adminCfg.enabledRoleGroups.includes(roleGroup);

  // Check standalone £9.99/mo Bookkeeping add-on subscription
  const addonStatus = String(profile?.bookkeepingSubscriptionStatus || "")
    .trim()
    .toLowerCase();
  const hasPaidAddonSubscription =
    !isTerminalSubscriptionStatus(addonStatus) &&
    Boolean(
      profile?.hasBookkeepingAddon &&
        (addonStatus === "" || addonStatus === "active" || addonStatus === "trialing")
    );
  const addonCancelAtPeriodEnd = Boolean(profile?.bookkeepingCancelAtPeriodEnd);
  const addonPeriodEndMs = parseBookkeepingTimestampMs(
    profile?.bookkeepingCurrentPeriodEnd
  );
  const addonCurrentPeriodEnd = addonPeriodEndMs
    ? new Date(addonPeriodEndMs).toISOString()
    : null;

  // Resolve tier status by role family
  let tierKey = "free";
  let tierLabel = "Free Explorer";
  let topTierLabel = "Platinum Enterprise or Site Visit Team";
  let includedVia: BookkeepingIncludedVia = null;
  let isTopTierUnlimited = false;
  let isPaidMiddleOrBottomTier = false;
  let upgradeRoute = "/billing";

  if (roleGroup === "trades" || roleGroup === "consultancy") {
    const traderTier = resolveEffectiveTraderTier(profile);
    const hasSiteVisit = hasActiveSiteVisitSubscription(profile, nowMs);
    const siteVisitPlan = String(profile?.siteVisitPlan || "")
      .trim()
      .toLowerCase();
    const isSiteVisitTeamActive = hasSiteVisit && siteVisitPlan === "team";

    tierKey = traderTier.canonicalTier;
    tierLabel = traderTier.displayName;
    topTierLabel = "Platinum Enterprise or Site Visit Team";
    upgradeRoute = "/billing";

    if (traderTier.isPaidActive && traderTier.canonicalTier === "platinum") {
      isTopTierUnlimited = true;
      includedVia = "platinum";
    } else if (isSiteVisitTeamActive) {
      isTopTierUnlimited = true;
      includedVia = "site_visit_team";
      tierKey = "site_visit_team";
      tierLabel = "Site Visit Team";
    } else if (
      (traderTier.isPaidActive &&
        (traderTier.canonicalTier === "pro" ||
          traderTier.canonicalTier === "premium")) ||
      hasSiteVisit
    ) {
      isPaidMiddleOrBottomTier = true;
      if (!traderTier.isPaidActive && hasSiteVisit) {
        if (siteVisitPlan === "pro") {
          tierKey = "site_visit_pro";
          tierLabel = "Site Visit Pro";
        } else {
          tierKey = "site_visit_solo";
          tierLabel = "Site Visit Solo";
        }
      }
    }
  } else {
    // Property & Agency roles (Phases 3–4 ready)
    const gothamStatus = String(profile?.gothamSubscriptionStatus || "")
      .trim()
      .toLowerCase();
    const isGothamActive =
      !isTerminalSubscriptionStatus(gothamStatus) &&
      Boolean(
        profile?.isGothamSubscriber ||
          profile?.subscriptionType === "gotham_saas"
      );

    const landlordStatus = String(
      profile?.homeownerSubscriptionStatus || profile?.subscriptionStatus || ""
    )
      .trim()
      .toLowerCase();
    const isLandlordProActive =
      !isTerminalSubscriptionStatus(landlordStatus) &&
      Boolean(
        profile?.isLandlordPro ||
          profile?.subscriptionType === "landlord" ||
          String(profile?.tierId || "").toLowerCase().includes("landlord")
      );

    topTierLabel = "Gotham Enterprise B2B";
    upgradeRoute = "/gotham-portal";

    if (isGothamActive) {
      tierKey = "gotham_saas";
      tierLabel = "Gotham Enterprise B2B";
      isTopTierUnlimited = true;
      includedVia = "gotham_saas";
    } else if (isLandlordProActive) {
      tierKey = "landlord_pro";
      tierLabel = "Landlord Pro";
      const businessCat = String(profile?.businessCategory || "").toLowerCase();
      const isPrivateLandlord =
        businessCat === "private_landlord" ||
        (roleGroup === "landlord" && businessCat !== "portfolio_landlord");
      if (
        isPrivateLandlord &&
        adminCfg.landlordProCountsAsTopTierForPrivateLandlord
      ) {
        isTopTierUnlimited = true;
        includedVia = "landlord_pro";
      } else {
        isPaidMiddleOrBottomTier = true;
      }
    } else {
      tierKey = "free";
      tierLabel = "Standard Free";
      upgradeRoute = "/billing";
    }
  }

  const trialStartedMs = parseBookkeepingTimestampMs(
    profile?.bookkeepingTrialStartedAt
  );
  const trialEndsMs = parseBookkeepingTimestampMs(
    profile?.bookkeepingTrialEndsAt
  );
  const trialStartedAt = trialStartedMs
    ? new Date(trialStartedMs).toISOString()
    : null;
  const trialEndsAt = trialEndsMs ? new Date(trialEndsMs).toISOString() : null;
  const trialConsumed = Boolean(
    trialStartedMs || profile?.bookkeepingTrialConsumedAt
  );
  const hasHistoricalRecords = Boolean(
    trialConsumed ||
      profile?.bookkeepingHasRecords ||
      profile?.bookkeepingLastEntryAt ||
      profile?.bookkeepingStripeSubscriptionId
  );

  if (!phaseLive) {
    return {
      eligible: true,
      phaseLive: false,
      ineligibleReason: `Bookkeeping for ${roleGroupLabel} is scheduled for an upcoming rollout phase.`,
      roleGroup,
      roleGroupLabel,
      tierKey,
      tierLabel,
      topTierLabel,
      includedVia,
      isTopTierUnlimited,
      hasPaidAddonSubscription,
      addonCancelAtPeriodEnd,
      addonCurrentPeriodEnd,
      monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
      canSubscribeAddon: false,
      isPaidMiddleOrBottomTier,
      isEntitled: false,
      isTrial: false,
      trialConsumed,
      canStartTrial: false,
      trialStartedAt,
      trialEndsAt,
      trialDaysRemaining: 0,
      isReadOnlyArchive: false,
      canWrite: false,
      canExport: false,
      canReadHistorical: false,
      lockReason: "phase_not_launched",
      upgradeRoute,
    };
  }

  // Case 1: Top Tier (Platinum Enterprise, Site Visit Team, or Gotham B2B) -> Free Forever, Unlimited
  if (isTopTierUnlimited) {
    return {
      eligible: true,
      phaseLive: true,
      ineligibleReason: null,
      roleGroup,
      roleGroupLabel,
      tierKey,
      tierLabel,
      topTierLabel,
      includedVia,
      isTopTierUnlimited: true,
      hasPaidAddonSubscription,
      addonCancelAtPeriodEnd,
      addonCurrentPeriodEnd,
      monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
      canSubscribeAddon: false,
      isPaidMiddleOrBottomTier: false,
      isEntitled: true,
      isTrial: false,
      trialConsumed,
      canStartTrial: false,
      trialStartedAt,
      trialEndsAt,
      trialDaysRemaining: 0,
      isReadOnlyArchive: false,
      canWrite: true,
      canExport: true,
      canReadHistorical: true,
      lockReason: null,
      upgradeRoute,
    };
  }

  // Case 2: Active Standalone Paid Bookkeeping Add-On (£9.99/mo) -> Unlimited Access
  if (hasPaidAddonSubscription) {
    return {
      eligible: true,
      phaseLive: true,
      ineligibleReason: null,
      roleGroup,
      roleGroupLabel,
      tierKey,
      tierLabel,
      topTierLabel,
      includedVia: null,
      isTopTierUnlimited: false,
      hasPaidAddonSubscription: true,
      addonCancelAtPeriodEnd,
      addonCurrentPeriodEnd,
      monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
      canSubscribeAddon: false,
      isPaidMiddleOrBottomTier,
      isEntitled: true,
      isTrial: false,
      trialConsumed,
      canStartTrial: false,
      trialStartedAt,
      trialEndsAt,
      trialDaysRemaining: 0,
      isReadOnlyArchive: false,
      canWrite: true,
      canExport: true,
      canReadHistorical: true,
      lockReason: null,
      upgradeRoute,
    };
  }

  // Case 3: Bottom / Middle Paid Tier (Silver, Gold, Site Visit Solo, Site Visit Pro) -> 1-Month Free Trial + £9.99/mo Add-On option
  if (isPaidMiddleOrBottomTier) {
    if (!trialConsumed) {
      return {
        eligible: true,
        phaseLive: true,
        ineligibleReason: null,
        roleGroup,
        roleGroupLabel,
        tierKey,
        tierLabel,
        topTierLabel,
        includedVia: null,
        isTopTierUnlimited: false,
        hasPaidAddonSubscription: false,
        addonCancelAtPeriodEnd: false,
        addonCurrentPeriodEnd: null,
        monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
        canSubscribeAddon: true,
        isPaidMiddleOrBottomTier: true,
        isEntitled: false,
        isTrial: false,
        trialConsumed: false,
        canStartTrial: true,
        trialStartedAt: null,
        trialEndsAt: null,
        trialDaysRemaining: adminCfg.trialDays,
        isReadOnlyArchive: false,
        canWrite: false,
        canExport: hasHistoricalRecords,
        canReadHistorical: hasHistoricalRecords,
        lockReason: "trial_not_started",
        upgradeRoute,
      };
    }

    const isTrialActive = trialEndsMs !== null && nowMs < trialEndsMs;
    if (isTrialActive) {
      const trialDaysRemaining = Math.max(
        1,
        Math.ceil((trialEndsMs - nowMs) / (24 * 60 * 60 * 1000))
      );
      return {
        eligible: true,
        phaseLive: true,
        ineligibleReason: null,
        roleGroup,
        roleGroupLabel,
        tierKey,
        tierLabel,
        topTierLabel,
        includedVia: null,
        isTopTierUnlimited: false,
        hasPaidAddonSubscription: false,
        addonCancelAtPeriodEnd: false,
        addonCurrentPeriodEnd: null,
        monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
        canSubscribeAddon: true,
        isPaidMiddleOrBottomTier: true,
        isEntitled: true,
        isTrial: true,
        trialConsumed: true,
        canStartTrial: false,
        trialStartedAt,
        trialEndsAt,
        trialDaysRemaining,
        isReadOnlyArchive: false,
        canWrite: true,
        canExport: true,
        canReadHistorical: true,
        lockReason: null,
        upgradeRoute,
      };
    }

    // Trial Expired -> HMRC Safe Read-Only Archive until £9.99/mo Add-On or Top Tier upgrade
    return {
      eligible: true,
      phaseLive: true,
      ineligibleReason: null,
      roleGroup,
      roleGroupLabel,
      tierKey,
      tierLabel,
      topTierLabel,
      includedVia: null,
      isTopTierUnlimited: false,
      hasPaidAddonSubscription: false,
      addonCancelAtPeriodEnd: false,
      addonCurrentPeriodEnd: null,
      monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
      canSubscribeAddon: true,
      isPaidMiddleOrBottomTier: true,
      isEntitled: false,
      isTrial: false,
      trialConsumed: true,
      canStartTrial: false,
      trialStartedAt,
      trialEndsAt,
      trialDaysRemaining: 0,
      isReadOnlyArchive: true,
      canWrite: false,
      canExport: true,
      canReadHistorical: true,
      lockReason: "trial_expired",
      upgradeRoute,
    };
  }

  // Case 4: Free / Unpaid / Lapsed Tier -> Subscribe £9.99/mo Add-On or upgrade to Top Tier
  return {
    eligible: true,
    phaseLive: true,
    ineligibleReason: null,
    roleGroup,
    roleGroupLabel,
    tierKey,
    tierLabel,
    topTierLabel,
    includedVia: null,
    isTopTierUnlimited: false,
    hasPaidAddonSubscription: false,
    addonCancelAtPeriodEnd: false,
    addonCurrentPeriodEnd: null,
    monthlyAddonPriceGbp: adminCfg.monthlyAddonPriceGbp,
    canSubscribeAddon: true,
    isPaidMiddleOrBottomTier: false,
    isEntitled: false,
    isTrial: false,
    trialConsumed,
    canStartTrial: false,
    trialStartedAt,
    trialEndsAt,
    trialDaysRemaining: 0,
    isReadOnlyArchive: hasHistoricalRecords,
    canWrite: false,
    canExport: hasHistoricalRecords,
    canReadHistorical: hasHistoricalRecords,
    lockReason: hasHistoricalRecords ? "subscription_inactive" : "upgrade_required",
    upgradeRoute,
  };
}

/**
 * Formats an ISO date string (YYYY-MM-DD) safely; defaults to today UTC.
 */
export function normalizeIsoDateOnly(raw?: unknown, fallbackNowMs: number = Date.now()): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const y = Number(match[1]);
      const m = Number(match[2]);
      const d = Number(match[3]);
      if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        const dt = new Date(Date.UTC(y, m - 1, d));
        if (
          dt.getUTCFullYear() === y &&
          dt.getUTCMonth() === m - 1 &&
          dt.getUTCDate() === d
        ) {
          return `${match[1]}-${match[2]}-${match[3]}`;
        }
      }
    }
  }
  const ms = parseBookkeepingTimestampMs(raw);
  const dt = new Date(ms ?? fallbackNowMs);
  return dt.toISOString().slice(0, 10);
}

/**
 * Resolves UK HMRC Tax Year key (6 April – 5 April).
 * Examples:
 * - "2026-04-06" -> "2026-27"
 * - "2026-04-05" -> "2025-26"
 * - "2027-01-15" -> "2026-27"
 */
export function resolveUkTaxYearKey(dateIso: string): string {
  const clean = normalizeIsoDateOnly(dateIso);
  const [yStr, mStr, dStr] = clean.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const startYear = month > 4 || (month === 4 && day >= 6) ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, "0");
  return `${startYear}-${endShort}`;
}

export function getCurrentUkTaxYearKey(nowMs: number = Date.now()): string {
  return resolveUkTaxYearKey(new Date(nowMs).toISOString().slice(0, 10));
}

export function getUkTaxYearBounds(taxYearKey: string): {
  taxYearKey: string;
  startDate: string;
  endDate: string;
  label: string;
} {
  const match = String(taxYearKey || "").trim().match(/^(\d{4})-(\d{2})$/);
  const startYear = match ? Number(match[1]) : Number(getCurrentUkTaxYearKey().slice(0, 4));
  const endYear = startYear + 1;
  const endShort = String(endYear % 100).padStart(2, "0");
  const normalizedKey = `${startYear}-${endShort}`;
  return {
    taxYearKey: normalizedKey,
    startDate: `${startYear}-04-06`,
    endDate: `${endYear}-04-05`,
    label: `UK Tax Year ${startYear}/${endShort} (6 Apr ${startYear} – 5 Apr ${endYear})`,
  };
}

export function getUkMtdQuarterBounds(
  taxYearKey: string,
  quarter: 1 | 2 | 3 | 4
): {
  startDate: string;
  endDate: string;
  label: string;
} {
  const { startDate: tyStart, taxYearKey: cleanKey } = getUkTaxYearBounds(taxYearKey);
  const startYear = Number(tyStart.slice(0, 4));
  const endYear = startYear + 1;
  switch (quarter) {
    case 1:
      return {
        startDate: `${startYear}-04-06`,
        endDate: `${startYear}-07-05`,
        label: `Q1 ${cleanKey} (6 Apr – 5 Jul ${startYear})`,
      };
    case 2:
      return {
        startDate: `${startYear}-07-06`,
        endDate: `${startYear}-10-05`,
        label: `Q2 ${cleanKey} (6 Jul – 5 Oct ${startYear})`,
      };
    case 3:
      return {
        startDate: `${startYear}-10-06`,
        endDate: `${endYear}-01-05`,
        label: `Q3 ${cleanKey} (6 Oct ${startYear} – 5 Jan ${endYear})`,
      };
    case 4:
    default:
      return {
        startDate: `${endYear}-01-06`,
        endDate: `${endYear}-04-05`,
        label: `Q4 ${cleanKey} (6 Jan – 5 Apr ${endYear})`,
      };
  }
}

export function getMonthBounds(yearMonth: string): {
  startDate: string;
  endDate: string;
  label: string;
} {
  const match = String(yearMonth || "").trim().match(/^(\d{4})-(\d{2})$/);
  const now = new Date();
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const month = match && Number(match[2]) >= 1 && Number(match[2]) <= 12
    ? Number(match[2])
    : now.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  const monthName = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return {
    startDate: `${year}-${mm}-01`,
    endDate: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
    label: monthName,
  };
}

export function resolvePeriodBounds(options: {
  preset: BookkeepingPeriodPreset;
  yearMonth?: string;
  taxYear?: string;
  quarter?: number;
  startDate?: string;
  endDate?: string;
  nowMs?: number;
}): {
  preset: BookkeepingPeriodPreset;
  startDate: string;
  endDate: string;
  label: string;
  taxYearKey: string;
} {
  const nowMs = options.nowMs ?? Date.now();
  const fallbackTaxYear = options.taxYear || getCurrentUkTaxYearKey(nowMs);

  if (options.preset === "monthly") {
    const ym = options.yearMonth || new Date(nowMs).toISOString().slice(0, 7);
    const bounds = getMonthBounds(ym);
    return {
      preset: "monthly",
      ...bounds,
      taxYearKey: resolveUkTaxYearKey(bounds.startDate),
    };
  }

  if (options.preset === "quarterly") {
    const q = ([1, 2, 3, 4].includes(Number(options.quarter))
      ? Number(options.quarter)
      : 1) as 1 | 2 | 3 | 4;
    const bounds = getUkMtdQuarterBounds(fallbackTaxYear, q);
    return {
      preset: "quarterly",
      ...bounds,
      taxYearKey: getUkTaxYearBounds(fallbackTaxYear).taxYearKey,
    };
  }

  if (options.preset === "custom" && options.startDate && options.endDate) {
    const s = normalizeIsoDateOnly(options.startDate, nowMs);
    const e = normalizeIsoDateOnly(options.endDate, nowMs);
    const [startDate, endDate] = s <= e ? [s, e] : [e, s];
    return {
      preset: "custom",
      startDate,
      endDate,
      label: `Custom Period (${startDate} to ${endDate})`,
      taxYearKey: resolveUkTaxYearKey(startDate),
    };
  }

  const ty = getUkTaxYearBounds(fallbackTaxYear);
  return {
    preset: "tax_year",
    startDate: ty.startDate,
    endDate: ty.endDate,
    label: ty.label,
    taxYearKey: ty.taxYearKey,
  };
}

export interface HmrcMileageCalculationResult {
  vehicleType: BookkeepingVehicleType;
  effectiveMiles: number;
  cumulativeMilesBefore: number;
  cumulativeMilesAfter: number;
  milesAtHighRate: number;
  milesAtLowRate: number;
  deductionGbp: number;
  appliedRateSummary: string;
}

/**
 * Computes UK HMRC Simplified Business Mileage Allowance for a trip,
 * accurately handling trips that straddle the 10,000-mile UK tax-year threshold.
 */
export function calculateHmrcMileageDeduction(params: {
  vehicleType: BookkeepingVehicleType;
  singleWayMiles: number;
  isRoundTrip?: boolean;
  cumulativeTaxYearMilesBefore: number;
}): HmrcMileageCalculationResult {
  const cleanSingle = Math.max(
    0,
    Number.isFinite(Number(params.singleWayMiles))
      ? Number(params.singleWayMiles)
      : 0
  );
  const effectiveMiles = roundGbp(
    params.isRoundTrip ? cleanSingle * 2 : cleanSingle
  );
  const before = Math.max(
    0,
    Number.isFinite(Number(params.cumulativeTaxYearMilesBefore))
      ? Number(params.cumulativeTaxYearMilesBefore)
      : 0
  );
  const after = roundGbp(before + effectiveMiles);

  if (params.vehicleType === "motorcycle") {
    return {
      vehicleType: "motorcycle",
      effectiveMiles,
      cumulativeMilesBefore: roundGbp(before),
      cumulativeMilesAfter: after,
      milesAtHighRate: effectiveMiles,
      milesAtLowRate: 0,
      deductionGbp: roundGbp(effectiveMiles * HMRC_MOTORCYCLE_RATE_GBP),
      appliedRateSummary: "24p/mi (Motorcycle)",
    };
  }

  const remainingHighBand = Math.max(0, HMRC_CAR_VAN_FIRST_BAND_MILES - before);
  const milesAtHighRate = roundGbp(Math.min(effectiveMiles, remainingHighBand));
  const milesAtLowRate = roundGbp(Math.max(0, effectiveMiles - milesAtHighRate));
  const deductionGbp = roundGbp(
    milesAtHighRate * HMRC_CAR_VAN_HIGH_RATE_GBP +
      milesAtLowRate * HMRC_CAR_VAN_LOW_RATE_GBP
  );

  let appliedRateSummary = "45p/mi";
  if (milesAtHighRate > 0 && milesAtLowRate > 0) {
    appliedRateSummary = `Split 45p/25p (${milesAtHighRate}mi @ 45p + ${milesAtLowRate}mi @ 25p)`;
  } else if (milesAtLowRate > 0) {
    appliedRateSummary = "25p/mi (>10,000mi band)";
  }

  return {
    vehicleType: "car_van",
    effectiveMiles,
    cumulativeMilesBefore: roundGbp(before),
    cumulativeMilesAfter: after,
    milesAtHighRate,
    milesAtLowRate,
    deductionGbp,
    appliedRateSummary,
  };
}

export interface BookkeepingCategoryBreakdownRow {
  categoryCode: string;
  categoryLabel: string;
  hmrcBox: string;
  entryCount: number;
  grossGbp: number;
  vatGbp: number;
  netGbp: number;
}

export interface BookkeepingSuggestedExpense {
  suggestionId: string;
  jobId: string;
  entryDate: string;
  contractorName: string;
  description: string;
  suggestedCategoryCode: string;
  suggestedCategoryLabel: string;
  grossAmountGbp: number;
  linkedPropertyId: string | null;
  linkedPropertyLabel: string;
  jobStatus: string;
}

export interface BookkeepingPropertyPnlRow {
  propertyId: string;
  propertyLabel: string;
  grossIncomeGbp: number;
  allowableExpensesGbp: number;
  section24FinanceCostsGbp: number;
  clientDisbursementsGbp: number;
  clientDisbursementsPendingGbp: number;
  clientDisbursementsSettledGbp: number;
  netPropertyProfitGbp: number;
  entryCount: number;
}

export interface BookkeepingPeriodSummary {
  entryCount: number;
  isVatRegistered: boolean;
  // Income
  autoPlatformIncomeGrossGbp: number;
  autoPlatformIncomeVatGbp: number;
  autoPlatformIncomeNetGbp: number;
  manualIncomeGrossGbp: number;
  manualIncomeVatGbp: number;
  manualIncomeNetGbp: number;
  totalIncomeGrossGbp: number;
  totalIncomeVatGbp: number;
  totalIncomeNetGbp: number;
  // Expenses (strictly excluding client disbursements from P&L)
  autoPlatformExpensesGrossGbp: number;
  autoPlatformExpensesVatGbp: number;
  autoPlatformExpensesNetGbp: number;
  manualExpensesGrossGbp: number;
  manualExpensesVatGbp: number;
  manualExpensesNetGbp: number;
  legacyProjectExpensesGrossGbp: number;
  mileageTotalMiles: number;
  mileageTotalDeductionGbp: number;
  totalAllowableExpensesGrossGbp: number;
  totalAllowableExpensesVatGbp: number;
  totalAllowableExpensesNetGbp: number;
  // Section 24 & Agency Disbursements (kept strictly separate from Operating Profit)
  section24FinanceCostsGbp: number;
  section24BasicRateCreditGbp: number;
  clientDisbursementsTotalGbp: number;
  clientDisbursementsPendingGbp: number;
  clientDisbursementsSettledGbp: number;
  // Bottom Line & VAT
  netOperatingProfitGbp: number;
  vatSummary: {
    isVatRegistered: boolean;
    outputVatGbp: number;
    inputVatGbp: number;
    netVatPayableGbp: number;
  };
  expenseCategoryBreakdown: BookkeepingCategoryBreakdownRow[];
  incomeCategoryBreakdown: BookkeepingCategoryBreakdownRow[];
  propertyBreakdown: BookkeepingPropertyPnlRow[];
  taxReserveEstimate: UkTaxEstimatorResult;
}

/**
 * Pure Accountant Pack Profit & Loss Aggregator.
 * Guarantees:
 * - Auto-synced platform income + manual income are summed cleanly
 * - Auto-synced AnyTrader platform fees (commissions, subscriptions, add-ons, boosts)
 *   + manual expenses + HMRC mileage are summed into Allowable Operating Expenses
 * - Client Disbursements ("Recharged to Landlord") and Section 24 Finance Costs are
 *   STRICTLY excluded from Operating Expenses & Net Profit and reported in dedicated totals
 */
export function computeBookkeepingPeriodSummary(
  entries: readonly BookkeepingEntry[],
  options: { isVatRegistered?: boolean } = {}
): BookkeepingPeriodSummary {
  const isVatRegistered = Boolean(options.isVatRegistered);

  let autoPlatformIncomeGrossGbp = 0;
  let autoPlatformIncomeVatGbp = 0;
  let autoPlatformIncomeNetGbp = 0;
  let manualIncomeGrossGbp = 0;
  let manualIncomeVatGbp = 0;
  let manualIncomeNetGbp = 0;

  let autoPlatformExpensesGrossGbp = 0;
  let autoPlatformExpensesVatGbp = 0;
  let autoPlatformExpensesNetGbp = 0;
  let manualExpensesGrossGbp = 0;
  let manualExpensesVatGbp = 0;
  let manualExpensesNetGbp = 0;
  let legacyProjectExpensesGrossGbp = 0;

  let mileageTotalMiles = 0;
  let mileageTotalDeductionGbp = 0;

  let section24FinanceCostsGbp = 0;
  let clientDisbursementsTotalGbp = 0;
  let clientDisbursementsPendingGbp = 0;
  let clientDisbursementsSettledGbp = 0;

  const expenseCatMap = new Map<string, BookkeepingCategoryBreakdownRow>();
  const incomeCatMap = new Map<string, BookkeepingCategoryBreakdownRow>();
  const propertyMap = new Map<string, BookkeepingPropertyPnlRow>();

  const bumpProperty = (
    item: BookkeepingEntry,
    kind: "income" | "expense" | "section24" | "disbursement_pending" | "disbursement_settled",
    amountGbp: number
  ) => {
    const propId = String(item.linkedPropertyId || "").trim();
    const shouldTrack =
      Boolean(propId) ||
      item.roleGroup === "landlord" ||
      item.roleGroup === "agency_property" ||
      item.linkType === "property";
    if (!shouldTrack) return;

    const key = propId || "unassigned";
    const label = propId
      ? String(item.linkedLabel || "").trim() || `Property ${propId.slice(0, 8)}`
      : item.roleGroup === "agency_property"
      ? "Agency General / Head Office"
      : "Portfolio General / Unassigned";
    const row = propertyMap.get(key) || {
      propertyId: key,
      propertyLabel: label,
      grossIncomeGbp: 0,
      allowableExpensesGbp: 0,
      section24FinanceCostsGbp: 0,
      clientDisbursementsGbp: 0,
      clientDisbursementsPendingGbp: 0,
      clientDisbursementsSettledGbp: 0,
      netPropertyProfitGbp: 0,
      entryCount: 0,
    };
    if (propId && item.linkedLabel && row.propertyLabel.startsWith("Property ")) {
      row.propertyLabel = String(item.linkedLabel).trim();
    }
    row.entryCount += 1;
    if (kind === "income") {
      row.grossIncomeGbp = roundGbp(row.grossIncomeGbp + amountGbp);
    } else if (kind === "section24") {
      row.section24FinanceCostsGbp = roundGbp(row.section24FinanceCostsGbp + amountGbp);
    } else if (kind === "disbursement_pending") {
      row.clientDisbursementsGbp = roundGbp(row.clientDisbursementsGbp + amountGbp);
      row.clientDisbursementsPendingGbp = roundGbp(row.clientDisbursementsPendingGbp + amountGbp);
    } else if (kind === "disbursement_settled") {
      row.clientDisbursementsGbp = roundGbp(row.clientDisbursementsGbp + amountGbp);
      row.clientDisbursementsSettledGbp = roundGbp(row.clientDisbursementsSettledGbp + amountGbp);
    } else {
      row.allowableExpensesGbp = roundGbp(row.allowableExpensesGbp + amountGbp);
    }
    row.netPropertyProfitGbp = roundGbp(row.grossIncomeGbp - row.allowableExpensesGbp);
    propertyMap.set(key, row);
  };

  const bumpCategory = (
    map: Map<string, BookkeepingCategoryBreakdownRow>,
    entryType: "income" | "expense",
    code: string,
    gross: number,
    vat: number,
    net: number
  ) => {
    const cleanCode = String(code || "other_allowable").toLowerCase();
    const specPool =
      entryType === "income"
        ? BOOKKEEPING_INCOME_CATEGORIES
        : BOOKKEEPING_EXPENSE_CATEGORIES;
    const spec = specPool.find((c) => c.code === cleanCode);
    const existing = map.get(cleanCode) || {
      categoryCode: cleanCode,
      categoryLabel: spec?.label || getBookkeepingCategoryLabel(cleanCode, entryType),
      hmrcBox: spec?.hmrcBox || "General",
      entryCount: 0,
      grossGbp: 0,
      vatGbp: 0,
      netGbp: 0,
    };
    existing.entryCount += 1;
    existing.grossGbp = roundGbp(existing.grossGbp + gross);
    existing.vatGbp = roundGbp(existing.vatGbp + vat);
    existing.netGbp = roundGbp(existing.netGbp + net);
    map.set(cleanCode, existing);
  };

  for (const item of entries) {
    const gross = Math.max(0, roundGbp(Number(item.grossAmountGbp || 0)));
    const vat = isVatRegistered
      ? Math.max(0, Math.min(gross, roundGbp(Number(item.vatAmountGbp || 0))))
      : 0;
    const net = roundGbp(gross - vat);

    if (item.entryType === "income") {
      if (item.isAutoSynced) {
        autoPlatformIncomeGrossGbp = roundGbp(autoPlatformIncomeGrossGbp + gross);
        autoPlatformIncomeVatGbp = roundGbp(autoPlatformIncomeVatGbp + vat);
        autoPlatformIncomeNetGbp = roundGbp(autoPlatformIncomeNetGbp + net);
      } else {
        manualIncomeGrossGbp = roundGbp(manualIncomeGrossGbp + gross);
        manualIncomeVatGbp = roundGbp(manualIncomeVatGbp + vat);
        manualIncomeNetGbp = roundGbp(manualIncomeNetGbp + net);
      }
      bumpCategory(incomeCatMap, "income", item.categoryCode, gross, vat, net);
      bumpProperty(item, "income", isVatRegistered ? net : gross);
      continue;
    }

    // Estate Agency / Block Manager Client Disbursements: STRICTLY EXCLUDED from Operating P&L & Agency Input VAT
    if (item.accountingTreatment === "client_disbursement") {
      clientDisbursementsTotalGbp = roundGbp(clientDisbursementsTotalGbp + gross);
      if (item.rechargeStatus === "settled") {
        clientDisbursementsSettledGbp = roundGbp(clientDisbursementsSettledGbp + gross);
        bumpProperty(item, "disbursement_settled", gross);
      } else {
        clientDisbursementsPendingGbp = roundGbp(clientDisbursementsPendingGbp + gross);
        bumpProperty(item, "disbursement_pending", gross);
      }
      continue;
    }

    // Landlord Section 24 Residential Finance Costs: tracked separately from operating deductions
    if (item.categoryCode === "property_finance_s24") {
      section24FinanceCostsGbp = roundGbp(section24FinanceCostsGbp + gross);
      bumpProperty(item, "section24", gross);
      continue;
    }

    if (item.isAllowableForTax === false) {
      continue;
    }

    if (item.entryType === "mileage") {
      const miles = Math.max(0, roundGbp(Number(item.miles || 0)));
      mileageTotalMiles = roundGbp(mileageTotalMiles + miles);
      mileageTotalDeductionGbp = roundGbp(mileageTotalDeductionGbp + gross);
      bumpCategory(expenseCatMap, "expense", "hmrc_mileage", gross, 0, gross);
      bumpProperty(item, "expense", gross);
      continue;
    }

    // Standard operating / allowable expense:
    // Distinguish AnyTrader platform charges from bridged legacy Consultancy Project expenses
    const isAnyTraderPlatformFee =
      item.source === "auto_platform_commission" ||
      item.source === "auto_platform_subscription" ||
      item.source === "auto_platform_addon";

    if (isAnyTraderPlatformFee) {
      autoPlatformExpensesGrossGbp = roundGbp(autoPlatformExpensesGrossGbp + gross);
      autoPlatformExpensesVatGbp = roundGbp(autoPlatformExpensesVatGbp + vat);
      autoPlatformExpensesNetGbp = roundGbp(autoPlatformExpensesNetGbp + net);
    } else {
      manualExpensesGrossGbp = roundGbp(manualExpensesGrossGbp + gross);
      manualExpensesVatGbp = roundGbp(manualExpensesVatGbp + vat);
      manualExpensesNetGbp = roundGbp(manualExpensesNetGbp + net);
      if (item.source === "auto_consultancy_project_expense") {
        legacyProjectExpensesGrossGbp = roundGbp(legacyProjectExpensesGrossGbp + gross);
      }
    }
    bumpCategory(expenseCatMap, "expense", item.categoryCode, gross, vat, net);
    bumpProperty(item, "expense", isVatRegistered ? net : gross);
  }

  const totalIncomeGrossGbp = roundGbp(
    autoPlatformIncomeGrossGbp + manualIncomeGrossGbp
  );
  const totalIncomeVatGbp = roundGbp(
    autoPlatformIncomeVatGbp + manualIncomeVatGbp
  );
  const totalIncomeNetGbp = roundGbp(
    autoPlatformIncomeNetGbp + manualIncomeNetGbp
  );

  const totalAllowableExpensesGrossGbp = roundGbp(
    autoPlatformExpensesGrossGbp + manualExpensesGrossGbp + mileageTotalDeductionGbp
  );
  const totalAllowableExpensesVatGbp = roundGbp(
    autoPlatformExpensesVatGbp + manualExpensesVatGbp
  );
  const totalAllowableExpensesNetGbp = roundGbp(
    autoPlatformExpensesNetGbp + manualExpensesNetGbp + mileageTotalDeductionGbp
  );

  const incomeForTaxGbp = isVatRegistered ? totalIncomeNetGbp : totalIncomeGrossGbp;
  const expensesForTaxGbp = isVatRegistered
    ? totalAllowableExpensesNetGbp
    : totalAllowableExpensesGrossGbp;
  const netOperatingProfitGbp = roundGbp(incomeForTaxGbp - expensesForTaxGbp);
  const section24BasicRateCreditGbp = roundGbp(section24FinanceCostsGbp * 0.2);

  const taxReserveEstimate = estimateUkSoleTraderTaxReserve({
    grossPaidGbp: incomeForTaxGbp,
    actualExpensesGbp: expensesForTaxGbp,
  });

  const propertyBreakdown = Array.from(propertyMap.values()).sort((a, b) => {
    if (a.propertyId === "unassigned") return 1;
    if (b.propertyId === "unassigned") return -1;
    return b.grossIncomeGbp - a.grossIncomeGbp || a.propertyLabel.localeCompare(b.propertyLabel);
  });

  return {
    entryCount: entries.length,
    isVatRegistered,
    autoPlatformIncomeGrossGbp,
    autoPlatformIncomeVatGbp,
    autoPlatformIncomeNetGbp,
    manualIncomeGrossGbp,
    manualIncomeVatGbp,
    manualIncomeNetGbp,
    totalIncomeGrossGbp,
    totalIncomeVatGbp,
    totalIncomeNetGbp,
    autoPlatformExpensesGrossGbp,
    autoPlatformExpensesVatGbp,
    autoPlatformExpensesNetGbp,
    manualExpensesGrossGbp,
    manualExpensesVatGbp,
    manualExpensesNetGbp,
    legacyProjectExpensesGrossGbp,
    mileageTotalMiles,
    mileageTotalDeductionGbp,
    totalAllowableExpensesGrossGbp,
    totalAllowableExpensesVatGbp,
    totalAllowableExpensesNetGbp,
    section24FinanceCostsGbp,
    section24BasicRateCreditGbp,
    clientDisbursementsTotalGbp,
    clientDisbursementsPendingGbp,
    clientDisbursementsSettledGbp,
    netOperatingProfitGbp,
    vatSummary: {
      isVatRegistered,
      outputVatGbp: totalIncomeVatGbp,
      inputVatGbp: totalAllowableExpensesVatGbp,
      netVatPayableGbp: roundGbp(totalIncomeVatGbp - totalAllowableExpensesVatGbp),
    },
    expenseCategoryBreakdown: Array.from(expenseCatMap.values()).sort(
      (a, b) => b.grossGbp - a.grossGbp
    ),
    incomeCategoryBreakdown: Array.from(incomeCatMap.values()).sort(
      (a, b) => b.grossGbp - a.grossGbp
    ),
    propertyBreakdown,
    taxReserveEstimate,
  };
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) and quotes CSV cells cleanly.
 */
export function sanitizeBookkeepingCsvCell(value: unknown): string {
  let str = String(value ?? "");
  str = str.replace(/\r\n/g, " ").replace(/[\r\n]/g, " ");
  if (/^[=+\-@\t]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildBookkeepingAccountantCsv(params: {
  entries: readonly BookkeepingEntry[];
  summary: BookkeepingPeriodSummary;
  periodLabel: string;
  businessName: string;
  isVatRegistered: boolean;
  includeDisbursementColumns?: boolean;
}): string {
  const { entries, summary, periodLabel, businessName, isVatRegistered } = params;
  const headers = [
    "Date",
    "UK_Tax_Year",
    "Entry_Type",
    "Source",
    "Counterparty_Supplier_Or_Payer",
    "Category",
    "Description",
    "Notes_Memo",
    "Payment_Method",
    "Linked_Context",
    "Gross_GBP",
    ...(isVatRegistered ? ["VAT_GBP", "Net_GBP"] : []),
    "Allowable_For_Tax",
    "Accounting_Treatment",
    "Affects_Operating_PnL",
    "Recharge_Status",
    "Miles",
    "Mileage_Rate_Summary",
    "Receipt_Attached",
    "Reference_ID",
  ];

  const rows: string[] = [];
  rows.push(headers.map(sanitizeBookkeepingCsvCell).join(","));

  for (const e of entries) {
    const affectsPnL =
      e.entryType === "income" ||
      (e.accountingTreatment !== "client_disbursement" &&
        e.categoryCode !== "property_finance_s24" &&
        e.isAllowableForTax !== false);

    const row = [
      e.entryDate,
      e.taxYear,
      e.entryType.toUpperCase(),
      e.isAutoSynced ? `AUTO_SYNCED (${e.source})` : "MANUAL",
      e.counterpartyName,
      e.categoryLabel || getBookkeepingCategoryLabel(e.categoryCode, e.entryType),
      e.description,
      e.notes || "",
      e.paymentMethod,
      e.linkedLabel || (e.linkType === "general" ? "General Business" : e.linkType),
      roundGbp(e.grossAmountGbp).toFixed(2),
      ...(isVatRegistered
        ? [
            roundGbp(e.vatAmountGbp).toFixed(2),
            roundGbp(e.netAmountGbp).toFixed(2),
          ]
        : []),
      e.isAllowableForTax === false ? "NO" : "YES",
      e.accountingTreatment === "client_disbursement"
        ? "CLIENT_DISBURSEMENT"
        : "AGENCY_OPERATING",
      affectsPnL ? "YES" : "NO",
      e.accountingTreatment === "client_disbursement"
        ? e.rechargeStatus.toUpperCase()
        : "N/A",
      e.entryType === "mileage" ? String(e.miles ?? 0) : "",
      e.entryType === "mileage" ? e.appliedRateSummary || "" : "",
      e.receiptStoragePath ? "YES" : "NO",
      e.sourceRefId || e.id,
    ];
    rows.push(row.map(sanitizeBookkeepingCsvCell).join(","));
  }

  // Append clean summary footer rows for accountants
  rows.push("");
  rows.push(
    [
      "ACCOUNTANT PACK SUMMARY",
      businessName,
      periodLabel,
      `Total Income Gross: £${summary.totalIncomeGrossGbp.toFixed(2)}`,
      `Auto-Synced Platform Income: £${summary.autoPlatformIncomeGrossGbp.toFixed(2)}`,
      `Manual Income: £${summary.manualIncomeGrossGbp.toFixed(2)}`,
      `Total Allowable Expenses: £${summary.totalAllowableExpensesGrossGbp.toFixed(2)}`,
      `Auto-Synced AnyTrader Fees/Subs: £${summary.autoPlatformExpensesGrossGbp.toFixed(2)}`,
      `HMRC Mileage (${summary.mileageTotalMiles} mi): £${summary.mileageTotalDeductionGbp.toFixed(2)}`,
      `Net Operating Profit: £${summary.netOperatingProfitGbp.toFixed(2)}`,
      ...(summary.section24FinanceCostsGbp > 0
        ? [
            `Section 24 Residential Finance Costs (SA105 Box 44, Excluded from Operating P&L): £${summary.section24FinanceCostsGbp.toFixed(2)}`,
            `Illustrative Section 24 Basic-Rate Tax Credit (20%): £${summary.section24BasicRateCreditGbp.toFixed(2)}`,
          ]
        : []),
      ...(summary.clientDisbursementsTotalGbp > 0
        ? [
            `Client Disbursements (Excluded from Operating P&L): £${summary.clientDisbursementsTotalGbp.toFixed(2)}`,
            `Client Disbursements Pending Recharge: £${summary.clientDisbursementsPendingGbp.toFixed(2)}`,
            `Client Disbursements Settled: £${summary.clientDisbursementsSettledGbp.toFixed(2)}`,
          ]
        : []),
    ]
      .map(sanitizeBookkeepingCsvCell)
      .join(",")
  );

  const disbursementEntries = entries.filter(
    (e) => e.accountingTreatment === "client_disbursement"
  );
  if (disbursementEntries.length > 0) {
    rows.push("");
    rows.push(
      [
        "SECTION C: CLIENT RECHARGES & DISBURSEMENTS SCHEDULE",
        "Date",
        "Property_Or_Landlord",
        "Contractor_Supplier",
        "Description",
        "Recharge_Status",
        "Gross_GBP",
      ]
        .map(sanitizeBookkeepingCsvCell)
        .join(",")
    );
    for (const item of disbursementEntries) {
      rows.push(
        [
          "DISBURSEMENT_ROW",
          item.entryDate,
          item.linkedLabel || "Client Property",
          item.counterpartyName,
          item.description,
          item.rechargeStatus.toUpperCase(),
          roundGbp(item.grossAmountGbp).toFixed(2),
        ]
          .map(sanitizeBookkeepingCsvCell)
          .join(",")
      );
    }
  }

  if (summary.propertyBreakdown.length > 0) {
    const hasClientDisbursements =
      summary.clientDisbursementsTotalGbp > 0 ||
      entries.some((e) => e.roleGroup === "agency_property");
    rows.push("");
    rows.push(
      [
        hasClientDisbursements
          ? "ESTATE / PROPERTY COST-CENTRE SUMMARY"
          : "PER-PROPERTY SA105 P&L SUMMARY",
        "Property",
        "Entries",
        "Gross_Income_GBP",
        "Allowable_Expenses_GBP",
        ...(hasClientDisbursements
          ? ["Client_Disbursements_GBP"]
          : ["Section24_Finance_Costs_GBP"]),
        "Net_Property_Profit_GBP",
      ]
        .map(sanitizeBookkeepingCsvCell)
        .join(",")
    );
    for (const prop of summary.propertyBreakdown) {
      rows.push(
        [
          "PROPERTY_ROW",
          prop.propertyLabel,
          String(prop.entryCount),
          prop.grossIncomeGbp.toFixed(2),
          prop.allowableExpensesGbp.toFixed(2),
          ...(hasClientDisbursements
            ? [prop.clientDisbursementsGbp.toFixed(2)]
            : [prop.section24FinanceCostsGbp.toFixed(2)]),
          prop.netPropertyProfitGbp.toFixed(2),
        ]
          .map(sanitizeBookkeepingCsvCell)
          .join(",")
      );
    }
  }

  // UTF-8 BOM for clean Microsoft Excel / Apple Numbers £ symbol display
  return `\uFEFF${rows.join("\n")}`;
}
