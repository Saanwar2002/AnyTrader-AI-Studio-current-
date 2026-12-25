/**
 * Daily Auto-Updating Top-6 Quick-Fill Job Pills Engine (AnyTrader ONLY)
 *
 * Computes the Top 6 most-searched & most-posted Normal and Emergency job pills
 * deterministically from real Firestore `search_logs` and `jobs` with ZERO LLM cost.
 */

import {
  EMERGENCY_QUICK_JOB_PROMPTS,
  MAX_QUICK_JOB_PILLS,
  NORMAL_QUICK_JOB_PROMPTS,
  compactQuickPillLabel,
  type QuickFillPillsPayload,
  type QuickJobPrompt,
} from "../lib/voiceDictation.ts";
import { TRADE_CATEGORIES } from "../constants.ts";
import { BadRequestError, ServiceUnavailableError } from "./httpErrors.ts";
import { assertAdminCapability, type AdminActor } from "./adminGovernance.ts";

export interface QuickFillPillsStoredConfig {
  mode: "auto" | "manual";
  autoNormal: QuickJobPrompt[];
  autoEmergency: QuickJobPrompt[];
  manualNormal: QuickJobPrompt[];
  manualEmergency: QuickJobPrompt[];
  sourceWindowDays: number;
  analyzedSearches: number;
  analyzedJobs: number;
  lastAutoRefreshedAt: string | null;
  updatedAt: string;
  updatedByUid?: string | null;
  updatedByEmail?: string | null;
}

interface CatalogSeedEntry {
  id: string;
  mode: "normal" | "emergency" | "both";
  keywords: string[];
  prompt: QuickJobPrompt;
}

const UK_POSTCODE_REGEX = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;
const EMAIL_REGEX = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_REGEX = /\b(?:\+?44|0)[\d\s()-]{8,14}\b/g;

export function stripSensitiveLocationTokens(raw: string): string {
  return String(raw || "")
    .replace(UK_POSTCODE_REGEX, " ")
    .replace(EMAIL_REGEX, " ")
    .replace(PHONE_REGEX, " ")
    .replace(/\b(?:near me|in\s+[a-z]{3,}|postcode|uk)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const EXTRA_CURATED_SEEDS: CatalogSeedEntry[] = [
  {
    id: "boiler-repair",
    mode: "both",
    keywords: ["boiler", "heating", "radiator", "central heating", "combi", "no hot water", "gas safe"],
    prompt: NORMAL_QUICK_JOB_PROMPTS[0],
  },
  {
    id: "fuse-box-trip",
    mode: "both",
    keywords: ["fuse box", "consumer unit", "rcd", "electrician", "rewire", "socket", "ev charger", "eicr"],
    prompt: NORMAL_QUICK_JOB_PROMPTS[1],
  },
  {
    id: "leaking-pipe",
    mode: "normal",
    keywords: ["leak", "leaking pipe", "plumber", "tap", "toilet", "stopcock", "plumbing"],
    prompt: NORMAL_QUICK_JOB_PROMPTS[2],
  },
  {
    id: "roof-leak",
    mode: "both",
    keywords: ["roof", "roofer", "roofing", "slipped tile", "flashing", "flat roof", "chimney"],
    prompt: NORMAL_QUICK_JOB_PROMPTS[3],
  },
  {
    id: "tarmac-driveway",
    mode: "normal",
    keywords: ["tarmac", "driveway", "block paving", "patio", "paving", "resurface"],
    prompt: NORMAL_QUICK_JOB_PROMPTS[4],
  },
  {
    id: "ready-mix-concrete",
    mode: "normal",
    keywords: ["ready mix", "ready-mix", "concrete", "footings", "slab", "screed"],
    prompt: NORMAL_QUICK_JOB_PROMPTS[5],
  },
  {
    id: "emergency-burst-pipe",
    mode: "emergency",
    keywords: ["burst pipe", "flood", "flooding", "water pouring", "emergency plumber", "leak"],
    prompt: EMERGENCY_QUICK_JOB_PROMPTS[0],
  },
  {
    id: "emergency-gas-boiler",
    mode: "emergency",
    keywords: ["gas leak", "smell gas", "boiler breakdown", "no heating", "emergency gas", "boiler"],
    prompt: EMERGENCY_QUICK_JOB_PROMPTS[1],
  },
  {
    id: "emergency-power-trip",
    mode: "emergency",
    keywords: ["power cut", "power outage", "tripping", "no electricity", "emergency electrician", "sparking"],
    prompt: EMERGENCY_QUICK_JOB_PROMPTS[2],
  },
  {
    id: "emergency-locked-out",
    mode: "emergency",
    keywords: ["locked out", "locksmith", "broken lock", "snapped key", "upvc door", "cant lock"],
    prompt: EMERGENCY_QUICK_JOB_PROMPTS[3],
  },
  {
    id: "emergency-roof-leak",
    mode: "emergency",
    keywords: ["storm damage", "roof leak", "water through ceiling", "emergency roofer", "blown tiles"],
    prompt: EMERGENCY_QUICK_JOB_PROMPTS[4],
  },
  {
    id: "emergency-blocked-drain",
    mode: "both",
    keywords: ["blocked drain", "drain", "drainage", "gutter", "guttering", "overflow", "toilet blocked"],
    prompt: EMERGENCY_QUICK_JOB_PROMPTS[5],
  },
  {
    id: "trending-painting-decorating",
    mode: "normal",
    keywords: ["painter", "decorator", "painting", "decorating", "wallpaper"],
    prompt: {
      id: "trending-painting-decorating",
      icon: "🎨",
      label: "Paint & decor",
      category: "Painting & Decorating",
      subcategory: "Interior Painting",
      title: "Interior Painting & Decorating",
      description:
        "Looking for an experienced painter and decorator to prepare surfaces and paint rooms cleanly to a high finish.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1-2",
      estimatedCompletionTimeUnit: "days",
      keyHighlights: ["Surface prep & filling", "Clean emulsion / gloss finish", "Experienced decorator"],
      promptText:
        "Looking for a painter and decorator to paint interior rooms with clean preparation and finish.",
    },
  },
  {
    id: "trending-garden-landscaping",
    mode: "normal",
    keywords: ["garden", "gardener", "landscaping", "fencing", "fence", "turf", "tree surgeon", "hedge"],
    prompt: {
      id: "trending-garden-landscaping",
      icon: "🌿",
      label: "Garden & fence",
      category: "Landscaping & Gardening",
      subcategory: "Garden Maintenance & Clearance",
      title: "Garden Clearance & Fencing Work",
      description:
        "Need a reliable landscaper or gardener for garden maintenance, clearance, or fence panel replacement.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1",
      estimatedCompletionTimeUnit: "days",
      keyHighlights: ["Garden tidy / clearance", "Fence or turf repair", "Waste removal included"],
      promptText:
        "Need a landscaper or gardener for garden maintenance, clearance, or fence repairs.",
    },
  },
  {
    id: "trending-carpentry-joinery",
    mode: "normal",
    keywords: ["carpenter", "joiner", "door hanging", "skirting", "wardrobe", "kitchen fitting", "flooring"],
    prompt: {
      id: "trending-carpentry-joinery",
      icon: "🪚",
      label: "Carpentry",
      category: "Carpentry & Joinery",
      subcategory: "Door Hanging & Adjustments",
      title: "Carpentry & Joinery Work",
      description:
        "Looking for a skilled carpenter to hang internal doors, fit skirting/architrave, or carry out bespoke woodwork.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1",
      estimatedCompletionTimeUnit: "days",
      keyHighlights: ["Skilled UK carpenter", "Clean precision fit", "Supply or fit-only options"],
      promptText:
        "Looking for a skilled carpenter for door hanging, skirting boards, or general joinery work.",
    },
  },
  {
    id: "trending-plastering",
    mode: "normal",
    keywords: ["plasterer", "plastering", "skimming", "rendering", "artex", "drywall"],
    prompt: {
      id: "trending-plastering",
      icon: "🧱",
      label: "Plastering",
      category: "Plastering & Rendering",
      subcategory: "Skimming & Reskimming",
      title: "Wall / Ceiling Plastering & Skimming",
      description:
        "Need an experienced plasterer to skim walls or ceilings ready for painting with a smooth finish.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1-2",
      estimatedCompletionTimeUnit: "days",
      keyHighlights: ["Smooth skim finish", "Walls or ceilings", "Clean & tidy work"],
      promptText:
        "Need a plasterer to skim walls or ceilings ready for decorating.",
    },
  },
  {
    id: "trending-tiling-bathroom",
    mode: "normal",
    keywords: ["tiler", "tiling", "bathroom", "shower", "grout", "wet room"],
    prompt: {
      id: "trending-tiling-bathroom",
      icon: "🚿",
      label: "Bathroom/tile",
      category: "Tiling & Flooring",
      subcategory: "Bathroom Wall & Floor Tiling",
      title: "Bathroom & Wall/Floor Tiling",
      description:
        "Looking for a professional tiler or bathroom fitter to tile walls/floors, reseal, or renovate a bathroom area.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "2-3",
      estimatedCompletionTimeUnit: "days",
      keyHighlights: ["Waterproof tanking & grout", "Precision tile cutting", "Clean finish"],
      promptText:
        "Looking for a tiler or bathroom specialist for bathroom wall and floor tiling.",
    },
  },
  {
    id: "trending-handyman",
    mode: "normal",
    keywords: ["handyman", "odd jobs", "flat pack", "tv mount", "shelves", "blind", "curtain"],
    prompt: {
      id: "trending-handyman",
      icon: "🛠️",
      label: "Handyman",
      category: "Handyman & General Maintenance",
      subcategory: "General Home Repairs",
      title: "Handyman & Home Maintenance Tasks",
      description:
        "Need a reliable handyman for general home repairs, TV wall mounting, shelving, or small maintenance jobs.",
      urgency: "asap",
      quoteScope: "labour_only",
      estimatedCompletionTime: "2-4",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Multiple small jobs", "Tools provided", "Fast turnaround"],
      promptText:
        "Need a reliable handyman for general home repairs, mounting, and maintenance tasks.",
    },
  },
  {
    id: "trending-cleaning",
    mode: "normal",
    keywords: ["cleaner", "cleaning", "end of tenancy", "carpet clean", "oven clean", "deep clean"],
    prompt: {
      id: "trending-cleaning",
      icon: "✨",
      label: "Deep clean",
      category: "Cleaning & Domestic Services",
      subcategory: "Deep Cleaning",
      title: "Deep / End of Tenancy Cleaning",
      description:
        "Looking for a professional cleaning team for a thorough deep clean or end-of-tenancy property clean.",
      urgency: "asap",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "3-5",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Full deep clean", "Products & equipment included", "Insured cleaners"],
      promptText:
        "Looking for a professional cleaner for a deep clean or end of tenancy clean.",
    },
  },
  {
    id: "trending-locksmith-normal",
    mode: "normal",
    keywords: ["locksmith", "lock change", "new lock", "upvc lock", "security"],
    prompt: {
      id: "trending-locksmith-normal",
      icon: "🔒",
      label: "Lock change",
      category: "Locksmith",
      subcategory: "Lock Replacement & Upgrade",
      title: "Lock Replacement & Door Security Upgrade",
      description:
        "Need a qualified locksmith to replace or upgrade external door locks to British Standard anti-snap cylinders.",
      urgency: "asap",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Anti-snap BS3621 locks", "New keys provided", "Certified locksmith"],
      promptText:
        "Need a locksmith to replace or upgrade external door locks.",
    },
  },
  {
    id: "trending-boiler-service",
    mode: "normal",
    keywords: ["cp12", "gas safety", "boiler service", "landlord certificate"],
    prompt: {
      id: "trending-boiler-service",
      icon: "📋",
      label: "Gas safety",
      category: "Gas Engineering",
      subcategory: "Gas Safety Certificate (CP12)",
      title: "Annual Boiler Service & CP12 Gas Safety Check",
      description:
        "Need a Gas Safe registered engineer to carry out an annual boiler service and issue a CP12 gas safety certificate.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Gas Safe registered", "Digital CP12 certificate", "Full boiler check"],
      promptText:
        "Need a Gas Safe engineer for an annual boiler service and CP12 gas safety certificate.",
    },
  },
  {
    id: "trending-builder-extension",
    mode: "normal",
    keywords: ["builder", "extension", "bricklayer", "wall", "loft", "general building", "damp"],
    prompt: {
      id: "trending-builder-extension",
      icon: "🏗️",
      label: "Building work",
      category: "General Building",
      subcategory: "General Building & Renovations",
      title: "General Building & Renovation Quote",
      description:
        "Looking for an experienced local builder to inspect and quote for general building, brickwork, or renovation work.",
      urgency: "flexible",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "3-5",
      estimatedCompletionTimeUnit: "days",
      keyHighlights: ["Site inspection & quote", "Experienced UK builder", "Full supply & build"],
      promptText:
        "Looking for an experienced builder to quote for general building or renovation work.",
    },
  },
  {
    id: "trending-window-glazing",
    mode: "emergency",
    keywords: ["broken window", "smashed glass", "glazier", "board up", "boarding up", "window glass"],
    prompt: {
      id: "trending-window-glazing",
      icon: "🪟",
      label: "Broken glass",
      category: "Windows, Doors & Glazing",
      subcategory: "Emergency Boarding & Glazing",
      title: "Emergency Broken Window / Glazing Repair",
      description:
        "A window or glass door pane is broken and needs urgent boarding up or emergency glass replacement to secure the property.",
      urgency: "emergency",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1-2",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Urgent make-safe / board-up", "Glass measurement & replacement", "24/7 glazier"],
      promptText:
        "A window or glass pane is smashed and needs an emergency glazier to secure and replace it.",
    },
  },
  {
    id: "trending-pest-emergency",
    mode: "emergency",
    keywords: ["wasp", "wasps", "rats", "mice", "pest control", "bed bugs", "infestation"],
    prompt: {
      id: "trending-pest-emergency",
      icon: "🐝",
      label: "Pest callout",
      category: "Pest Control",
      subcategory: "Emergency Pest Removal",
      title: "Urgent Pest Control & Wasp/Rodent Removal",
      description:
        "Urgent pest issue (wasp nest, rodents, or infestation) at the property requiring fast, safe professional treatment.",
      urgency: "emergency",
      quoteScope: "supply_and_fit",
      estimatedCompletionTime: "1-2",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Fast same-day callout", "Safe licensed treatment", "Proofing advice"],
      promptText:
        "Urgent pest control needed for a wasp nest or rodent issue at the property.",
    },
  },
  {
    id: "trending-van-courier",
    mode: "normal",
    keywords: ["courier", "man and van", "delivery", "removal", "van", "waste", "rubbish", "skip"],
    prompt: {
      id: "trending-van-courier",
      icon: "🚚",
      label: "Van / waste",
      category: "On-Demand Delivery & Bulky Goods Courier",
      subcategory: "Bulky Item & Appliance Transport",
      title: "Local Van Delivery / Bulky Collection",
      description:
        "Need a reliable van driver for local bulky item pickup, store collection, or light removals.",
      urgency: "asap",
      quoteScope: "labour_only",
      estimatedCompletionTime: "1-2",
      estimatedCompletionTimeUnit: "hours",
      keyHighlights: ["Insured goods in transit", "Loading & unloading help", "Flexible pickup slot"],
      promptText:
        "Need a local van courier for bulky item transport or store collection.",
    },
  },
];

const EMERGENCY_TEXT_HINTS = [
  "emergency",
  "urgent",
  "24/7",
  "asap",
  "burst",
  "flood",
  "gas leak",
  "locked out",
  "no power",
  "power cut",
  "storm",
  "smashed",
  "overflow",
  "broken lock",
];

function isEmergencyTerm(text: string): boolean {
  const lower = text.toLowerCase();
  return EMERGENCY_TEXT_HINTS.some((h) => lower.includes(h));
}

function toTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val?.toMillis === "function") return val.toMillis();
  if (typeof val?.seconds === "number") return val.seconds * 1000;
  if (typeof val?._seconds === "number") return val._seconds * 1000;
  if (typeof val === "string") {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function buildCategoryFallbackPrompt(
  categoryName: string,
  mode: "normal" | "emergency"
): QuickJobPrompt | null {
  const cleanCat = stripSensitiveLocationTokens(categoryName);
  if (!cleanCat || cleanCat.length < 3) return null;
  const matched = TRADE_CATEGORIES.find(
    (c) => c.name.toLowerCase() === cleanCat.toLowerCase()
  );
  if (!matched) return null;
  const sub = matched.subcategories?.[0] || matched.name;
  const isEmergency = mode === "emergency";
  const safeIcon =
    typeof matched.icon === "string" && matched.icon.trim() && !/^[a-zA-Z]+$/.test(matched.icon.trim())
      ? matched.icon.trim()
      : isEmergency
        ? "🚨"
        : "🔧";

  return {
    id: `auto-${mode}-${matched.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    icon: safeIcon,
    label: compactQuickPillLabel(matched.name),
    category: matched.name,
    subcategory: sub,
    title: isEmergency ? `Emergency ${matched.name} Callout` : `${matched.name} Service Request`,
    description: isEmergency
      ? `Urgent ${matched.name} issue requiring an emergency specialist as soon as possible. Please confirm earliest arrival time and callout details.`
      : `Looking for an experienced ${matched.name} specialist to help with ${sub}. Please provide a clear quote and earliest availability.`,
    urgency: isEmergency ? "emergency" : "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: [matched.name, sub, isEmergency ? "Urgent response" : "Verified local trade"],
    promptText: isEmergency
      ? `Urgent ${matched.name} issue needing an emergency specialist immediately.`
      : `Looking for a qualified ${matched.name} specialist for ${sub}.`,
  };
}

export function sanitizeAdminQuickPillInput(
  raw: any,
  mode: "normal" | "emergency",
  index: number
): QuickJobPrompt {
  const rawLabel = stripSensitiveLocationTokens(String(raw?.label || "")).trim();
  const rawCategory = stripSensitiveLocationTokens(String(raw?.category || "")).trim();
  if (!rawLabel || !rawCategory) {
    throw new BadRequestError(`Quick-fill pill #${index + 1} requires both a label and a category.`);
  }
  const label = compactQuickPillLabel(rawLabel);
  const iconCandidate = String(raw?.icon || "").trim();
  const safeIcon =
    iconCandidate && iconCandidate.length <= 4 && !/^[a-zA-Z0-9]+$/.test(iconCandidate)
      ? iconCandidate
      : mode === "emergency"
        ? "🚨"
        : "🔧";
  const subcategory = stripSensitiveLocationTokens(String(raw?.subcategory || "")).slice(0, 120);
  const title =
    stripSensitiveLocationTokens(String(raw?.title || "")).slice(0, 120) ||
    (mode === "emergency" ? `Emergency ${label}` : `${label} (${rawCategory})`);
  const description =
    stripSensitiveLocationTokens(String(raw?.description || "")).slice(0, 500) ||
    (mode === "emergency"
      ? `Urgent ${label} issue requiring an emergency ${rawCategory} specialist immediately.`
      : `Looking for an experienced ${rawCategory} specialist to help with ${label}. Please provide a clear quote and earliest availability.`);
  const promptText =
    stripSensitiveLocationTokens(String(raw?.promptText || "")).slice(0, 500) || description;
  const rawScope = String(raw?.quoteScope || "supply_and_fit");
  const quoteScope: QuickJobPrompt["quoteScope"] =
    rawScope === "labour_only" || rawScope === "materials_only" ? rawScope : "supply_and_fit";
  const rawUnit = String(raw?.estimatedCompletionTimeUnit || "hours");
  const estimatedCompletionTimeUnit: QuickJobPrompt["estimatedCompletionTimeUnit"] =
    rawUnit === "days" || rawUnit === "weeks" ? rawUnit : "hours";
  const rawUrgency = String(raw?.urgency || (mode === "emergency" ? "emergency" : "asap"));
  const urgency: QuickJobPrompt["urgency"] =
    mode === "emergency"
      ? "emergency"
      : rawUrgency === "flexible" || rawUrgency === "specific_date" || rawUrgency === "asap"
        ? rawUrgency
        : "asap";
  const keyHighlights = Array.isArray(raw?.keyHighlights)
    ? raw.keyHighlights
        .map((h: any) => stripSensitiveLocationTokens(String(h || "")).slice(0, 60))
        .filter(Boolean)
        .slice(0, 4)
    : [rawCategory, label, mode === "emergency" ? "Urgent response" : "Local verified trade"];

  return {
    id:
      String(raw?.id || "")
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 64) || `manual-${mode}-${index + 1}`,
    icon: safeIcon,
    label,
    category: rawCategory,
    subcategory,
    title,
    description,
    urgency,
    quoteScope,
    estimatedCompletionTime: String(raw?.estimatedCompletionTime || "1-2").slice(0, 16),
    estimatedCompletionTimeUnit,
    keyHighlights: keyHighlights.length > 0 ? keyHighlights : [rawCategory],
    promptText,
  };
}

export function computeTopQuickFillPillsFromPlatformData(params: {
  searchLogs: Array<Record<string, any>>;
  jobs: Array<Record<string, any>>;
  nowMs?: number;
  windowDays?: number;
}): {
  normal: QuickJobPrompt[];
  emergency: QuickJobPrompt[];
  analyzedSearches: number;
  analyzedJobs: number;
} {
  const nowMs = params.nowMs ?? Date.now();
  const windowDays = Math.max(1, Math.min(90, Math.round(params.windowDays ?? 30)));
  const cutoffMs = nowMs - windowDays * 24 * 60 * 60 * 1000;

  const normalScores = new Map<string, number>();
  const emergencyScores = new Map<string, number>();
  const promptById = new Map<string, QuickJobPrompt>();

  for (const seed of EXTRA_CURATED_SEEDS) {
    promptById.set(seed.id, seed.prompt);
  }

  const addScore = (
    bucket: "normal" | "emergency",
    prompt: QuickJobPrompt,
    weight: number
  ) => {
    promptById.set(prompt.id, prompt);
    const map = bucket === "emergency" ? emergencyScores : normalScores;
    map.set(prompt.id, (map.get(prompt.id) || 0) + weight);
  };

  const scoreTextAndCategory = (
    rawText: string,
    rawCategory: string,
    isUrgentSignal: boolean,
    weight: number
  ) => {
    const cleanText = stripSensitiveLocationTokens(rawText).toLowerCase();
    const cleanCat = stripSensitiveLocationTokens(rawCategory).toLowerCase();
    const combined = `${cleanText} ${cleanCat}`.trim();
    if (!combined) return;

    const bucket: "normal" | "emergency" =
      isUrgentSignal || isEmergencyTerm(combined) ? "emergency" : "normal";

    let matchedSeed: CatalogSeedEntry | null = null;
    let bestKeywordLen = 0;

    for (const seed of EXTRA_CURATED_SEEDS) {
      if (bucket === "emergency" && seed.mode === "normal") continue;
      if (bucket === "normal" && seed.mode === "emergency") continue;

      for (const kw of seed.keywords) {
        if (combined.includes(kw) && kw.length > bestKeywordLen) {
          matchedSeed = seed;
          bestKeywordLen = kw.length;
        }
      }
    }

    if (matchedSeed) {
      const prompt: QuickJobPrompt =
        bucket === "emergency" && matchedSeed.prompt.urgency !== "emergency"
          ? {
              ...matchedSeed.prompt,
              id: `emergency-${matchedSeed.prompt.id}`,
              urgency: "emergency",
              title: matchedSeed.prompt.title.startsWith("Emergency")
                ? matchedSeed.prompt.title
                : `Emergency ${matchedSeed.prompt.title}`,
            }
          : matchedSeed.prompt;
      addScore(bucket, prompt, weight);
      return;
    }

    if (rawCategory) {
      const fallback = buildCategoryFallbackPrompt(rawCategory, bucket);
      if (fallback) {
        addScore(bucket, fallback, weight);
      }
    }
  };

  let analyzedSearches = 0;
  for (const log of params.searchLogs || []) {
    const ts = toTimestampMs(log.createdAt || log.timestamp);
    if (ts > 0 && ts < cutoffMs) continue;
    analyzedSearches++;
    const queryText = String(log.query || log.term || log.searchTerm || "").trim();
    const cat = String(log.category || log.matchedCategory || "").trim();
    const ageDays = ts > 0 ? Math.max(0, (nowMs - ts) / (24 * 60 * 60 * 1000)) : 7;
    const recencyWeight = ageDays <= 7 ? 2.5 : ageDays <= 14 ? 1.8 : 1.2;
    scoreTextAndCategory(queryText, cat, log.urgency === "emergency", recencyWeight);
  }

  let analyzedJobs = 0;
  for (const job of params.jobs || []) {
    const ts = toTimestampMs(job.createdAt || job.postedAt);
    if (ts > 0 && ts < cutoffMs) continue;
    analyzedJobs++;
    const titleText = `${String(job.title || "")} ${String(job.subcategory || "")}`.trim();
    const cat = String(job.category || "").trim();
    const isEmerg =
      job.urgency === "emergency" || job.isEmergency === true || job.emergency === true;
    const ageDays = ts > 0 ? Math.max(0, (nowMs - ts) / (24 * 60 * 60 * 1000)) : 7;
    const recencyWeight = ageDays <= 7 ? 3.5 : ageDays <= 14 ? 2.5 : 1.5;
    scoreTextAndCategory(titleText, cat, isEmerg, recencyWeight);
  }

  const pickTop6 = (
    scoreMap: Map<string, number>,
    defaults: QuickJobPrompt[],
    mode: "normal" | "emergency"
  ): QuickJobPrompt[] => {
    const ranked = Array.from(scoreMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => promptById.get(id))
      .filter((p): p is QuickJobPrompt => Boolean(p));

    const out: QuickJobPrompt[] = [];
    const usedLabels = new Set<string>();

    for (const candidate of [...ranked, ...defaults]) {
      if (out.length >= MAX_QUICK_JOB_PILLS) break;
      const safeLabel = compactQuickPillLabel(candidate.label);
      const labelKey = safeLabel.toLowerCase();
      if (usedLabels.has(labelKey)) continue;
      usedLabels.add(labelKey);
      out.push({
        ...candidate,
        label: safeLabel,
        urgency: mode === "emergency" ? "emergency" : candidate.urgency,
      });
    }
    return out.slice(0, MAX_QUICK_JOB_PILLS);
  };

  return {
    normal: pickTop6(normalScores, NORMAL_QUICK_JOB_PROMPTS, "normal"),
    emergency: pickTop6(emergencyScores, EMERGENCY_QUICK_JOB_PROMPTS, "emergency"),
    analyzedSearches,
    analyzedJobs,
  };
}

export function buildDefaultQuickFillPillsConfig(): QuickFillPillsStoredConfig {
  return {
    mode: "auto",
    autoNormal: NORMAL_QUICK_JOB_PROMPTS.slice(0, MAX_QUICK_JOB_PILLS),
    autoEmergency: EMERGENCY_QUICK_JOB_PROMPTS.slice(0, MAX_QUICK_JOB_PILLS),
    manualNormal: NORMAL_QUICK_JOB_PROMPTS.slice(0, MAX_QUICK_JOB_PILLS),
    manualEmergency: EMERGENCY_QUICK_JOB_PROMPTS.slice(0, MAX_QUICK_JOB_PILLS),
    sourceWindowDays: 30,
    analyzedSearches: 0,
    analyzedJobs: 0,
    lastAutoRefreshedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export async function getQuickFillPillsConfig(db: any): Promise<QuickFillPillsStoredConfig> {
  const fallback = buildDefaultQuickFillPillsConfig();
  if (!db || typeof db.collection !== "function") return fallback;
  try {
    const snap = await db.collection("platform_config").doc("quick_fill_pills").get();
    const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
    if (!exists) return fallback;
    const data = (typeof snap.data === "function" ? snap.data() : snap.data) || {};
    return {
      mode: data.mode === "manual" ? "manual" : "auto",
      autoNormal:
        Array.isArray(data.autoNormal) && data.autoNormal.length > 0
          ? data.autoNormal.slice(0, MAX_QUICK_JOB_PILLS)
          : fallback.autoNormal,
      autoEmergency:
        Array.isArray(data.autoEmergency) && data.autoEmergency.length > 0
          ? data.autoEmergency.slice(0, MAX_QUICK_JOB_PILLS)
          : fallback.autoEmergency,
      manualNormal:
        Array.isArray(data.manualNormal) && data.manualNormal.length > 0
          ? data.manualNormal.slice(0, MAX_QUICK_JOB_PILLS)
          : fallback.manualNormal,
      manualEmergency:
        Array.isArray(data.manualEmergency) && data.manualEmergency.length > 0
          ? data.manualEmergency.slice(0, MAX_QUICK_JOB_PILLS)
          : fallback.manualEmergency,
      sourceWindowDays:
        typeof data.sourceWindowDays === "number" && data.sourceWindowDays >= 1
          ? Math.min(90, Math.round(data.sourceWindowDays))
          : 30,
      analyzedSearches: Number(data.analyzedSearches || 0),
      analyzedJobs: Number(data.analyzedJobs || 0),
      lastAutoRefreshedAt: data.lastAutoRefreshedAt || null,
      updatedAt: data.updatedAt || fallback.updatedAt,
      updatedByUid: data.updatedByUid || null,
      updatedByEmail: data.updatedByEmail || null,
    };
  } catch {
    return fallback;
  }
}

export async function getActiveQuickFillPillsForClient(db: any): Promise<QuickFillPillsPayload> {
  const cfg = await getQuickFillPillsConfig(db);
  const useManual = cfg.mode === "manual";
  return {
    mode: cfg.mode,
    normal: useManual ? cfg.manualNormal : cfg.autoNormal,
    emergency: useManual ? cfg.manualEmergency : cfg.autoEmergency,
    updatedAt: cfg.updatedAt,
    lastAutoRefreshedAt: cfg.lastAutoRefreshedAt || undefined,
    sourceWindowDays: cfg.sourceWindowDays,
    analyzedSearches: cfg.analyzedSearches,
    analyzedJobs: cfg.analyzedJobs,
  };
}

export async function refreshDailyQuickFillPillsCommand(
  db: any,
  options?: { windowDays?: number; triggeredBy?: string; nowMs?: number }
): Promise<QuickFillPillsStoredConfig> {
  if (!db || typeof db.collection !== "function") {
    throw new ServiceUnavailableError("Database unavailable for quick-fill pills refresh.");
  }

  const existing = await getQuickFillPillsConfig(db);
  const windowDays = Math.max(
    1,
    Math.min(90, Math.round(options?.windowDays ?? existing.sourceWindowDays ?? 30))
  );

  const safeFetch = async (colName: string, limitCount: number): Promise<Array<Record<string, any>>> => {
    try {
      const col = db.collection(colName);
      const query =
        typeof col.orderBy === "function"
          ? col.orderBy("createdAt", "desc").limit(limitCount)
          : col.limit(limitCount);
      const snap = await query.get();
      return (snap?.docs || []).map((d: any) => ({
        id: d.id,
        ...((typeof d.data === "function" ? d.data() : d.data) || {}),
      }));
    } catch {
      try {
        const snap = await db.collection(colName).limit(limitCount).get();
        return (snap?.docs || []).map((d: any) => ({
          id: d.id,
          ...((typeof d.data === "function" ? d.data() : d.data) || {}),
        }));
      } catch {
        return [];
      }
    }
  };

  const [searchLogs, jobs] = await Promise.all([
    safeFetch("search_logs", 500),
    safeFetch("jobs", 500),
  ]);

  const computed = computeTopQuickFillPillsFromPlatformData({
    searchLogs,
    jobs,
    nowMs: options?.nowMs,
    windowDays,
  });

  const nowIso = new Date(options?.nowMs ?? Date.now()).toISOString();
  const next: QuickFillPillsStoredConfig = {
    ...existing,
    autoNormal: computed.normal,
    autoEmergency: computed.emergency,
    sourceWindowDays: windowDays,
    analyzedSearches: computed.analyzedSearches,
    analyzedJobs: computed.analyzedJobs,
    lastAutoRefreshedAt: nowIso,
    updatedAt: nowIso,
  };

  await db.collection("platform_config").doc("quick_fill_pills").set(next, { merge: true });

  try {
    await db.collection("admin_audit_logs").add({
      action: "QUICK_FILL_PILLS_AUTO_REFRESHED",
      triggeredBy: options?.triggeredBy || "daily_cron",
      analyzedSearches: computed.analyzedSearches,
      analyzedJobs: computed.analyzedJobs,
      normalLabels: computed.normal.map((p) => p.label),
      emergencyLabels: computed.emergency.map((p) => p.label),
      timestamp: nowIso,
    });
  } catch {
    // Non-fatal audit write
  }

  return next;
}

export async function saveQuickFillPillsAdminConfigCommand(
  db: any,
  actor: AdminActor,
  payload: {
    mode?: "auto" | "manual";
    sourceWindowDays?: number;
    manualNormal?: any[];
    manualEmergency?: any[];
  }
): Promise<QuickFillPillsStoredConfig> {
  if (!db || typeof db.collection !== "function") {
    throw new ServiceUnavailableError("Database unavailable for quick-fill pills config.");
  }
  assertAdminCapability(actor, "financial_operator", "updating quick-fill job pills configuration");

  const existing = await getQuickFillPillsConfig(db);
  const mode = payload.mode === "manual" ? "manual" : payload.mode === "auto" ? "auto" : existing.mode;
  const sourceWindowDays =
    typeof payload.sourceWindowDays === "number" && Number.isFinite(payload.sourceWindowDays)
      ? Math.max(1, Math.min(90, Math.round(payload.sourceWindowDays)))
      : existing.sourceWindowDays;

  const manualNormal = Array.isArray(payload.manualNormal)
    ? payload.manualNormal
        .slice(0, MAX_QUICK_JOB_PILLS)
        .map((item, idx) => sanitizeAdminQuickPillInput(item, "normal", idx))
    : existing.manualNormal;

  const manualEmergency = Array.isArray(payload.manualEmergency)
    ? payload.manualEmergency
        .slice(0, MAX_QUICK_JOB_PILLS)
        .map((item, idx) => sanitizeAdminQuickPillInput(item, "emergency", idx))
    : existing.manualEmergency;

  if (mode === "manual" && (manualNormal.length === 0 || manualEmergency.length === 0)) {
    throw new BadRequestError("Manual mode requires at least 1 normal pill and 1 emergency pill.");
  }

  const nowIso = new Date().toISOString();
  const next: QuickFillPillsStoredConfig = {
    ...existing,
    mode,
    sourceWindowDays,
    manualNormal,
    manualEmergency,
    updatedAt: nowIso,
    updatedByUid: actor.uid,
    updatedByEmail: actor.email || null,
  };

  await db.collection("platform_config").doc("quick_fill_pills").set(next, { merge: true });
  await db.collection("admin_audit_logs").add({
    action: "QUICK_FILL_PILLS_CONFIG_UPDATED",
    adminUid: actor.uid,
    adminEmail: actor.email || "",
    adminTier: actor.tier,
    mode,
    sourceWindowDays,
    manualNormalLabels: manualNormal.map((p) => p.label),
    manualEmergencyLabels: manualEmergency.map((p) => p.label),
    timestamp: nowIso,
  });

  return next;
}
