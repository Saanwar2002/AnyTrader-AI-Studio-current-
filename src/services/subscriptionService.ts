import { calculateCanonicalGothamPlan } from "@/src/lib/gothamPricing";

export interface GothamSaaSPlan {
  tierId: "starter" | "growth" | "enterprise";
  tierName: string;
  ratePerDoor: number;
  effectiveRatePerDoor: number;
  billingCycle: "monthly" | "annual";
  totalUnits: number;
  monthlyFee: number;
  annualTotal: number;
  annualDiscountSavings: number;
  chargeAmountPence: number;
  estimatedAdminHoursSaved: number;
  estimatedRegulatorFineSavings: number;
  features: string[];
}

const GOTHAM_TIER_FEATURES: Record<"starter" | "growth" | "enterprise", string[]> = {
  starter: [
    "Automated Repair Dispatch Engine",
    "CP12 & EICR Compliance Tracker",
    "Digital Property Passport Integration",
    "Tenant Repair Reporting Bridge",
  ],
  growth: [
    "Everything in Starter Portfolio",
    "Awaab's Law 24h Damp & Mould SLA Engine",
    "Approved Contractor Performance Matrix",
    "Priority Contractor Allocation",
    "Multi-Block Portfolio Reporting",
  ],
  enterprise: [
    "Everything in Growth Association",
    "Unlimited Block Inspection Auto-Dispatch",
    "Awaab's Law Damp & Mould 24h SLA Engine",
    "Custom Housing Regulator Audit Exports",
    "Dedicated Account Manager & 2h SLA Guarantee",
    "Consolidated Monthly Stripe Invoicing (Net 30)",
  ],
};

export function calculateGothamSaaSPlan(
  totalUnits: number,
  billingCycle: "monthly" | "annual" = "monthly",
  globalConfig?: Record<string, any> | null
): GothamSaaSPlan {
  const canonical = calculateCanonicalGothamPlan(totalUnits, billingCycle, globalConfig);

  // ROI estimation formulas
  const estimatedAdminHoursSaved = Math.round(canonical.doorsCount * 0.18);
  const estimatedRegulatorFineSavings = Math.round(canonical.doorsCount * 14.5);

  return {
    tierId: canonical.tierId,
    tierName: canonical.tierName,
    ratePerDoor: canonical.ratePerDoor,
    effectiveRatePerDoor: canonical.effectiveRatePerDoor,
    billingCycle: canonical.billingCycle,
    totalUnits: canonical.doorsCount,
    monthlyFee: canonical.monthlyFee,
    annualTotal: canonical.annualTotal,
    annualDiscountSavings: canonical.annualDiscountSavings,
    chargeAmountPence: canonical.chargeAmountPence,
    estimatedAdminHoursSaved,
    estimatedRegulatorFineSavings,
    features: [...GOTHAM_TIER_FEATURES[canonical.tierId]],
  };
}
