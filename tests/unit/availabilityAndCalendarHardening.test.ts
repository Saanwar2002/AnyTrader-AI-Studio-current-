import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildIcsCalendarExport,
  buildNextDateOverrides,
  computeRealScheduleInsights,
  DEFAULT_WEEKLY_AVAILABILITY,
  extractJobDisplayTimeRange,
  extractJobScheduledDateKey,
  filterAppointmentsForDateRange,
  formatCalendarDateSafe,
  isAppointmentsAddonActive,
  mergeCalendarTradeJobs,
  parseCalendarDateSafe,
  resolveCalendarDayStatus,
  sortAppointmentsForTrader,
  toLocalDateKey,
  validateWeeklyAvailabilityHours,
} from "../../src/lib/availabilityCalendarHelpers";
import { isTraderCalendarAvailableForDate } from "../../src/lib/unifiedJobMatching";
import {
  PUBLIC_PROFILE_ALLOWED_KEYS,
  sanitizePublicProfilePayload,
} from "../../src/lib/publicProfileProjection";
import {
  createAppointmentCommand,
  updateAppointmentServicesCommand,
  updateAppointmentStatusCommand,
} from "../../src/server/appointmentsEngine";

function createInMemoryFirestore(initialDocs: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(initialDocs)) {
    store.set(k, JSON.parse(JSON.stringify(v)));
  }
  let autoId = 0;

  const makeDocRef = (docPath: string): any => ({
    id: docPath.split("/").pop()!,
    path: docPath,
    get: async () => {
      const data = store.get(docPath);
      return {
        id: docPath.split("/").pop()!,
        exists: data !== undefined,
        data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
      };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      const prev = opts?.merge ? store.get(docPath) || {} : {};
      store.set(docPath, JSON.parse(JSON.stringify({ ...prev, ...data })));
    },
    update: async (patch: Record<string, any>) => {
      const prev = store.get(docPath);
      if (!prev) throw new Error(`Doc not found: ${docPath}`);
      store.set(docPath, JSON.parse(JSON.stringify({ ...prev, ...patch })));
    },
  });

  const makeQuery = (colPath: string, filters: Array<{ field: string; op: string; value: any }> = []): any => ({
    where: (field: string, op: string, value: any) =>
      makeQuery(colPath, [...filters, { field, op, value }]),
    get: async () => {
      const docs: any[] = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(`${colPath}/`)) continue;
        const match = filters.every((f) => {
          if (f.op === "==") return v?.[f.field] === f.value;
          if (f.op === "in" && Array.isArray(f.value)) return f.value.includes(v?.[f.field]);
          return true;
        });
        if (match) {
          const id = k.slice(colPath.length + 1);
          docs.push({
            id,
            exists: true,
            ref: makeDocRef(k),
            data: () => JSON.parse(JSON.stringify(v)),
          });
        }
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  const makeCollectionRef = (colPath: string): any => ({
    doc: (id?: string) => makeDocRef(`${colPath}/${id || `auto_${++autoId}`}`),
    add: async (data: Record<string, any>) => {
      const id = `auto_${++autoId}`;
      const docPath = `${colPath}/${id}`;
      store.set(docPath, JSON.parse(JSON.stringify({ id, ...data })));
      return makeDocRef(docPath);
    },
    where: (field: string, op: string, value: any) => makeQuery(colPath, [{ field, op, value }]),
  });

  return {
    store,
    collection: (colPath: string) => makeCollectionRef(colPath),
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const pendingWrites: Array<() => void> = [];
      let wrote = false;
      const tx = {
        get: async (ref: any) => {
          if (wrote) throw new Error("Firestore transactions require all reads before writes.");
          return ref.get();
        },
        set: (ref: any, data: Record<string, any>, opts?: { merge?: boolean }) => {
          wrote = true;
          pendingWrites.push(() => {
            const prev = opts?.merge ? store.get(ref.path) || {} : {};
            store.set(ref.path, JSON.parse(JSON.stringify({ ...prev, ...data })));
          });
        },
        update: (ref: any, patch: Record<string, any>) => {
          wrote = true;
          pendingWrites.push(() => {
            const prev = store.get(ref.path);
            if (!prev) throw new Error(`Doc not found: ${ref.path}`);
            store.set(ref.path, JSON.parse(JSON.stringify({ ...prev, ...patch })));
          });
        },
      };
      const result = await fn(tx);
      for (const write of pendingWrites) write();
      return result;
    },
  };
}

describe("Phase B9: Availability Manager & Trader Calendar Hardening", () => {
  describe("1. Calendar Availability & Weekly Hours Helpers", () => {
    it("respects Availability.tsx { active: false } weekly off-days inside isTraderCalendarAvailableForDate", () => {
      // 2026-12-05 is a Saturday, 2026-12-07 is a Monday
      const trader = {
        availability: {
          monday: { active: true, start: "08:00", end: "17:00" },
          saturday: { active: false, start: "09:00", end: "13:00" },
        },
        dateOverrides: {
          "2026-12-12": "available", // explicit override on a Saturday
        },
      };

      expect(isTraderCalendarAvailableForDate(trader, "2026-12-05")).toBe(false);
      expect(isTraderCalendarAvailableForDate(trader, "2026-12-07")).toBe(true);
      expect(isTraderCalendarAvailableForDate(trader, "2026-12-12")).toBe(true);
    });

    it("stores explicit 'available' override when opening a standard off-day and clears overrides on regular workdays", () => {
      const saturday = new Date(2026, 11, 5); // Dec 5, 2026 (Saturday — off by default)
      const monday = new Date(2026, 11, 7); // Dec 7, 2026 (Monday — active by default)

      const next = buildNextDateOverrides(
        { "2026-12-07": "busy" },
        [saturday, monday],
        "available",
        DEFAULT_WEEKLY_AVAILABILITY
      );

      expect(next["2026-12-05"]).toBe("available");
      expect(next["2026-12-07"]).toBeUndefined();

      const resolvedSat = resolveCalendarDayStatus(saturday, {
        dateOverrides: next,
        availability: DEFAULT_WEEKLY_AVAILABILITY,
      });
      expect(resolvedSat.status).toBe("available");
    });

    it("rejects inverted working hours (end <= start) in validateWeeklyAvailabilityHours", () => {
      const invalid = {
        ...DEFAULT_WEEKLY_AVAILABILITY,
        wednesday: { active: true, start: "17:00", end: "09:00" },
        saturday: { active: false, start: "17:00", end: "09:00" }, // inactive day ignored
      };
      const res = validateWeeklyAvailabilityHours(invalid);
      expect(res.valid).toBe(false);
      expect(res.invalidDays).toEqual(["Wednesday"]);
    });

    it("safely parses invalid dates without throwing RangeError and fixes Today appointment range filtering", () => {
      expect(parseCalendarDateSafe("not-a-date")).toBeNull();
      expect(formatCalendarDateSafe("bad-date", "MMM d, yyyy", "Date TBC")).toBe("Date TBC");
      expect(toLocalDateKey("2026-12-01")).toBe("2026-12-01");

      // Mid-day local "today" range must still include YYYY-MM-DD appointments for today
      const midDayToday = new Date(2026, 11, 1, 15, 45, 0);
      const filtered = filterAppointmentsForDateRange(
        [
          { id: "apt_today", date: "2026-12-01", status: "pending" },
          { id: "apt_tomorrow", date: "2026-12-02", status: "pending" },
        ],
        midDayToday,
        midDayToday
      );
      expect(filtered.map((a) => a.id)).toEqual(["apt_today"]);
    });

    it("merges acceptedTradespersonId + assignedTraderId jobs, never fakes undated jobs onto Today, and escapes .ics injections", () => {
      const merged = mergeCalendarTradeJobs<Record<string, any> & { id: string }>([
        [
          { id: "j1", status: "accepted", scheduledDate: "2026-12-10", title: "Boiler Service" },
          { id: "j_cancelled", status: "cancelled", scheduledDate: "2026-12-10" },
        ],
        [
          { id: "j1", status: "in_progress", scheduledDate: "2026-12-10", title: "Boiler Service" },
          { id: "j_undated", status: "accepted", title: "Unscheduled Rewire" },
        ],
      ]);

      expect(merged.map((j) => j.id)).toEqual(["j1", "j_undated"]);
      expect(extractJobScheduledDateKey(merged[1])).toBeNull();
      expect(extractJobDisplayTimeRange(merged[0])).toBe("Flexible / Time TBC");

      const ics = buildIcsCalendarExport(
        [
          {
            id: "apt_1",
            title: "Boiler Check",
            dateKey: "2026-12-10",
            startTime: "10:00",
            durationMinutes: 60,
            description: "Line 1\r\nATTENDEE:mailto:attacker@evil.com",
          },
        ],
        "AnyTrader Schedule"
      );
      expect(ics).toContain("BEGIN:VCALENDAR");
      expect(ics).toContain("SUMMARY:Boiler Check");
      // Newline inside untrusted description must be escaped (\n), never creating a raw ATTENDEE property line
      expect(ics).not.toMatch(/\r\nATTENDEE:/);
      expect(ics).toContain("DESCRIPTION:Line 1\\nATTENDEE:mailto:attacker@evil.com");
    });

    it("computes real schedule insights from actual jobs, availability, and live public leads", () => {
      const insights = computeRealScheduleInsights({
        selectedDate: new Date(2026, 11, 1),
        today: new Date(2026, 11, 1),
        availability: DEFAULT_WEEKLY_AVAILABILITY,
        dateOverrides: { "2026-12-01": "busy" },
        jobs: [{ id: "j_unsched", status: "accepted" }],
        appointments: [{ id: "a_pend", status: "pending", date: "2026-12-03" }],
        openPublicJobs: [
          { id: "lead_1", status: "open", urgency: "emergency", title: "Burst Pipe", category: "Plumbing", postcodeArea: "E1", quoteCount: 1 },
          { id: "lead_capped", status: "quoted", urgency: "standard", title: "Full Job", quoteCount: 5 },
        ],
      });

      expect(insights.unscheduledActiveJobsCount).toBe(1);
      expect(insights.pendingAppointmentsCount).toBe(1);
      expect(insights.openEmergencyLeadsCount).toBe(1);
      expect(insights.topOpenLeads.map((l) => l.id)).toEqual(["lead_1"]);
      expect(insights.nextOpenDateKey).toBe("2026-12-02");
    });
  });

  describe("2. Server-Authoritative Appointments Engine", () => {
    it("enforces authoritative service pricing, blocks self-booking, unsubscribed traders, and busy dates", async () => {
      const db = createInMemoryFirestore({
        "users/trader_1": {
          role: "tradesperson",
          businessName: "Prime Plumbing",
          acceptingNewWork: true,
          hasAppointmentsAddon: true,
          appointmentsSubscriptionStatus: "active",
          dateOverrides: { "2026-12-20": "busy" },
          appointmentSettings: {
            enabled: true,
            services: [
              { id: "boiler_check", name: "Annual Boiler Service", price: 95, durationMinutes: 90 },
            ],
          },
        },
        "users/trader_unsub": {
          role: "tradesperson",
          acceptingNewWork: true,
          hasAppointmentsAddon: false,
        },
        "users/homeowner_1": {
          role: "homeowner",
          name: "Sarah Connor",
        },
      });

      const fixedNow = Date.parse("2026-12-01T10:00:00Z");

      // Self-booking rejected
      await expect(
        createAppointmentCommand({
          db: db as any,
          authUid: "trader_1",
          payload: { traderId: "trader_1", date: "2026-12-15", startTime: "10:00" },
          nowMs: fixedNow,
        })
      ).rejects.toThrow(/cannot book an appointment with yourself/i);

      // Unsubscribed trader rejected
      await expect(
        createAppointmentCommand({
          db: db as any,
          authUid: "homeowner_1",
          payload: { traderId: "trader_unsub", date: "2026-12-15", startTime: "10:00" },
          nowMs: fixedNow,
        })
      ).rejects.toThrow(/not enabled/i);

      // Busy date rejected
      await expect(
        createAppointmentCommand({
          db: db as any,
          authUid: "homeowner_1",
          payload: { traderId: "trader_1", date: "2026-12-20", startTime: "10:00" },
          nowMs: fixedNow,
        })
      ).rejects.toThrow(/unavailable or booked/i);

      // Valid request ignores client spoofed price (£1) and stamps authoritative £95 + trader notification
      const created = await createAppointmentCommand({
        db: db as any,
        authUid: "homeowner_1",
        payload: {
          traderId: "trader_1",
          serviceId: "boiler_check",
          price: 1, // spoof attempt
          status: "confirmed", // spoof attempt
          date: "2026-12-15",
          startTime: "10:30",
          notes: "Combi boiler service",
        },
        nowMs: fixedNow,
      });

      expect(created.appointment.status).toBe("pending");
      expect(created.appointment.price).toBe(95);
      expect(created.appointment.durationMinutes).toBe(90);
      expect(created.appointment.serviceName).toBe("Annual Boiler Service");

      // Verify trader notification links straight to /availability?tab=appointments
      const notifs = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifs.some((n) => n.userId === "trader_1" && n.link === "/availability?tab=appointments")).toBe(true);
    });

    it("blocks customer self-confirmation, syncs dateOverrides to users + public_profiles on confirm, and notifies customer", async () => {
      const db = createInMemoryFirestore({
        "users/trader_1": {
          role: "tradesperson",
          businessName: "Prime Plumbing",
          dateOverrides: {},
        },
        "public_profiles/trader_1": {
          businessName: "Prime Plumbing",
          dateOverrides: {},
        },
        "appointments/apt_1": {
          id: "apt_1",
          traderId: "trader_1",
          traderName: "Prime Plumbing",
          customerId: "homeowner_1",
          customerName: "Sarah Connor",
          serviceName: "Boiler Service",
          date: "2026-12-18",
          startTime: "11:00",
          status: "pending",
        },
      });

      // Customer cannot self-confirm
      await expect(
        updateAppointmentStatusCommand({
          db: db as any,
          authUid: "homeowner_1",
          isAdminUser: false,
          appointmentId: "apt_1",
          payload: { status: "confirmed" },
        })
      ).rejects.toThrow(/only the tradesperson/i);

      // Trader confirms -> atomically syncs dateOverrides on users AND public_profiles + notifies homeowner
      const res = await updateAppointmentStatusCommand({
        db: db as any,
        authUid: "trader_1",
        isAdminUser: false,
        appointmentId: "apt_1",
        payload: { status: "confirmed" },
      });

      expect(res.status).toBe("confirmed");
      expect(res.calendarSynced).toBe(true);
      expect(db.store.get("users/trader_1")?.dateOverrides["2026-12-18"]).toBe("booked");
      expect(db.store.get("public_profiles/trader_1")?.dateOverrides["2026-12-18"]).toBe("booked");

      const notifs = Array.from(db.store.entries())
        .filter(([k]) => k.startsWith("notifications/"))
        .map(([, v]) => v);
      expect(notifs.some((n) => n.userId === "homeowner_1" && n.title.includes("Confirmed"))).toBe(true);

      // Re-declining an already confirmed appointment is blocked
      await expect(
        updateAppointmentStatusCommand({
          db: db as any,
          authUid: "trader_1",
          isAdminUser: false,
          appointmentId: "apt_1",
          payload: { status: "declined" },
        })
      ).rejects.toThrow(/cannot change appointment/i);
    });

    it("gates updateAppointmentServicesCommand behind active add-on subscription and syncs public_profiles", async () => {
      const db = createInMemoryFirestore({
        "users/trader_free": {
          role: "tradesperson",
          hasAppointmentsAddon: false,
        },
        "users/trader_paid": {
          role: "tradesperson",
          hasAppointmentsAddon: true,
          appointmentsSubscriptionStatus: "active",
          appointmentSettings: { enabled: true, services: [] },
        },
        "public_profiles/trader_paid": {
          name: "Paid Trader",
        },
      });

      await expect(
        updateAppointmentServicesCommand({
          db: db as any,
          authUid: "trader_free",
          isAdminUser: false,
          payload: { services: [{ name: "Callout", price: 50, durationMinutes: 60 }] },
        })
      ).rejects.toThrow(/active Appointment Booking add-on/i);

      const updated = await updateAppointmentServicesCommand({
        db: db as any,
        authUid: "trader_paid",
        isAdminUser: false,
        payload: {
          services: [{ id: "svc_1", name: "Boiler Check", price: 89.995, durationMinutes: 60 }],
        },
      });

      expect(updated.appointmentSettings.enabled).toBe(true);
      expect(updated.appointmentSettings.services[0].price).toBe(90);
      expect(db.store.get("public_profiles/trader_paid")?.appointmentSettings?.enabled).toBe(true);
      expect(db.store.get("public_profiles/trader_paid")?.appointmentSettings?.services).toHaveLength(1);
    });
  });

  describe("3. Projection Allowlist, Firestore Rules & Component Hygiene", () => {
    const root = path.resolve(__dirname, "../..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    it("allows owner dateOverrides sync while keeping appointmentSettings strictly server-only in public_profiles projection", () => {
      expect(PUBLIC_PROFILE_ALLOWED_KEYS.includes("dateOverrides")).toBe(true);
      expect(PUBLIC_PROFILE_ALLOWED_KEYS.includes("appointmentSettings")).toBe(true);

      const clientSanitized = sanitizePublicProfilePayload({
        dateOverrides: { "2026-12-01": "busy" },
        appointmentSettings: { enabled: true },
      });
      expect(clientSanitized.dateOverrides).toEqual({ "2026-12-01": "busy" });
      expect(clientSanitized.appointmentSettings).toBeUndefined();

      const serverSanitized = sanitizePublicProfilePayload(
        { appointmentSettings: { enabled: true } },
        { allowPrivilegedServerFields: true }
      );
      expect(serverSanitized.appointmentSettings).toEqual({ enabled: true });
    });

    it("locks appointments client writes and public_profiles.appointmentSettings in firestore.rules", () => {
      const rules = read("firestore.rules");
      const pubStart = rules.indexOf("match /public_profiles/{userId}");
      const pubEnd = rules.indexOf("match /users/{userId}", pubStart);
      const pubSection = rules.slice(pubStart, pubEnd > pubStart ? pubEnd : pubStart + 8000);
      expect(pubSection).toContain("'dateOverrides'");
      expect(pubSection).toContain("'appointmentSettings'");

      const apptSection = rules.slice(
        rules.indexOf("match /appointments/{appointmentId}"),
        rules.indexOf("match /appointments/{appointmentId}") + 700
      );
      expect(apptSection).toContain("allow create, update, delete: if isAdmin();");
      expect(apptSection).not.toContain("allow update: if isSignedIn()");
    });

    it("removes fake mock AI data, fake Apple/Outlook toggles, and broken assignedTradespersonId query from TraderCalendar.tsx", () => {
      const calSrc = read("src/components/TraderCalendar.tsx");
      expect(calSrc).not.toContain("assignedTradespersonId");
      expect(calSrc).not.toContain("Bermondsey");
      expect(calSrc).not.toContain("Leaking Kitchen Pipe");
      expect(calSrc).not.toContain("10:00 AM - 1:00 PM");
      expect(calSrc).toContain("acceptedTradespersonId");
      expect(calSrc).toContain("assignedTraderId");
      expect(calSrc).toContain("buildIcsCalendarExport");
    });

    it("recognizes active subscription states cleanly via isAppointmentsAddonActive", () => {
      expect(isAppointmentsAddonActive({ hasAppointmentsAddon: true, appointmentsSubscriptionStatus: "active" })).toBe(true);
      expect(isAppointmentsAddonActive({ hasAppointmentsAddon: true, appointmentsSubscriptionStatus: "canceled" })).toBe(false);
      expect(isAppointmentsAddonActive({ hasAppointmentsAddon: false, appointmentSettings: { enabled: false } })).toBe(false);
    });
  });
});
