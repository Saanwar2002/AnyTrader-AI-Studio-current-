import { normalizeExtractedVoiceJob, type ExtractedVoiceJob } from "./voiceDictation";

export const MAX_QUICK_JOB_PILLS = 6;
export const MAX_QUICK_PILL_LABEL_LENGTH = 15;

export interface QuickJobCategoryLike {
  name: string;
  icon?: string;
  subcategories?: string[];
}

export interface QuickJobPrompt {
  id: string;
  icon: string;
  label: string;
  category: string;
  subcategory: string;
  title: string;
  description: string;
  urgency: ExtractedVoiceJob["urgency"];
  quoteScope: NonNullable<ExtractedVoiceJob["quoteScope"]>;
  estimatedCompletionTime: string;
  estimatedCompletionTimeUnit: NonNullable<ExtractedVoiceJob["estimatedCompletionTimeUnit"]>;
  keyHighlights: string[];
  promptText: string;
}

export const NORMAL_QUICK_JOB_PROMPTS: QuickJobPrompt[] = [
  {
    id: "boiler-repair",
    icon: "🔥",
    label: "Boiler repair",
    category: "Plumbing",
    subcategory: "Boiler Servicing & Repair",
    title: "Boiler Breakdown & Heating Repair",
    description:
      "My boiler has stopped heating properly or lost hot water and needs a qualified heating engineer to diagnose the fault and carry out the repair.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Boiler fault diagnosis", "Heating & hot water check", "Gas Safe / qualified engineer"],
    promptText:
      "My boiler has stopped heating properly or lost hot water. Need a qualified boiler engineer to inspect, diagnose the fault, and repair it as soon as possible.",
  },
  {
    id: "fuse-box-trip",
    icon: "⚡",
    label: "Fuse box trip",
    category: "Electrical",
    subcategory: "Consumer Unit (Fuse Box) Replacement",
    title: "Fuse Box / RCD Tripping Inspection",
    description:
      "The RCD or circuit breaker on our consumer unit keeps tripping. Need a certified electrician to test the circuit, locate the electrical fault, and fix it safely.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["RCD / fuse box fault finding", "Circuit safety testing", "Certified UK electrician"],
    promptText:
      "The RCD trip switch in our consumer unit keeps tripping. Need a certified electrician to inspect the fuse box, trace the faulty circuit, and repair it.",
  },
  {
    id: "leaking-pipe",
    icon: "💧",
    label: "Leaking pipe",
    category: "Plumbing",
    subcategory: "Leak Detection & Repair",
    title: "Leaking Pipe Detection & Repair",
    description:
      "There is an active water leak from a pipe, joint, or valve inside the property. Need a qualified plumber to locate the source, stop the leak, and repair or replace the damaged section.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Active water leak", "Pipe & valve inspection", "Supply & fit replacement parts"],
    promptText:
      "There is an active water leak coming from a pipe or valve in the property. Need a qualified plumber to locate and repair the leak promptly.",
  },
  {
    id: "roof-leak",
    icon: "🏠",
    label: "Roof leak",
    category: "Roofing",
    subcategory: "Roof Repair (slate, tile, flat)",
    title: "Roof Leak Inspection & Repair",
    description:
      "Water is getting in through the roof or damaged tiles/flashing. Need an experienced roofer to inspect the roof, identify the entry point, and carry out a weatherproof repair.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "2-4",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Roof water ingress check", "Tile, slate or flashing repair", "Weatherproof finish"],
    promptText:
      "Our roof is leaking and needs an experienced roofer to inspect for slipped tiles, flashing, or felt damage and make it watertight.",
  },
  {
    id: "tarmac-driveway",
    icon: "🛣️",
    label: "Tarmac drive",
    category: "Ready-Mix Concrete & Tarmacadam Surfacing",
    subcategory: "Tarmac Driveway Surfacing, Resurfacing & Red Tarmac",
    title: "Tarmac Driveway Surfacing / Resurfacing",
    description:
      "Looking to surface or resurface our driveway with tarmacadam, including proper base preparation, edging, and drainage check. Please quote for full supply and installation.",
    urgency: "flexible",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "2-3",
    estimatedCompletionTimeUnit: "days",
    keyHighlights: ["Driveway surfacing / resurfacing", "Sub-base & edging prep", "Full supply & lay quote"],
    promptText:
      "Looking to surface or resurface our driveway with new tarmacadam including sub-base preparation, edging, and drainage check.",
  },
  {
    id: "ready-mix-concrete",
    icon: "🧱",
    label: "Ready-mix",
    category: "Ready-Mix Concrete & Tarmacadam Surfacing",
    subcategory: "Ready-Mix Concrete Drum Mixer Delivery (C20, C25, C30, C35)",
    title: "Ready-Mix Concrete Supply & Delivery",
    description:
      "Require ready-mix concrete delivered to site for foundation footings, slab, or base work. Please confirm mix grade options, delivery access, and pump availability if required.",
    urgency: "flexible",
    quoteScope: "materials_only",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Ready-mix concrete delivery", "Footings / slab pour", "Confirm grade & pump access"],
    promptText:
      "Need ready-mix concrete delivered for foundation footings or base slab work, with option for concrete pump or barrowing if needed.",
  },
];

export const EMERGENCY_QUICK_JOB_PROMPTS: QuickJobPrompt[] = [
  {
    id: "emergency-burst-pipe",
    icon: "💧",
    label: "Burst pipe",
    category: "Plumbing",
    subcategory: "Emergency Plumbing (24/7)",
    title: "Emergency Burst Pipe Repair",
    description:
      "A water pipe has burst and is actively leaking inside the property. Need an emergency plumber immediately to isolate the water supply and carry out an urgent repair.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Active burst pipe", "Urgent water isolation", "24/7 emergency plumber"],
    promptText:
      "A pipe has burst and water is leaking fast inside the property. Need an emergency plumber right away to isolate and repair the burst pipe.",
  },
  {
    id: "emergency-gas-boiler",
    icon: "🔥",
    label: "Boiler fault",
    category: "Gas Engineering",
    subcategory: "Gas Leak Detection & Repair",
    title: "Emergency Gas / Boiler Fault",
    description:
      "Urgent gas or boiler safety fault with loss of heating/hot water or suspected gas issue. Need a Gas Safe registered engineer urgently to make safe and repair.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Gas Safe engineer required", "Urgent safety check", "Emergency repair"],
    promptText:
      "Urgent gas or boiler fault at the property with no heating or hot water. Need an emergency Gas Safe registered engineer immediately.",
  },
  {
    id: "emergency-power-trip",
    icon: "⚡",
    label: "Power trip",
    category: "Electrical",
    subcategory: "Emergency Electrician (24/7)",
    title: "Emergency Power Outage / Tripping",
    description:
      "The main RCD or fuse box keeps tripping and power cannot be safely restored. Need an emergency certified electrician immediately to make the installation safe and restore power.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Main fuse box tripping", "Loss of power", "Emergency certified electrician"],
    promptText:
      "Our main fuse box RCD keeps tripping and we have lost power. Need an emergency electrician immediately to diagnose the fault and restore power safely.",
  },
  {
    id: "emergency-locked-out",
    icon: "🔒",
    label: "Locked out",
    category: "Locksmith",
    subcategory: "Emergency Lockout (24/7)",
    title: "Emergency Lockout / Broken Lock",
    description:
      "Unable to gain entry or secure the external door due to a jammed, snapped, or broken lock mechanism. Need an emergency locksmith urgently for non-destructive entry and lock replacement.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Door cannot lock or open", "Urgent property security", "24/7 emergency locksmith"],
    promptText:
      "Our external door lock has broken or jammed and we are locked out or cannot secure the property. Need an emergency locksmith right away.",
  },
  {
    id: "emergency-roof-leak",
    icon: "🏠",
    label: "Roof leak",
    category: "Roofing",
    subcategory: "Emergency Roof Repair",
    title: "Emergency Storm Roof Leak",
    description:
      "Active water is coming through the roof/ceiling following wind or rain damage. Need an emergency roofer to attend urgently, weatherproof the breach, and prevent further water damage.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Active roof water ingress", "Urgent weatherproofing", "Emergency roofer"],
    promptText:
      "Water is actively leaking through the roof after storm or tile damage. Need an emergency roofer urgently to make it watertight.",
  },
  {
    id: "emergency-blocked-drain",
    icon: "🪠",
    label: "Blocked drain",
    category: "Guttering & Drainage",
    subcategory: "Drain Unblocking & CCTV Survey",
    title: "Emergency Blocked Drain / Overflow",
    description:
      "A main drain or toilet/waste pipe is severely blocked and backing up or overflowing. Need an emergency drainage specialist immediately to clear the blockage.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Drain backing up / overflowing", "Urgent unblocking", "Emergency drainage engineer"],
    promptText:
      "Our main drain or waste pipe is severely blocked and backing up. Need an emergency drainage engineer right away to clear the blockage.",
  },
];

function compactLabelFromText(text: string): string {
  const cleaned = text
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= MAX_QUICK_PILL_LABEL_LENGTH) return cleaned;

  const firstSegment = cleaned.split(/[\/,&]/)[0].trim();
  if (firstSegment.length >= 4 && firstSegment.length <= MAX_QUICK_PILL_LABEL_LENGTH) {
    return firstSegment;
  }

  const twoWords = firstSegment.split(/\s+/).slice(0, 2).join(" ");
  if (twoWords.length <= MAX_QUICK_PILL_LABEL_LENGTH) {
    return twoWords;
  }

  return `${twoWords.slice(0, MAX_QUICK_PILL_LABEL_LENGTH - 1).trim()}…`;
}

function buildDynamicPromptForCategory(
  category: QuickJobCategoryLike,
  subcategory: string | undefined,
  mode: "normal" | "emergency",
  index: number
): QuickJobPrompt {
  const sub = subcategory?.trim() || category.subcategories?.[0] || "";
  const labelSource = sub || category.name;
  const label = compactLabelFromText(labelSource);
  const isEmergency = mode === "emergency";
  const safeIcon =
    typeof category.icon === "string" && category.icon.trim() && !/^[a-zA-Z]+$/.test(category.icon.trim())
      ? category.icon.trim()
      : isEmergency
        ? "🚨"
        : "🔧";

  const title = sub
    ? isEmergency
      ? `Emergency ${sub}`
      : sub
    : isEmergency
      ? `Emergency ${category.name} Callout`
      : `${category.name} Service Request`;

  const description = isEmergency
    ? `Urgent ${sub || category.name} issue requiring an emergency specialist as soon as possible. Please confirm earliest arrival time and callout details.`
    : `Looking for an experienced ${category.name} specialist to help with ${sub || category.name}. Please provide a clear quote and earliest availability.`;

  return {
    id: `dynamic-${category.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${index}`,
    icon: safeIcon,
    label,
    category: category.name,
    subcategory: sub,
    title,
    description,
    urgency: isEmergency ? "emergency" : "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: [category.name, sub || "Qualified specialist", isEmergency ? "Urgent response" : "Flexible quote"],
    promptText: description,
  };
}

/**
 * Resolves up to 6 (2 cols × max 3 rows) real quick-fill job pills matching the active categories.
 * When `categories` is narrowed (e.g. a 1-to-1 quote request for a specific tradesperson),
 * pills are scoped strictly to that tradesperson's actual categories and subcategories.
 */
export function resolveQuickJobPrompts(
  categories: QuickJobCategoryLike[],
  mode: "normal" | "emergency" = "normal"
): QuickJobPrompt[] {
  const basePrompts = mode === "emergency" ? EMERGENCY_QUICK_JOB_PROMPTS : NORMAL_QUICK_JOB_PROMPTS;

  if (!Array.isArray(categories) || categories.length === 0) {
    return basePrompts.slice(0, MAX_QUICK_JOB_PILLS);
  }

  const categoryByLower = new Map<string, QuickJobCategoryLike>();
  for (const cat of categories) {
    if (cat?.name) {
      categoryByLower.set(cat.name.toLowerCase(), cat);
    }
  }

  const matchedBase: QuickJobPrompt[] = [];
  for (const prompt of basePrompts) {
    const matchedCat = categoryByLower.get(prompt.category.toLowerCase());
    if (matchedCat) {
      matchedBase.push({
        ...prompt,
        category: matchedCat.name,
      });
    }
    if (matchedBase.length >= MAX_QUICK_JOB_PILLS) break;
  }

  if (matchedBase.length >= MAX_QUICK_JOB_PILLS) {
    return matchedBase.slice(0, MAX_QUICK_JOB_PILLS);
  }

  const results = [...matchedBase];
  const usedLabels = new Set(results.map((r) => r.label.toLowerCase()));
  let dynamicIdx = 0;

  for (const cat of categories) {
    if (results.length >= MAX_QUICK_JOB_PILLS) break;
    const subs = Array.isArray(cat.subcategories) && cat.subcategories.length > 0
      ? cat.subcategories
      : [undefined];

    for (const sub of subs) {
      if (results.length >= MAX_QUICK_JOB_PILLS) break;
      const candidate = buildDynamicPromptForCategory(cat, sub, mode, dynamicIdx++);
      if (!usedLabels.has(candidate.label.toLowerCase())) {
        usedLabels.add(candidate.label.toLowerCase());
        results.push(candidate);
      }
      if (categories.length >= 3) break;
    }
  }

  return results.slice(0, MAX_QUICK_JOB_PILLS);
}

/**
 * Deterministic fallback job structure for a tapped quick-fill pill.
 * Guarantees canonical category/subcategory and zero fake postcodes/cities.
 */
export function buildQuickJobFallback(
  prompt: QuickJobPrompt,
  categories: QuickJobCategoryLike[],
  mode: "normal" | "emergency" = "normal"
): ExtractedVoiceJob {
  const normalized = normalizeExtractedVoiceJob(
    {
      title: prompt.title,
      description: prompt.description,
      category: prompt.category,
      subcategory: prompt.subcategory,
      urgency: mode === "emergency" ? "emergency" : prompt.urgency,
      quoteScope: prompt.quoteScope,
      estimatedCompletionTime: prompt.estimatedCompletionTime,
      estimatedCompletionTimeUnit: prompt.estimatedCompletionTimeUnit,
      keyHighlights: prompt.keyHighlights,
      transcript: prompt.promptText,
    },
    categories,
    {
      fallbackText: prompt.description,
      forceUrgency: mode === "emergency" ? "emergency" : undefined,
    }
  );

  return {
    ...normalized,
    postcode: undefined,
    city: undefined,
  };
}

/**
 * Merges real-time AI extraction output with a tapped quick-fill pill's canonical guarantees:
 * - Keeps real-time AI phrasing/highlights/timing
 * - Ensures the resolved category actually exists in `categories` (falling back to the pill's canonical category)
 * - Strips any hallucinated postcode/city so the homeowner's real profile postcode is preserved
 */
export function mergeAiQuickJobResult(
  aiRaw: any,
  prompt: QuickJobPrompt,
  categories: QuickJobCategoryLike[],
  mode: "normal" | "emergency" = "normal"
): ExtractedVoiceJob {
  const fallback = buildQuickJobFallback(prompt, categories, mode);

  const aiCategoryRaw = typeof aiRaw?.category === "string" ? aiRaw.category.trim() : "";
  const aiCategoryExists =
    aiCategoryRaw.length > 0 &&
    categories.some((c) => c.name.toLowerCase() === aiCategoryRaw.toLowerCase());

  const mergedRaw = {
    ...aiRaw,
    title: typeof aiRaw?.title === "string" && aiRaw.title.trim() ? aiRaw.title.trim() : fallback.title,
    description:
      typeof aiRaw?.description === "string" && aiRaw.description.trim()
        ? aiRaw.description.trim()
        : fallback.description,
    category: aiCategoryExists ? aiCategoryRaw : fallback.category,
    subcategory:
      aiCategoryExists && typeof aiRaw?.subcategory === "string" && aiRaw.subcategory.trim()
        ? aiRaw.subcategory.trim()
        : fallback.subcategory,
    urgency: mode === "emergency" ? "emergency" : aiRaw?.urgency || fallback.urgency,
    quoteScope: aiRaw?.quoteScope || fallback.quoteScope,
    estimatedCompletionTime: aiRaw?.estimatedCompletionTime || fallback.estimatedCompletionTime,
    estimatedCompletionTimeUnit:
      aiRaw?.estimatedCompletionTimeUnit || fallback.estimatedCompletionTimeUnit,
    keyHighlights:
      Array.isArray(aiRaw?.keyHighlights) && aiRaw.keyHighlights.length > 0
        ? aiRaw.keyHighlights
        : fallback.keyHighlights,
    postcode: "",
    city: "",
  };

  const normalized = normalizeExtractedVoiceJob(mergedRaw, categories, {
    fallbackText: fallback.description,
    forceUrgency: mode === "emergency" ? "emergency" : undefined,
  });

  return {
    ...normalized,
    postcode: undefined,
    city: undefined,
  };
}

/**
 * Maps VoiceJobAssistant / AI quoteScope values onto PostJobWizard's Step 3 <select> option values.
 */
export function mapVoiceQuoteScopeToWizard(
  rawScope?: ExtractedVoiceJob["quoteScope"] | string
): "complete_package" | "labour_only" | "materials_only" {
  const token = String(rawScope || "").trim().toLowerCase();
  if (token === "labour_only" || token === "labor_only") return "labour_only";
  if (token === "materials_only" || token === "supply_only") return "materials_only";
  return "complete_package";
}
