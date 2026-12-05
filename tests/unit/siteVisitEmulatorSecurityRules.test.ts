process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9199";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8088";

import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import {
  assertFails,
  assertSucceeds,
  RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { initializeNamedDbTestEnvironment } from "./helpers/namedDbEmulator";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { ref, uploadBytes, getBytes } from "firebase/storage";
import * as fs from "fs";
import * as path from "path";

const EMULATOR_ENABLED = process.env.RUN_FIREBASE_EMULATOR_TESTS === "1";

describe.skipIf(!EMULATOR_ENABLED)(
  "Site Visit to Invoice Pro — Firebase Emulator Security Rules (Firestore & Storage)",
  () => {
    let testEnv: RulesTestEnvironment;
    const PROJECT_ID = "demo-anytrader";
    const firestoreRules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf-8");
    const storageRules = fs.readFileSync(path.resolve(process.cwd(), "storage.rules"), "utf-8");

    beforeAll(async () => {
      testEnv = await initializeNamedDbTestEnvironment({
        projectId: PROJECT_ID,
        firestore: { rules: firestoreRules, host: "127.0.0.1", port: 8088 },
        storage: { rules: storageRules, host: "127.0.0.1", port: 9199 },
      });
    });

    afterAll(async () => {
      if (testEnv) await testEnv.cleanup();
    });

    beforeEach(async () => {
      await testEnv.clearFirestore();
      await testEnv.clearStorage();

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = ctx.firestore();
        await setDoc(doc(adminDb, "users", "owner_biz"), {
          role: "business",
          businessLayer: "trades",
          siteVisitPlan: "pro",
          siteVisitStatus: "active",
        });
        await setDoc(doc(adminDb, "users", "eng_member"), {
          role: "tradesperson",
        });
        await setDoc(doc(adminDb, "users", "outsider_trader"), {
          role: "tradesperson",
        });
        await setDoc(doc(adminDb, "site_visit_team_members", "owner_biz_eng_member"), {
          businessId: "owner_biz",
          memberUid: "eng_member",
          role: "engineer",
          status: "active",
        });
        await setDoc(doc(adminDb, "site_visits", "sv_001"), {
          businessId: "owner_biz",
          title: "Consumer Unit Upgrade",
          status: "in_progress",
        });
        await setDoc(doc(adminDb, "price_book_items", "pb_001"), {
          businessId: "owner_biz",
          name: "Callout Hour",
          unitPrice: 75,
        });
        await setDoc(doc(adminDb, "integration_connections", "owner_biz_xero"), {
          businessId: "owner_biz",
          provider: "xero",
          status: "connected",
        });
      });
    });

    it("allows owner & active team member to read tenant Site Visit docs, blocks outsiders and all client writes", async () => {
      const ownerDb = testEnv.authenticatedContext("owner_biz").firestore();
      const memberDb = testEnv.authenticatedContext("eng_member").firestore();
      const outsiderDb = testEnv.authenticatedContext("outsider_trader").firestore();

      await assertSucceeds(getDoc(doc(ownerDb, "site_visits", "sv_001")));
      await assertSucceeds(getDoc(doc(memberDb, "site_visits", "sv_001")));
      await assertFails(getDoc(doc(outsiderDb, "site_visits", "sv_001")));

      // Server-only write enforcement
      await assertFails(updateDoc(doc(ownerDb, "site_visits", "sv_001"), { status: "invoiced" }));
      await assertFails(setDoc(doc(ownerDb, "price_book_items", "pb_hack"), { businessId: "owner_biz", unitPrice: 1 }));
      await assertFails(updateDoc(doc(ownerDb, "users", "owner_biz"), { siteVisitPlan: "team" }));
      await assertFails(getDoc(doc(outsiderDb, "integration_connections", "owner_biz_xero")));
    });

    it("enforces tenant-scoped Firebase Storage rules for /site_visits/{businessId}/{visitId}/**", async () => {
      const ownerStorage = testEnv.authenticatedContext("owner_biz").storage();
      const memberStorage = testEnv.authenticatedContext("eng_member").storage();
      const outsiderStorage = testEnv.authenticatedContext("outsider_trader").storage();

      const photoRefOwner = ref(ownerStorage, "site_visits/owner_biz/sv_001/after.jpg");
      const photoRefMember = ref(memberStorage, "site_visits/owner_biz/sv_001/after.jpg");
      const photoRefOutsider = ref(outsiderStorage, "site_visits/owner_biz/sv_001/after.jpg");

      await assertSucceeds(uploadBytes(photoRefOwner, new Uint8Array([1, 2, 3]), { contentType: "image/jpeg" }));
      await assertSucceeds(getBytes(photoRefMember));
      await assertFails(getBytes(photoRefOutsider));
      await assertFails(uploadBytes(photoRefOutsider, new Uint8Array([9, 9]), { contentType: "image/jpeg" }));
    });
  }
);
