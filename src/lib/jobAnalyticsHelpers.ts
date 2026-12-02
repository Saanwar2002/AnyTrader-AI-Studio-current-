export interface MonthBucket {
  key: string;
  label: string;
  year: number;
  month: number; // 0-indexed UTC month
}

export interface CategoryBreakdownItem {
  name: string;
  amount: number;
  count: number;
  sharePercent: number;
  color: string;
}

export interface AnalyticsInsight {
  title: string;
  body: string;
}

export interface TraderMonthlyPoint {
  key: string;
  name: string;
  earnings: number;
  quotesSent: number;
  quotesWon: number;
  jobsCompleted: number;
}

export interface TraderAnalyticsSummary {
  totalEarned: number;
  paidInvoicesTotal: number;
  outstandingInvoicesTotal: number;
  activePipelineValue: number;
  totalQuotes: number;
  acceptedQuotes: number;
  pendingQuotes: number;
  rejectedQuotes: number;
  winRatePercent: number;
  avgQuoteValue: number;
  jobStatusCounts: {
    completed: number;
    inProgress: number;
    other: number;
    total: number;
  };
  monthlySeries: TraderMonthlyPoint[];
  periodEarningsTotal: number;
  periodQuotesSentTotal: number;
  periodQuotesWonTotal: number;
  categoryBreakdown: CategoryBreakdownItem[];
  insight: AnalyticsInsight;
}

export interface HomeownerMonthlyPoint {
  key: string;
  name: string;
  spend: number;
  jobsPosted: number;
  quotesReceived: number;
}

export interface HomeownerAnalyticsSummary {
  totalSpent: number;
  committedSpend: number;
  avgJobCost: number;
  totalJobs: number;
  totalQuotesReceived: number;
  avgQuotesPerJob: number;
  statusCounts: {
    completed: number;
    inProgress: number;
    pending: number;
    cancelled: number;
    total: number;
  };
  monthlySeries: HomeownerMonthlyPoint[];
  periodSpendTotal: number;
  periodQuotesTotal: number;
  periodJobsPostedTotal: number;
  categoryBreakdown: CategoryBreakdownItem[];
  insight: AnalyticsInsight;
}

const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const CATEGORY_BAR_COLORS = [
  "bg-blue-600",
  "bg-emerald-600",
  "bg-amber-500",
  "bg-violet-600",
  "bg-rose-600",
  "bg-cyan-600",
] as const;

export function toSafeNonNegativeNumber(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[£,\s]/g, "").trim();
    if (!cleaned) return 0;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return 0;
}

export function parseAnalyticsTimestampMs(ts: unknown): number | null {
  if (ts === null || ts === undefined) return null;

  if (typeof ts === "number") {
    if (!Number.isFinite(ts) || ts <= 0) return null;
    // Handle Unix seconds vs milliseconds
    return ts < 1e12 ? Math.round(ts * 1000) : Math.round(ts);
  }

  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  if (typeof ts === "string") {
    const trimmed = ts.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (typeof ts === "object") {
    const record = ts as Record<string, unknown>;
    if (typeof record.toMillis === "function") {
      try {
        const ms = Number((record.toMillis as () => number)());
        return Number.isFinite(ms) && ms > 0 ? ms : null;
      } catch {
        return null;
      }
    }
    const seconds =
      typeof record.seconds === "number"
        ? record.seconds
        : typeof record._seconds === "number"
          ? record._seconds
          : null;
    if (seconds !== null && Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000);
    }
  }

  return null;
}

export function resolveJobMonetaryValue(job: any): number {
  if (!job || typeof job !== "object") return 0;

  const directCandidates = [
    job.finalAmount,
    job.agreedPrice,
    job.acceptedAmount,
    job.acceptedQuoteAmount,
    job.acceptedQuotePrice,
    job.amountPaid,
    job.paidAmount,
    job.escrowAmount,
    job.totalAmount,
    job.budget,
    job.price,
  ];

  for (const candidate of directCandidates) {
    const val = toSafeNonNegativeNumber(candidate);
    if (val > 0) {
      return Math.round(val * 100) / 100;
    }
  }

  const estimateMin = toSafeNonNegativeNumber(job.estimateMin);
  const estimateMax = toSafeNonNegativeNumber(job.estimateMax);

  if (estimateMin > 0 && estimateMax > 0) {
    return Math.round(((estimateMin + estimateMax) / 2) * 100) / 100;
  }
  if (estimateMax > 0) {
    return Math.round(estimateMax * 100) / 100;
  }
  if (estimateMin > 0) {
    return Math.round(estimateMin * 100) / 100;
  }

  return 0;
}

export function resolveQuoteMonetaryValue(quote: any): number {
  if (!quote || typeof quote !== "object") return 0;

  const candidates = [
    quote.amount,
    quote.price,
    quote.totalAmount,
    quote.quoteAmount,
    quote.estimate,
    quote.subtotal,
  ];

  for (const candidate of candidates) {
    const val = toSafeNonNegativeNumber(candidate);
    if (val > 0) {
      return Math.round(val * 100) / 100;
    }
  }

  return 0;
}

export function resolveInvoiceMonetaryValue(invoice: any): number {
  if (!invoice || typeof invoice !== "object") return 0;

  const candidates = [invoice.totalAmount, invoice.amount, invoice.subtotal];
  for (const candidate of candidates) {
    const val = toSafeNonNegativeNumber(candidate);
    if (val > 0) {
      return Math.round(val * 100) / 100;
    }
  }

  return 0;
}

export function resolveJobQuoteCount(job: any): number {
  if (!job || typeof job !== "object") return 0;
  const numericCount = toSafeNonNegativeNumber(job.quoteCount ?? job.quotesCount);
  if (numericCount > 0) return Math.floor(numericCount);
  if (Array.isArray(job.quotes)) return job.quotes.length;
  return 0;
}

export function computeSafePercentage(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return 0;
  }
  const pct = (part / total) * 100;
  if (!Number.isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, Math.round(pct * 10) / 10));
}

export function formatCurrencyGbp(amount: number): string {
  const safe = toSafeNonNegativeNumber(amount);
  if (safe <= 0) return "£0";
  const hasPence = Math.abs(safe - Math.round(safe)) >= 0.005;
  if (hasPence) {
    return `£${safe.toLocaleString("en-GB", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return `£${Math.round(safe).toLocaleString("en-GB")}`;
}

export function buildRollingSixMonthBuckets(nowMs: number = Date.now()): MonthBucket[] {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const baseDate = new Date(safeNow);
  const currentYear = baseDate.getUTCFullYear();
  const currentMonth = baseDate.getUTCMonth();

  const buckets: MonthBucket[] = [];
  for (let offset = 5; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(currentYear, currentMonth - offset, 1));
    const year = dt.getUTCFullYear();
    const month = dt.getUTCMonth();
    const key = `${year}-${String(month + 1).padStart(2, "0")}`;
    buckets.push({
      key,
      label: MONTH_SHORT_NAMES[month],
      year,
      month,
    });
  }
  return buckets;
}

function getMonthKeyFromMs(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  const dt = new Date(ms);
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth();
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

function normalizeStatus(status: unknown): string {
  return typeof status === "string" ? status.trim().toLowerCase() : "";
}

function normalizeCategoryLabel(raw: unknown, fallback: string): string {
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return fallback;
}

function dedupeById<T extends Record<string, any>>(items: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : null;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    result.push(item);
  }
  return result;
}

function buildCategoryBreakdown(
  map: Map<string, { amount: number; count: number }>
): CategoryBreakdownItem[] {
  const entries = Array.from(map.entries())
    .map(([name, stats]) => ({
      name,
      amount: Math.round(stats.amount * 100) / 100,
      count: stats.count,
    }))
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name);
    });

  const maxAmount = entries.reduce((max, item) => Math.max(max, item.amount), 0);
  const maxCount = entries.reduce((max, item) => Math.max(max, item.count), 0);

  return entries.slice(0, 6).map((item, idx) => ({
    ...item,
    sharePercent:
      maxAmount > 0
        ? computeSafePercentage(item.amount, maxAmount)
        : computeSafePercentage(item.count, maxCount),
    color: CATEGORY_BAR_COLORS[idx % CATEGORY_BAR_COLORS.length],
  }));
}

export function computeTraderAnalytics(params: {
  jobs?: any[];
  quotes?: any[];
  invoices?: any[];
  nowMs?: number;
}): TraderAnalyticsSummary {
  const jobs = dedupeById(Array.isArray(params.jobs) ? params.jobs : []);
  const quotes = dedupeById(Array.isArray(params.quotes) ? params.quotes : []);
  const rawInvoices = dedupeById(Array.isArray(params.invoices) ? params.invoices : []);
  const buckets = buildRollingSixMonthBuckets(params.nowMs);

  const activeInvoices = rawInvoices.filter((inv) => {
    const st = normalizeStatus(inv.status);
    return st !== "void" && st !== "cancelled" && st !== "canceled" && st !== "deleted";
  });

  const paidInvoices = activeInvoices.filter((inv) => {
    const st = normalizeStatus(inv.status);
    return st === "paid" || st === "settled";
  });

  const outstandingInvoices = activeInvoices.filter((inv) => {
    const st = normalizeStatus(inv.status);
    return st !== "paid" && st !== "settled" && st !== "draft";
  });

  const paidInvoiceJobIds = new Set<string>();
  let paidInvoicesTotal = 0;
  for (const inv of paidInvoices) {
    paidInvoicesTotal += resolveInvoiceMonetaryValue(inv);
    if (typeof inv.jobId === "string" && inv.jobId.trim().length > 0) {
      paidInvoiceJobIds.add(inv.jobId.trim());
    }
  }
  paidInvoicesTotal = Math.round(paidInvoicesTotal * 100) / 100;

  const outstandingInvoicesTotal =
    Math.round(
      outstandingInvoices.reduce((acc, inv) => acc + resolveInvoiceMonetaryValue(inv), 0) * 100
    ) / 100;

  let completedCount = 0;
  let inProgressCount = 0;
  let otherCount = 0;
  let completedJobsUninvoicedTotal = 0;
  let activePipelineValue = 0;

  const jobMapById = new Map<string, any>();
  for (const job of jobs) {
    if (typeof job.id === "string" && job.id.trim()) {
      jobMapById.set(job.id.trim(), job);
    }
    const st = normalizeStatus(job.status);
    const val = resolveJobMonetaryValue(job);
    if (st === "completed") {
      completedCount += 1;
      const jobId = typeof job.id === "string" ? job.id.trim() : "";
      if (!jobId || !paidInvoiceJobIds.has(jobId)) {
        completedJobsUninvoicedTotal += val;
      }
    } else if (
      st === "accepted" ||
      st === "in_progress" ||
      st === "in-progress" ||
      st === "scheduled" ||
      st === "assigned"
    ) {
      inProgressCount += 1;
      activePipelineValue += val;
    } else {
      otherCount += 1;
    }
  }

  completedJobsUninvoicedTotal = Math.round(completedJobsUninvoicedTotal * 100) / 100;
  activePipelineValue = Math.round(activePipelineValue * 100) / 100;
  const totalEarned = Math.round((paidInvoicesTotal + completedJobsUninvoicedTotal) * 100) / 100;

  let acceptedQuotes = 0;
  let pendingQuotes = 0;
  let rejectedQuotes = 0;
  let quoteValueSum = 0;
  let quoteValueCount = 0;

  for (const quote of quotes) {
    const st = normalizeStatus(quote.status);
    const val = resolveQuoteMonetaryValue(quote);
    if (val > 0) {
      quoteValueSum += val;
      quoteValueCount += 1;
    }
    if (st === "accepted" || st === "completed" || st === "paid") {
      acceptedQuotes += 1;
    } else if (
      st === "rejected" ||
      st === "declined" ||
      st === "withdrawn" ||
      st === "expired" ||
      st === "cancelled" ||
      st === "canceled"
    ) {
      rejectedQuotes += 1;
    } else {
      pendingQuotes += 1;
    }
  }

  const totalQuotes = quotes.length;
  const winRatePercent = computeSafePercentage(acceptedQuotes, totalQuotes);
  const avgQuoteValue =
    quoteValueCount > 0 ? Math.round((quoteValueSum / quoteValueCount) * 100) / 100 : 0;

  const monthlyMap = new Map<string, TraderMonthlyPoint>();
  for (const b of buckets) {
    monthlyMap.set(b.key, {
      key: b.key,
      name: b.label,
      earnings: 0,
      quotesSent: 0,
      quotesWon: 0,
      jobsCompleted: 0,
    });
  }

  for (const inv of paidInvoices) {
    const ms =
      parseAnalyticsTimestampMs(inv.paidAt) ??
      parseAnalyticsTimestampMs(inv.updatedAt) ??
      parseAnalyticsTimestampMs(inv.createdAt);
    const key = getMonthKeyFromMs(ms);
    if (key && monthlyMap.has(key)) {
      const point = monthlyMap.get(key)!;
      point.earnings =
        Math.round((point.earnings + resolveInvoiceMonetaryValue(inv)) * 100) / 100;
    }
  }

  for (const job of jobs) {
    const st = normalizeStatus(job.status);
    if (st !== "completed") continue;
    const ms =
      parseAnalyticsTimestampMs(job.completedAt) ??
      parseAnalyticsTimestampMs(job.updatedAt) ??
      parseAnalyticsTimestampMs(job.createdAt);
    const key = getMonthKeyFromMs(ms);
    if (key && monthlyMap.has(key)) {
      const point = monthlyMap.get(key)!;
      point.jobsCompleted += 1;
      const jobId = typeof job.id === "string" ? job.id.trim() : "";
      if (!jobId || !paidInvoiceJobIds.has(jobId)) {
        point.earnings =
          Math.round((point.earnings + resolveJobMonetaryValue(job)) * 100) / 100;
      }
    }
  }

  for (const quote of quotes) {
    const ms =
      parseAnalyticsTimestampMs(quote.createdAt) ??
      parseAnalyticsTimestampMs(quote.submittedAt) ??
      parseAnalyticsTimestampMs(quote.updatedAt);
    const key = getMonthKeyFromMs(ms);
    if (key && monthlyMap.has(key)) {
      const point = monthlyMap.get(key)!;
      point.quotesSent += 1;
      const st = normalizeStatus(quote.status);
      if (st === "accepted" || st === "completed" || st === "paid") {
        point.quotesWon += 1;
      }
    }
  }

  const monthlySeries = buckets.map((b) => monthlyMap.get(b.key)!);
  const periodEarningsTotal =
    Math.round(monthlySeries.reduce((acc, m) => acc + m.earnings, 0) * 100) / 100;
  const periodQuotesSentTotal = monthlySeries.reduce((acc, m) => acc + m.quotesSent, 0);
  const periodQuotesWonTotal = monthlySeries.reduce((acc, m) => acc + m.quotesWon, 0);

  const categoryMap = new Map<string, { amount: number; count: number }>();

  for (const job of jobs) {
    const st = normalizeStatus(job.status);
    if (st === "cancelled" || st === "canceled") continue;
    const label = normalizeCategoryLabel(
      job.category ?? job.tradeCategory ?? job.trade,
      "General Trade"
    );
    const current = categoryMap.get(label) ?? { amount: 0, count: 0 };
    const jobId = typeof job.id === "string" ? job.id.trim() : "";
    const addAmount =
      st === "completed" && (!jobId || !paidInvoiceJobIds.has(jobId))
        ? resolveJobMonetaryValue(job)
        : 0;
    categoryMap.set(label, {
      amount: current.amount + addAmount,
      count: current.count + 1,
    });
  }

  for (const inv of paidInvoices) {
    const jobId = typeof inv.jobId === "string" ? inv.jobId.trim() : "";
    const linkedJob = jobId ? jobMapById.get(jobId) : null;
    const label = normalizeCategoryLabel(
      linkedJob?.category ?? linkedJob?.tradeCategory ?? inv.category ?? inv.tradeCategory,
      "Direct Invoicing"
    );
    const current = categoryMap.get(label) ?? { amount: 0, count: 0 };
    categoryMap.set(label, {
      amount: current.amount + resolveInvoiceMonetaryValue(inv),
      // Do not double-increment count if the linked job was already counted above
      count: linkedJob ? current.count : current.count + 1,
    });
  }

  const categoryBreakdown = buildCategoryBreakdown(categoryMap);

  let insight: AnalyticsInsight;
  if (totalQuotes === 0 && jobs.length === 0 && paidInvoices.length === 0) {
    insight = {
      title: "Start Building Your Live Track Record",
      body: "Browse live local requests in the Job Feed and submit your first quote. Your win rate, monthly earnings, and top-performing categories will update here automatically.",
    };
  } else if (outstandingInvoicesTotal > 0) {
    insight = {
      title: "Unpaid Invoices Requiring Follow-Up",
      body: `You have ${formatCurrencyGbp(outstandingInvoicesTotal)} in outstanding invoices alongside ${formatCurrencyGbp(totalEarned)} in recorded earnings. Following up on open invoices helps keep your cash flow predictable.`,
    };
  } else if (pendingQuotes > 0 && acceptedQuotes === 0) {
    insight = {
      title: "Quotes Awaiting Homeowner Review",
      body: `You have ${pendingQuotes} pending ${pendingQuotes === 1 ? "quote" : "quotes"} currently awaiting a reply. Clear itemised pricing and quick chat responses typically improve conversion.`,
    };
  } else if (totalQuotes >= 3) {
    const topCategory = categoryBreakdown[0]?.name;
    insight = {
      title: "Quote Conversion & Category Performance",
      body: `You have won ${winRatePercent}% of your ${totalQuotes} submitted quotes${avgQuoteValue > 0 ? ` (average quote ${formatCurrencyGbp(avgQuoteValue)})` : ""}${topCategory ? `, with ${topCategory} leading your workload` : ""}.`,
    };
  } else {
    const topCategory = categoryBreakdown[0]?.name;
    insight = {
      title: "Live Business Performance Summary",
      body: `You have ${completedCount} completed ${completedCount === 1 ? "job" : "jobs"} and ${inProgressCount} active ${inProgressCount === 1 ? "job" : "jobs"} with ${formatCurrencyGbp(totalEarned)} recorded in earnings${topCategory ? `, led by ${topCategory}` : ""}.`,
    };
  }

  return {
    totalEarned,
    paidInvoicesTotal,
    outstandingInvoicesTotal,
    activePipelineValue,
    totalQuotes,
    acceptedQuotes,
    pendingQuotes,
    rejectedQuotes,
    winRatePercent,
    avgQuoteValue,
    jobStatusCounts: {
      completed: completedCount,
      inProgress: inProgressCount,
      other: otherCount,
      total: jobs.length,
    },
    monthlySeries,
    periodEarningsTotal,
    periodQuotesSentTotal,
    periodQuotesWonTotal,
    categoryBreakdown,
    insight,
  };
}

export function computeHomeownerAnalytics(params: {
  jobs?: any[];
  nowMs?: number;
}): HomeownerAnalyticsSummary {
  const jobs = dedupeById(Array.isArray(params.jobs) ? params.jobs : []);
  const buckets = buildRollingSixMonthBuckets(params.nowMs);

  let completed = 0;
  let inProgress = 0;
  let pending = 0;
  let cancelled = 0;
  let totalSpent = 0;
  let paidOrCompletedCount = 0;
  let committedSpend = 0;
  let totalQuotesReceived = 0;

  const monthlyMap = new Map<string, HomeownerMonthlyPoint>();
  for (const b of buckets) {
    monthlyMap.set(b.key, {
      key: b.key,
      name: b.label,
      spend: 0,
      jobsPosted: 0,
      quotesReceived: 0,
    });
  }

  const categoryMap = new Map<string, { amount: number; count: number }>();

  for (const job of jobs) {
    const st = normalizeStatus(job.status);
    const paymentSt = normalizeStatus(job.paymentStatus);
    const value = resolveJobMonetaryValue(job);
    const quoteCount = resolveJobQuoteCount(job);
    totalQuotesReceived += quoteCount;

    const isPaidOrCompleted =
      st === "completed" || paymentSt === "paid" || paymentSt === "released";

    if (st === "completed") {
      completed += 1;
    } else if (
      st === "accepted" ||
      st === "in_progress" ||
      st === "in-progress" ||
      st === "quoting" ||
      st === "scheduled" ||
      st === "assigned"
    ) {
      inProgress += 1;
      committedSpend += value;
    } else if (st === "cancelled" || st === "canceled" || st === "expired" || st === "disputed") {
      cancelled += 1;
    } else {
      pending += 1;
    }

    if (isPaidOrCompleted) {
      totalSpent += value;
      paidOrCompletedCount += 1;
    }

    const createdMs =
      parseAnalyticsTimestampMs(job.createdAt) ?? parseAnalyticsTimestampMs(job.updatedAt);
    const spendMs =
      parseAnalyticsTimestampMs(job.completedAt) ??
      parseAnalyticsTimestampMs(job.updatedAt) ??
      createdMs;

    const createdKey = getMonthKeyFromMs(createdMs);
    if (createdKey && monthlyMap.has(createdKey)) {
      const point = monthlyMap.get(createdKey)!;
      point.jobsPosted += 1;
      point.quotesReceived += quoteCount;
    }

    if (isPaidOrCompleted && value > 0) {
      const spendKey = getMonthKeyFromMs(spendMs);
      if (spendKey && monthlyMap.has(spendKey)) {
        const point = monthlyMap.get(spendKey)!;
        point.spend = Math.round((point.spend + value) * 100) / 100;
      }
    }

    if (st !== "cancelled" && st !== "canceled") {
      const label = normalizeCategoryLabel(
        job.category ?? job.tradeCategory ?? job.trade,
        "General Maintenance"
      );
      const current = categoryMap.get(label) ?? { amount: 0, count: 0 };
      categoryMap.set(label, {
        amount: current.amount + (isPaidOrCompleted ? value : 0),
        count: current.count + 1,
      });
    }
  }

  totalSpent = Math.round(totalSpent * 100) / 100;
  committedSpend = Math.round(committedSpend * 100) / 100;
  const avgJobCost =
    paidOrCompletedCount > 0 ? Math.round((totalSpent / paidOrCompletedCount) * 100) / 100 : 0;
  const avgQuotesPerJob =
    jobs.length > 0 ? Math.round((totalQuotesReceived / jobs.length) * 10) / 10 : 0;

  const monthlySeries = buckets.map((b) => monthlyMap.get(b.key)!);
  const periodSpendTotal =
    Math.round(monthlySeries.reduce((acc, m) => acc + m.spend, 0) * 100) / 100;
  const periodQuotesTotal = monthlySeries.reduce((acc, m) => acc + m.quotesReceived, 0);
  const periodJobsPostedTotal = monthlySeries.reduce((acc, m) => acc + m.jobsPosted, 0);

  const categoryBreakdown = buildCategoryBreakdown(categoryMap);

  let insight: AnalyticsInsight;
  if (jobs.length === 0) {
    insight = {
      title: "Track Your Home Projects in One Place",
      body: "Post your first job to receive verified local quotes, monitor spending by category, and track project completion automatically.",
    };
  } else if (pending > 0 && totalQuotesReceived === 0) {
    insight = {
      title: "Open Jobs Awaiting Quotes",
      body: `You have ${pending} open ${pending === 1 ? "job" : "jobs"} waiting for local tradespeople. Adding clear photos and scope details helps trades send accurate quotes faster.`,
    };
  } else {
    const topCategory = categoryBreakdown[0];
    insight = {
      title: "Your Real Spending & Quote Summary",
      body: `Across ${jobs.length} posted ${jobs.length === 1 ? "job" : "jobs"}, you have received an average of ${avgQuotesPerJob} ${avgQuotesPerJob === 1 ? "quote" : "quotes"} per job${topCategory ? ` with most activity in ${topCategory.name}${topCategory.amount > 0 ? ` (${formatCurrencyGbp(topCategory.amount)})` : ""}` : ""}.`,
    };
  }

  return {
    totalSpent,
    committedSpend,
    avgJobCost,
    totalJobs: jobs.length,
    totalQuotesReceived,
    avgQuotesPerJob,
    statusCounts: {
      completed,
      inProgress,
      pending,
      cancelled,
      total: jobs.length,
    },
    monthlySeries,
    periodSpendTotal,
    periodQuotesTotal,
    periodJobsPostedTotal,
    categoryBreakdown,
    insight,
  };
}
