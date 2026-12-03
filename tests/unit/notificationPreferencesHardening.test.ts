import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_USER_NOTIFICATION_SETTINGS,
  isDomOrSyntheticEvent,
  isQuietHoursActiveNow,
  isQuietHoursWindowDegenerate,
  isValidQuietHourTime,
  normalizeMatchNotificationSettings,
  normalizeUserNotificationSettings,
  sanitizeNotificationTargetRoute,
  shouldSuppressAlertForPreferences,
  validateWhatsAppMobileInput,
} from "../../src/lib/notificationPreferencesHelpers";
import { dispatchAuthoritativeFcmPush } from "../../src/server/notificationEngine";
import {
  enqueueWhatsAppFallback,
  getUserNotificationPreferences,
  processWhatsAppFallbackQueue,
  updateUserNotificationPreferences,
} from "../../src/server/whatsappNotificationEngine";

function createInMemoryFirestore(seed?: Record<string, Record<string, any>>) {
  const store = new Map<string, Map<string, any>>();

  const getColMap = (colName: string) => {
    if (!store.has(colName)) store.set(colName, new Map());
    return store.get(colName)!;
  };

  if (seed) {
    for (const [col, docs] of Object.entries(seed)) {
      const m = getColMap(col);
      for (const [id, data] of Object.entries(docs)) {
        m.set(id, structuredClone(data));
      }
    }
  }

  const makeCollectionRef = (colPath: string): any => {
    const colMap = getColMap(colPath);
    const makeDocRef = (docId: string): any => ({
      id: docId,
      get: async () => {
        const val = colMap.get(docId);
        return {
          id: docId,
          exists: val !== undefined,
          data: () => (val !== undefined ? structuredClone(val) : undefined),
        };
      },
      set: async (data: any, opts?: { merge?: boolean }) => {
        if (opts?.merge && colMap.has(docId)) {
          colMap.set(docId, { ...colMap.get(docId), ...structuredClone(data) });
        } else {
          colMap.set(docId, structuredClone(data));
        }
      },
      update: async (data: any) => {
        colMap.set(docId, { ...(colMap.get(docId) || {}), ...structuredClone(data) });
      },
      delete: async () => {
        colMap.delete(docId);
      },
      collection: (sub: string) => makeCollectionRef(`${colPath}/${docId}/${sub}`),
    });

    const buildQuery = (filters: Array<{ field: string; op: string; val: any }> = [], maxLimit = 100): any => ({
      where: (field: string, op: string, val: any) =>
        buildQuery([...filters, { field, op, val }], maxLimit),
      limit: (n: number) => buildQuery(filters, n),
      get: async () => {
        const docs: any[] = [];
        for (const [id, data] of colMap.entries()) {
          const matches = filters.every((f) => f.op === "==" && data?.[f.field] === f.val);
          if (matches) {
            docs.push({
              id,
              exists: true,
              data: () => structuredClone(data),
            });
          }
          if (docs.length >= maxLimit) break;
        }
        return { docs, empty: docs.length === 0 };
      },
    });

    return {
      doc: makeDocRef,
      add: async (data: any) => {
        const id = `auto_${colMap.size + 1}`;
        colMap.set(id, structuredClone(data));
        return { id };
      },
      where: (field: string, op: string, val: any) => buildQuery([{ field, op, val }]),
      limit: (n: number) => buildQuery([], n),
    };
  };

  return {
    store,
    collection: (name: string) => makeCollectionRef(name),
  };
}

describe("Phase D22: Notification Preferences, Quiet Hours & Safe Routes", () => {
  describe("normalizeUserNotificationSettings & SyntheticEvent guard", () => {
    it("falls back cleanly to defaults and reconciles top-level push/email flags", () => {
      const res = normalizeUserNotificationSettings(undefined, {
        pushNotifications: false,
        emailNotifications: false,
      });
      expect(res).toEqual({
        ...DEFAULT_USER_NOTIFICATION_SETTINGS,
        pushEnabled: false,
        emailEnabled: false,
      });
    });

    it("detects and ignores React SyntheticEvent passed accidentally as settings", () => {
      const fakeEvent = {
        preventDefault: () => {},
        stopPropagation: () => {},
        nativeEvent: {},
      };
      expect(isDomOrSyntheticEvent(fakeEvent)).toBe(true);
      const res = normalizeUserNotificationSettings(fakeEvent, { pushNotifications: true });
      expect(res).toEqual(DEFAULT_USER_NOTIFICATION_SETTINGS);
    });

    it("validates HH:MM quiet hours format strictly", () => {
      expect(isValidQuietHourTime("22:00")).toBe(true);
      expect(isValidQuietHourTime("00:00")).toBe(true);
      expect(isValidQuietHourTime("23:59")).toBe(true);
      expect(isValidQuietHourTime("24:00")).toBe(false);
      expect(isValidQuietHourTime("9:00")).toBe(false);
      expect(isValidQuietHourTime("invalid")).toBe(false);

      const normalized = normalizeUserNotificationSettings({
        quietHoursEnabled: true,
        quietHoursStart: "99:99",
        quietHoursEnd: "not-a-time",
      });
      expect(normalized.quietHoursStart).toBe("22:00");
      expect(normalized.quietHoursEnd).toBe("07:00");
    });
  });

  describe("Quiet Hours evaluation & degenerate-window detection", () => {
    it("evaluates overnight Quiet Hours (22:00 -> 07:00) using half-open [start, end)", () => {
      const settings = {
        quietHoursEnabled: true,
        quietHoursStart: "22:00",
        quietHoursEnd: "07:00",
      };
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 21, 59))).toBe(false);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 22, 0))).toBe(true);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 2, 30))).toBe(true);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 6, 59))).toBe(true);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 7, 0))).toBe(false);
    });

    it("evaluates daytime Quiet Hours (13:00 -> 15:00)", () => {
      const settings = {
        quietHoursEnabled: true,
        quietHoursStart: "13:00",
        quietHoursEnd: "15:00",
      };
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 12, 59))).toBe(false);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 13, 0))).toBe(true);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 14, 59))).toBe(true);
      expect(isQuietHoursActiveNow(settings, new Date(2026, 11, 3, 15, 0))).toBe(false);
    });

    it("flags equal start/end windows as degenerate and treats them as inactive", () => {
      expect(isQuietHoursWindowDegenerate("22:00", "22:00")).toBe(true);
      expect(isQuietHoursWindowDegenerate("22:00", "07:00")).toBe(false);
      expect(
        isQuietHoursActiveNow(
          { quietHoursEnabled: true, quietHoursStart: "22:00", quietHoursEnd: "22:00" },
          new Date(2026, 11, 3, 22, 0)
        )
      ).toBe(false);
    });
  });

  describe("shouldSuppressAlertForPreferences", () => {
    const nightTime = new Date(2026, 11, 3, 23, 30);

    it("suppresses push when pushNotifications or notificationSettings.pushEnabled is false", () => {
      expect(
        shouldSuppressAlertForPreferences(
          { pushNotifications: false },
          { channel: "push", eventType: "job_lead" }
        )
      ).toEqual({ suppressed: true, reason: "push_disabled" });

      expect(
        shouldSuppressAlertForPreferences(
          { notificationSettings: { pushEnabled: false } },
          { channel: "push", eventType: "message" }
        )
      ).toEqual({ suppressed: true, reason: "push_disabled" });
    });

    it("suppresses non-urgent push and WhatsApp alerts during Quiet Hours", () => {
      const trader = {
        notificationSettings: {
          quietHoursEnabled: true,
          quietHoursStart: "22:00",
          quietHoursEnd: "07:00",
          pushEnabled: true,
        },
      };
      expect(
        shouldSuppressAlertForPreferences(trader, {
          channel: "push",
          eventType: "job_lead",
          nowDate: nightTime,
        })
      ).toEqual({ suppressed: true, reason: "quiet_hours" });

      expect(
        shouldSuppressAlertForPreferences(trader, {
          channel: "whatsapp",
          contextType: "anytrader_chat",
          nowDate: nightTime,
        })
      ).toEqual({ suppressed: true, reason: "quiet_hours" });
    });

    it("allows urgent emergency alerts through Quiet Hours when trader enabled emergency bypass", () => {
      const emergencyTrader = {
        notificationSettings: {
          quietHoursEnabled: true,
          quietHoursStart: "22:00",
          quietHoursEnd: "07:00",
          pushEnabled: true,
        },
        matchNotificationSettings: { bypassEmergency: true },
      };
      expect(
        shouldSuppressAlertForPreferences(emergencyTrader, {
          channel: "push",
          eventType: "emergency_alert",
          urgent: true,
          nowDate: nightTime,
        })
      ).toEqual({ suppressed: false });
    });

    it("never suppresses AnyRoller ride events", () => {
      const user = {
        pushNotifications: false,
        notificationSettings: {
          quietHoursEnabled: true,
          quietHoursStart: "22:00",
          quietHoursEnd: "07:00",
          pushEnabled: false,
        },
      };
      expect(
        shouldSuppressAlertForPreferences(user, {
          channel: "whatsapp",
          contextType: "anyroller_ride",
          nowDate: nightTime,
        })
      ).toEqual({ suppressed: false });

      expect(
        shouldSuppressAlertForPreferences(user, {
          channel: "push",
          rideId: "ride_123",
          eventType: "ride_chat",
          nowDate: nightTime,
        })
      ).toEqual({ suppressed: false });
    });
  });

  describe("sanitizeNotificationTargetRoute", () => {
    it("blocks open redirects, protocol-relative URLs, javascript:/data: URIs, and control chars", () => {
      expect(sanitizeNotificationTargetRoute("https://evil.com/phish")).toBe("/notifications");
      expect(sanitizeNotificationTargetRoute("//evil.com/phish")).toBe("/notifications");
      expect(sanitizeNotificationTargetRoute("/\\evil.com")).toBe("/notifications");
      expect(sanitizeNotificationTargetRoute("javascript:alert(1)")).toBe("/notifications");
      expect(sanitizeNotificationTargetRoute("/javascript:alert(1)")).toBe("/notifications");
      expect(sanitizeNotificationTargetRoute("data:text/html,<script>alert(1)</script>")).toBe("/notifications");
      expect(sanitizeNotificationTargetRoute("/job/123\r\nSet-Cookie:x=1")).toBe("/notifications");
    });

    it("preserves safe internal routes and normalizes legacy paths", () => {
      expect(sanitizeNotificationTargetRoute("/jobs/abc123")).toBe("/job/abc123");
      expect(sanitizeNotificationTargetRoute("/messages?chatId=room_42")).toBe("/chat/room_42");
      expect(sanitizeNotificationTargetRoute("/hiring")).toBe("/my-jobs");
      expect(sanitizeNotificationTargetRoute("/financials")).toBe("/billing");
      expect(sanitizeNotificationTargetRoute("/profile#verification")).toBe("/profile#verification");
    });
  });

  describe("validateWhatsAppMobileInput & normalizeMatchNotificationSettings", () => {
    it("validates UK mobile numbers and rejects invalid strings", () => {
      expect(validateWhatsAppMobileInput("07700 900123")).toEqual({
        valid: true,
        normalized: "+447700900123",
      });
      expect(validateWhatsAppMobileInput("+447700900123")).toEqual({
        valid: true,
        normalized: "+447700900123",
      });
      expect(validateWhatsAppMobileInput("123").valid).toBe(false);
      expect(validateWhatsAppMobileInput("not-a-phone").valid).toBe(false);
    });

    it("normalizes match notification settings and preserves dedup metadata", () => {
      const normalized = normalizeMatchNotificationSettings(
        {
          schedule: "silent_in_app_only",
          radiusMiles: 999,
          bypassEmergency: false,
          soundEnabled: true,
        },
        {
          lastNotifiedAt: 1700000000000,
          notifiedEmergencyJobIds: ["job_1", "job_2"],
        },
        1700000050000
      );
      expect(normalized).toEqual({
        schedule: "silent_in_app_only",
        radiusMiles: 100,
        bypassEmergency: false,
        soundEnabled: false,
        lastCheckedAt: 1700000050000,
        lastNotifiedAt: 1700000000000,
        notifiedEmergencyJobIds: ["job_1", "job_2"],
      });
    });
  });

  describe("Server Push & WhatsApp Engine Preference Enforcement", () => {
    it("suppresses FCM push dispatch when recipient disabled push or is inside Quiet Hours", async () => {
      const db = createInMemoryFirestore({
        users: {
          trader_muted: {
            fcmToken: "tok_abc123",
            pushNotifications: false,
          },
          trader_quiet: {
            fcmToken: "tok_quiet456",
            pushNotifications: true,
            notificationSettings: {
              quietHoursEnabled: true,
              quietHoursStart: "22:00",
              quietHoursEnd: "07:00",
              pushEnabled: true,
            },
          },
        },
      });
      const mockMessaging = {
        sendEachForMulticast: vi.fn(async () => ({
          responses: [{ success: true, messageId: "msg_1" }],
        })),
      };

      const mutedRes = await dispatchAuthoritativeFcmPush(db, mockMessaging, {
        recipientId: "trader_muted",
        title: "New Lead",
        body: "Plumbing job nearby",
        eventType: "job_lead",
      });
      expect(mutedRes.status).toBe("skipped_preferences");
      expect(mutedRes.success).toBe(false);

      const quietRes = await dispatchAuthoritativeFcmPush(db, mockMessaging, {
        recipientId: "trader_quiet",
        title: "New Lead",
        body: "Plumbing job nearby",
        eventType: "job_lead",
        nowDate: new Date(2026, 11, 3, 23, 15),
      });
      expect(quietRes.status).toBe("skipped_preferences");
      expect(mockMessaging.sendEachForMulticast).not.toHaveBeenCalled();

      // AnyRoller ride push must still deliver during Quiet Hours
      const rideRes = await dispatchAuthoritativeFcmPush(db, mockMessaging, {
        recipientId: "trader_quiet",
        title: "Driver Arrived",
        body: "Your AnyRoller driver is outside",
        eventType: "ride_update",
        data: { rideId: "ride_99" },
        nowDate: new Date(2026, 11, 3, 23, 15),
      });
      expect(rideRes.status).toBe("sent");
      expect(mockMessaging.sendEachForMulticast).toHaveBeenCalledTimes(1);
    });

    it("blocks WhatsApp fallback enqueue and worker send during Quiet Hours (while keeping AnyRoller rides active)", async () => {
      const nightMs = new Date(2026, 11, 3, 23, 30).getTime();
      const db = createInMemoryFirestore({
        users: {
          trader_1: {
            whatsappOptIn: true,
            whatsappPhoneE164: "+447700900123",
            notificationSettings: {
              quietHoursEnabled: true,
              quietHoursStart: "22:00",
              quietHoursEnd: "07:00",
              pushEnabled: true,
              emailEnabled: true,
            },
          },
        },
        whatsapp_fallback_queue: {
          trader_1_chat_99: {
            recipientUid: "trader_1",
            senderUid: "homeowner_1",
            senderLabel: "Alex",
            contextId: "chat_99",
            contextType: "anytrader_chat",
            contextSummary: "Can you quote tomorrow?",
            deepLinkPath: "/chat/chat_99",
            status: "pending",
            urgent: false,
            createdAtMs: nightMs - 60_000,
            scheduledForMs: nightMs - 10_000,
          },
        },
      });

      const enqTrader = await enqueueWhatsAppFallback(db, {
        recipientUid: "trader_1",
        senderUid: "homeowner_1",
        senderLabel: "Alex",
        contextId: "chat_100",
        contextType: "anytrader_chat",
        contextSummary: "Hello",
        deepLinkPath: "/chat/chat_100",
        nowMs: nightMs,
      });
      expect(enqTrader).toEqual({ queued: false, reason: "quiet_hours_active" });

      const enqRide = await enqueueWhatsAppFallback(db, {
        recipientUid: "trader_1",
        senderUid: "driver_1",
        senderLabel: "AnyRoller Driver",
        contextId: "ride_100",
        contextType: "anyroller_ride",
        contextSummary: "Driver arrived",
        deepLinkPath: "/rides",
        nowMs: nightMs,
      });
      expect(enqRide.queued).toBe(true);

      const workerSummary = await processWhatsAppFallbackQueue(db, { nowMs: nightMs });
      expect(workerSummary.sent).toBe(0);
      expect(workerSummary.skippedOther).toBeGreaterThanOrEqual(1);
      const updatedQueueDoc = db.store.get("whatsapp_fallback_queue")?.get("trader_1_chat_99");
      expect(updatedQueueDoc?.status).toBe("skipped_quiet_hours");
    });

    it("syncs notificationSettings and top-level push/email flags in updateUserNotificationPreferences", async () => {
      const db = createInMemoryFirestore({
        users: {
          u_sync: {
            whatsappOptIn: false,
            notificationSettings: {
              quietHoursEnabled: false,
              quietHoursStart: "22:00",
              quietHoursEnd: "07:00",
              pushEnabled: true,
              emailEnabled: true,
            },
          },
        },
      });

      const updated = await updateUserNotificationPreferences(
        db,
        { uid: "u_sync" },
        {
          pushNotifications: false,
          quietHoursEnabled: true,
          quietHoursStart: "21:00",
          quietHoursEnd: "08:00",
        }
      );

      expect(updated.pushNotifications).toBe(false);
      expect(updated.quietHoursEnabled).toBe(true);
      expect(updated.quietHoursStart).toBe("21:00");
      expect(updated.quietHoursEnd).toBe("08:00");

      const savedDoc = db.store.get("users")?.get("u_sync");
      expect(savedDoc.pushNotifications).toBe(false);
      expect(savedDoc.notificationSettings.pushEnabled).toBe(false);
      expect(savedDoc.notificationSettings.quietHoursEnabled).toBe(true);

      const fetched = await getUserNotificationPreferences(db, { uid: "u_sync" });
      expect(fetched.pushNotifications).toBe(false);
      expect(fetched.quietHoursStart).toBe("21:00");

      await expect(
        updateUserNotificationPreferences(db, { uid: "u_sync" }, { quietHoursStart: "invalid" })
      ).rejects.toThrow(/HH:MM/i);
    });
  });

  describe("Static Regression Checks Across D22 Components", () => {
    const readSrc = (relPath: string) =>
      fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

    it("Profile.tsx does not pass MouseEvent directly to handleSaveNotifications and writes unified channel flags", () => {
      const src = readSrc("src/components/Profile.tsx");
      expect(src).not.toContain("onClick={handleSaveNotifications}");
      expect(src).toContain("onClick={() => handleSaveNotifications(notificationSettings)}");
      expect(src).toContain("isDomOrSyntheticEvent");
      expect(src).toContain("pushNotifications: normalized.pushEnabled");
      expect(src).toContain("emailNotifications: normalized.emailEnabled");
    });

    it("Notifications.tsx sanitizes routes, uses isTradeProviderAccount, and avoids uncaught delete throws", () => {
      const src = readSrc("src/components/Notifications.tsx");
      expect(src).toContain("sanitizeNotificationTargetRoute");
      expect(src).toContain("isTradeProviderAccount(profile)");
      expect(src).toContain("window.history.length > 1");
      expect(src).not.toContain('handleFirestoreError(err, OperationType.DELETE, "notifications")');
    });

    it("TraderNotificationPreferencesModal.tsx uses useDialogA11y, useAuth uid fallback, and enableWebPushNotifications", () => {
      const src = readSrc("src/components/TraderNotificationPreferencesModal.tsx");
      expect(src).toContain("useDialogA11y");
      expect(src).toContain("enableWebPushNotifications");
      expect(src).toContain("user?.uid || traderProfile?.uid");
      expect(src).toContain("normalizeMatchNotificationSettings");
    });

    it("OfflineAlertsCard.tsx separates Update Number from Pause WhatsApp and surfaces fetch errors", () => {
      const src = readSrc("src/components/shared/OfflineAlertsCard.tsx");
      expect(src).toContain("Update Number");
      expect(src).toContain("validateWhatsAppMobileInput");
      expect(src).toContain("fetchNotificationPreferencesResult");
      expect(src).toContain("Sync This Device");
    });

    it("GrowthNotificationsCard.tsx binds Quiet Hours labels, guards equal start/end, and adds switch aria-labels", () => {
      const src = readSrc("src/components/profile/GrowthNotificationsCard.tsx");
      expect(src).toContain('htmlFor="quiet-hours-start"');
      expect(src).toContain('htmlFor="quiet-hours-end"');
      expect(src).toContain("isQuietHoursWindowDegenerate");
      expect(src).toContain('aria-label="Toggle Quiet Hours"');
      expect(src).toContain('aria-label="Toggle Push Alerts"');
      expect(src).toContain('aria-label="Toggle Email Summaries"');
    });
  });
});
