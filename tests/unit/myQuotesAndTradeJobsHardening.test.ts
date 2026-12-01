import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  formatQuoteIsoDate,
  formatQuoteTimestampGb,
  formatRelativeTimeSafe,
  getQuoteStatusDisplay,
  getTradeJobHeaderBanner,
  matchesQuoteFilterTab,
  matchesTradeJobFilterTab,
  mergeAndSortAssignedTradeJobs,
  normalizeQuoteRecord,
  sortQuotesByNewest,
} from "../../src/lib/quotesAndJobsHelpers";
import { executeQuoteCommand } from "../../src/server/quoteCommands";

function createInMemoryFirestore(initialDocs: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>();
  for (const [key, val] of Object.entries(initialDocs)) {
    store.set(key, JSON.parse(JSON.stringify(val)));
  }

  let autoCounter = 0;

  const makeDocRef = (docPath: string): any => ({
    id: docPath.split("/").pop()!,
    path: docPath,
    collection: (sub: string) => makeCollectionRef(`${docPath}/${sub}`),
    get: async () => {
      const data = store.get(docPath);
      return {
        id: docPath.split("/").pop()!,
        exists: data !== undefined,
        ref: makeDocRef(docPath),
        data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
      };
    },
    set: async (data: any, opts?: { merge?: boolean }) => {
      if (opts?.merge && store.has(docPath)) {
        store.set(docPath, { ...store.get(docPath), ...JSON.parse(JSON.stringify(data)) });
      } else {
        store.set(docPath, JSON.parse(JSON.stringify(data)));
      }
    },
    update: async (patch: any) => {
      const cur = store.get(docPath) || {};
      store.set(docPath, { ...cur, ...JSON.parse(JSON.stringify(patch)) });
    },
    delete: async () => {
      store.delete(docPath);
    },
  });

  const makeCollectionRef = (colPath: string): any => ({
    doc: (docId?: string) => {
      const id = docId || `auto_${++autoCounter}`;
      return makeDocRef(`${colPath}/${id}`);
    },
    where: (field: string, op: string, value: any) => ({
      get: async () => {
        const prefix = `${colPath}/`;
        const docs: any[] = [];
        for (const [k, v] of store.entries()) {
          if (k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) {
            if (op === "==" && v[field] === value) {
              docs.push({
                id: k.slice(prefix.length),
                exists: true,
                ref: makeDocRef(k),
                data: () => JSON.parse(JSON.stringify(v)),
              });
            }
          }
        }
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    }),
    get: async () => {
      const prefix = `${colPath}/`;
      const docs: any[] = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes("/")) {
          docs.push({
            id: k.slice(prefix.length),
            exists: true,
            ref: makeDocRef(k),
            data: () => JSON.parse(JSON.stringify(v)),
          });
        }
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  return {
    store,
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (refOrCol: any) => refOrCol.get(),
        set: (ref: any, data: any, opts?: any) => {
          if (opts?.merge && store.has(ref.path)) {
            store.set(ref.path, { ...store.get(ref.path), ...JSON.parse(JSON.stringify(data)) });
          } else {
            store.set(ref.path, JSON.parse(JSON.stringify(data)));
          }
        },
        update: (ref: any, patch: any) => {
          const cur = store.get(ref.path) || {};
          store.set(ref.path, { ...cur, ...JSON.parse(JSON.stringify(patch)) });
        },
        delete: (ref: any) => {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
  };
}

describe("Phase B8 — My Quotes & Trade Jobs Hardening", () => {
  describe("MyQuotes helpers", () => {
    it("derives missing jobId from parent document reference and normalizes status", () => {
      const q = normalizeQuoteRecord("q_1", { amount: 250, status: "REQUOTED" }, "job_parent_9");
      expect(q.jobId).toBe("job_parent_9");
      expect(q.status).toBe("requoted");
    });

    it("includes requoted and submitted quotes under Pending tab so revised bids never vanish", () => {
      expect(matchesQuoteFilterTab({ status: "pending" }, "pending")).toBe(true);
      expect(matchesQuoteFilterTab({ status: "requoted" }, "pending")).toBe(true);
      expect(matchesQuoteFilterTab({ status: "submitted" }, "pending")).toBe(true);
      expect(matchesQuoteFilterTab({ status: "requote_requested" }, "pending")).toBe(false);
      expect(matchesQuoteFilterTab({ status: "requote_requested" }, "requote_requested")).toBe(true);
      expect(getQuoteStatusDisplay("requoted").label).toBe("Revised Quote");
    });

    it("parses ISO strings and Firestore Timestamps without falling back to today or Invalid Date", () => {
      const iso = "2026-11-15T09:30:00.000Z";
      expect(formatQuoteIsoDate(iso)).toBe(iso);
      expect(formatQuoteTimestampGb(iso)).toBe("15/11/2026");
      expect(formatQuoteTimestampGb("not-a-date")).toBe("Recently");

      const sorted = sortQuotesByNewest([
        { id: "older", createdAt: "2026-11-01T10:00:00Z" },
        { id: "newer", createdAt: "2026-11-20T10:00:00Z" },
      ]);
      expect(sorted.map((q) => q.id)).toEqual(["newer", "older"]);
    });
  });

  describe("TradeJobs helpers", () => {
    it("merges and deduplicates acceptedTradespersonId + assignedTraderId queries and excludes clientDeleted", () => {
      const merged = mergeAndSortAssignedTradeJobs<Record<string, any> & { id: string }>([
        [
          { id: "job_a", status: "accepted", acceptedAt: "2026-11-28T10:00:00Z", updatedAt: "2026-11-28T10:00:00Z" },
          { id: "job_deleted", status: "accepted", clientDeleted: true },
        ],
        [
          { id: "job_a", status: "in_progress", acceptedAt: "2026-11-28T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z" },
          { id: "job_b", status: "disputed", acceptedAt: "2026-11-30T10:00:00Z" },
        ],
      ]);

      expect(merged.map((j) => j.id)).toEqual(["job_b", "job_a"]);
      expect(merged.find((j) => j.id === "job_a")?.status).toBe("in_progress");
    });

    it("surfaces disputed and cancelled jobs in their dedicated tab and never mislabels won jobs as Open For Quotes", () => {
      expect(matchesTradeJobFilterTab({ status: "disputed" }, "disputed")).toBe(true);
      expect(matchesTradeJobFilterTab({ status: "cancelled" }, "disputed")).toBe(true);
      expect(matchesTradeJobFilterTab({ status: "in_progress" }, "active")).toBe(true);
      expect(matchesTradeJobFilterTab({ status: "completed" }, "completed")).toBe(true);

      const needsConfirm = getTradeJobHeaderBanner({ status: "accepted", isConfirmedByTradesperson: false });
      expect(needsConfirm.variant).toBe("needs_confirmation");
      expect(needsConfirm.title).toContain("Confirm Start Date");

      const completed = getTradeJobHeaderBanner({ status: "completed", isBoosted: true, urgency: "emergency" });
      expect(completed.variant).toBe("completed");
      expect(completed.title).not.toContain("Open For Quotes");

      const disputed = getTradeJobHeaderBanner({ status: "disputed" });
      expect(disputed.variant).toBe("disputed");
    });

    it("formats relative times safely for ISO strings, Timestamps, and invalid inputs", () => {
      const now = Date.parse("2026-12-01T12:00:00Z");
      expect(formatRelativeTimeSafe("2026-12-01T11:45:00Z", now)).toBe("15m ago");
      expect(formatRelativeTimeSafe({ seconds: Math.floor((now - 3 * 3600 * 1000) / 1000) }, now)).toBe("3h ago");
      expect(formatRelativeTimeSafe("bad-input", now)).toBe("Recently");
    });
  });

  describe("Backend quoteCommands synchronization & metadata", () => {
    const traderIdentity: any = {
      uid: "trader_b8",
      accountType: "service_provider",
      capabilities: ["tradesperson"],
      verification: { status: "verified" },
    };
    const homeownerIdentity: any = {
      uid: "home_b8",
      accountType: "consumer",
      capabilities: ["homeowner"],
    };

    it("CreateQuote stamps jobTitle and jobCategory, and WithdrawQuote syncs public_job_cards and reopens quoted -> open", async () => {
      const db = createInMemoryFirestore({
        "users/trader_b8": {
          role: "tradesperson",
          verificationStatus: "verified",
          isVerified: true,
        },
        "jobs/job_b8": {
          id: "job_b8",
          title: "Replace Consumer Unit",
          category: "Electrical",
          homeownerId: "home_b8",
          status: "open",
          quoteCount: 0,
        },
        "public_job_cards/job_b8": {
          id: "job_b8",
          title: "Replace Consumer Unit",
          category: "Electrical",
          status: "open",
          quoteCount: 0,
        },
      });

      const createRes = await executeQuoteCommand({
        db,
        identity: traderIdentity,
        idempotencyKey: "create_b8_key_0001",
        command: {
          type: "CreateQuote",
          payload: {
            jobId: "job_b8",
            amount: 450,
            message: "NICEIC certified install",
            paymentPreference: "fixed_price",
            paymentTrack: "project",
            quoteScope: "full_project",
          },
        },
      });

      expect(createRes.quote?.jobTitle).toBe("Replace Consumer Unit");
      expect(createRes.quote?.jobCategory).toBe("Electrical");
      expect(db.store.get("public_job_cards/job_b8")?.quoteCount).toBe(1);
      expect(db.store.get("public_job_cards/job_b8")?.status).toBe("quoted");

      await executeQuoteCommand({
        db,
        identity: traderIdentity,
        idempotencyKey: "withdraw_b8_key_0002",
        command: {
          type: "WithdrawQuote",
          payload: {
            jobId: "job_b8",
            quoteId: createRes.quoteId,
            reason: "Schedule conflict",
          },
        },
      });

      expect(db.store.get("jobs/job_b8")?.quoteCount).toBe(0);
      expect(db.store.get("jobs/job_b8")?.status).toBe("open");
      expect(db.store.get("public_job_cards/job_b8")?.quoteCount).toBe(0);
      expect(db.store.get("public_job_cards/job_b8")?.status).toBe("open");
    });

    it("RejectQuote and DeleteQuote decrement public_job_cards quoteCount so 5-capped jobs return to Job Feed", async () => {
      const db = createInMemoryFirestore({
        "jobs/job_cap": {
          id: "job_cap",
          title: "Full Boiler Replacement",
          homeownerId: "home_b8",
          status: "quoted",
          quoteCount: 5,
        },
        "public_job_cards/job_cap": {
          id: "job_cap",
          status: "quoted",
          quoteCount: 5,
        },
        "jobs/job_cap/quotes/q_1": {
          id: "q_1",
          jobId: "job_cap",
          tradespersonId: "trader_b8",
          homeownerId: "home_b8",
          amount: 1200,
          status: "pending",
        },
        "jobs/job_cap/quotes/q_2": {
          id: "q_2",
          jobId: "job_cap",
          tradespersonId: "trader_b8_2",
          homeownerId: "home_b8",
          amount: 1300,
          status: "pending",
        },
      });

      await executeQuoteCommand({
        db,
        identity: homeownerIdentity,
        idempotencyKey: "reject_b8_key_0003",
        command: {
          type: "RejectQuote",
          payload: { jobId: "job_cap", quoteId: "q_1", reason: "Too expensive" },
        },
      });

      expect(db.store.get("jobs/job_cap")?.quoteCount).toBe(4);
      expect(db.store.get("public_job_cards/job_cap")?.quoteCount).toBe(4);

      await executeQuoteCommand({
        db,
        identity: { ...traderIdentity, uid: "trader_b8_2" },
        idempotencyKey: "delete_b8_key_0004",
        command: {
          type: "DeleteQuote",
          payload: { jobId: "job_cap", quoteId: "q_2", reason: "Retracted" },
        },
      });

      expect(db.store.get("jobs/job_cap")?.quoteCount).toBe(3);
      expect(db.store.get("public_job_cards/job_cap")?.quoteCount).toBe(3);
    });
  });

  describe("Static UI, Security & Route Contracts", () => {
    it("guards /my-quotes behind RoleRoute allowed='trader' and uses CSPRNG PIN in quoteCommands.ts", () => {
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), "src/App.tsx"), "utf8");
      expect(appSrc).toContain('<Route path="my-quotes" element={<RoleRoute allowed="trader"><MyQuotes /></RoleRoute>} />');

      const quoteCmdSrc = fs.readFileSync(path.resolve(process.cwd(), "src/server/quoteCommands.ts"), "utf8");
      expect(quoteCmdSrc).toContain("crypto.randomInt(1000, 10000)");
      expect(quoteCmdSrc).not.toContain("Math.floor(1000 + Math.random() * 9000)");
    });

    it("hardens MyQuotes and TradeJobs UIs with no Open For Quotes mislabeling", () => {
      const myQuotesSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/MyQuotes.tsx"), "utf8");
      expect(myQuotesSrc).toContain("onSnapshot");
      expect(myQuotesSrc).toContain("requote_requested");
      expect(myQuotesSrc).toContain("matchesQuoteFilterTab");
      expect(myQuotesSrc).toContain('to="/job-feed"');

      const tradeJobsSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/TradeJobs.tsx"), "utf8");
      expect(tradeJobsSrc).toContain('where("acceptedTradespersonId", "==", user.uid)');
      expect(tradeJobsSrc).toContain('where("assignedTraderId", "==", user.uid)');
      expect(tradeJobsSrc).not.toContain("Open For Quotes");
      expect(tradeJobsSrc).not.toContain("Standard Job Opportunity");
    });
  });
});
