import { describe, it, expect } from "vitest";
import {
  DEFAULT_RECURRENCE_TIMEZONE,
  parseConsultantResponseRate,
  computeNextRecurrenceSchedule,
  previewMonthlyRecurrenceChanges,
  runConsultancyRecurringSessionCreatorCommand,
  runConsultancyScoreRecalculatorCommand,
  publishMatureCoolingOffReviewsCommand,
} from "../../src/server/cronWorkers";

function deepClone<T>(val: T): T {
  return val === undefined ? val : JSON.parse(JSON.stringify(val));
}

function createPaginatedFirestoreMock(options: {
  initialDocs?: Record<string, Record<string, any>>;
  simulateOccRetryOnceForDoc?: string;
  mutateBeforeTxGet?: (path: string, store: Map<string, Record<string, any>>) => void;
} = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [key, val] of Object.entries(options.initialDocs || {})) {
    store.set(key, deepClone(val));
  }

  let retriedDoc = false;

  const makeDocRef = (col: string, id: string) => {
    const path = `${col}/${id}`;
    return {
      id,
      path,
      async get() {
        const data = store.get(path);
        return {
          id,
          exists: data !== undefined,
          data: () => (data !== undefined ? deepClone(data) : undefined),
        };
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        if (opts?.merge && store.has(path)) {
          store.set(path, { ...store.get(path), ...deepClone(data) });
        } else {
          store.set(path, deepClone(data));
        }
      },
      async update(data: Record<string, any>) {
        if (!store.has(path)) throw new Error(`Doc not found: ${path}`);
        store.set(path, { ...store.get(path), ...deepClone(data) });
      },
    };
  };

  const makeQuery = (
    col: string,
    filters: Array<{ field: string; op: string; value: any }>,
    orderField?: string,
    afterId?: string,
    maxLimit?: number
  ) => ({
    where(field: string, op: string, value: any) {
      return makeQuery(col, [...filters, { field, op, value }], orderField, afterId, maxLimit);
    },
    orderBy(field: string) {
      return makeQuery(col, filters, field, afterId, maxLimit);
    },
    startAfter(cursor: string) {
      return makeQuery(col, filters, orderField, cursor, maxLimit);
    },
    limit(n: number) {
      return makeQuery(col, filters, orderField, afterId, n);
    },
    async get() {
      let entries: Array<{ id: string; data: Record<string, any> }> = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(`${col}/`)) continue;
        const id = k.slice(col.length + 1);
        const matches = filters.every((f) => f.op === "==" && v[f.field] === f.value);
        if (matches) {
          entries.push({ id, data: deepClone(v) });
        }
      }
      if (orderField === "__name__") {
        entries.sort((a, b) => a.id.localeCompare(b.id));
      }
      if (afterId) {
        entries = entries.filter((e) => e.id.localeCompare(afterId) > 0);
      }
      if (typeof maxLimit === "number") {
        entries = entries.slice(0, maxLimit);
      }
      return {
        docs: entries.map((e) => ({
          id: e.id,
          ref: makeDocRef(col, e.id),
          data: () => deepClone(e.data),
        })),
        empty: entries.length === 0,
        size: entries.length,
      };
    },
  });

  const db: any = {
    store,
    collection(col: string) {
      return {
        doc(id: string) {
          return makeDocRef(col, id);
        },
        where(field: string, op: string, value: any) {
          return makeQuery(col, [{ field, op, value }]);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const executeAttempt = async (): Promise<{ result: T; touchedPaths: string[]; writes: Array<() => void> }> => {
        const touchedPaths: string[] = [];
        const writes: Array<() => void> = [];
        const tx = {
          async get(ref: any) {
            touchedPaths.push(ref.path);
            if (options.mutateBeforeTxGet) {
              options.mutateBeforeTxGet(ref.path, store);
            }
            return ref.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            writes.push(() => {
              if (opts?.merge && store.has(ref.path)) {
                store.set(ref.path, { ...store.get(ref.path), ...deepClone(data) });
              } else {
                store.set(ref.path, deepClone(data));
              }
            });
          },
          update(ref: any, data: Record<string, any>) {
            writes.push(() => {
              if (!store.has(ref.path)) throw new Error(`Doc not found: ${ref.path}`);
              store.set(ref.path, { ...store.get(ref.path), ...deepClone(data) });
            });
          },
        };
        const result = await fn(tx);
        return { result, touchedPaths, writes };
      };

      const first = await executeAttempt();
      if (
        options.simulateOccRetryOnceForDoc &&
        !retriedDoc &&
        first.touchedPaths.includes(options.simulateOccRetryOnceForDoc)
      ) {
        retriedDoc = true;
        // Discard uncommitted first attempt writes and replay callback (simulating Firestore OCC retry)
        const second = await executeAttempt();
        for (const apply of second.writes) apply();
        return second.result;
      }

      for (const apply of first.writes) apply();
      return first.result;
    },
  };

  return db;
}

describe("Audit Phase 4 — Scheduled Jobs & Batch Workers (AT-09 through AT-15)", () => {
  it("AT-09: paginates across 215 recurring events using persisted cron_cursors/recurring_sessions without starving records past 100", async () => {
    const nowMs = Date.parse("2026-06-01T08:00:00.000Z");
    const initialDocs: Record<string, Record<string, any>> = {};
    for (let i = 1; i <= 215; i++) {
      const id = `ev_${String(i).padStart(3, "0")}`;
      initialDocs[`calendarEvents/${id}`] = {
        isRecurring: true,
        recurrenceActive: true,
        status: "active",
        consultantId: `cons_${i}`,
        clientId: `client_${i}`,
        title: `Session ${i}`,
        recurrenceFrequency: "weekly",
        recurrenceIntervalDays: 7,
        nextOccurrenceAt: "2026-06-03T09:00:00.000Z",
        timeZone: "Europe/London",
      };
    }

    const db = createPaginatedFirestoreMock({ initialDocs });

    // Run 1: capped to 3 pages of 50 = 150 events, persists cursor
    const run1 = await runConsultancyRecurringSessionCreatorCommand(db, {
      nowMs,
      pageSize: 50,
      maxPagesPerRun: 3,
    });
    expect(run1.status).toBe("executed");
    expect(run1.executedCount).toBe(150);
    expect(run1.details?.hasMore).toBe(true);
    expect(run1.details?.nextCursor).toBe("ev_150");
    expect(db.store.get("cron_cursors/recurring_sessions")?.lastDocId).toBe("ev_150");

    // Run 2: resumes after ev_150 and completes remaining 65 events, resets cursor
    const run2 = await runConsultancyRecurringSessionCreatorCommand(db, {
      nowMs,
      pageSize: 50,
      maxPagesPerRun: 3,
    });
    expect(run2.status).toBe("executed");
    expect(run2.executedCount).toBe(65);
    expect(run2.details?.hasMore).toBe(false);
    expect(db.store.get("cron_cursors/recurring_sessions")?.lastDocId).toBeNull();
    expect(db.store.get("cron_cursors/recurring_sessions")?.completedSweep).toBe(true);
    expect(db.store.has("calendarEvents/rec_ev_215_2026-06-03")).toBe(true);
  });

  it("AT-10: paginates across 210 consultants via cron_cursors/match_scores without dropping records past 200", async () => {
    const initialDocs: Record<string, Record<string, any>> = {};
    for (let i = 1; i <= 210; i++) {
      const id = `cons_${String(i).padStart(3, "0")}`;
      initialDocs[`users/${id}`] = {
        role: "consultant",
        rating: 4.5,
        reviewCount: 5,
        verified: true,
        responseRate: 90,
      };
    }

    const db = createPaginatedFirestoreMock({ initialDocs });

    const run1 = await runConsultancyScoreRecalculatorCommand(db, {
      pageSize: 50,
      maxPagesPerRun: 3,
    });
    expect(run1.executedCount).toBe(150);
    expect(run1.details?.hasMore).toBe(true);
    expect(db.store.get("cron_cursors/match_scores")?.lastDocId).toBe("cons_150");

    const run2 = await runConsultancyScoreRecalculatorCommand(db, {
      pageSize: 50,
      maxPagesPerRun: 3,
    });
    expect(run2.executedCount).toBe(60);
    expect(run2.details?.hasMore).toBe(false);
    expect(db.store.get("cron_cursors/match_scores")?.lastDocId).toBeNull();
    expect(db.store.get("users/cons_210")?.consultancyMatchScore).toBeGreaterThan(0);
  });

  it("AT-11: preserves explicit 0 and '0' responseRate as 0 points while defaulting absent/blank/invalid values to 75", async () => {
    expect(parseConsultantResponseRate(0)).toBe(0);
    expect(parseConsultantResponseRate("0")).toBe(0);
    expect(parseConsultantResponseRate(" 0 ")).toBe(0);
    expect(parseConsultantResponseRate(undefined)).toBe(75);
    expect(parseConsultantResponseRate(null)).toBe(75);
    expect(parseConsultantResponseRate("")).toBe(75);
    expect(parseConsultantResponseRate("   ")).toBe(75);
    expect(parseConsultantResponseRate("not-a-number")).toBe(75);
    expect(parseConsultantResponseRate(150)).toBe(100);
    expect(parseConsultantResponseRate(-10)).toBe(0);

    const db = createPaginatedFirestoreMock({
      initialDocs: {
        "users/cons_zero": {
          role: "consultant",
          rating: 0,
          reviewCount: 0,
          verified: false,
          responseRate: 0,
        },
        "users/cons_missing": {
          role: "consultant",
          rating: 0,
          reviewCount: 0,
          verified: false,
        },
      },
    });

    const summary = await runConsultancyScoreRecalculatorCommand(db);
    expect(summary.executedCount).toBe(2);
    expect(db.store.get("users/cons_zero")?.consultancyMatchScore).toBe(0);
    // 75/100 * 15 = 11.25 -> rounds to 11
    expect(db.store.get("users/cons_missing")?.consultancyMatchScore).toBe(11);
  });

  it("AT-12: repairs stale parent pointer without duplicating existing child and flags foreign child ID collisions", async () => {
    const nowMs = Date.parse("2026-06-08T08:00:00.000Z");
    const db = createPaginatedFirestoreMock({
      initialDocs: {
        // Parent with stale pointer whose own child already exists
        "calendarEvents/parent_stale": {
          isRecurring: true,
          recurrenceActive: true,
          status: "active",
          recurrenceFrequency: "weekly",
          recurrenceIntervalDays: 7,
          nextOccurrenceAt: "2026-06-10T09:00:00.000Z",
          timeZone: "Europe/London",
        },
        "calendarEvents/rec_parent_stale_2026-06-10": {
          parentEventId: "parent_stale",
          startTime: "2026-06-10T09:00:00.000Z",
          marker: "original_child_intact",
        },
        // Parent whose deterministic child ID is owned by a different parent
        "calendarEvents/parent_collide": {
          isRecurring: true,
          recurrenceActive: true,
          status: "active",
          recurrenceFrequency: "weekly",
          recurrenceIntervalDays: 7,
          nextOccurrenceAt: "2026-06-10T09:00:00.000Z",
          timeZone: "Europe/London",
        },
        "calendarEvents/rec_parent_collide_2026-06-10": {
          parentEventId: "foreign_parent_999",
          startTime: "2026-06-10T09:00:00.000Z",
          marker: "foreign_must_not_be_overwritten",
        },
      },
    });

    const res = await runConsultancyRecurringSessionCreatorCommand(db, { nowMs });
    expect(res.executedCount).toBe(0);
    expect(res.details?.repairedCount).toBe(1);
    expect(res.failedCount).toBe(1);
    expect(res.errors[0]).toContain("foreign_child_collision");

    // Stale parent repaired to next week; original child untouched
    expect(db.store.get("calendarEvents/parent_stale")?.nextOccurrenceAt).toBe("2026-06-17T09:00:00.000Z");
    expect(db.store.get("calendarEvents/rec_parent_stale_2026-06-10")?.marker).toBe("original_child_intact");

    // Foreign collision flagged on parent; foreign child untouched
    expect(db.store.get("calendarEvents/parent_collide")?.recurrenceCollisionDetected).toBe(true);
    expect(db.store.get("calendarEvents/parent_collide")?.recurrenceCollisionOwnerParentId).toBe("foreign_parent_999");
    expect(db.store.get("calendarEvents/rec_parent_collide_2026-06-10")?.marker).toBe("foreign_must_not_be_overwritten");
  });

  it("AT-13: computes DST-aware calendar-month recurrence with end-of-month clamping and provides read-only preview", () => {
    expect(DEFAULT_RECURRENCE_TIMEZONE).toBe("Europe/London");

    // 31 Jan 2026 09:00 GMT -> 28 Feb 2026 09:00 GMT (clamped to Feb 28, preserves anchorDayOfMonth=31)
    const feb = computeNextRecurrenceSchedule(Date.parse("2026-01-31T09:00:00.000Z"), {
      recurrenceFrequency: "monthly",
      timeZone: "Europe/London",
    });
    expect(feb.mode).toBe("calendar_month");
    expect(feb.dateKey).toBe("2026-02-28");
    expect(feb.nextOccurrenceIso).toBe("2026-02-28T09:00:00.000Z");
    expect(feb.anchorDayOfMonth).toBe(31);

    // 28 Feb 2026 09:00 GMT with anchorDayOfMonth=31 -> 31 Mar 2026 09:00 BST = 08:00:00.000Z
    const mar = computeNextRecurrenceSchedule(feb.nextOccurrenceMs, {
      recurrenceFrequency: "monthly",
      timeZone: "Europe/London",
      anchorDayOfMonth: feb.anchorDayOfMonth,
    });
    expect(mar.dateKey).toBe("2026-03-31");
    expect(mar.nextOccurrenceIso).toBe("2026-03-31T08:00:00.000Z");

    const preview = previewMonthlyRecurrenceChanges([
      {
        id: "ev_monthly_1",
        recurrenceFrequency: "monthly",
        nextOccurrenceAt: "2026-01-31T09:00:00.000Z",
        timeZone: "Europe/London",
      },
      {
        id: "ev_weekly_ignored",
        recurrenceFrequency: "weekly",
        nextOccurrenceAt: "2026-01-31T09:00:00.000Z",
      },
    ]);
    expect(preview).toHaveLength(1);
    expect(preview[0].eventId).toBe("ev_monthly_1");
    expect(preview[0].changed).toBe(true);
    expect(preview[0].calendarMonthNextIso).toBe("2026-02-28T09:00:00.000Z");
  });

  it("AT-14: paginates cooling-off reviews so >100 immature reviews never starve mature review #106", async () => {
    const nowMs = Date.parse("2026-06-20T12:00:00.000Z");
    const initialDocs: Record<string, Record<string, any>> = {
      "users/trader_1": { rating: 4.0, totalReviews: 1, totalRecommendations: 1 },
      "public_profiles/trader_1": { rating: 4.0, totalReviews: 1, totalRecommendations: 1 },
    };

    for (let i = 1; i <= 105; i++) {
      initialDocs[`reviews/rev_${String(i).padStart(3, "0")}`] = {
        status: "cooling_off",
        publishAt: "2026-07-01T00:00:00.000Z", // immature
        revieweeId: "trader_1",
        rating: 5,
      };
    }
    initialDocs["reviews/rev_106"] = {
      status: "cooling_off",
      publishAt: "2026-06-19T00:00:00.000Z", // mature!
      revieweeId: "trader_1",
      rating: 5,
      recommended: true,
      type: "tradesperson_review",
    };

    const db = createPaginatedFirestoreMock({ initialDocs });
    const summary = await publishMatureCoolingOffReviewsCommand(db, {
      nowMs,
      limit: 50,
      maxPagesPerRun: 5,
    });

    expect(summary.status).toBe("executed");
    expect(summary.executedCount).toBe(1);
    expect(summary.skippedCount).toBe(105);
    expect(db.store.get("reviews/rev_106")?.status).toBe("published");
    expect(db.store.get("users/trader_1")?.totalReviews).toBe(2);
    expect(db.store.get("users/trader_1")?.rating).toBe(4.5);
  });

  it("AT-14: rechecks fresh publishAt/isHidden inside transaction and skips if pushed to future concurrently", async () => {
    const nowMs = Date.parse("2026-06-20T12:00:00.000Z");
    const db = createPaginatedFirestoreMock({
      initialDocs: {
        "reviews/rev_race": {
          status: "cooling_off",
          publishAt: "2026-06-19T00:00:00.000Z",
          revieweeId: "trader_1",
          rating: 5,
        },
        "users/trader_1": { rating: 4.0, totalReviews: 1 },
      },
      mutateBeforeTxGet(path, store) {
        if (path === "reviews/rev_race") {
          const cur = store.get(path)!;
          store.set(path, { ...cur, publishAt: "2026-07-10T00:00:00.000Z" });
        }
      },
    });

    const summary = await publishMatureCoolingOffReviewsCommand(db, { nowMs });
    expect(summary.executedCount).toBe(0);
    expect(summary.skippedCount).toBe(1);
    expect(db.store.get("reviews/rev_race")?.status).toBe("cooling_off");
    expect(db.store.get("users/trader_1")?.totalReviews).toBe(1);
  });

  it("AT-15: post-transaction outcome accounting counts strictly once even when Firestore replays a transaction on OCC retry", async () => {
    const nowMs = Date.parse("2026-06-20T12:00:00.000Z");
    const db = createPaginatedFirestoreMock({
      simulateOccRetryOnceForDoc: "reviews/rev_occ",
      initialDocs: {
        "reviews/rev_occ": {
          status: "cooling_off",
          publishAt: "2026-06-19T00:00:00.000Z",
          revieweeId: "trader_1",
          rating: 5,
          recommended: true,
          type: "tradesperson_review",
        },
        "users/trader_1": { rating: 5.0, totalReviews: 2, totalRecommendations: 2 },
        "public_profiles/trader_1": { rating: 5.0, totalReviews: 2, totalRecommendations: 2 },
      },
    });

    const summary = await publishMatureCoolingOffReviewsCommand(db, { nowMs });
    expect(summary.status).toBe("executed");
    expect(summary.executedCount).toBe(1);
    expect(summary.skippedCount).toBe(0);
    expect(db.store.get("reviews/rev_occ")?.status).toBe("published");
    expect(db.store.get("users/trader_1")?.totalReviews).toBe(3);
  });
});
