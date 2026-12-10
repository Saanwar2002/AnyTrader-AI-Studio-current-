import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { executeUpdateJobCommand } from "../../src/server/createJobCommand";
import {
  sanitizeGoogleCalendarUrl,
  openGoogleCalendarUrl,
  openOrCopyGoogleCalendarUrl,
} from "../../src/services/googleCalendarService";
import { openSafeExternalUrl } from "../../src/lib/safeExternalUrl";
import {
  hasOverlappingAppointmentSlot,
  createAppointmentCommand,
} from "../../src/server/appointmentsEngine";

function createMockDb(initialDocs: Record<string, Record<string, any>>) {
  const store = new Map<string, Record<string, any>>(
    Object.entries(initialDocs).map(([k, v]) => [k, { ...v }])
  );

  const makeDocRef = (colPath: string, docId: string) => {
    const key = `${colPath}/${docId}`;
    return {
      id: docId,
      path: key,
      get: async () => ({
        id: docId,
        exists: store.has(key),
        data: () => (store.has(key) ? { ...store.get(key)! } : undefined),
      }),
      set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
        const prev = opts?.merge && store.has(key) ? store.get(key)! : {};
        store.set(key, { ...prev, ...data });
      },
      update: async (patch: Record<string, any>) => {
        const prev = store.get(key) || {};
        store.set(key, { ...prev, ...patch });
      },
      delete: async () => {
        store.delete(key);
      },
    };
  };

  const makeQuery = (colPath: string, filters: Array<[string, any]> = []) => ({
    where: (field: string, _op: string, value: any) =>
      makeQuery(colPath, [...filters, [field, value]]),
    get: async () => {
      const prefix = `${colPath}/`;
      const docs: any[] = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest.includes("/")) continue;
        const matches = filters.every(([f, val]) => v[f] === val);
        if (matches) {
          docs.push({ id: rest, data: () => ({ ...v }) });
        }
      }
      return { docs };
    },
  });

  return {
    store,
    collection: (colPath: string) => ({
      doc: (docId?: string) => makeDocRef(colPath, docId || `auto_${Math.random().toString(36).slice(2, 8)}`),
      add: async (data: Record<string, any>) => {
        const id = `added_${Math.random().toString(36).slice(2, 8)}`;
        store.set(`${colPath}/${id}`, { ...data });
        return makeDocRef(colPath, id);
      },
      where: (field: string, _op: string, value: any) => makeQuery(colPath, [[field, value]]),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
        update: (ref: any, patch: any) => ref.update(patch),
        delete: (ref: any) => ref.delete(),
      };
      return fn(tx);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Phase 4 — Active Job Execution, Chat, Scheduling & Review Remediation", () => {
  describe("P4-01: AI BOM estimate isolation & JobTimeline execution sync", () => {
    it("executeUpdateJobCommand persists aiEstimatedMaterialsCost & billOfMaterials while stripping client materialsCost", async () => {
      const db = createMockDb({
        "jobs/job_bom_1": {
          id: "job_bom_1",
          homeownerId: "home_1",
          status: "accepted",
          title: "Boiler service & valve replacement",
          description: "Annual service and replacement of faulty radiator valve.",
        },
      });

      const oversizedBom = Array.from({ length: 75 }, (_, i) => ({
        name: `Part ${i + 1}`,
        totalCost: 10,
      }));

      const result = await executeUpdateJobCommand({
        db,
        identity: { uid: "home_1", accountType: "homeowner" } as any,
        jobId: "job_bom_1",
        rawPayload: {
          billOfMaterials: oversizedBom,
          aiEstimatedMaterialsCost: 142.456,
          hasPendingBOM: true,
          // Attempt to forge confirmed materialsCost directly — must be stripped
          materialsCost: 9999,
        },
      });

      expect(result.job.billOfMaterials).toHaveLength(60);
      expect(result.job.aiEstimatedMaterialsCost).toBe(142.46);
      expect(result.job.hasPendingBOM).toBe(true);
      expect(result.job.materialsCost).toBeUndefined();
      expect(db.store.get("jobs/job_bom_1")?.materialsCost).toBeUndefined();
    });

    it("executeUpdateJobCommand rejects invalid negative aiEstimatedMaterialsCost", async () => {
      const db = createMockDb({
        "jobs/job_bom_2": {
          id: "job_bom_2",
          homeownerId: "home_1",
          status: "accepted",
        },
      });

      await expect(
        executeUpdateJobCommand({
          db,
          identity: { uid: "home_1", accountType: "homeowner" } as any,
          jobId: "job_bom_2",
          rawPayload: { aiEstimatedMaterialsCost: -50 },
        })
      ).rejects.toThrow(/aiEstimatedMaterialsCost/i);
    });

    it("JobDetails routes AI BOM attachment via updateJobViaCommand without writing confirmed materialsCost", () => {
      const source = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/JobDetails.tsx"),
        "utf8"
      );
      expect(source).toContain("aiEstimatedMaterialsCost: totalMaterials");
      expect(source).not.toContain("materialsCost: totalMaterials");
    });

    it("JobTimeline filters inactive quotes and surfaces live trackingStatus & completionRequestedAt", () => {
      const source = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/JobTimeline.tsx"),
        "utf8"
      );
      expect(source).toContain("activeQuotesCount");
      expect(source).toContain('trackingStatus === "arrived"');
      expect(source).toContain('trackingStatus === "on_route"');
      expect(source).toContain("hasCompletionSignOffRequest");
    });
  });

  describe("P4-02: Google Calendar URL validation, iFrame popup fallback & Appointment overlap prevention", () => {
    it("sanitizeGoogleCalendarUrl allows only HTTPS Google Calendar links", () => {
      expect(
        sanitizeGoogleCalendarUrl(
          "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Boiler"
        )
      ).toContain("https://calendar.google.com/calendar/render");
      expect(
        sanitizeGoogleCalendarUrl("https://www.google.com/calendar/event?eid=123")
      ).toContain("https://www.google.com/calendar/event");
      expect(sanitizeGoogleCalendarUrl("javascript:alert(1)")).toBeNull();
      expect(sanitizeGoogleCalendarUrl("http://calendar.google.com/calendar")).toBeNull();
      expect(sanitizeGoogleCalendarUrl("https://evil.example.com/calendar")).toBeNull();
    });

    it("openGoogleCalendarUrl and openSafeExternalUrl return false without iframe hijack when popups are blocked", async () => {
      const originalWindow = (globalThis as any).window;
      const originalNavigator = (globalThis as any).navigator;
      let locationAssigned = false;
      const fakeWindow = {
        open: vi.fn(() => null),
        location: {
          get href() {
            return "https://anytrader.app/trader/calendar";
          },
          set href(_val: string) {
            locationAssigned = true;
          },
        },
      };
      const writeText = vi.fn(async () => {});
      Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
      Object.defineProperty(globalThis, "navigator", {
        value: { clipboard: { writeText } },
        configurable: true,
      });

      try {
        const gcalUrl = "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Test";
        expect(openGoogleCalendarUrl(gcalUrl)).toBe(false);
        expect(locationAssigned).toBe(false);
        expect(openSafeExternalUrl("https://example.com/doc")).toBe(false);

        const fallback = await openOrCopyGoogleCalendarUrl(gcalUrl);
        expect(fallback.opened).toBe(false);
        expect(fallback.copied).toBe(true);
        expect(writeText).toHaveBeenCalledWith(gcalUrl);

        fakeWindow.open.mockReturnValueOnce({ closed: false } as any);
        expect(openSafeExternalUrl("https://example.com/doc")).toBe(true);
      } finally {
        Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
        Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
      }
    });

    it("hasOverlappingAppointmentSlot blocks overlapping slots and allows adjacent or cancelled slots", () => {
      const existing = [
        { id: "a1", date: "2026-12-20", startTime: "10:00", durationMinutes: 60, status: "confirmed" },
        { id: "a2", date: "2026-12-20", startTime: "14:00", durationMinutes: 60, status: "cancelled" },
      ];

      expect(
        hasOverlappingAppointmentSlot(existing, {
          date: "2026-12-20",
          startTime: "10:30",
          durationMinutes: 60,
        }).conflict
      ).toBe(true);

      // Adjacent slot (11:00 immediately after 10:00-11:00) is allowed
      expect(
        hasOverlappingAppointmentSlot(existing, {
          date: "2026-12-20",
          startTime: "11:00",
          durationMinutes: 60,
        }).conflict
      ).toBe(false);

      // Cancelled slot can be rebooked
      expect(
        hasOverlappingAppointmentSlot(existing, {
          date: "2026-12-20",
          startTime: "14:00",
          durationMinutes: 60,
        }).conflict
      ).toBe(false);

      // Self-exclusion works during confirmation
      expect(
        hasOverlappingAppointmentSlot(existing, {
          date: "2026-12-20",
          startTime: "10:00",
          durationMinutes: 60,
          excludeAppointmentId: "a1",
        }).conflict
      ).toBe(false);
    });

    it("createAppointmentCommand rejects overlapping booking with ConflictError", async () => {
      const db = createMockDb({
        "users/trader_1": {
          role: "tradesperson",
          name: "Reliable Plumbers",
          isAcceptingRequests: true,
          acceptingNewWork: true,
          hasAppointmentsAddon: true,
          appointmentsSubscriptionStatus: "active",
          appointmentSettings: {
            enabled: true,
            services: [{ id: "svc_boiler", name: "Boiler Check", price: 65, durationMinutes: 60 }],
          },
        },
        "users/cust_2": { role: "customer", name: "Customer Two" },
        "appointments/existing_1": {
          id: "existing_1",
          traderId: "trader_1",
          customerId: "cust_1",
          date: "2026-12-22",
          startTime: "09:30",
          durationMinutes: 60,
          status: "pending",
        },
      });

      await expect(
        createAppointmentCommand({
          db: db as any,
          authUid: "cust_2",
          nowMs: Date.parse("2026-12-08T10:00:00Z"),
          payload: {
            traderId: "trader_1",
            date: "2026-12-22",
            startTime: "10:00",
            serviceId: "svc_boiler",
          },
        })
      ).rejects.toThrow(/overlaps an existing appointment/i);
    });
  });

  describe("P4-03: Chat block guards, notification context, cancellation feedback & ReviewReminder hygiene", () => {
    it("Chat.tsx enforces block checks on image/voice uploads and passes conversationId context to sendNotification", () => {
      const source = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/Chat.tsx"),
        "utf8"
      );
      expect(source).toContain("Unblock this participant before sending attachments.");
      expect(source).toContain("Unblock this participant before sending voice messages.");
      expect(source).toContain("if (isChatBlocked)");
      const contextMatches = source.match(/\{\s*conversationId,\s*jobId:\s*conversation\.jobId\s*\|\|\s*undefined\s*\}/g);
      expect(contextMatches?.length).toBe(3);
    });

    it("MyJobs.tsx cancel handler surfaces toast feedback on both success and failure", () => {
      const source = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/MyJobs.tsx"),
        "utf8"
      );
      expect(source).toContain('toast.success("Job cancelled successfully.")');
      expect(source).toContain('toast.error(error?.message || "Failed to cancel job. Please try again.")');
    });

    it("ReviewReminder.tsx bounds Firestore queries, includes landlord role, and catches errors safely", () => {
      const source = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/ReviewReminder.tsx"),
        "utf8"
      );
      expect(source).toContain("limit(50)");
      expect(source).toContain('roleLower === "landlord"');
      expect(source).toContain("quoteDoc.ref?.parent?.parent?.id");
      expect(source).toContain("[ReviewReminder] Pending review check skipped:");
    });
  });
});
