import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { getSiteVisitAdminAnalyticsCommand } from "../../src/server/siteVisitSprint4";

describe("Pre-Production Independent Audit Remediations (December 6, 2026)", () => {
  it("enforces ALLOW_MOCK_PAYMENTS === 'true' on /api/public/site-visit-invoice/:invoiceId/mock-confirm", () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");
    const routeIdx = serverSrc.indexOf('"/api/public/site-visit-invoice/:invoiceId/mock-confirm"');
    expect(routeIdx).toBeGreaterThan(-1);
    const block = serverSrc.slice(routeIdx, routeIdx + 450);
    expect(block).toContain('process.env.NODE_ENV === "production"');
    expect(block).toContain('process.env.ALLOW_MOCK_PAYMENTS !== "true"');
    expect(block).toContain("stripeClient");
  });

  it("applies dedicated tenantIssueLimiter and optional constant-time tenantReportToken check on tenant repair routes", () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), "server.ts"), "utf8");
    expect(serverSrc).toContain("const tenantIssueLimiter = rateLimit(");
    expect(serverSrc).toContain('app.post("/api/tenant-issues", tenantIssueLimiter');
    const tenantContextIdx = serverSrc.indexOf('"/api/properties/:id/tenant-context"');
    expect(tenantContextIdx).toBeGreaterThan(-1);
    const tenantBlock = serverSrc.slice(tenantContextIdx, tenantContextIdx + 2400);
    expect(tenantBlock).toContain("tenantReportToken");
    expect(tenantBlock).toContain("crypto.timingSafeEqual");
  });

  it("avoids unbounded full-collection scans in getSiteVisitAdminAnalyticsCommand and caches per db instance", async () => {
    let fullUsersGetCalled = false;
    let filteredUsersWhereCalled = false;
    let siteVisitsCountCalled = false;
    let queryCalls = 0;

    const mockDb: any = {
      collection(name: string) {
        return {
          async get() {
            if (name === "users") fullUsersGetCalled = true;
            return { docs: [] };
          },
          count() {
            if (name === "site_visits") siteVisitsCountCalled = true;
            return {
              async get() {
                queryCalls += 1;
                return { data: () => ({ count: name === "site_visits" ? 12 : 3 }) };
              },
            };
          },
          where(field: string, op: string, val: any) {
            if (name === "users" && field === "siteVisitStatus" && op === "in") {
              filteredUsersWhereCalled = true;
            }
            const chain: any = {
              where() {
                return chain;
              },
              count() {
                return {
                  async get() {
                    queryCalls += 1;
                    return { data: () => ({ count: name === "site_visit_team_members" ? 4 : 2 }) };
                  },
                };
              },
              async get() {
                queryCalls += 1;
                if (name === "users") {
                  return {
                    docs: [
                      {
                        id: "u1",
                        data: () => ({
                          siteVisitPlan: "pro",
                          siteVisitStatus: "active",
                          siteVisitAppliedDiscountPct: 0,
                        }),
                      },
                    ],
                  };
                }
                return { docs: [] };
              },
            };
            return chain;
          },
        };
      },
    };

    const t0 = Date.parse("2026-12-06T10:00:00.000Z");
    const first = await getSiteVisitAdminAnalyticsCommand({ db: mockDb, nowMs: t0 });
    expect(fullUsersGetCalled).toBe(false);
    expect(filteredUsersWhereCalled).toBe(true);
    expect(siteVisitsCountCalled).toBe(true);
    expect(first.totalSiteVisits).toBe(12);
    expect(first.activeTeamSeats).toBe(4);
    expect(first.xeroConnectedBusinesses).toBe(2);
    expect(first.paidSubscribers.pro).toBe(1);

    const callsAfterFirst = queryCalls;
    // Cached read within 5-minute TTL performs zero extra Firestore queries
    const second = await getSiteVisitAdminAnalyticsCommand({ db: mockDb, nowMs: t0 + 30_000 });
    expect(second).toEqual(first);
    expect(queryCalls).toBe(callsAfterFirst);
  });

  it("allows mobile pinch-to-zoom in index.html, keeps tenant_issues in firebase-blueprint.json, and bounds npm test workers", () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
    expect(html).not.toContain("user-scalable=no");
    expect(html).not.toContain("maximum-scale=1.0");

    const bp = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "firebase-blueprint.json"), "utf8")
    );
    expect(bp.firestore["/tenant_issues/{issueId}"]).toBeDefined();

    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"));
    expect(pkg.scripts.test).toContain("--maxWorkers=2");
  });
});
