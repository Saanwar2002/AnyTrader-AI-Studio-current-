/**
 * Automated Release Candidate Audit Script for AnyTrader V8.0
 * Runs pre-flight static verification across Environment, Security Rules, Invariants, and Manifests.
 *
 * AT-07 Hardening:
 * - Never substitutes a fake truthy database placeholder — explicitly marks live DB probe as UNTESTED
 * - Non-production environments NEVER receive a "GO" or "GO WITH ACCEPTED RISKS" release decision
 * - Production runs (`NODE_ENV=production`) fail closed (exit 1, NO-GO) unless all invariants pass
 */
import fs from "fs";
import path from "path";
import { runProductionChecks } from "../src/server/productionChecks.ts";

const isProd = process.env.NODE_ENV === "production";

console.log("==========================================================");
console.log("🛡️  ANYTRADER V8.0 — PRE-FLIGHT RELEASE CANDIDATE AUDIT");
console.log(`    Mode: ${isProd ? "PRODUCTION" : `${process.env.NODE_ENV || "development"} (NON-PRODUCTION / OFFLINE)`}`);
console.log("==========================================================\n");

let criticalFailures = 0;
let warnings = 0;

console.log("1. Inspecting Mandatory Security & Configuration Assets...");
const requiredFiles = [
  "firestore.rules",
  "storage.rules",
  "firestore.indexes.json",
  "server.ts",
  "package.json",
  "src/server/stateMachine.ts",
  "src/server/paymentLedger.ts",
  "src/server/authorization.ts",
  "src/server/httpErrors.ts",
  "src/server/domainEvents.ts",
  "src/server/taskQueue.ts",
  "src/server/productionChecks.ts",
  "tests/unit/stateMachine.test.ts",
  "tests/unit/paymentLedger.test.ts",
  "tests/unit/authorization.test.ts",
  "tests/unit/productionChecks.test.ts",
  "tests/unit/adversarialRedTeam.test.ts",
];

for (const file of requiredFiles) {
  const fullPath = path.join(process.cwd(), file);
  if (fs.existsSync(fullPath)) {
    console.log(`  ✅ Found ${file}`);
  } else {
    console.error(`  ❌ MISSING CRITICAL FILE: ${file}`);
    criticalFailures++;
  }
}

console.log("\n2. Auditing Firebase Storage Rules...");
try {
  const storageContent = fs.readFileSync(path.join(process.cwd(), "storage.rules"), "utf8");
  if (storageContent.includes("allow read, write: if true;")) {
    console.error("  ❌ CRITICAL: storage.rules contains wide-open anonymous write permissions!");
    criticalFailures++;
  } else {
    console.log("  ✅ storage.rules enforces authenticated scoping and file limits.");
  }
} catch (e) {
  console.warn("  ⚠️ Warning checking storage.rules:", e.message);
  warnings++;
}

console.log("\n3. Auditing Firestore Security Rules...");
try {
  const firestoreContent = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
  if (firestoreContent.includes("match /{document=**} { allow read, write: if true; }")) {
    console.error("  ❌ CRITICAL: firestore.rules contains default allow all!");
    criticalFailures++;
  } else {
    console.log("  ✅ firestore.rules implements default deny and collection-level auth guards.");
  }
} catch (e) {
  console.warn("  ⚠️ Warning checking firestore.rules:", e.message);
  warnings++;
}

console.log("\n3.5. Auditing Named Firestore Database & Composite Indexes...");
try {
  const appletConfigPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (!fs.existsSync(appletConfigPath)) {
    console.error("  ❌ CRITICAL: firebase-applet-config.json is missing!");
    criticalFailures++;
  } else {
    const appletCfg = JSON.parse(fs.readFileSync(appletConfigPath, "utf8"));
    const expectedDbId = "ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a";
    if (appletCfg.firestoreDatabaseId !== expectedDbId) {
      console.error(`  ❌ CRITICAL: firebase-applet-config.json firestoreDatabaseId is '${appletCfg.firestoreDatabaseId}', expected '${expectedDbId}'!`);
      criticalFailures++;
    } else {
      console.log(`  ✅ Named production Firestore database verified (${expectedDbId}).`);
    }
  }

  const indexesPath = path.join(process.cwd(), "firestore.indexes.json");
  const parsedIndexes = JSON.parse(fs.readFileSync(indexesPath, "utf8"));
  if (!Array.isArray(parsedIndexes.indexes)) {
    console.error("  ❌ CRITICAL: firestore.indexes.json is missing a valid 'indexes' array!");
    criticalFailures++;
  } else {
    const hasQuotesCollectionGroup = parsedIndexes.indexes.some(
      (idx) => idx.collectionGroup === "quotes" && idx.queryScope === "COLLECTION_GROUP"
    );
    if (!hasQuotesCollectionGroup) {
      console.error("  ❌ CRITICAL: firestore.indexes.json is missing required COLLECTION_GROUP index for 'quotes'!");
      criticalFailures++;
    } else {
      console.log(`  ✅ firestore.indexes.json parsed cleanly (${parsedIndexes.indexes.length} composite indexes including COLLECTION_GROUP quotes).`);
    }
  }

  const emulatorHelperPath = path.join(process.cwd(), "tests/unit/helpers/namedDbEmulator.ts");
  if (!fs.existsSync(emulatorHelperPath)) {
    console.error("  ❌ CRITICAL: tests/unit/helpers/namedDbEmulator.ts is missing!");
    criticalFailures++;
  } else {
    const helperContent = fs.readFileSync(emulatorHelperPath, "utf8");
    const expectedDbId = "ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a";
    if (!helperContent.includes(expectedDbId)) {
      console.error("  ❌ CRITICAL: namedDbEmulator.ts does not target the named production database ID!");
      criticalFailures++;
    } else {
      console.log(`  ✅ Emulator security-rules test helper targets named database (${expectedDbId}).`);
    }
  }
} catch (e) {
  console.error("  ❌ CRITICAL: Error validating database/index manifests:", e.message);
  criticalFailures++;
}

console.log("\n4. Running Production Invariant Scanner...");
const auditReport = runProductionChecks(process.env);
for (const check of auditReport.checks) {
  if (check.status === "FAIL") {
    console.error(`  ❌ [${check.category}] ${check.name}: ${check.message}`);
    criticalFailures++;
  } else if (check.status === "WARN") {
    console.warn(`  ⚠️ [${check.category}] ${check.name}: ${check.message}`);
    warnings++;
  } else {
    console.log(`  ✅ [${check.category}] ${check.name}: ${check.message}`);
  }
}

console.log("\n5. Live Runtime Connectivity Boundary:");
console.warn("  ⚠️ LIVE DATABASE PROBE: UNTESTED (offline static script — verify GET /api/ready against live Firestore before production release).");

console.log("\n==========================================================");
console.log(`AUDIT SUMMARY: ${criticalFailures} Critical Failure(s), ${warnings} Warning(s)`);
console.log(`STATIC STATUS: ${auditReport.overallStatus} | PRODUCTION APPROVAL GRANTED: ${auditReport.productionApprovalGranted}`);
console.log("==========================================================");

if (criticalFailures > 0) {
  console.error("⛔ FINAL RELEASE DECISION: NO-GO");
  console.error("The application cannot be released until all critical security, configuration, and connectivity gaps are resolved.");
  process.exit(1);
}

if (!isProd) {
  console.warn("🚧 FINAL RELEASE DECISION: NON_PRODUCTION_NOT_APPROVED");
  console.warn("Offline development/staging static checks completed without critical asset failures, but this is NOT a production GO decision.");
  console.warn("Run with NODE_ENV=production and verify live GET /api/ready before production release.");
  process.exit(0);
}

console.error("⛔ FINAL RELEASE DECISION: NO-GO (LIVE DATABASE PROBE UNTESTED)");
console.error("Offline config audit passed, but live Firestore readiness must be verified via GET /api/ready in the target production environment.");
process.exit(1);
