import { describe, it, expect } from "vitest";
import {
  createAppointmentCommand,
  updateAppointmentStatusCommand,
} from "../../src/server/appointmentsEngine";
import { BadRequestError, ConflictError, ServiceUnavailableError } from "../../src/server/httpErrors";

function deepClone<T>(val: T): T {
  return val === undefined ? val : JSON.parse(JSON.stringify(val));
}

function createTransactionalFirestoreMock(options: {
  initialDocs?: Record<string, Record<string, any>>;
  failAppointmentsQuery?: boolean;
} = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [key, val] of Object.entries(options.initialDocs || {})) {
    store.set(key, deepClone(val));
  }

  let autoIdCounter = 1;
  let txChain = Promise.resolve();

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

  const makeQuery = (col: string, filters: Array<{ field: string; op: string; value: any }>) => ({
    where(field: string, op: string, value: any) {
      return makeQuery(col, [...filters, { field, op, value }]);
    },
    async get() {
      if (col === "appointments" && options.failAppointmentsQuery) {
        throw new Error("Simulated Firestore query outage");
      }
      const docs: any[] = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(`${col}/`)) continue;
        const id = k.slice(col.length + 1);
        const matches = filters.every((f) => f.op === "==" && v[f.field] === f.value);
        if (matches) {
          docs.push({
            id,
            ref: makeDocRef(col, id),
            data: () => deepClone(v),
          });
        }
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  const db: any = {
    store,
    collection(col: string) {
      return {
        doc(id?: string) {
          const docId = id || `${col}_auto_${autoIdCounter++}`;
          return makeDocRef(col, docId);
        },
        async add(data: Record<string, any>) {
          const docId = `${col}_auto_${autoIdCounter++}`;
          const ref = makeDocRef(col, docId);
          await ref.set(data);
          return ref;
        },
        where(field: string, op: string, value: any) {
          return makeQuery(col, [{ field, op, value }]);
        },
      };
    },
    runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const next = txChain.then(async () => {
        const pendingWrites: Array<() => void> = [];
        const tx = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            pendingWrites.push(() => {
              if (opts?.merge && store.has(ref.path)) {
                store.set(ref.path, { ...store.get(ref.path), ...deepClone(data) });
              } else {
                store.set(ref.path, deepClone(data));
              }
            });
          },
          update(ref: any, data: Record<string, any>) {
            pendingWrites.push(() => {
              if (!store.has(ref.path)) throw new Error(`Doc not found: ${ref.path}`);
              store.set(ref.path, { ...store.get(ref.path), ...deepClone(data) });
            });
          },
        };
        const result = await fn(tx);
        for (const apply of pendingWrites) {
          apply();
        }
        return result;
      });
      txChain = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  };

  return db;
}

function makeTraderDoc(overrides: Record<string, any> = {}) {
  return {
    id: "trader_1",
    role: "trader",
    name: "Apex Plumbing",
    businessName: "Apex Plumbing Ltd",
    acceptingNewWork: true,
    availableForWork: true,
    hasAppointmentsAddon: true,
    timeZone: "Europe/London",
    dateOverrides: {},
    appointmentSettings: {
      enabled: true,
      timeZone: "Europe/London",
      services: [
        { id: "boiler_check", name: "Boiler Check", price: 85, durationMinutes: 60 },
      ],
    },
    ...overrides,
  };
}

describe("Audit Phase 2 — Appointment Integrity (AT-03, AT-04, AT-08)", () => {
  const FIXED_NOW_MS = Date.parse("2026-11-01T10:00:00.000Z");

  it("AT-03: 20-way concurrent booking for the same slot succeeds strictly once and rejects 19 with HTTP 409", async () => {
    const db = createTransactionalFirestoreMock({
      initialDocs: {
        "users/trader_1": makeTraderDoc(),
        "public_profiles/trader_1": makeTraderDoc(),
        "users/cust_1": { id: "cust_1", role: "homeowner", name: "Alice Homeowner" },
      },
    });

    const attempts = Array.from({ length: 20 }, (_, i) =>
      createAppointmentCommand({
        db,
        authUid: `cust_${i + 1}`,
        nowMs: FIXED_NOW_MS,
        payload: {
          traderId: "trader_1",
          date: "2026-11-10",
          startTime: "10:00",
          serviceId: "boiler_check",
        },
      })
    );

    const results = await Promise.allSettled(attempts);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(19);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(ConflictError);
      expect(r.reason.statusCode).toBe(409);
    }

    const daySlot = db.store.get("appointment_day_slots/trader_1__2026-11-10");
    expect(daySlot?.slots).toHaveLength(1);
    expect(daySlot?.slots[0].status).toBe("pending");
  });

  it("AT-03: rejects overnight slots crossing midnight (HTTP 400) and blocks concurrent overlapping confirmations (HTTP 409)", async () => {
    const db = createTransactionalFirestoreMock({
      initialDocs: {
        "users/trader_1": makeTraderDoc(),
        "public_profiles/trader_1": makeTraderDoc(),
        "users/cust_1": { id: "cust_1", role: "homeowner", name: "Customer One" },
        "users/cust_2": { id: "cust_2", role: "homeowner", name: "Customer Two" },
        "appointments/appt_a": {
          id: "appt_a",
          traderId: "trader_1",
          customerId: "cust_1",
          serviceName: "Boiler Check",
          date: "2026-11-11",
          startTime: "14:00",
          durationMinutes: 60,
          status: "pending",
        },
        "appointments/appt_b": {
          id: "appt_b",
          traderId: "trader_1",
          customerId: "cust_2",
          serviceName: "Boiler Check",
          date: "2026-11-11",
          startTime: "14:30",
          durationMinutes: 60,
          status: "pending",
        },
        "appointment_day_slots/trader_1__2026-11-11": {
          traderId: "trader_1",
          date: "2026-11-11",
          slots: [
            { appointmentId: "appt_a", startTime: "14:00", durationMinutes: 60, status: "pending" },
            { appointmentId: "appt_b", startTime: "14:30", durationMinutes: 60, status: "pending" },
          ],
        },
      },
    });

    await expect(
      createAppointmentCommand({
        db,
        authUid: "cust_1",
        nowMs: FIXED_NOW_MS,
        payload: {
          traderId: "trader_1",
          date: "2026-11-11",
          startTime: "23:30",
          serviceId: "boiler_check",
        },
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    try {
      await createAppointmentCommand({
        db,
        authUid: "cust_1",
        nowMs: FIXED_NOW_MS,
        payload: {
          traderId: "trader_1",
          date: "2026-11-11",
          startTime: "23:30",
          serviceId: "boiler_check",
        },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestError);
    }

    const confirmResults = await Promise.allSettled([
      updateAppointmentStatusCommand({
        db,
        authUid: "trader_1",
        isAdminUser: false,
        appointmentId: "appt_a",
        nowMs: FIXED_NOW_MS,
        payload: { status: "confirmed" },
      }),
      updateAppointmentStatusCommand({
        db,
        authUid: "trader_1",
        isAdminUser: false,
        appointmentId: "appt_b",
        nowMs: FIXED_NOW_MS,
        payload: { status: "confirmed" },
      }),
    ]);

    const ok = confirmResults.filter((r) => r.status === "fulfilled");
    const err = confirmResults.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(err).toHaveLength(1);
    expect(err[0].reason).toBeInstanceOf(ConflictError);
    expect(err[0].reason.statusCode).toBe(409);
  });

  it("AT-04: fails closed with HTTP 503 ServiceUnavailableError and zero writes when legacy hydration query fails", async () => {
    const db = createTransactionalFirestoreMock({
      failAppointmentsQuery: true,
      initialDocs: {
        "users/trader_1": makeTraderDoc(),
        "users/cust_1": { id: "cust_1", role: "homeowner", name: "Customer One" },
      },
    });

    await expect(
      createAppointmentCommand({
        db,
        authUid: "cust_1",
        nowMs: FIXED_NOW_MS,
        payload: {
          traderId: "trader_1",
          date: "2026-11-15",
          startTime: "09:00",
          serviceId: "boiler_check",
        },
      })
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    const createdAppointments = Array.from(db.store.keys() as Iterable<string>).filter((k) =>
      k.startsWith("appointments/")
    );
    expect(createdAppointments).toHaveLength(0);
  });

  it("AT-08: restores calendar availability on final cancellation while preserving multi-bookings, manual busy days, and flagging legacy booked overrides", async () => {
    const db = createTransactionalFirestoreMock({
      initialDocs: {
        "users/trader_1": makeTraderDoc({
          dateOverrides: {
            "2026-11-13": "busy",
            "2026-11-14": "booked",
          },
        }),
        "public_profiles/trader_1": makeTraderDoc({
          dateOverrides: {
            "2026-11-13": "busy",
            "2026-11-14": "booked",
          },
        }),
        "users/cust_1": { id: "cust_1", role: "homeowner", name: "Customer One" },
        "users/cust_2": { id: "cust_2", role: "homeowner", name: "Customer Two" },
        // Multi-booking day (2026-11-12): two non-overlapping pending appointments
        "appointments/appt_1": {
          id: "appt_1",
          traderId: "trader_1",
          customerId: "cust_1",
          serviceName: "Boiler Check",
          date: "2026-11-12",
          startTime: "09:00",
          durationMinutes: 60,
          status: "pending",
        },
        "appointments/appt_2": {
          id: "appt_2",
          traderId: "trader_1",
          customerId: "cust_2",
          serviceName: "Boiler Check",
          date: "2026-11-12",
          startTime: "11:00",
          durationMinutes: 60,
          status: "pending",
        },
        // Manual busy day (2026-11-13): pending appointment already existed before busy override
        "appointments/appt_busy": {
          id: "appt_busy",
          traderId: "trader_1",
          customerId: "cust_1",
          serviceName: "Boiler Check",
          date: "2026-11-13",
          startTime: "10:00",
          durationMinutes: 60,
          status: "pending",
        },
        // Legacy confirmed booking (2026-11-14) with booked override but NO appointmentDateOverrides provenance
        "appointments/appt_legacy_confirmed": {
          id: "appt_legacy_confirmed",
          traderId: "trader_1",
          customerId: "cust_1",
          serviceName: "Boiler Check",
          date: "2026-11-14",
          startTime: "15:00",
          durationMinutes: 60,
          status: "confirmed",
        },
      },
    });

    // Confirm both bookings on 2026-11-12
    await updateAppointmentStatusCommand({
      db,
      authUid: "trader_1",
      isAdminUser: false,
      appointmentId: "appt_1",
      nowMs: FIXED_NOW_MS,
      payload: { status: "confirmed" },
    });
    await updateAppointmentStatusCommand({
      db,
      authUid: "trader_1",
      isAdminUser: false,
      appointmentId: "appt_2",
      nowMs: FIXED_NOW_MS,
      payload: { status: "confirmed" },
    });

    expect(db.store.get("users/trader_1").dateOverrides["2026-11-12"]).toBe("booked");
    expect(db.store.get("public_profiles/trader_1").dateOverrides["2026-11-12"]).toBe("booked");
    expect(db.store.get("users/trader_1").appointmentDateOverrides["2026-11-12"]).toEqual(
      expect.arrayContaining(["appt_1", "appt_2"])
    );

    // Cancel first booking -> day remains booked because appt_2 is still confirmed
    const cancelFirst = await updateAppointmentStatusCommand({
      db,
      authUid: "cust_1",
      isAdminUser: false,
      appointmentId: "appt_1",
      nowMs: FIXED_NOW_MS,
      payload: { status: "cancelled" },
    });
    expect(cancelFirst.calendarRestored).toBe(false);
    expect(db.store.get("users/trader_1").dateOverrides["2026-11-12"]).toBe("booked");

    // Cancel final booking -> dateOverrides['2026-11-12'] deleted on both users & public_profiles
    const cancelFinal = await updateAppointmentStatusCommand({
      db,
      authUid: "cust_2",
      isAdminUser: false,
      appointmentId: "appt_2",
      nowMs: FIXED_NOW_MS,
      payload: { status: "cancelled" },
    });
    expect(cancelFinal.calendarRestored).toBe(true);
    expect(db.store.get("users/trader_1").dateOverrides["2026-11-12"]).toBeUndefined();
    expect(db.store.get("public_profiles/trader_1").dateOverrides["2026-11-12"]).toBeUndefined();

    // Confirm and cancel on manual "busy" day -> manual "busy" override MUST remain untouched
    await updateAppointmentStatusCommand({
      db,
      authUid: "trader_1",
      isAdminUser: false,
      appointmentId: "appt_busy",
      nowMs: FIXED_NOW_MS,
      payload: { status: "confirmed" },
    });
    expect(db.store.get("users/trader_1").dateOverrides["2026-11-13"]).toBe("busy");

    const cancelBusyDay = await updateAppointmentStatusCommand({
      db,
      authUid: "cust_1",
      isAdminUser: false,
      appointmentId: "appt_busy",
      nowMs: FIXED_NOW_MS,
      payload: { status: "cancelled" },
    });
    expect(cancelBusyDay.calendarRestored).toBe(false);
    expect(db.store.get("users/trader_1").dateOverrides["2026-11-13"]).toBe("busy");
    expect(db.store.get("public_profiles/trader_1").dateOverrides["2026-11-13"]).toBe("busy");

    // Cancel legacy confirmed booking lacking provenance -> preserves "booked" and flags ambiguousLegacyDateOverrides
    const cancelLegacy = await updateAppointmentStatusCommand({
      db,
      authUid: "cust_1",
      isAdminUser: false,
      appointmentId: "appt_legacy_confirmed",
      nowMs: FIXED_NOW_MS,
      payload: { status: "cancelled" },
    });
    expect(cancelLegacy.calendarRestored).toBe(false);
    expect(cancelLegacy.calendarReviewFlagged).toBe(true);
    expect(db.store.get("users/trader_1").dateOverrides["2026-11-14"]).toBe("booked");
    expect(db.store.get("users/trader_1").ambiguousLegacyDateOverrides["2026-11-14"]).toMatchObject({
      cancelledAppointmentId: "appt_legacy_confirmed",
      reason: "legacy_booked_override_without_provenance",
    });
  });
});
