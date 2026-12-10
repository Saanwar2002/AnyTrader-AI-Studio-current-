# AnyRoller Pre-Production Master Audit Matrix & Phased Fix Plan

> **Document Purpose:** Single source of truth for auditing, fixing, verifying, and locking every AnyRoller feature, cross-link, API wire, Firestore rule, and user journey before pre-production launch.
> **Created:** December 9, 2026 (Stage 0 Automated Sweep + Manual Code Verification)
> **Scope:** **AnyRoller ONLY** (explicitly authorized by Owner on December 9, 2026: *"Do the full walk through of anyroller as well as we did for AnyTrader side of platform"*). **Locked AnyTrader Phases 1–6 MUST NOT BE REGRESSED.**
> **Target Firestore Database:** `ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a`

---

## 1. Execution Rules & Mandatory Agent Protocol

Every agent picking up a phase from this document **MUST** obey these rules without exception:

### 1.1 Hard Product & Subsystem Boundaries
1. **AnyRoller Focus — Zero AnyTrader Regressions:** All fixes target AnyRoller screens, routes, dispatch/fare/payout logic, Firestore rules, and Admin modules. Whenever a fix touches a shared file (`src/App.tsx`, `src/components/Layout.tsx`, `src/components/Profile.tsx`, `src/components/Onboarding.tsx`, `src/components/MasterAdminLayout.tsx`, `src/components/AdminTierManager.tsx`, `server.ts`, `firestore.rules`), preserve all locked AnyTrader Phase 1–6 behavior unchanged and run shared regression tests to prove zero cross-portal regressions.
2. **Locked Subsystems (DO NOT MODIFY WITHOUT EXPLICIT OWNER CONSENT):**
   - **Driver Terminal HUD Navigation Styling (`DriverTerminal.tsx`):** Heads-up navigation text over the map MUST REMAIN transparent background, dark blue (`#2563EB`) font color, with a faint white drop shadow (`drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]`), NO text stroke, and NO black background box.
   - **AnyTrader Locked Phases 1–6** (`/ANYTRADER_MASTER_AUDIT_MATRIX.md` — 25/25 items locked).
   - `src/components/SplashScreen.tsx` (startup splash screen explicitly locked by owner).
   - `src/services/aiRecommendationService.ts` & `src/components/TradeBot.tsx` Hard Primary-Domain Gate & strict intra-domain separation.
3. **Server-Authoritative Financial, Dispatch & Compliance Invariants:**
   - Never trust client-supplied fares, surge multipliers, wait charges, commission rates, tips, cancellation fees, driver approval flags, or payment statuses. All ride lifecycle, fare calculation, dispatch waves, stacked rides, settlements, and Stripe Connect payouts flow through `src/server/rideFareCalculator.ts`, `src/server/rideOfferDispatch.ts`, `src/server/rideLifecycleCommands.ts`, `src/server/driverPayoutOrchestration.ts`, `src/server/driverAuthorization.ts`, `src/server/driverComplianceGuards.ts`, `src/server/tripPaymentAuthorization.ts`, `src/server/pricingCatalog.ts`, and Stripe webhooks.
   - Never relax `firestore.rules` to bypass server-authoritative collections (`ride_requests`, `driver_metrics`, `driver_reviews`, `passenger_reviews`, `sos_alerts`, `notifications`). Any new self-service user preference key added to `users/{userId}` `allow update` MUST be explicitly validated (type, enum/array bounds).
4. **Zod v4 Authoring Rules (`zod@^4.6.7`):**
   - Always use 2-argument `z.record(z.string(), z.unknown())` (never 1-argument `z.record(...)`).
   - Always read `result.error.issues` (never `.errors`).
   - Use `z.input<typeof SCHEMA>` for unparsed command inputs when schemas include `.default(...)`.
   - **NEVER** call `.partial()` on schemas containing `.default(...)` for PATCH/update payloads — share default-free `*_CORE_SHAPE` maps so omitted keys remain `undefined`.
5. **UI Styling Conventions (`AGENTS.md`):**
   - Compact rounded cards/boxes with `border border-black` on light backgrounds and `border border-white/20` (or `border-white`) on dark backgrounds; jet black (`text-black`) for readable body copy on light surfaces.
   - Avoid `window.alert` / `window.confirm` / bare `window.open` without iframe/mobile fallback handling.

### 1.2 Phase Execution & Lock Gate Workflow (No Going in Circles)
1. **Work strictly in dependency order:** `Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5 → Phase 6`. Do not jump ahead unless explicitly instructed by the owner.
2. **Claim a Phase:** Set the phase status in Section 3 from `NOT STARTED` to `IN PROGRESS (Agent / Date)`.
3. **Fix + Cross-Link Audit:** Resolve every defect ID (`R{n}-XX`) in the phase backlog, then execute the phase's embedded **Persona Click-by-Click Walkthrough** (trace every button, route, API payload, Firestore listener, and error state in code).
4. **Log Out-of-Phase Discoveries (Do NOT Scope-Creep):** If while working on Phase 2 you discover a bug belonging to Phase 5, **log it as a new Defect ID in Phase 5's table** and stay focused on closing Phase 2.
5. **Mandatory Phase Lock Gate** — A phase can ONLY be marked `LOCKED` when ALL of the following pass:
   - Every P0 and P1 defect in that phase is marked `FIXED` (with file:line proof).
   - New targeted Vitest unit/contract tests cover every fixed defect and regression path.
   - All phase-relevant AnyRoller & shared Vitest suites pass (`npx vitest run ...`).
   - `compile_applet` succeeds AND `lint_applet` (`tsc --noEmit`) reports **0 errors**.
   - This file (`/ANYROLLER_MASTER_AUDIT_MATRIX.md`) AND `/DEVELOPMENT.md` are updated with the completed phase summary and verification results.

---

## 2. Stage 0 Automated "Broken Wire" Sweep Summary

Baseline full-codebase automated sweep + manual line-by-line code verification executed on **December 9, 2026** across all **49 AnyRoller components** (`26` `src/components/anyroller/*`, `15` `src/components/driver/*`, `3` `src/components/passenger/*`, `5` root/shared AnyRoller components), **9 AnyRoller libs/services**, **8 dedicated AnyRoller server modules**, shared shell files (`App.tsx`, `Layout.tsx`, `Profile.tsx`, `Onboarding.tsx`, `AdminTierManager.tsx`, `MasterAdminLayout.tsx`), `server.ts`, and `firestore.rules`:

| Sweep Category | Total Scanned | Confirmed Defects | Result |
| :--- | :---: | :---: | :--- |
| **Route, Role & Portal Access Table** (`App.tsx` vs `navigate`/`<Link>`/`taxiPortalMode`) | 70 App routes, all AnyRoller nav targets | **3** (`R1-01`, `R1-02`, `R1-04`) | 0 dead 404 paths; **3 routing/access gaps** (`/billing` misses `taxi_driver` & dual-role `isDriver`; direct `/book-ride` & `/driver-terminal` bypass `taxiPortalMode`; Corporate link in Passenger Profile bounces non-corporate riders). |
| **Client → Server API Contract & HTTP Methods** | 90 client `/api/*` calls across all AnyRoller files vs `server.ts` | **0** 404s / **0** method mismatches | **100%** of AnyRoller client `/api/*` paths & HTTP methods match mounted Express routes (including multi-line declarations like `/api/admin/driver-documents/review`, `/api/rides/:rideId/dispatch-offers`, `/api/chat-push`). |
| **Direct Client Firestore Writes & Listeners vs `firestore.rules`** | 74 direct client write sites + 28 `onSnapshot` listeners across AnyRoller | **5** (`R1-03`, `R2-01`, `R2-02`, `R2-03`, `R2-04`) | **3 confirmed P0 `PERMISSION_DENIED`/collision bugs** (`live_tracking/{uid}` dual-role collision + broken Driver→Passenger live pin, `DriverMenu` `isPetFriendly` & `requestedVehicleCategories` blocked by `users` update allowlist), **1 P1 missing collection rule** (`anyroller_waitlist`), plus **6 unbounded `onSnapshot` queries**. |
| **Admin Config ↔ Live App Pricing, Surge, Dispatch & Status Sync** | `AnyRollerAdmin.tsx` + 15 live admin tabs vs `rideFareCalculator`, `rideOfferDispatch`, `rideLifecycleCommands`, `driverPayoutOrchestration` | **5** (`R4-04`, `R6-01`, `R6-02`, `R6-03`, `R6-04`) | Dead `staggeredPriorityMatching`/`biddingFallbackEnabled` toggles; `maxDailyDriverHours` `12h` vs `24h` fallback drift; `ZonesGeofences`/`VehicleManagement` `users` truncation & missing `live_tracking` sync; `DocumentCompliance` missing dual-role `isDriver`; `PaymentsRevenue` hardcoded 12% & 4 dead buttons; `RidesCommandCenter` invalid `"in_transit"` filter; `DriversList` missing `online: true`; **0 `useAdminCapabilities` RBAC guards across AnyRoller Admin**; direct client `deleteDoc("users")` in `DriversList`/`RidersList`. |
| **Stubs, Fabricated Mock Data, Dead Buttons & Popups** | All 49 AnyRoller components + `Profile.tsx` / `Layout.tsx` | **6** (`R1-04`, `R4-01`, `R4-02`, `R4-03`, `R5-02`, `R6-05`) | 7 `"Settings coming soon."` stubs + hardcoded `"Gold Member"` in Passenger Profile; `"Lost & Found"` toast stub in `Layout.tsx`; 100% mock `DriverInbox.tsx`; fabricated fallback KPIs/chart in `DriverAnalytics.tsx`; dead `"Update Policy"` & `trackingUrl: "#"` in `InsuranceMarketplace.tsx`; 580L dead mock code in `CorporatePortal.tsx`; 12 unmounted stub/mock admin files. |

---

## 3. Master Phase Status Dashboard

| Phase | Domain | P0 | P1 | P2 | Depends On | Status |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| **Stage 0** | Automated Broken-Wire Sweep & AnyRoller Master Fix Plan | — | — | — | None | **LOCKED (2026-12-09)** |
| **Phase 1** | Portal Access, Dual-Role Auth, `taxiPortalMode`, Waitlist & Passenger/Driver Profile Menus | 0 | 3 | 1 | Stage 0 | **LOCKED (2026-12-09)** |
| **Phase 2** | Live Tracking Isolation (`live_tracking`), Driver Preferences, `firestore.rules` & Bounded Listeners | 3 | 1 | 0 | Phase 1 | **LOCKED (2026-12-09)** |
| **Phase 3** | Passenger Booking, Multi-Stop, Stacked Rides, Ride Chat, Receipts & Saved Journeys | 0 | 1 | 2 | Phase 2 | **LOCKED (2026-12-09)** |
| **Phase 4** | Driver Terminal Operations, Real Inbox, Real Analytics, Documents, Insurance & Fatigue Limits | 0 | 2 | 2 | Phase 3 | **LOCKED (2026-12-09)** |
| **Phase 5** | Driver Earnings, Stripe Connect Payouts, Cash/Card Settlement, Gold Tier, Bookkeeping Pro & Corporate Notice | 0 | 1 | 1 | Phase 4 | **LOCKED (2026-12-09)** |
| **Phase 6** | AnyRoller Admin ↔ Live App Sync, RBAC Capabilities, User Deletion Integrity & Final Cross-Persona Smoke Gate | 0 | 4 | 1 | Phases 1–5 | **LOCKED (2026-12-09)** |
| **TOTAL** | **All 6 AnyRoller Pre-Production Phases** | **3** | **12** | **7** | — | **22/22 FIXED — ALL 6 PHASES LOCKED** |

---

## 4. Cross-System Interconnect Map

```text
[Phase 1: Portal Access, Dual-Role Auth & Navigation]
        │  enforces taxiPortalMode, RoleRoute("driver"), dual-role /billing, Waitlist, Profile & Drawer
        ▼
[Phase 6: AnyRoller Admin Command Center (platform_config/{rides, global_tiers, global})]
        │  feeds 6 vehicle classes, base/mile/min/wait/priority/pet/maxTip, surge rules,
        │  dispatch radius/timeout/maxDailyHours, Fairness/Priority weights, Standard/Gold commissions & prices
        ├────────────────────────────────┬────────────────────────────────┐
        ▼                                ▼                                ▼
[Phase 2: Live Presence & Rules]  [Phase 3: Passenger Journey]     [Phase 4: Driver Terminal & Ops]
 live_tracking/{driverUid}         PassengerBooking (6 categories)  DriverTerminal (HUD LOCKED!)
 live_tracking/passenger_{rideId}   → /api/rides/create              → Heartbeat + Compliance Expiry
 driver_status/{driverUid}          → /api/rides/:id/dispatch-offers → Wave 1/2/3 + Stacked Offers
 users/{uid} (isPetFriendly,        → Surge / Multi-Stop / Pet       → Arrival PIN + Wait Timer
  requestedVehicleCategories)       → Live Driver Map + Ride Chat    → Real Inbox + Real Analytics
 bounded onSnapshot limits          → Cancel (£0 Stacked Waiver)     → Documents + Insurance
        │                           → SOS / Lost & Found / History   → Coffee Break / Zone / Dest Mode
        └────────────────┬───────────────┴────────────────────────────────┘
                         ▼
          [Phase 5: Settlement, Payouts & Monetization]
           Card / Apple Pay / Google Pay / Stripe QR / Cash Confirmation
            → /api/rides/create-trip-payment & /api/rides/complete
            → Stripe Connect Destination Split (Standard 12% / Gold 10% + 100% Tip)
            → Pending Cash Platform Fees Cap → /api/driver/settle-fees → PlatformFeeSuccess
            → DriverEarnings (Stripe Balance & Withdrawal) + DriverExpenses (HMRC & £10/yr Bookkeeping Pro)
```

---

## 5. Detailed Phase-by-Phase Fix Plans

---

### PHASE 1: Portal Access, Dual-Role Auth, `taxiPortalMode`, Waitlist & Passenger/Driver Profile Menus

#### Owned Modules
- **Frontend:** `src/App.tsx` (AnyRoller routes & `RoleRoute`), `src/components/Layout.tsx` (AnyRoller nav, drawer, Lost & Found, portal toggle), `src/components/Profile.tsx` (AnyRoller Passenger Profile view & `#business` section), `src/components/Onboarding.tsx` (`fleet_driver` path), `src/components/shared/TaxiComingSoonModal.tsx`, `src/components/shared/PlatformSwitcher.tsx`, `src/components/shared/RoleTabBar.tsx`
- **Services / Lib:** `src/lib/PortalContext.tsx`, `src/lib/accountRoles.ts`, `src/lib/rideAccountGuards.ts`
- **Rules / Backend:** `firestore.rules` (`anyroller_waitlist`), `src/server/accountBootstrap.ts`, `src/server/driverAuthorization.ts`

#### Already Verified & Hardened (Do Not Break)
- Driver authorization (`driverApproved`, suspended/disabled checks, expired compliance docs) in `src/server/driverAuthorization.ts` (`tests/unit/task35BDriverAuthorization.test.ts`).
- Suspended account gate in `src/App.tsx` (AnyTrader Phase 1 `P1-06`).
- AnyTrader Profile & `propertyBusinessMenuGroups` (AnyTrader Phase 1 `P1-01`, `P1-04` — MUST remain untouched).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **R1-01** | **P1** | `src/App.tsx` (`BillingRoute`), `src/lib/accountRoles.ts` | `/billing` route checks `(profile?.role === "driver" || profile?.role === "fleet_driver") ? <DriverEarnings /> : <BillingManager />`. Accounts with `role === "taxi_driver"` or dual-role accounts (`isDriver === true` while in AnyRoller driver mode) clicking Billing or `/driver-dashboard` land on AnyTrader's `<BillingManager />` instead of `<DriverEarnings />`. | Expanded `isAnyRollerDriverAccount` (`taxi_driver`, `accountType === "driver"`) and added `shouldRenderDriverEarningsOnBilling(profile, activePortal, activeRole)` + `<BillingRoute />` in `App.tsx`, keeping dual-role traders on `<BillingManager />` in AnyTrader portal. | Unifies Driver Menu `/billing` & `/driver-dashboard` into Phase 5 `DriverEarnings`. | **`FIXED`** |
| **R1-02** | **P1** | `src/App.tsx` (`AnyRollerPortalRoute`), `src/lib/accountRoles.ts` | `Layout.tsx:712-738` respects `platformConfig.taxiPortalMode` (`"coming_soon"` / `"hidden"`), but `/book-ride`, `/my-rides`, `/saved-journeys`, and `/driver-terminal` in `App.tsx` have no route guard. Any non-admin user visiting those URLs directly bypasses `coming_soon` / `hidden`. | Added `resolveAnyRollerPortalMode` and `<AnyRollerPortalRoute platformConfig={platformConfig}>` wrapping `/driver-terminal`, `/book-ride`, `/my-rides`, `/saved-journeys`, and `/platform-fee-success` with unconditional admin bypass. | Ensures Admin launch switch (`MasterAdminLayout`) genuinely gates all AnyRoller entry URLs. | **`FIXED`** |
| **R1-03** | **P1** | `src/components/shared/TaxiComingSoonModal.tsx`, `server.ts`, `firestore.rules` | `TaxiComingSoonModal` writes `setDoc(doc(db, "anyroller_waitlist", waitlistId), ...)`, but `anyroller_waitlist` has **zero matching rule** in `firestore.rules` (hits default deny line 126). Every signup fails `PERMISSION_DENIED`, which lines 59–62 silently swallow and falsely show `"You're Registered!"`. | Mounted rate-limited `POST /api/anyroller/waitlist` in `server.ts` (email validation, optional verified Bearer `uid`, deterministic SHA-256 doc ID), locked `anyroller_waitlist` to admin-read/no-client-write in `firestore.rules`, and wired `TaxiComingSoonModal.tsx` with real inline + toast error handling. | Ensures launch waitlist signups persist accurately to Firestore. | **`FIXED`** |
| **R1-04** | **P2** | `src/components/Profile.tsx`, `src/components/Layout.tsx`, `src/components/passenger/PassengerRideHistory.tsx` | (a) 7 of 12 AnyRoller Passenger Profile menu items (`#promotions`, `#referrals`, `#accessibility`, `#help`, `#chat`, `#language`, `#privacy`) hit the default `"Settings coming soon."` stub; (b) `"Gold Member"` pill (`Profile.tsx:3133`) is hardcoded for every passenger; (c) `#business` (`lines 4142-4171`) has an uncontrolled work-email input, dead `"Link Account"` / `"Unlink Business Profile"` buttons, and links regular passengers to `/corporate` (bounced by `<RoleRoute allowed="corporate">`); (d) `"Lost & Found"` in `Layout.tsx:1563` shows a `"coming soon"` toast; (e) Tailwind typo `border-black0` at `Profile.tsx:2984`. | Implemented all 7 passenger menu sections (`#promotions`, `#referrals`, `#accessibility` saved to `users/{uid}.preferences`, `#help` with `SupportTicketPanel` + Lost & Found shortcut, `#chat`, `#language` saved to `users/{uid}.language`, `#privacy` with `TermsModal` + GDPR export + passenger Logout confirm), replaced hardcoded `"Gold Member"` with dynamic rider tier, fixed `border-black0`, wired `#business` form/buttons to `support_tickets` without RoleRoute bounces, and wired `Layout.tsx` `"Lost & Found"` → `/my-rides?report=lost_found` modal in `PassengerRideHistory.tsx`. | Eliminates 100% of dead/stub passenger UI across Profile & Drawer. | **`FIXED`** |

#### Embedded Phase 1 Persona Walkthrough Checklist
- **Persona A — Brand-New AnyRoller Driver Signup (`Onboarding.tsx`):** Select `fleet_driver` → complete details & vehicle categories → lands on `/driver-terminal` → `/billing` & `/driver-dashboard` open `DriverEarnings`.
- **Persona B — Dual-Role Trader + Driver (`isDriver: true`):** Switch portal to AnyRoller → `/driver-terminal` & `/billing` (in driver context) render Driver views; switch back to AnyTrader → `/billing` renders AnyTrader `BillingManager` with zero regression.
- **Persona C — Passenger Profile & Drawer:** Open `/profile` in AnyRoller portal → click all 12 menu items (zero `"Settings coming soon."`, real tier badge, real Emergency Contacts, real Passcode toggle, real Saved Places) → open Drawer → `"Lost & Found"` opens real report flow.
- **Persona D — Launch Mode (`taxiPortalMode: "coming_soon"` / `"hidden"`):** Non-admin user navigates directly to `/book-ride` and `/driver-terminal` → blocked cleanly; waitlist email submission persists to Firestore (verifiable by Admin).

#### Phase 1 Lock Gate Verification
- Run: `npx vitest run tests/unit/task35BDriverAuthorization.test.ts tests/unit/accountBootstrap.test.ts tests/unit/phase1AuthNavigationRemediation.test.ts` + new `tests/unit/anyrollerPhase1PortalAccess.test.ts`.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 2: Live Tracking Isolation (`live_tracking`), Driver Preferences, `firestore.rules` & Bounded Listeners

#### Owned Modules
- **Frontend:** `src/components/passenger/PassengerBooking.tsx` (`live_tracking` GPS sync & chat listener), `src/components/driver/DriverTerminal.tsx` (`live_tracking` driver & passenger listeners, hazards, offer listeners, chat listener), `src/components/driver/DriverMenu.tsx` (`isPetFriendly`, `requestedVehicleCategories`, preference toggles), `src/components/driver/DriverZones.tsx`, `src/components/driver/DriverAvailability.tsx`, `src/components/driver/RideChat.tsx`, `src/components/passenger/PassengerRideHistory.tsx`
- **Rules / Backend:** `firestore.rules` (`users/{userId}`, `live_tracking/{docId}`, `ride_requests/{rideId}`), `src/server/rideOfferDispatch.ts`, `src/server/anyrollerTerminalSync.ts`

#### Already Verified & Hardened (Do Not Break)
- Server-authoritative `ride_requests` creation & lifecycle updates (`firestore.rules:611-641`).
- Driver compliance expiry blocking in `driverComplianceGuards.ts` and `rideOfferDispatch.ts`.
- **LOCKED:** Driver Terminal HUD navigation styling (`#2563EB` transparent with faint white shadow).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **R2-01** | **P0** | `src/lib/anyrollerVehicleAndFare.ts`, `PassengerBooking.tsx`, `DriverTerminal.tsx`, `firestore.rules`, `driverAuthorization.ts`, `rideLifecycleCommands.ts`, `anyrollerTerminalSync.ts`, `rideOfferDispatch.ts` | **Dual-Role `live_tracking/{uid}` Collision & Broken Driver→Passenger Pickup Pin:** `PassengerBooking.tsx` wrote passenger GPS to `live_tracking/{user.uid}` (colliding with dual-role drivers) and `DriverTerminal.tsx` subscribed to `live_tracking/{activeRide.userId}` (failing `PERMISSION_DENIED`). | Added canonical `buildPassengerLiveTrackingDocId(rideId)` (`passenger_${rideId}`), isolated `PassengerBooking.tsx` writes & `DriverTerminal.tsx` subscriptions to `live_tracking/passenger_${rideId}`, hardened `firestore.rules` with ride-participant checks on `passenger_{rideId}` docs, and synced all 4 server modules while shielding active dual-role driver presence docs. | Fixes both dual-role GPS corruption AND live passenger pickup pin visibility for drivers. | **`FIXED`** |
| **R2-02** | **P0** | `src/components/driver/DriverMenu.tsx:1424`; `firestore.rules:544-557` | Toggling `"Pet-Friendly Mode"` wrote `isPetFriendly` to `users/{user.uid}`, which was missing from `users/{userId}` `allow update` allowlist. | Added `'isPetFriendly'` to `users/{userId}` `allow update` with strict boolean type validation (`request.resource.data.isPetFriendly is bool`); verified immediate `syncDriverLiveTracking` mirror in `DriverMenu.tsx`. | Restores Pet-Friendly driver opt-in and live Pet-Friendly ride matching. | **`FIXED`** |
| **R2-03** | **P0** | `src/components/driver/DriverMenu.tsx:1643`; `firestore.rules:544-566` | Submitting a Vehicle Class upgrade request wrote `requestedVehicleCategories` to `users/{user.uid}`, which was missing from `users/{userId}` `allow update`. | Added `'requestedVehicleCategories'` to `users/{userId}` `allow update` with strict list/size/enum validation (`1..6` items strictly within `['standard', 'electric', 'luxury', '6seater', '8seater', 'wav']`), keeping approved `vehicleCategories` strictly Admin-only. | Restores driver vehicle upgrade requests → Admin `VehicleManagement` approval queue. | **`FIXED`** |
| **R2-04** | **P1** | `DriverTerminal.tsx`, `PassengerBooking.tsx`, `PassengerRideHistory.tsx`, `RideChat.tsx` | Six real-time `onSnapshot` collection listeners (`reported_hazards`, exclusive/broadcast `ride_requests` offers, `ride_requests/{id}/chat` in 3 files, and `PassengerRideHistory`) had no `limit(...)` caps. | Added explicit `limit(...)` bounds & error callbacks across all 6 listeners: `reported_hazards` (`limit(50)`), exclusive & broadcast ride offers (`limit(25)`), ride chat in all 3 files (`limit(100)`), and `PassengerRideHistory` (`limit(100)`). | Hardens Firestore quota consumption and mobile terminal responsiveness. | **`FIXED`** |

#### Embedded Phase 2 Persona Walkthrough Checklist
- **Persona A — Dual-Role Driver Booking a Ride as Passenger:** Driver goes online (`live_tracking/{uid}` active) or offline → switches to Passenger mode and books a ride → passenger GPS writes ONLY to `live_tracking/passenger_${rideId}` and NEVER mutates `live_tracking/{uid}`.
- **Persona B — Assigned Driver Approaching Pickup:** Driver accepts ride → subscribes to `live_tracking/passenger_${rideId}` → receives passenger GPS pin with zero `PERMISSION_DENIED`; unauthorized third-party driver cannot read `live_tracking/passenger_${rideId}`.
- **Persona C — Driver Toggling Preferences in `DriverMenu`:** Toggle Pet-Friendly Mode ON/OFF → succeeds in Firestore + syncs `live_tracking`; request `Electric` + `Luxur` vehicle classes → succeeds and increments Admin `Vehicles` badge count; approved `vehicleCategories` remains unmodifiable by the driver directly.

#### Phase 2 Lock Gate Verification
- Run: `npx vitest run tests/unit/anyrollerDriverAppPrep.test.ts tests/unit/anyrollerTerminalSync.test.ts tests/unit/anyrollerPreProdAuditRemediation.test.ts` + new `tests/unit/anyrollerPhase2LiveTrackingRules.test.ts`.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 3: Passenger Booking, Multi-Stop, Stacked Rides, Ride Chat, Receipts & Saved Journeys

#### Owned Modules
- **Frontend:** `src/components/passenger/PassengerBooking.tsx`, `src/components/passenger/PassengerRideHistory.tsx`, `src/components/passenger/RidePaymentResult.tsx`, `src/components/SavedJourneys.tsx`, `src/components/driver/RideChat.tsx`
- **Services / Lib:** `src/lib/anyrollerVehicleAndFare.ts`, `src/lib/rideReceiptExport.ts`, `src/services/surgeHeatmapService.ts`
- **Backend:** `src/server/rideFareCalculator.ts`, `src/server/rideOfferDispatch.ts`, `src/server/rideLifecycleCommands.ts`, `src/server/tripPaymentAuthorization.ts`, `server.ts` (`/api/rides/*`, `/api/passenger/settle-pending-charges`, `/api/chat-push`)

#### Already Verified & Hardened (Do Not Break)
- 6 canonical vehicle categories (`standard`, `electric`, `luxury` labeled `Luxur`, `6seater`, `8seater`, `wav`), live surge pricing (`computeLiveDemandZonesAndSurge`), stacked rides & £0 free-cancel waiver (`tests/unit/stackedRidesIntegrity.test.ts`, `tests/unit/anyrollerPassengerTerminal.test.ts`, `tests/unit/anyrollerPricingAndLiveSync.test.ts`).
- Server-authoritative payment verification (`RidePaymentResult.tsx` ↔ `/api/rides/payment-session-status`, `tests/unit/batch8AnyRollerRidePayments.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **R3-01** | **P1** | `PassengerRideHistory.tsx`, `PassengerBooking.tsx`, `rideReceiptExport.ts`, `rideOfferDispatch.ts` | (a) `PassengerRideHistory` queried only `riderId`; (b) `?edit=${ride.id}` missed `pickupCoords`, `dropoffCoords`, `stops`, `isPriority`, `rideContext`, and could overwrite user edits on live snapshots; (c) `rideReceiptExport.ts` omitted Base Fare & Surge lines and ignored `ride.waitRatePerMinute`. | Added dual bounded `riderId`+`passengerId` merge in `PassengerRideHistory.tsx` & auto-resume fallback in `PassengerBooking.tsx`, pre-selected optional `?report=lost_found&rideId=...`, fixed once-per-`editId` full hydration & live-accept handoff in `PassengerBooking.tsx`, and exported `formatRideReceiptText` with Base Fare, Surge, Priority, Pet, Paid Wait (`waitRatePerMinute`), Prior Fee, Tip, and `LUXUR` label. | Guarantees 100% ride history, edit, cancellation, Lost & Found, and receipt accuracy. | **`FIXED`** |
| **R3-02** | **P2** | `RideChat.tsx`, `rideChatValidation.ts`, `PassengerBooking.tsx`, `DriverTerminal.tsx`, `authorization.ts`, `server.ts`, `firestore.rules` | Ride chat lacked client MIME/10MB photo guards, surfaced silent send/push errors, lacked AnyRoller `blockedDrivers`/`blockedPassengers` checks in `authorizeNotificationRequest` & `firestore.rules`, used dead `/rides` WhatsApp fallback path, and relied on legacy `activeRide.userId` in `DriverTerminal`. | Created `validateRideChatImageFile` (raster-only, `<= 10MB`, no SVG) matching `storage.rules`, added blocked-party UI guard & toast error feedback in `RideChat.tsx`, enforced `blockedDrivers`/`blockedPassengers` bidirectionally in `authorization.ts` & `firestore.rules` (`ride_requests/{rideId}/chat` create + immutable logs), fixed `/book-ride` fallback path in `server.ts`, and unified `passengerId || riderId || userId` in `DriverTerminal.tsx`. | Prevents silent push failures, unsafe media uploads, and blocked-user chat spam. | **`FIXED`** |
| **R3-03** | **P2** | `passengerDraftStorage.ts`, `SavedJourneys.tsx`, `PassengerBooking.tsx` | Stale `localStorage` `passenger_temp_*` coords/stops overrode Saved Journeys / Rebook URL params (`!pickupCoords` short-circuited geocoding) and were not cleared on ride creation or gated during active/edit/receipt steps. | Added `passengerDraftStorage.ts` (`resolveInitialBookingDraft`, `clearPassengerBookingDraft`, `parseLatLngParam`), strictly prioritized URL params (`?pickup`, `?dropoff`, optional coords, `?edit`) over `localStorage`, gated draft persistence to fresh `details` composition, cleared drafts on create/edit/cancel/complete/abandon/reset, and added direct `"Book"` action + coord handoff in `SavedJourneys.tsx`. | Eliminates ghost/stale addresses and ensures 1-tap Saved Journeys & Rebook accuracy. | **`FIXED`** |

#### Embedded Phase 3 Persona Walkthrough Checklist
- **Persona A — Standard & Multi-Stop Ride (Card & Cash):** Enter pickup + 1 stop + dropoff → pick from all 6 categories (verify `Luxur` label, live surge badge, Pet-Friendly toggle, Priority toggle) → compare displayed fare vs server `/api/rides/create` fare → complete ride & verify receipt PDF/export.
- **Persona B — Scheduled Ride & Edit Flow:** Book scheduled ride → appears under Scheduled in `/my-rides` → click Edit (`/book-ride?edit=...`) → modify dropoff/notes → saves cleanly via `/api/rides/:rideId/passenger-update`.
- **Persona C — Stacked Ride & £0 Free-Cancel Waiver:** Book ride matched to a busy driver finishing Ride #1 → passenger sees honest stacked-driver notice + live ETA → cancelling before Ride #1 completes applies £0 fee (`stackedWaiverApplied`) → switching driver works honestly.
- **Persona D — Pending Cancellation Charge, SOS & Review:** Trigger cancellation fee / abandonment charge → next booking shows pending charge settlement (`/api/passenger/settle-pending-charges`) → trigger SOS (`/api/rides/sos`) → rate driver (`/api/rides/rate-driver`) & block/unblock driver (`/api/rides/block-user`).

#### Phase 3 Lock Gate Verification
- Run: `npx vitest run tests/unit/anyrollerPassengerTerminal.test.ts tests/unit/stackedRidesIntegrity.test.ts tests/unit/anyrollerPricingAndLiveSync.test.ts tests/unit/batch8AnyRollerRidePayments.test.ts tests/unit/demandZonesIntegrity.test.ts` + new `tests/unit/anyrollerPhase3PassengerJourney.test.ts`.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 4: Driver Terminal Operations, Real Inbox, Real Analytics, Documents, Insurance & Fatigue Limits

#### Owned Modules
- **Frontend:** `src/components/driver/DriverTerminal.tsx` (**HUD STYLING LOCKED**), `src/components/driver/DriverInbox.tsx`, `src/components/driver/DriverAnalytics.tsx`, `src/components/driver/DriverDocuments.tsx`, `src/components/driver/InsuranceMarketplace.tsx`, `src/components/driver/DriverJobs.tsx`, `src/components/driver/DriverZones.tsx`, `src/components/driver/DriverAvailability.tsx`, `src/components/driver/BatteryStatus.tsx`
- **Services / Lib:** `src/lib/driverCockpitPrefs.ts`, `src/lib/offerIntelligence.ts`, `src/lib/safeExternalUrl.ts`
- **Backend:** `src/server/rideLifecycleCommands.ts`, `src/server/driverComplianceGuards.ts`, `server.ts` (`/api/driver/documents/submit`, `/api/driver/metrics/heartbeat`, `/api/driver/analytics-pulse`)

#### Already Verified & Hardened (Do Not Break)
- **LOCKED:** Driver Terminal HUD navigation styling (`#2563EB` transparent with faint white shadow `drop-shadow-[0_2px_4px_rgba(255,255,255,0.9)]`, no text stroke, no black background box).
- Stacked ride offer cards, wave 1/2/3 offer acceptance/decline, coffee break timer, and arrival wait timer (`tests/unit/stackedRidesIntegrity.test.ts`, `tests/unit/anyrollerDriverAppPrep.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **R4-01** | **P1** | `DriverInbox.tsx`, `driverOperationalHelpers.ts` | `DriverInbox` was 100% fabricated mock data with non-persistent deletions and a `console.log` reply box. | Replaced with bounded live `notifications` subscription (`where("userId", "==", user.uid)`, `orderBy("createdAt", "desc")`, `limit(50)` with client-sorted fallback) + real `deriveDriverComplianceAlerts(profile)`, real Firestore mark-as-read & delete persistence, and real contextual tab navigation (`documents`, `earnings`, `home`). | Replaces misleading fake messages with real driver notifications & compliance alerts. | **`FIXED`** |
| **R4-02** | **P1** | `DriverAnalytics.tsx`, `driverOperationalHelpers.ts` | Never read `driver_metrics/{uid}`, fell back to fabricated KPIs (`4.92`, `94%`, `2%`, `8s`, `"Top 15% Earner"`), used static demand chart, and omitted Bearer auth on `/api/driver/analytics-pulse`. | Connected live `driver_metrics/{uid}`, bounded completed `ride_requests` (`limit(100)`), live `/api/rides/demand-zones`, authenticated `Authorization: Bearer` calls to `/api/driver/analytics-pulse`, and honest `"No completed trips yet"` / `"—"` states via `resolveDriverAnalyticsSnapshot`. | Gives drivers truthful, real-time operational analytics & AI Smart Pulse. | **`FIXED`** |
| **R4-03** | **P2** | `DriverDocuments.tsx`, `InsuranceMarketplace.tsx` | Fabricated `"Zego"` / `25` days insurance defaults, dead `"Update Policy"` & `"Find a Mechanic"` buttons, dead `trackingUrl: "#"` partner fallbacks, and unbounded `partners` query. | Passed nullable `currentProvider` & `daysUntilExpiry` + `onUploadInsurance` callback from `DriverDocuments` (with safe MIME validation & working MOT mechanic navigation), wired `"Update Policy"` / `"Upload Policy"` in `InsuranceMarketplace`, bounded `partners` with `limit(25)`, sanitized partner URLs, and added honest empty partner state. | Eliminates fabricated insurance status and dead buttons in Driver Compliance. | **`FIXED`** |
| **R4-04** | **P2** | `anyrollerVehicleAndFare.ts`, `driverOperationalHelpers.ts`, `DriverTerminal.tsx`, `DriverAvailability.tsx`, `DispatchEngine.tsx`, `rideFareCalculator.ts`, `rideOfferDispatch.ts`, `rideLifecycleCommands.ts` | External nav had only a popup-blocked toast (and HTTP Apple Maps URL), and `maxDailyDriverHours` drifted between `12` and `24` (plus `DriverTerminal` didn't hydrate it from `platform_config/rides`). | Unified `DEFAULT_MAX_DAILY_DRIVER_HOURS = 12` & `resolveMaxDailyDriverHours` across all client, admin, and server modules, hydrated `maxDailyDriverHours` live in `DriverTerminal.tsx`, upgraded external nav to HTTPS via `buildExternalNavigationUrl` + `openSafeExternalUrl` with an inline direct-link + copy fallback banner. *(Locked `#2563EB` HUD untouched.)* | Ensures reliable external navigation on mobile/iFrame and consistent UK driver fatigue limits. | **`FIXED`** |

#### Embedded Phase 4 Persona Walkthrough Checklist
- **Persona A — Driver Online Lifecycle:** Go Online → verify `driver_status` + `live_tracking` + heartbeat `/api/driver/metrics/heartbeat` → start Coffee Break (timed & open) → resume → toggle Destination Mode + Working Zone → toggle Last Job → go Offline.
- **Persona B — Live Trip Execution (HUD Untouched):** Receive Wave 1/2/3 offer → Accept → mark Arrived → wait timer starts → verify 4-digit PIN (if passenger enabled `requirePasscode`) → Start Trip → report route hazard → complete via Card/QR or Cash → rate passenger.
- **Persona C — Driver Sub-Screens:** Open Inbox (real notifications & expiry alerts, zero fake plumbing/£845 messages) → open Analytics (real `driver_metrics/{uid}` or honest 0-trip state) → open Vehicle & Docs (upload DVLA/PHV/Insurance/MOT/V5C via `/api/driver/documents/submit`) → open Insurance Marketplace (honest policy status & working Update Policy CTA).

#### Phase 4 Lock Gate Verification
- Run: `npx vitest run tests/unit/anyrollerDriverAppPrep.test.ts tests/unit/anyrollerFairnessMatching.test.ts tests/unit/batch10DriverMetricsAndTax.test.ts tests/unit/stackedRidesIntegrity.test.ts` + new `tests/unit/anyrollerPhase4DriverOps.test.ts`.
- Verify visually/in-code that locked Driver Terminal HUD styling (`#2563EB` transparent + faint white drop shadow) has **0 diff**.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 5: Driver Earnings, Stripe Connect Payouts, Cash/Card Settlement, Gold Tier, Bookkeeping Pro & Corporate Notice

#### Owned Modules
- **Frontend:** `src/components/driver/DriverEarnings.tsx`, `src/components/driver/DriverExpenses.tsx`, `src/components/driver/DriverFullTripHistory.tsx`, `src/components/driver/PlatformFeeSuccess.tsx`, `src/components/anyroller/CorporatePortal.tsx`
- **Services / Lib:** `src/lib/driverPricingAndBookkeeping.ts`, `src/lib/rideEarningsDisplay.ts`
- **Backend:** `src/server/driverPayoutOrchestration.ts`, `src/server/pricingCatalog.ts`, `src/server/stripeWebhookHandler.ts`, `src/server/subscriptionLifecycle.ts`, `server.ts` (`/api/driver/stripe-balance/:driverId`, `/api/driver/stripe-payout/:driverId`, `/api/driver/settle-fees`, `/api/driver/fee-settlement-status`, `/api/driver/confirm-fee-settlement`, `/api/create-checkout-session`, `/api/cancel-subscription`, `/api/reactivate-subscription`)

#### Already Verified & Hardened (Do Not Break)
- Driver Gold (`£49/mo`, `10%` commission, FREE Bookkeeping Pro) & Driver Bookkeeping Pro (`£10/yr`) pricing & entitlement engine (`tests/unit/anyrollerPricingAndBookkeeping.test.ts`).
- Driver Stripe Connect payout orchestration & cash fee settlement hardening (`tests/unit/driverPayoutOrchestration.test.ts`, `tests/unit/anyrollerStripeConnectHardening.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **R5-01** | **P1** | `driverExpenseValidation.ts`, `DriverEarnings.tsx`, `DriverExpenses.tsx`, `PlatformFeeSuccess.tsx`, `Profile.tsx` | Audited all driver money flows: (a) confirmed zero dead `unit_amount` payloads; (b) `DriverEarnings.tsx` had an unbounded historical rides query, fabricated `"+12%"` trend badge, and unvalidated Stripe redirects; (c) `DriverExpenses.tsx` lacked MIME/SVG filtering on receipt uploads, lacked pre/post-upload `firestore.rules:1005-1035` category/date/`receiptUrl` validation, and omitted `updatedAt` on edits; (d) `PlatformFeeSuccess.tsx` had a static `checkedAt` timestamp and no refresh spinner during webhook lag; (e) `Profile.tsx` omitted explicit `driver_gold` metadata fields. | Added `src/lib/driverExpenseValidation.ts` mirroring `firestore.rules:1005-1035` verbatim; bounded `DriverEarnings.tsx` historical query with `limit(500)`, replaced `"+12%"` with live commission rate (`${Math.round(effectiveDriverRate.commissionRate * 100)}% fee`), and guarded all 6 Stripe redirects with `isTrustedStripeOrAppRedirectUrl`; hardened `DriverExpenses.tsx` receipt MIME/size checks & pre/post-upload payload validation + `updatedAt: serverTimestamp()`; upgraded `PlatformFeeSuccess.tsx` with live `checkedAt`, refresh spinner, and dispatch-cap guidance; aligned `Profile.tsx` `price_driver_gold` metadata; verified `driver_gold` & `driver_bookkeeping` grace/`past_due`/canceled/reactivation parity. | Locks every AnyRoller revenue, payout, and HMRC bookkeeping workflow before pre-prod. | **`FIXED`** |
| **R5-02** | **P2** | `src/components/anyroller/CorporatePortal.tsx` | `CorporatePortal.tsx` retained 580+ lines of dead `_CorporatePortalPreviewDisabled` mock departments/rides/phone numbers and lacked a navigation CTA. | Removed `initialDepartments`, `initialActiveRides`, and `_CorporatePortalPreviewDisabled` dead code completely and added a `"Return to Book a Ride"` CTA button (`navigate("/book-ride")`) on the holding notice card. | Slims client bundle and eliminates stale mock data from production source. | **`FIXED`** |

#### Embedded Phase 5 Persona Walkthrough Checklist
- **Persona A — Standard Driver (Stripe Connect + Cash Fee Cap):** Connect Stripe Express (`/api/stripe/create-connect-account`) → view Available/Pending balance → withdraw available balance (verify idempotency key prevents double-withdrawal) → accumulate cash platform fees above cap → verify dispatch pause banner → click Settle (`/api/driver/settle-fees`) → lands on `/platform-fee-success` → balance clears.
- **Persona B — Gold Driver Upgrade & Bookkeeping Pro:** Standard Driver sees `£10/yr` Bookkeeping Pro & `£49/mo` Gold (`10%` fee + FREE Bookkeeping) reflecting live Admin overrides → subscribes to Gold → Bookkeeping unlocks automatically without paying `£10/yr` → cancels & reactivates cleanly.
- **Persona C — HMRC Expense Pack:** Log Fuel/Maintenance/Insurance/Tolls/Other expenses with receipt photo → edit & delete expense → export CSV & PDF Tax Pack cleanly.

#### Phase 5 Lock Gate Verification
- Run: `npx vitest run tests/unit/anyrollerPricingAndBookkeeping.test.ts tests/unit/driverPayoutOrchestration.test.ts tests/unit/anyrollerStripeConnectHardening.test.ts tests/unit/batch10DriverMetricsAndTax.test.ts` + new `tests/unit/anyrollerPhase5SettlementsMonetization.test.ts`.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 6: AnyRoller Admin Command Center ↔ Live App Sync, RBAC, User Deletion Integrity & Final Cross-Persona Smoke Gate

#### Owned Modules
- **Frontend:** `src/components/AnyRollerAdmin.tsx`, `src/components/RidesCommandCenter.tsx`, `src/components/anyroller/AnyRollerDashboard.tsx`, `src/components/anyroller/PricingFares.tsx`, `src/components/anyroller/DispatchEngine.tsx`, `src/components/anyroller/ZonesGeofences.tsx`, `src/components/anyroller/PrioritySettings.tsx`, `src/components/anyroller/VehicleManagement.tsx`, `src/components/anyroller/DocumentCompliance.tsx`, `src/components/anyroller/DriversList.tsx`, `src/components/anyroller/RidersList.tsx`, `src/components/anyroller/PaymentsRevenue.tsx`, `src/components/anyroller/SOSManager.tsx`, `src/components/anyroller/SupportTickets.tsx`, `src/components/anyroller/GlobalSettings.tsx`, `src/components/AdminTierManager.tsx` (`on_demand_transport`), `src/components/MasterAdminLayout.tsx` (AnyRoller tab & `taxiPortalMode`)
- **Services / Lib:** `src/lib/adminCapabilities.ts`, `src/services/taxiIntegrationService.ts`
- **Backend:** `src/server/anyrollerTerminalSync.ts`, `src/server/adminControlCommands.ts`, `src/server/pricingConfigPublish.ts`, `src/server/rideOfferDispatch.ts`, `src/server/rideFareCalculator.ts`, `server.ts` (`/api/admin/rides/*`, `/api/admin/driver-documents/review`, `/api/admin/anyroller/users`, `/api/admin/sos/:alertId`, `/api/admin/users/:uid/*`)

#### Already Verified & Hardened (Do Not Break)
- 3-way terminal sync (`SOSManager`, `SupportTickets`, `AnyRollerDashboard`, `DriversList`, `RidersList` — `tests/unit/anyrollerTerminalSync.test.ts`).
- `PricingFares.tsx` → `platform_config/rides` + `/api/admin/pricing-config/publish` (`tests/unit/anyrollerPricingAndLiveSync.test.ts`).
- AnyTrader Phase 6 RBAC (`src/lib/adminCapabilities.ts`) and cron parity (`tests/unit/phase6AdminSyncCronSmoke.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **R6-01** | **P1** | `anyrollerTerminalSync.ts`, `ZonesGeofences.tsx`, `VehicleManagement.tsx`, `DocumentCompliance.tsx` | Unfiltered `users` queries (`limit(100/150)`) crowded out AnyRoller drivers; `DocumentCompliance` dropped dual-role `isDriver: true` accounts; `VehicleManagement` and `ZonesGeofences` didn't sync `live_tracking/{driverId}`. | Enriched `executeListAnyRollerUsersCommand` with full vehicle/zone/compliance fields, switched `ZonesGeofences`, `VehicleManagement`, and `DocumentCompliance` to `/api/admin/anyroller/users?role=driver&limit=300` (with merged `isDriver`+role fallback), and added conditional `if (trackingSnap.exists())` live sync to `live_tracking/{driverId}` so online drivers update immediately without creating offline docs. | Guarantees 100% driver visibility at scale and instant Admin → Live Dispatch sync. | **`FIXED`** |
| **R6-02** | **P1** | `PaymentsRevenue.tsx`, `RidesCommandCenter.tsx`, `DriversList.tsx` | `PaymentsRevenue` hardcoded `0.12`, fake `+8.4%`/`+1.2%` trends, ignored `timeRange`, mislabeled non-cash rides as `"Stripe QR"`, and had 4 dead buttons; `RidesCommandCenter` used non-existent `"in_transit"` and `Math.random()`; `DriversList` missed `statusDoc.online === true`. | Rewrote `PaymentsRevenue.tsx` with stored `platformFee` + live `resolveLiveDriverPricingConfig` fallback, genuine `timeRange` windowing & period-over-period delta (`"—"` when prior is 0), `Card / Wallet` vs `Stripe QR` vs `Cash`, and live wired `Sync Stripe`, `Export Report` (`escapeCsvCell`), `Filter`, and `Open Stripe Dashboard` (`openSafeExternalUrl`); aligned `RidesCommandCenter.tsx` strictly to canonical `stateMachine.ts` statuses with zero `Math.random()`; updated `DriversList.tsx` to check `online`/`isOnline`/`"online"`/`"busy"` with `"ON RIDE / BREAK"` badge. | Eliminates misleading revenue math, dead financial buttons, and missing live rides in Admin. | **`FIXED`** |
| **R6-03** | **P1** | `AnyRollerAdmin.tsx`, 12 AnyRoller Admin tabs, `DriversList.tsx`, `RidersList.tsx`, `anyrollerTerminalSync.ts`, `server.ts` | Zero `useAdminCapabilities` RBAC gating across AnyRoller Admin; direct client `deleteDoc("users")` in `DriversList` & `RidersList` left orphaned Auth/tracking docs and zero audit log. | Wired `useAdminCapabilities()` (`canMutate`, `canSuperAdmin`, `isReadOnly`) with read-only banners and disabled privileged controls across `AnyRollerAdmin.tsx` and all mutating tabs; added `executeDeleteAnyRollerUserCommand` + `POST /api/admin/anyroller/users/:userId/delete` (`requireAdmin` + `requireAdminTier("super_admin")`) delegating to `suspendOrDeleteAccount(mode: "delete")`, purging `live_tracking/{uid}` & `driver_status/{uid}`, and writing `ANYROLLER_USER_DELETED` audit logs; replaced direct `deleteDoc` in `DriversList` & `RidersList`. | Closes AnyRoller Admin RBAC parity with AnyTrader Phase 6 and eliminates orphaned deletions. | **`FIXED`** |
| **R6-04** | **P1** | `rideFareCalculator.ts`, `rideOfferDispatch.ts`, `DispatchEngine.tsx`, `GlobalSettings.tsx` | `staggeredPriorityMatching` and `biddingFallbackEnabled` toggles in `DispatchEngine.tsx` were dead placebos; `GlobalSettings.tsx` local simulator lacked live jump cards & super-admin fencing. | Added `staggeredPriorityMatching` & `stackedRidesEnabled` to `RidesFareConfig`/`loadRidesFareConfig`, wired `staggeredPriorityMatching === false` to bypass Wave 1/2 exclusive matching into broadcast dispatch in `runFairnessDispatchForRide`, wired `stackedRidesEnabled === false` to reject busy `on_ride` stacking across `evaluateDriverOfferCandidate`, `getSanitizedNearbyDrivers`, `dispatchRideOffersCommand`, and `runFairnessDispatchForRide`, replaced dead `biddingFallbackEnabled` with `stackedRidesEnabled` in `DispatchEngine.tsx`, and added 1-click live Firestore jump cards + `canSuperAdmin` fencing in `GlobalSettings.tsx`. | Guarantees 100% of Admin Dispatch & Settings controls reflect real production server behavior. | **`FIXED`** |
| **R6-05** | **P2** | `src/components/AnyRollerAdmin.tsx` | 13 unmounted stub/mock admin files were eagerly imported into `AnyRollerAdmin.tsx` and referenced in unreachable fallback branches. | Pruned all 13 dead stub/mock imports and unreachable sidebar/switch branches from `AnyRollerAdmin.tsx`; `VISIBLE_SIDEBAR_ITEMS` (15 live modules) is now the sole registry. | Reduces Admin bundle size and eliminates unreachable `"under construction"` / mock imports. | **`FIXED`** |

#### Embedded Phase 6 Persona Walkthrough Checklist
- **Persona A — Super Admin (Pricing, Surge & Dispatch Propagation):** Update Base Fare, Per-Mile, Wait Rate, Gold Monthly Price, Gold Commission %, Surge threshold, Dispatch Radius, and Auto Dispatch toggle in `AnyRollerAdmin` → verify live propagation in `PassengerBooking`, `DriverTerminal`, `DriverEarnings`, `DriverExpenses`, and server `/api/rides/create`.
- **Persona B — Admin Fleet & Safety Operations:** Approve pending Driver Document (`DocumentCompliance`) → Approve requested Vehicle Class (`VehicleManagement` → online driver `live_tracking` updates immediately) → Override driver Working Zone (`ZonesGeofences` → online driver `live_tracking` updates immediately) → Manually dispatch searching ride (`DispatchEngine` / `RidesCommandCenter`) → Acknowledge & Resolve live SOS alert (`SOSManager`) → Resolve Support / Lost & Found ticket (`SupportTickets`) → Export real Revenue CSV (`PaymentsRevenue`).
- **Persona C — Read-Only / Support Sub-Admin (RBAC Parity):** Open `AnyRollerAdmin` → read-only banner shown; Auto Dispatch, Auto Surge, Pricing save, Dispatch save, Vehicle approval, Document approval, and User Delete buttons are disabled/hidden and server rejects direct API calls with `403`.
- **Persona D — Final Cross-Portal Non-Regression Smoke Gate:** Verify AnyTrader Phases 1–6 remain 100% green (`npm test`, `npm run audit:release`, `compile_applet`, `lint_applet`).

#### Phase 6 Lock Gate Verification
- Run: Full `npm test`, `npm run audit:release`, `compile_applet`, `lint_applet` (`0` errors) + new `tests/unit/anyrollerPhase6AdminSyncRbac.test.ts`.
- Update `/ANYROLLER_MASTER_AUDIT_MATRIX.md` & `/DEVELOPMENT.md` with final pre-production sign-off.

---

## 6. Agent Handover & Progress Log

| Date | Phase | Agent Summary | Tests / Verification | Next Phase |
| :--- | :--- | :--- | :--- | :--- |
| **2026-12-09** | **Stage 0** | Completed full automated broken-wire sweeps + manual line-by-line code verification across all 49 AnyRoller components, 9 libs/services, 8 server modules, `App.tsx`, `Layout.tsx`, `Profile.tsx`, `server.ts`, and `firestore.rules`. Confirmed **0 missing API routes** (90/90 matched) and **22 verified real defects** (3 P0, 12 P1, 7 P2) triaged into 6 dependency-ordered phases with embedded persona walkthroughs and Lock Gates. Zero production code modified during Stage 0. | Documentation-only Stage 0 (baseline from AnyTrader Phase 6 lock: `2,423/2,423` Vitest tests, `0` lint errors, `compile_applet` clean). | **Phase 1** (`R1-01` through `R1-04`) |
| **2026-12-09** | **Phase 1 (`LOCKED`)** | Closed `R1-01`–`R1-04` (`accountRoles.ts`, `App.tsx`, `server.ts`, `firestore.rules`, `TaxiComingSoonModal.tsx`, `Profile.tsx`, `Layout.tsx`, `PassengerRideHistory.tsx`) and appended **Part 4 Pre-Production Audit Reconciliation Addendum** to `/ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md` (canonical 6-category `Luxur` catalog, Gold `£49/mo` & Bookkeeping `£10/yr` pricing, Phase 1 live contracts, and upcoming Phases 2–6 contract notice including `R2-01` `live_tracking/passenger_${rideId}`). | `42/42` Vitest tests passing across 4 suites (`anyrollerPhase1PortalAccess.test.ts`, `task35BDriverAuthorization.test.ts`, `accountBootstrap.test.ts`, `phase1AuthNavigationRemediation.test.ts`), `compile_applet` clean, `lint_applet` `0` errors. | **Phase 2** (`R2-01` through `R2-04`) |
| **2026-12-09** | **Phase 2 (`LOCKED`)** | Closed all 3 P0 + 1 P1 defects (`R2-01`–`R2-04`): isolated passenger live pickup pins to `live_tracking/passenger_${rideId}` across client, `firestore.rules`, and all 4 server modules while protecting dual-role driver docs; allowlisted strictly validated `isPetFriendly` & `requestedVehicleCategories` on `users/{userId}` `allow update`; bounded all 6 real-time `onSnapshot` listeners; promoted Phase 2 contracts to **LIVE NOW** in `/ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md`. | `65/65` Vitest tests passing across 6 suites (`anyrollerPhase2LiveTrackingRules.test.ts`, `anyrollerDriverAppPrep.test.ts`, `anyrollerTerminalSync.test.ts`, `anyrollerPreProdAuditRemediation.test.ts`, `anyrollerPassengerTerminal.test.ts`, `anyrollerPhase1PortalAccess.test.ts`), `compile_applet` clean, `lint_applet` `0` errors. | **Phase 3** (`R3-01` through `R3-03`) |
| **2026-12-09** | **Phase 3 (`LOCKED`)** | Closed `R3-01`–`R3-03`: dual `riderId`/`passengerId` ride history & edit hydration, full receipt formatting, raster-only 10MB ride chat photo validation + bidirectional blocklist enforcement in `firestore.rules` & `authorization.ts`, and URL-precedence `passengerDraftStorage.ts` + direct `"Book"` CTA in `SavedJourneys.tsx`. Promoted Phase 3 contracts to **LIVE NOW** in `/ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md`. | `54/54` Vitest tests passing across 7 suites (`anyrollerPhase3PassengerJourney.test.ts` + 6 passenger/payment/stacked suites), `compile_applet` clean, `lint_applet` `0` errors. | **Phase 4** (`R4-01` through `R4-04`) |
| **2026-12-09** | **Phase 4 (`LOCKED`)** | Closed `R4-01`–`R4-04`: replaced mock `DriverInbox` & `DriverAnalytics` with live `notifications` + `driver_metrics/{uid}` + authenticated `/api/driver/analytics-pulse`, removed fabricated insurance defaults & dead buttons in `DriverDocuments`/`InsuranceMarketplace`, unified `DEFAULT_MAX_DAILY_DRIVER_HOURS = 12` everywhere, and upgraded external navigation to HTTPS with popup-blocked fallback (locked `#2563EB` HUD untouched). Promoted Phase 4 contracts to **LIVE NOW** in `/ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md`. | `54/54` Vitest tests passing across 5 suites (`anyrollerPhase4DriverOps.test.ts` + 4 driver ops suites), `compile_applet` clean, `lint_applet` `0` errors. | **Phase 5** (`R5-01` through `R5-02`) |
| **2026-12-09** | **Phase 5 (`LOCKED`)** | Closed `R5-01`–`R5-02`: added `driverExpenseValidation.ts` mirroring `firestore.rules:1005-1035` verbatim, hardened `DriverExpenses.tsx` receipt MIME/size & payload checks + `updatedAt`, bounded `DriverEarnings.tsx` historical query (`limit(500)`), replaced fabricated `+12%` badge with live commission %, guarded all 6 driver Stripe redirects with `isTrustedStripeOrAppRedirectUrl`, upgraded `PlatformFeeSuccess.tsx` webhook-lag refresh UX, aligned `Profile.tsx` `driver_gold` metadata, and stripped 580+ lines of dead mock code from `CorporatePortal.tsx` with a `"Return to Book a Ride"` CTA. Promoted Phase 5 contracts to **LIVE NOW** in `/ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md`. | `66/66` Vitest tests passing across 5 suites (`anyrollerPhase5SettlementsMonetization.test.ts`, `anyrollerPricingAndBookkeeping.test.ts`, `driverPayoutOrchestration.test.ts`, `anyrollerStripeConnectHardening.test.ts`, `batch10DriverMetricsAndTax.test.ts`), `compile_applet` clean, `lint_applet` `0` errors. | **Phase 6** (`R6-01` through `R6-05`) |
| **2026-12-09** | **Phase 6 (`LOCKED`)** | Closed `R6-01`–`R6-05`: enriched `/api/admin/anyroller/users` & wired `ZonesGeofences`/`VehicleManagement`/`DocumentCompliance` with conditional `live_tracking` sync; rewrote `PaymentsRevenue.tsx` with live commission, genuine `timeRange`, CSV export & Stripe dashboard link; aligned `RidesCommandCenter.tsx` to canonical statuses & `DriversList.tsx` to live `online`/`busy` flags; wired `useAdminCapabilities` RBAC across `AnyRollerAdmin` + all mutating tabs; added Super-Admin `POST /api/admin/anyroller/users/:userId/delete` purging Auth + `users` + `public_profiles` + `live_tracking` + `driver_status` + audit log; wired server-side `staggeredPriorityMatching` & `stackedRidesEnabled` in `rideFareCalculator.ts`/`rideOfferDispatch.ts`/`DispatchEngine.tsx`; added live jump cards & Super-Admin fencing to `GlobalSettings.tsx`; pruned all 13 dead stub/mock imports from `AnyRollerAdmin.tsx`. Reconciled `/ANDROID_DRIVER_APP_MASTER_HANDOVER_SPEC.md` 100% across all 6 phases. | `tests/unit/anyrollerPhase6AdminSyncRbac.test.ts` (`14/14`), full cross-portal **`npm test` (`192/192` runnable files, `2,478/2,478` tests passing, 0 failed)**, **`npm run audit:release` (0 critical failures)**, `compile_applet` clean, `lint_applet` `0` errors. | **ALL 6 ANYROLLER PHASES (`22/22`) & ALL 6 ANYTRADER PHASES (`25/25`) LOCKED** |
