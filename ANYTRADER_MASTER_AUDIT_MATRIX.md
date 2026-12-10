# AnyTrader Pre-Production Master Audit Matrix & Phased Fix Plan

> **Document Purpose:** Single source of truth for auditing, fixing, verifying, and locking every AnyTrader feature, cross-link, API wire, Firestore rule, and user journey before pre-production launch.
> **Created:** December 8, 2026 (Stage 0 Automated Sweep + Manual Code Verification)
> **Scope:** **AnyTrader ONLY** (per Owner Decision in `AGENTS.md`). **AnyRoller is strictly OUT OF SCOPE.**
> **Target Firestore Database:** `ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a`

---

## 1. Execution Rules & Mandatory Agent Protocol

Every agent picking up a phase from this document **MUST** obey these rules without exception:

### 1.1 Hard Product & Subsystem Boundaries
1. **AnyTrader ONLY:** Do not implement, redesign, or modify AnyRoller-specific screens, routes, workflows, or business logic. If an AnyTrader fix touches a shared file (`App.tsx`, `Layout.tsx`, `Profile.tsx`, `BillingManager.tsx`, `server.ts`, `firestore.rules`), preserve all existing AnyRoller behavior unchanged. If an AnyTrader change necessarily impacts AnyRoller, **STOP** and ask the owner before modifying it.
2. **Locked Subsystems (DO NOT MODIFY WITHOUT EXPLICIT OWNER CONSENT):**
   - `src/components/SplashScreen.tsx` (startup splash screen explicitly locked by owner).
   - `src/services/aiRecommendationService.ts` & `src/components/TradeBot.tsx` Hard Primary-Domain Gate & strict intra-domain separation (zero cross-trade bridge aliases).
   - Driver Terminal HUD styling (AnyRoller — out of scope and locked).
3. **Server-Authoritative Financial & Security Invariants:**
   - Never trust client-supplied prices, commission rates, totals, roles, verification flags, or payment statuses. All money/escrow/subscription/ad billing flows through `src/server/pricingCatalog.ts`, `src/server/paymentLedger.ts`, `src/server/adEngine.ts`, and Stripe webhooks.
   - Never relax `firestore.rules` to make a broken client write pass when the write belongs on a server-authoritative Express route (e.g., `properties`, `jobs`, `quotes`, `reviews`, `notifications`, `advertisements`).
4. **Zod v4 Authoring Rules (`zod@^4.6.7`):**
   - Always use 2-argument `z.record(z.string(), z.unknown())` (never 1-argument `z.record(...)`).
   - Always read `result.error.issues` (never `.errors`).
   - Use `z.input<typeof SCHEMA>` for unparsed command inputs when schemas include `.default(...)`.
   - **NEVER** call `.partial()` on schemas containing `.default(...)` for PATCH/update payloads — share default-free `*_CORE_SHAPE` maps so omitted keys stay `undefined`.
5. **UI Styling Conventions (`AGENTS.md`):**
   - Compact rounded cards/boxes with `border border-black` on light backgrounds and `border border-white/20` (or `border-white`) on dark backgrounds; jet black (`text-black`) for readable body copy.
   - Avoid `window.alert` / `window.open` without iframe/mobile fallback handling.

### 1.2 Phase Execution & Lock Gate Workflow (No Going in Circles)
1. **Work strictly in dependency order:** `Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5 → Phase 6`. Do not jump ahead unless explicitly instructed by the owner.
2. **Claim a Phase:** Set the phase status in Section 3 from `NOT STARTED` to `IN PROGRESS (Agent / Date)`.
3. **Fix + Cross-Link Audit:** Resolve every defect ID (`P{n}-XX`) in the phase backlog, then execute the phase's embedded **Persona Click-by-Click Walkthrough** (trace every button, route, API payload, Firestore listener, and error state in code).
4. **Log Out-of-Phase Discoveries (Do NOT Scope-Creep):** If while working on Phase 2 you discover a bug belonging to Phase 5, **log it as a new Defect ID in Phase 5's table** and stay focused on closing Phase 2.
5. **Mandatory Phase Lock Gate** — A phase can ONLY be marked `LOCKED` when ALL of the following pass:
   - Every P0 and P1 defect in that phase is marked `FIXED` (with file:line proof).
   - New targeted Vitest unit/contract tests cover every fixed defect and regression path.
   - All phase-relevant Vitest suites pass (`npx vitest run ...`).
   - `compile_applet` succeeds AND `lint_applet` (`tsc --noEmit`) reports **0 errors**.
   - This file (`/ANYTRADER_MASTER_AUDIT_MATRIX.md`) AND `/DEVELOPMENT.md` are updated with the completed phase summary and verification results.

---

## 2. Stage 0 Automated "Broken Wire" Sweep Summary

Baseline full-codebase automated sweep executed on **December 8, 2026** across all **149 AnyTrader components**, **35 AnyTrader services**, **133 server modules**, `src/App.tsx`, `server.ts`, and `firestore.rules`:

| Sweep Category | Total Scanned | Confirmed Defects | Result |
| :--- | :---: | :---: | :--- |
| **Route & Internal Link Table** (`App.tsx` vs `navigate`/`<Link>`/`actionPath`) | 57 routes, all AnyTrader files | **2** (`P1-01`, `P1-02`) | 0 dead 404 paths; **2 role/portal routing bugs** (Landlord `/corporate` → AnyRoller portal; Trade Business `/social-housing` → RoleRoute bounce). |
| **Client → Server API Contract & HTTP Methods** | 290 Express routes, 194 client calls | **0** 404s / **0** method mismatches | 100% of active AnyTrader client `/api/*` paths & HTTP methods match mounted Express handlers. |
| **Direct Client Firestore Writes vs `firestore.rules`** | 127 direct client write sites across 35 collections | **5** (`P5-01`, `P1-03`, `P1-05`, `P2-02`, `P6-02`) | 0 missing collection rules; **5 confirmed `PERMISSION_DENIED` or server-sync bypass defects**. |
| **Admin Config ↔ Live App Pricing & Toggle Sync** | `platform_config/{global, global_tiers, advertising}` | **5** (`P2-01`, `P3-01`, `P3-02`, `P5-03`, `P6-01`) | Dead AI Budget controls (`aiBudgetEnabled`/`aiBudgetLimit`), Emergency Boost `£4.99` vs `£5.00` drift, Ad Studio ignoring `isBannerAdsEnabled`, hardcoded Gotham & tier copy. |
| **Stubs, Placeholders, Legacy Mock IDs & iFrame Popups** | All 149 components & 35 services | **4** (`P1-04`, `P2-03`, `P4-02`, `P5-02`) | Profile `"Settings coming soon."` fallback & AnyRoller drawer bleed, legacy `price_mock_*` IDs, `window.open` popups in Xero & Google Calendar. |

---

## 3. Master Phase Status Dashboard

| Phase | Domain | P0 | P1 | P2 | Depends On | Status |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| **Stage 0** | Automated Broken-Wire Sweep & Master Fix Plan | — | — | — | None | **LOCKED (2026-12-08)** |
| **Phase 1** | Auth, Onboarding, Roles, Verification, Team Invites & Global Navigation | 1 | 3 | 1 | Stage 0 | **LOCKED (2026-12-08)** |
| **Phase 2** | Job Posting, AI/Voice Wizards, Matching, Fairness Engine & Notifications | 0 | 1 | 3 | Phase 1 | **LOCKED (2026-12-08)** |
| **Phase 3** | Quoting, Paid Add-ons, Subscriptions, Escrow, Stripe Connect & Invoicing | 0 | 3 | 1 | Phase 2 | **LOCKED (2026-12-08)** |
| **Phase 4** | Active Job Execution, Chat, Scheduling, Variations, Sign-Off, Disputes & Reviews | 0 | 3 | 0 | Phase 3 | **LOCKED (2026-12-08)** |
| **Phase 5** | Pro & B2B Modules (Passports, Tenants, Gotham, Site Visits, BOM, Bookkeeping, Consultancy, Ads, Flash Deals) | 1 | 3 | 1 | Phase 4 | **LOCKED (2026-12-08)** |
| **Phase 6** | Admin Control Center ↔ Live App Sync, Crons & Final Cross-Persona Smoke Gate | 0 | 3 | 1 | Phases 1–5 | **LOCKED (2026-12-09)** |
| **TOTAL** | **All 6 AnyTrader Pre-Production Phases** | **2** | **16** | **7** | — | **25/25 FIXED — ALL 6 PHASES LOCKED** |

---

## 4. Cross-System Interconnect Map

```text
[Phase 1: Auth / Roles / Verification / Team / Routes]
        │  sets users/{uid}, public_profiles/{uid}, RoleRoute, capabilities, verificationStatus
        ▼
[Phase 6: Admin Config (platform_config/{global, global_tiers, advertising}, categories)]
        │  feeds live prices, commissions, quote caps, paywallEnabled, maintenanceMode, ad switches
        ├──────────────────────────────┬──────────────────────────────┐
        ▼                              ▼                              ▼
[Phase 2: Posting & Matching]   [Phase 3: Billing & Quoting]   [Phase 5: Pro/B2B Ecosystem]
 PostJob / Emergency / Voice     Tiers, Add-ons, Stripe Conn.   Properties & Gotham Door Quota
  → /api/jobs/create             → /api/check-quote-limit       Tenant Issues → 1-Tap Dispatch
  → leadDistribution + Fairness  → quoteCommands (5-quote cap)  Site Visits → Invoices → Bookkeeping
  → Priority Offers (early win)  → QuoteComparisonModal         AI BOM Orders → Property Passport
  → Push + In-App Notifications  → AcceptQuote → Escrow Fund    Ad Studio → public_ads → CPC Billing
        │                              │                        Flash Deals → Job Creation
        └──────────────┬───────────────┘                              │
                       ▼                                              │
        [Phase 4: Active Execution & Closure] ◄───────────────────────┘
         Chat (blocks/media) + Arrival PIN + On-Route/Arrived
         → Mid-Job Variations (reconcile milestones + invoice resync)
         → Quick Track (<£400) / Milestone Escrow Release (Stripe Connect)
         → Two-Step Completion Sign-Off → Official Invoice → Bookkeeping
         → Disputes (£25 stake → Admin resolve) / Cancellations / Reviews
```

---

## 5. Detailed Phase-by-Phase Fix Plans

---

### PHASE 1: Auth, Onboarding, Roles, Verification, Team Invites & Global Navigation

#### Owned Modules
- **Frontend:** `src/App.tsx`, `src/components/AuthProvider.tsx`, `src/components/Login.tsx`, `src/components/Onboarding.tsx`, `src/components/InviteAcceptPage.tsx`, `src/components/Layout.tsx`, `src/components/Profile.tsx`, `src/components/PublicProfile.tsx`, `src/components/BusinessDashboard.tsx`, `src/components/BusinessTeamManagement.tsx`, `src/components/FindTrades.tsx`, `src/components/TermsAcceptancePrompt.tsx`, `src/components/TermsModal.tsx`, `src/components/SessionReauthModal.tsx`, `src/components/TraderVideoVerificationCard.tsx`, `src/components/TraderDocumentViewerModal.tsx`, `src/components/AiProfileOptimizerSection.tsx`, `src/components/profile/*`, `src/components/shared/BecomeTradespersonModal.tsx`, `src/components/shared/DocumentComplianceReminderBanner.tsx`, `src/components/shared/EmailVerificationBanner.tsx`, `src/components/shared/PlatformSwitcher.tsx`, `src/components/shared/RoleTabBar.tsx`, `src/components/shared/ReferralTracker.tsx`
- **Services / Lib:** `src/lib/PortalContext.tsx`, `src/lib/accountRoles.ts`, `src/lib/authRedirect.ts`, `src/lib/invitationOnboarding.ts`, `src/lib/sessionIsolation.ts`, `src/services/verificationService.ts`, `src/services/biometricService.ts`, `src/services/memberIdService.ts`, `src/services/aiProfileOptimizationService.ts`
- **Backend:** `src/server/accountBootstrap.ts`, `src/server/accountUpgrade.ts`, `src/server/accountLifecycle.ts`, `src/server/accountGdpr.ts`, `src/server/slice1AccountCommands.ts`, `src/server/staffInvitations.ts`, `src/server/verificationLifecycle.ts`, `src/server/videoVerificationLifecycle.ts`, `src/server/tokenVerification.ts`, `src/server/ssoClaimIntegrity.ts`, `src/server/projectionSync.ts`

#### Already Verified & Hardened (Do Not Break)
- Business Team Invitation Onboarding (`invitationOnboarding.ts`, `InviteAcceptPage.tsx`, `Onboarding.tsx`, `accountBootstrap.ts` — `tests/unit/businessTeamOnboardingFlow.test.ts`).
- Workbox private-media isolation & sign-out cache purge (`sessionIsolation.ts`, `vite.config.ts`).
- Startup rate-limit resilience & `SplashScreen.tsx` (LOCKED — do not edit `SplashScreen.tsx`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **P1-01** | **P0** | `src/components/Profile.tsx:2625` | `propertyBusinessMenuGroups` ("Property & Portfolio") links `"Corporate & Housing Portal"` to `/corporate`, which renders AnyRoller's `CorporatePortal` (`App.tsx:535`) instead of AnyTrader's `GothamHousingPortal` (`/gotham-portal`). | Change `path: "/corporate"` to `path: "/gotham-portal"` (and label `"Gotham Housing & Portfolio Portal"`) in `propertyBusinessMenuGroups`. Keep AnyRoller's `/corporate` route untouched for AnyRoller users. | Connects Landlords / Property Businesses cleanly into Phase 5 Gotham Portal. | `FIXED` |
| **P1-02** | **P1** | `src/components/BusinessDashboard.tsx:172` | Renders `<Link to="/social-housing">` ("Gotham Housing B2B") for ALL `role === "business"` accounts; non-property trade businesses clicking it get silently redirected back to `/` by `<RoleRoute allowed="corporate">` (`App.tsx:348-355`). | Gate the Gotham Housing B2B tile in `BusinessDashboard.tsx` to `hasRoleAccess`-equivalent property/landlord accounts (or route non-property trade businesses to `/billing?upgrade=landlord_pro` / `/portfolio` with clear explanation). | Prevents dead-end redirect bounce on Business HQ. | `FIXED` |
| **P1-03** | **P1** | `src/components/Onboarding.tsx:772-793` | Client-side fallback calls `setDoc(doc(db, "public_profiles", user.uid), { ..., rating: 0, trustScore: 0, totalReviews: 0, verifiedTrader: false, isVerified: false, videoVerified: false, verificationStatus: "unverified" }, { merge: true })`. If `public_profiles/{uid}` already exists (retry / team stub), Firestore evaluates `allow update`, which blocks those 7 fields (`firestore.rules:360-369`) → `PERMISSION_DENIED`. | Check `getDoc(publicProfileRef)` first: only include initial zero/false verification & rating fields when `!snap.exists()`; on existing docs, write only allowed mutable profile fields via `sanitizePublicProfilePayload(...)`. *(Also applied to `users/{uid}` create vs update allowlists via `src/lib/onboardingFallback.ts`.)* | Prevents onboarding failure for retries and business-team members. | `FIXED` |
| **P1-04** | **P1** | `src/components/Profile.tsx:2631-2636, 3095-3100, 4152-4180`; `src/components/Layout.tsx:1555-1563` | (a) `propertyBusinessMenuGroups` contained a broken no-op `"Book a Ride (AnyRoller)"` (`#switch_portal` calling `switchPortal('anytrader')`). (b) Verified AnyRoller-only `"Lost & Found"` (`Layout.tsx:1557`) and AnyRoller passenger `"Settings coming soon."` (`Profile.tsx:3098`) are strictly gated behind `activePortal === "anyroller"`. | Removed the broken no-op `#switch_portal` item from `propertyBusinessMenuGroups`, aligned the section to `"Tools"`, and verified 100% of AnyTrader `#hash` menu items have dedicated active handlers. | Eliminates dead/stub UI across all AnyTrader profiles and menus. | `FIXED` |
| **P1-05** | **P2** | `src/components/FindTrades.tsx:3435-3465` | Production `"Seed Sample Tradespeople"` button calls direct client `setDoc(doc(db, "users", "sample_..."), { ...tp, role: "tradesperson" })`, which always fails `PERMISSION_DENIED` (`firestore.rules:419`). | Remove the production seed button from `FindTrades.tsx` empty state (replace with helpful "Reset Search & Filters" CTA). | Removes guaranteed `PERMISSION_DENIED` button from homeowner/guest discovery. | `FIXED` |
| **P1-06** | **P1** | `src/App.tsx:446-481`; `src/lib/accountRoles.ts:57-74` | *(Discovered during Phase 1 Persona F walkthrough)* Administratively suspended/disabled/banned accounts had no frontend gate, seeing normal dashboards with silent 403 API failures. | Added canonical `isAccountSuspended(profile)` helper and non-bypassable Suspended Account Gate in `App.tsx` (with suspension reason, support email, and `logout()`, never locking out admins); aligned Maintenance Mode admin bypass to `isAdminAccount(profile)`. | Gives suspended users clear status + sign-out UX across AnyTrader. | `FIXED` |

#### Embedded Phase 1 Persona Walkthrough Checklist
- **Persona A — Brand-New Signup (Homeowner):** Sign up → email verification banner → Onboarding → lands on `/` (`Dashboard`) → open `/profile`, click every menu section (zero "coming soon", zero errors) → GDPR export/delete UI loads cleanly.
- **Persona B — Brand-New Solo Tradesperson:** Sign up → select primary trade + subcategories + postcode (with Onboarding category search) → upload KYC docs & video verification via server APIs → profile saves & syncs to `public_profiles/{uid}` → Public Profile (`/profile/:id`) displays zero private PII (no email/phone/street).
- **Persona C — Business Owner & Invited Team Member:** Business owner invites staff via `/team` → recipient opens `/team-invite?...` → completes Onboarding without losing `businessId`/`businessTeamRole`/`businessTeamPermissions` → can access allowed team routes; cannot hit bounced routes.
- **Persona D — Landlord / Property Manager:** Profile → `"Gotham Housing & Portfolio Portal"` opens `/gotham-portal` (NOT AnyRoller `/corporate`) → `/portfolio` & `/bookkeeping` accessible.
- **Persona E — Homeowner Upgrading to Tradesperson (`BecomeTradespersonModal`):** Upgrades via server command (`/api/account/upgrade`) → switches cleanly to Trader role & sees Trader nav.
- **Persona F — Suspended / Unverified Account:** Verify suspended user is blocked from privileged actions and sees clear status messaging.

#### Phase 1 Lock Gate Verification
- Run: `npx vitest run tests/unit/accountBootstrap.test.ts tests/unit/businessTeamOnboardingFlow.test.ts tests/unit/authorization.test.ts tests/unit/startupRateLimitHardening.test.ts tests/unit/workboxPrivateMediaCacheHardening.test.ts` + new Phase 1 regression tests.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 2: Job Posting, AI/Voice Wizards, Discovery, Matching, Fairness Engine & Notifications

#### Owned Modules
- **Frontend:** `src/components/PostJobWizard.tsx`, `src/components/EmergencyJobWizard.tsx`, `src/components/voice/VoiceJobAssistant.tsx`, `src/components/Dashboard.tsx`, `src/components/TradesDashboard.tsx`, `src/components/JobFeed.tsx`, `src/components/job-feed/NearbyRequestsSection.tsx`, `src/components/FindTrades.tsx`, `src/components/Notifications.tsx`, `src/components/HeaderAccountSearch.tsx`, `src/components/HeaderSmartTicker.tsx`, `src/components/GlobalInstantMatchOverlay.tsx`, `src/components/InstantMatchTraderAlert.tsx`, `src/components/EmergencyTimer.tsx`, `src/components/GuestJobs.tsx`, `src/components/common/DidYouMeanSuggestion.tsx`, `src/components/TraderNotificationPreferencesModal.tsx`
- **Services / Lib:** `src/lib/voiceDictation.ts`, `src/lib/jobFeedHelpers.ts`, `src/lib/fuzzyMatch.ts`, `src/lib/CategoryProvider.tsx`, `src/lib/pushNotifications.ts`, `src/services/matchingEngine.ts`, `src/services/notificationService.ts`, `src/services/traderNotificationEngine.ts`, `src/services/searchOptimizationService.ts`, `src/services/postcodeService.ts`, `src/services/jobCommandService.ts`
- **Backend:** `src/server/createJobCommand.ts`, `src/server/leadDistribution.ts`, `src/server/notificationEngine.ts`, `src/server/whatsappNotificationEngine.ts`, `src/server/instantMatchEligibility.ts`, `src/server/instantMatchRefundReconciliation.ts`, `src/server/projectionSync.ts`
- **LOCKED (DO NOT TOUCH):** `src/services/aiRecommendationService.ts`, `src/components/TradeBot.tsx` (Hard Primary-Domain Gate).

#### Already Verified & Hardened (Do Not Break)
- Speak-to-Text Normal & Emergency Wizards (`voiceDictation.ts`, `VoiceJobAssistant.tsx`, `PostJobWizard.tsx`, `EmergencyJobWizard.tsx`, `geminiServer.ts` — `tests/unit/voiceSpeakToTextHardening.test.ts`).
- Fairness Engine rolling 24h lead counters, `deferredPushTraderIds`, `paywallEnabled` gating, direct 1-to-1 invite suspended-trader guard, and `exclusive_leads` early-access windows (`tests/unit/anytraderLifecyclePhasesRemediation.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **P2-01** | **P1** | `src/lib/paidAddonPricing.ts`; `src/lib/boosts.ts`; `src/components/PostJobWizard.tsx`; `src/components/EmergencyJobWizard.tsx`; `src/components/JobDetails.tsx` | (a) PostJobWizard & EmergencyJobWizard hardcoded `"The Emergency Boost (£5)"`, mismatched category Instant Match prices (`£1.99–£7.99` / `2.49`), allowed toggling both boosts simultaneously while billing only one, and EmergencyJobWizard showed `"Powered by Stripe (Mock)"`. (b) `JobDetails.tsx:3762` fell back to `4.99` while `pricingCatalog.ts:201` charges `500p` (`£5.00`). | Created canonical `src/lib/paidAddonPricing.ts` (`resolveEmergencyBoostPriceGbp` defaulting to `£5.00`, `resolveInstantMatchPriceGbp` defaulting to `£2.99`, `formatGbpPrice`), enforced radio-style mutually exclusive Emergency Boost vs Instant Match selection, aligned `src/lib/boosts.ts`, and removed `"Powered by Stripe (Mock)"` across all job boost UIs. | Guarantees UI price matches Stripe Checkout pence 100% when Admin updates add-on prices. | `FIXED` |
| **P2-02** | **P2** | `src/components/TradesDashboard.tsx:955` | Toggling Priority Offers (`isExclusiveActive`) ran `setDoc(doc(db, "public_profiles", user!.uid), { isExclusiveActive: newState }, { merge: true })`, always failing `PERMISSION_DENIED` against `firestore.rules:337-359`. | Removed the disallowed `public_profiles` write while keeping `updateDoc(doc(db, "users", user!.uid), { isExclusiveActive: newState })` (allowed by `firestore.rules:541,563` and read by `leadDistribution.ts`). | Eliminates silent Firestore permission errors in browser console/telemetry. | `FIXED` |
| **P2-03** | **P2** | `src/components/PostJobWizard.tsx:2080`; `src/components/JobDetails.tsx:1363, 7581` | Client passed legacy `price_mock_instant_match`, `price_mock_boost`, and `price_mock_milestone` IDs to `/api/create-checkout-session`. | Migrated all callers to canonical constants (`price_instant_match`, `price_emergency_boost`, `milestone_funding`) while preserving server-side legacy aliases in `pricingCatalog.ts`. | Clean canonical checkout contracts across Phase 2 & Phase 3. | `FIXED` |
| **P2-04** | **P2** | `src/components/JobFeed.tsx`, `src/components/Notifications.tsx`, `src/components/Layout.tsx`, `src/server/leadDistribution.ts`, `src/server/instantMatchRefundReconciliation.ts` | Cross-wire audit for Best Match strict/relaxed domain isolation, Instant Match refund reconciliation, notification deep-link open-redirect protection, and `visibleAt` delayed-notification auto-reveal. | Added `sanitizeNotificationTargetRoute` + `/jobs/` normalization to `Layout.tsx` toast actions and `Notifications.tsx`, added `visibilityTimer` auto-reveal in `Notifications.tsx` matching `Layout.tsx`, and added regression tests in `tests/unit/phase2PostingMatchingRemediation.test.ts` covering Best Match cross-domain exclusion, Instant Match refund reconciliation, and notification safety. | Ensures zero lost leads or broken/unsafe notification taps. | `FIXED` |

#### Embedded Phase 2 Persona Walkthrough Checklist
- **Persona A — Homeowner (Normal Job + Speak-to-Text):** Post job with voice dictation + photos + postcode → `/api/jobs/create` succeeds → `public_job_cards` projection strips PII → job appears in `/my-jobs`.
- **Persona B — Homeowner (Emergency Job + Boost / Instant Match):** Post via `/post-emergency-job` → displayed price matches `platform_config/global` and Stripe Checkout → triggers emergency broadcast / Instant Match alert overlay on eligible online traders.
- **Persona C — Homeowner (Direct 1-to-1 Quote Request from `/find-trades` or `/profile/:id`):** Sends direct request → creates conversation & initial message → JobDetails shows `"Waiting for [Trader Name]..."` → only invited trader sees & can quote.
- **Persona D — Matched vs Unmatched Trader:** Matched trader sees job in `/job-feed` (respecting Priority Offers early-access timer if non-exclusive) and receives in-app + deferred push notification; unmatched cross-domain trader (e.g., Baker vs Boiler Repair) never sees it in Best Match ON or OFF.

#### Phase 2 Lock Gate Verification
- Run: `npx vitest run tests/unit/voiceSpeakToTextHardening.test.ts tests/unit/anytraderLifecyclePhasesRemediation.test.ts tests/unit/notificationAuthorizationH3A.test.ts tests/unit/notificationQueueSecurityH3.test.ts tests/unit/demandZonesIntegrity.test.ts` + new Phase 2 tests.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 3: Quoting, Paid Add-ons, Subscriptions, Escrow, Stripe Connect & Invoicing

#### Owned Modules
- **Frontend:** `src/components/BillingManager.tsx`, `src/components/BillingTab.tsx`, `src/components/MyQuotes.tsx`, `src/components/job-feed/QuickQuoteModal.tsx`, `src/components/QuoteComparisonModal.tsx`, `src/components/BnplFinancingModal.tsx`, `src/components/FinancialDashboardWidget.tsx`, `src/components/TraderMonetizationBanners.tsx`, `src/components/shared/SavedPaymentCardsPanel.tsx`, `src/components/JobDetails.tsx` (quoting, comparison, acceptance, escrow funding, invoice sections)
- **Services / Lib:** `src/lib/marketplaceContracts.ts`, `src/lib/billingSubscriptionHelpers.ts`, `src/lib/useEntitlements.ts`, `src/services/quoteCommandService.ts`, `src/services/invoiceService.ts`, `src/services/stripeIntegrationService.ts`, `src/services/subscriptionService.ts`
- **Backend:** `src/server/quoteCommands.ts`, `src/server/pricingCatalog.ts`, `src/server/paymentLedger.ts`, `src/server/paymentVerification.ts`, `src/server/checkoutIntentIntegrity.ts`, `src/server/stripeConnectHelpers.ts`, `src/server/stripePaymentMethods.ts`, `src/server/stripeSubscriptionGuards.ts`, `src/server/stripeWebhookHandler.ts`, `src/server/stripeWebhookIdempotency.ts`, `src/server/subscriptionLifecycle.ts`, `src/server/providerPayoutCommand.ts`, `src/server/escrowRecovery.ts`, `src/server/refundReconciliation.ts`, `src/server/chargebackLifecycle.ts`, `src/server/invoiceCreation.ts`, `src/server/mediationStake.ts`

#### Already Verified & Hardened (Do Not Break)
- Quote lifecycle (`CreateQuote`, `UpdateQuote`, `WithdrawQuote`, `RequestRequote`, `RespondToRequote`, `AcceptQuote`, 5-quote limit, 5-revision cap, `materials_only` scope, `buildQuoteMilestonesForDepositTerm`), Quick Track `< £400` real Stripe escrow + 4-digit PIN release, and official invoice double-charge prevention (`tests/unit/anytraderLifecyclePhasesRemediation.test.ts`).
- Stripe Connect destination-charge zero-custody routing & double-entry ledger (`tests/unit/stripeConnectFinancialAudit.test.ts`, `tests/unit/escrowReleaseIntegrity.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **P3-01** | **P1** | `src/lib/gothamPricing.ts`; `src/services/subscriptionService.ts`; `src/server/pricingCatalog.ts` | (a) `getSubscriptionStatus()` (`lines 88-112`) was an unused stub returning hardcoded `canPostJob: true, canQuote: true`. (b) `calculateGothamSaaSPlan()` duplicated hardcoded `£4.50 / £3.50 / £2.50` door rates separately from `pricingCatalog.ts`, which also rounded annual totals to whole pounds (`Math.round(monthlyTotal * 12 * 0.85)`), drifting from client penny totals on door counts like 15 doors (`£688.50` vs `£689`). | Created shared `src/lib/gothamPricing.ts` (`DEFAULT_GOTHAM_PRICING_CONFIG`, `resolveGothamPricingConfig`, `calculateCanonicalGothamPlan` using penny-exact integer arithmetic + live Admin override support), delegated both `subscriptionService.ts` and `pricingCatalog.ts` (`calculateGothamSaaSPlanServer`, wired with `globalConfig` at checkout) to it, and deleted the dead `getSubscriptionStatus()` stub. | Prevents client/server Gotham billing drift in Phase 5 & Phase 6. | `FIXED` |
| **P3-02** | **P1** | `src/lib/billingSubscriptionHelpers.ts`; `src/components/BillingManager.tsx` | `BillingManager.tsx` hardcoded `"Site Visit Team (£79/mo)"` and `"30-minute"` Priority Offers early-access copy; tier `description`/`features[]` text stayed static when Admin updated commission % or monthly quote caps in `AdminTierManager`. | Added `syncDynamicTierText(...)` inside `resolveTraderSubscriptionTiers` (`billingSubscriptionHelpers.ts`) to automatically synchronize stale commission % and monthly quote limit copy with live Admin `global_tiers`/`platformConfig` values; wired `BillingManager.tsx` to `resolveSiteVisitAdminConfig` (`siteVisitTeamPriceLabel`) and live `exclusiveEarlyMinutes` from `platformConfig.paidAddons.exclusiveLeads`. | Guarantees 100% Admin → Billing UI sync in Phase 6. | `FIXED` |
| **P3-03** | **P1** | `src/lib/useEntitlements.ts`; `src/server/pricingCatalog.ts`; `src/server/stripeWebhookHandler.ts`; `src/server/subscriptionLifecycle.ts` | Audited all 14 AnyTrader paid products (`trader_silver/gold/platinum`, `exclusive_leads`, `verified_video_pro`, `appointments`, `landlord_pro`, `site_visit_solo/pro/team`, `bookkeeping_addon`, `gotham_saas`, `emergency_boost`, `instant_match`, `dispute_stake`, `milestone_funding`, `ad_wallet_topup`, `banner_ad`). Found entitlement parity gap in `useEntitlements.ts:124` where `isFoundingMember` bypassed `isTerminalInactive` (allowing canceled/unpaid founding members to keep Silver entitlements). | Verified 100% of all 14 products resolve server-authoritatively in `pricingCatalog.ts`, fulfill via Stripe webhooks, and support cancel/reactivate lifecycles; fixed `useEntitlements.ts` so `isTerminalInactive` revokes tier to `'PAYG'` before checking `isFoundingMember` (matching `billingSubscriptionHelpers.ts`). | Closes monetization & subscription entitlement drift before pre-prod. | `FIXED` |
| **P3-04** | **P2** | 10 AnyTrader checkout callers (`BillingManager.tsx`, `TradesDashboard.tsx`, `Portfolio.tsx`, `Profile.tsx`, `TraderVideoVerificationCard.tsx`, `GothamHousingPortal.tsx`, `TraderAdStudio.tsx`, `TradesBannerAdStudio.tsx`, `PostJobWizard.tsx`, `JobDetails.tsx`) | Client callers passed unused `price_data.unit_amount` blocks to `/api/create-checkout-session` even though `server.ts` strictly ignores client `price_data` via `resolveAuthoritativeLineItem`. | Removed all dead client-computed `price_data` / `unit_amount` blocks across all 10 AnyTrader checkout callers (verified 0 remaining `unit_amount` fields in `src/components`) and added regression tests asserting server pricing ignores any tampered client `unit_amount: 1`. | Hardens financial clarity & auditability across all checkout flows. | `FIXED` |

#### Embedded Phase 3 Persona Walkthrough Checklist
- **Persona A — Trader (Free vs Silver/Gold/Platinum + Add-ons):** View `/billing` → verify live monthly quote quota & commission % → subscribe to Priority Offers / Verified Video Pro / Appointments / Bookkeeping → webhook activates entitlement → cancel & reactivate subscription → verify `cancel_at_period_end` grace state.
- **Persona B — Trader (Submitting & Revising Quotes):** Submit quote from `JobFeed` (`QuickQuoteModal`) and `JobDetails` → verify 5-quote job cap, tier monthly quote cap, scope (`full_project`, `labor_only`, `materials_only`), deposit terms (`0%`, `25%`, `50%`, `< £400` Quick Track), and requote revision response.
- **Persona C — Homeowner (Comparing, Accepting, Funding Escrow & Invoicing):** Compare up to 5 quotes in `QuoteComparisonModal` → request revision (guard prevents accepting while `requote_requested`) → accept quote → fund milestone (or `< £400` Quick Track escrow) via Stripe Connect → verify official invoice reflects exact quote total + VAT (no duplicate AI `materialsCost` on All-Inclusive quotes).

#### Phase 3 Lock Gate Verification
- Run: `npx vitest run tests/unit/stripeConnectFinancialAudit.test.ts tests/unit/escrowReleaseIntegrity.test.ts tests/unit/task35FStripeRedirectIntegrity.test.ts tests/unit/paymentLedger.test.ts tests/unit/mission4FinancialPenetration.test.ts tests/unit/anytraderLifecyclePhasesRemediation.test.ts` + new Phase 3 tests.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 4: Active Job Execution, Chat, Scheduling, Variations, Sign-Off, Disputes & Reviews

#### Owned Modules
- **Frontend:** `src/components/JobDetails.tsx` (execution, timeline, tracking, variations, completion sign-off, disputes, cancellation, reviews), `src/components/JobTimeline.tsx`, `src/components/MyJobs.tsx`, `src/components/TradeJobs.tsx`, `src/components/Chat.tsx`, `src/components/Conversations.tsx`, `src/components/TraderCalendar.tsx`, `src/components/Availability.tsx`, `src/components/shared/TraderUpcomingAppointments.tsx`, `src/components/RecurringJobManager.tsx`, `src/components/ReviewForm.tsx`, `src/components/ReviewReminder.tsx`, `src/components/MediaGalleryModal.tsx`, `src/components/ShareViewModal.tsx`, `src/components/SignatureCanvas.tsx`, `src/components/MaterialsTracker.tsx`
- **Services / Lib:** `src/services/jobCommandService.ts`, `src/services/recurringJobs.ts`, `src/services/googleCalendarService.ts`, `src/lib/sound.ts`, `src/utils/shareUtils.ts`
- **Backend:** `src/server/jobLifecycleCommands.ts`, `src/server/quoteCommands.ts` (variations), `src/server/cancellationCoordination.ts`, `src/server/chatSafety.ts`, `src/server/appointmentsEngine.ts`, `src/server/recurringContractsEngine.ts`, `src/server/reviewAuthorization.ts`, `src/server/mediationStake.ts`, `src/server/stateMachine.ts`, `src/server/businessLogicDefense.ts`, `src/server/concurrencyLock.ts`

#### Already Verified & Hardened (Do Not Break)
- Mid-job variations (`ProposeVariation`, `ApproveVariation`, `RejectVariation`, `reconcileMilestonesForApprovedVariation`, invoice resync) and Two-Step Completion Sign-Off (`executeRequestCompletionSignOffCommand` / `POST /api/jobs/:jobId/request-completion`) (`tests/unit/anytraderLifecyclePhasesRemediation.test.ts`).
- Arrival Verification PIN isolation (`job_arrival_pins/{jobId}`), Chat user block enforcement (`chatSafety.ts` + `firestore.rules:781-837`), Review authorization (`tests/unit/reviewAuthorization.test.ts`), and State Machine concurrency locks (`tests/unit/mission5StateMachinePenetration.test.ts`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **P4-01** | **P1** | `src/server/createJobCommand.ts`; `src/components/JobDetails.tsx`; `src/components/JobTimeline.tsx` | `JobDetails.tsx:996` wrote AI-estimated `materialsCost` directly onto `jobs/{id}` via client `updateDoc`, risking `labor_only` invoice inflation before any BOM order was placed; `handleBeforePhotoUpload` lacked optimistic state & input reset; `JobTimeline.tsx` counted withdrawn/rejected quotes and omitted live `trackingStatus` / `completionRequestedAt` / site photo counts. | Added sanitized `billOfMaterials` (60-item cap), `aiEstimatedMaterialsCost` (finite `>= 0`), and `hasPendingBOM` to `JOB_UPDATE_ALLOWED_FIELDS` in `createJobCommand.ts`; routed `JobDetails.tsx` AI BOM attachment through `updateJobViaCommand` keeping confirmed `materialsCost` untouched; updated Materials Estimate display fallback & `handleBeforePhotoUpload` state/reset; updated `JobTimeline.tsx` to exclude inactive quotes and render live `on_route`/`arrived`, Two-Step Sign-Off, and site photo counts. | Protects invoice accuracy (Phase 3), live timeline sync, and BOM ordering (Phase 5). | `FIXED` |
| **P4-02** | **P1** | `src/services/googleCalendarService.ts`; `src/lib/safeExternalUrl.ts`; `src/server/appointmentsEngine.ts`; `TraderCalendar.tsx`; `TraderUpcomingAppointments.tsx`; `ConsultancyCalendar.tsx`; `HomeHealthWidget.tsx` | `openGoogleCalendarUrl` fell back to `window.location.href = url` (broken inside iFrames due to `X-Frame-Options` & hijacking app navigation) without validating the Google Calendar host; `openSafeExternalUrl` returned `true` even when popups were blocked; `appointmentsEngine.ts` checked day-level overrides but allowed overlapping double-booked time slots on the same date. | Added strict `sanitizeGoogleCalendarUrl` + non-hijacking `openGoogleCalendarUrl` + clipboard-fallback `openOrCopyGoogleCalendarUrl` wired across all 4 AnyTrader calendar callers with clear fallback toasts; updated `openSafeExternalUrl` to return `Boolean(win && !win.closed)`; added `hasOverlappingAppointmentSlot` slot-conflict enforcement to `createAppointmentCommand` and `updateAppointmentStatusCommand`. | Prevents dead/hijacked calendar exports on iFrame/mobile and stops double-booked appointments. | `FIXED` |
| **P4-03** | **P1** | `src/components/Chat.tsx`; `src/components/MyJobs.tsx`; `src/components/ReviewReminder.tsx` | Cross-wire audit discovered: (a) `Chat.tsx` checked blocked-user state on text messages only, missing guards on `handleImageUpload`, `startRecording`, and `uploadAudio`, and omitted `{ conversationId, jobId }` context on `sendNotification` calls; (b) `MyJobs.tsx:handleCancel` failed silently without `toast.error`/`toast.success`; (c) `ReviewReminder.tsx` ran unbounded Firestore queries without `limit(50)` or `try/catch`, skipped `landlord` role, and could crash if `quoteData.jobId` was absent. | Enforced `isOtherParticipantBlocked` / `isBlockedByOtherParticipant` / `isChatBlocked` on all `Chat.tsx` media & voice upload paths and passed `{ conversationId, jobId }` context to all 3 `sendNotification` calls; added success/error toasts to `MyJobs.tsx:handleCancel`; bounded `ReviewReminder.tsx` queries with `limit(50)`, added `landlord` support, safe `quoteDoc.ref?.parent?.parent?.id` fallback, and `try/catch` error safety. | Locks the core Homeowner ↔ Trader execution, chat, cancellation, and review loop. | `FIXED` |

#### Embedded Phase 4 Persona Walkthrough Checklist
- **Persona A — Assigned Trader:** Open `/trade-jobs` → click job → mark On Route → Arrived → enter homeowner's 4-digit Arrival PIN to Start Job → upload Before Photos → chat with homeowner → propose Mid-Job Variation → upload After Photos → click Request Completion Sign-Off → receive escrow payout upon homeowner approval.
- **Persona B — Homeowner (Happy Path):** View Arrival PIN → approve Mid-Job Variation (fund appended variation milestone if price increased) → verify Completion Sign-Off banner → release escrow (or confirm Quick Track `< £400` release) → `ReviewReminder` prompts → submit verified review via `/api/reviews/submit` → review appears on Trader's public profile & updates rating.
- **Persona C — Dispute & Cancellation Path:** Homeowner or Trader raises dispute (with £25 mediation stake where required) → escrow & payouts freeze immediately → Admin resolves via `/api/admin/disputes/:jobId/resolve` (split/refund/release). Separate test: Cancel unfunded job vs funded job (verify refund coordination).
- **Persona D — Recurring Contract & Appointments:** Propose & approve recurring maintenance schedule (`/api/recurring-schedules`) → generates follow-up job on schedule; book & confirm Trader Appointment (`/api/appointments`).

#### Phase 4 Lock Gate Verification
- Run: `npx vitest run tests/unit/mission5StateMachinePenetration.test.ts tests/unit/reviewAuthorization.test.ts tests/unit/anytraderLifecyclePhasesRemediation.test.ts tests/unit/customerVsCustomerMission2.test.ts tests/unit/maliciousTraderMission3.test.ts` + new Phase 4 tests.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 5: Pro & B2B Ecosystem Modules

#### Owned Modules
- **Property Passports & Tenant Portal:** `src/components/Portfolio.tsx`, `src/components/PropertyManager.tsx`, `src/components/PropertyPassportModal.tsx`, `src/components/HomeHealthWidget.tsx`, `src/components/PropertyRiskAnalyticsWidget.tsx`, `src/components/TenantReportPortal.tsx`, `src/components/property/*`, `src/services/propertyCommandService.ts`, `src/server/propertyQuotaRoutes.ts`, `src/server/propertyTransferCommand.ts`, `src/server/propertyLifecycleHelpers.ts`, `src/server/gothamPropertyQuota.ts`
- **Gotham B2B Social Housing Portal:** `src/components/anytrader/GothamHousingPortal.tsx`, `src/services/subscriptionService.ts`
- **Site Visits & Contracts:** `src/components/SiteVisitWorkspace.tsx`, `src/components/SiteVisitAccountingPanel.tsx`, `src/components/SiteVisitBillingCard.tsx`, `src/components/PublicSiteVisitInvoicePage.tsx`, `src/components/shared/GoogleDocsContractModal.tsx`, `src/services/googleDriveDocsService.ts`, `src/services/googleSheetsService.ts`, `src/server/siteVisitFoundation.ts`, `src/server/siteVisitOperations.ts`, `src/server/siteVisitSprint3.ts`, `src/server/siteVisitSprint4.ts`
- **AI BOM Merchant Ordering:** `src/components/BomOneClickOrderingModal.tsx`, `src/components/BomOrderStatusTracker.tsx`, `src/services/bomMerchantService.ts`, `src/server/bomOrderLifecycle.ts`
- **UK HMRC Bookkeeping:** `src/components/BookkeepingWorkspace.tsx`, `src/services/bookkeepingPdfService.ts`, `src/lib/bookkeepingCore.ts`, `src/server/bookkeepingService.ts`
- **Consultancy & Field Services:** `src/components/ConsultancyManager.tsx`, `src/components/ConsultancyBids.tsx`, `src/components/ConsultancyCalendar.tsx`, `src/components/ConsultancyPortfolio.tsx`, `src/components/ConsultancyProjects.tsx`, `src/components/ConsultancyProposals.tsx`, `src/components/FieldServicesManager.tsx`, `src/components/HireB2BServiceManager.tsx`, `src/components/shared/ProMatchmakerModal.tsx`, `src/server/fieldOperationsCommands.ts`
- **Advertising & Flash Deals:** `src/components/TraderAdStudio.tsx`, `src/components/TradesBannerAdStudio.tsx`, `src/components/AdReport.tsx`, `src/components/shared/PartnerAdvertisement.tsx`, `src/components/shared/IllustratedAdTicker.tsx`, `src/components/HomeownerPerks.tsx`, `src/components/PartnerPerks.tsx`, `src/lib/adPricing.ts`, `src/server/adEngine.ts`, `src/server/flashDealsEngine.ts`

#### Already Verified & Hardened (Do Not Break)
- Gotham Property Door-Quota CRUD & Concurrent Claim-Transfer API (`src/server/propertyQuotaRoutes.ts` — 18/18 tests in `tests/unit/gothamPropertyQuotaApi.test.ts`).
- Xero OAuth exact origin & `login.xero.com` URL validation (`SiteVisitAccountingPanel.tsx`).
- V8.1–V8.3 Structured Intelligence & Property Lifecycle modules (`src/server/intelligence/*`).

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **P5-01** | **P0** | `src/server/bomOrderLifecycle.ts`; `server.ts`; `src/services/bomMerchantService.ts` | `syncBOMToPropertyPassport()` executed client-side `getDoc` + `updateDoc(doc(db, "properties", propertyId), ...)` from the tradesperson's browser, which always failed with `PERMISSION_DENIED` under `firestore.rules`. | Added server-authoritative `syncBomOrderToPropertyPassportCommand` in `src/server/bomOrderLifecycle.ts` (transactional read-before-write on `bom_orders`, optional `jobs`, and `properties`; participant/owner/admin authorization; anti-BOLA cross-property binding checks; cancelled-order rejection; strict `orderId` idempotency; preservation of existing `componentRegistry` keys; audit logging), mounted `POST /api/bom/orders/:orderId/sync-passport` in `server.ts`, and rewrote `bomMerchantService.ts:syncBOMToPropertyPassport` to call the authenticated server endpoint. | Fixes broken BOM → Property Passport digital twin bridge. | `FIXED` |
| **P5-02** | **P1** | `src/components/SiteVisitAccountingPanel.tsx` | Xero OAuth connect used `window.open(safeUrl, "xero_oauth_popup", ...)` without checking `!popup || popup.closed` or surfacing an iFrame/mobile popup-blocked fallback. | Added `blockedXeroAuthUrl` / `copiedXeroLink` state in `SiteVisitAccountingPanel.tsx`, detected blocked popups (`!popup || popup.closed`), rendered an inline `border border-black bg-amber-50` fallback banner with direct `<a href target="_blank" rel="noopener noreferrer">Open Xero Sign-In</a>`, `"Copy Xero Link"`, and `"I've Connected — Check Status"`, and cleared fallback state on `XERO_OAUTH_SUCCESS` or connected status load. | Ensures reliable Xero accounting integration across web & mobile. | `FIXED` |
| **P5-03** | **P1** | `src/server/adEngine.ts`; `src/components/TradesBannerAdStudio.tsx`; `src/components/TraderAdStudio.tsx` | Neither Ad Studio nor `adEngine.ts` enforced `platform_config/advertising.isBannerAdsEnabled`, allowing banner purchases/resumptions even when Admin paused Banner Ads globally. | Added exported `isBannerAdsGloballyEnabled(db, tx?)` in `src/server/adEngine.ts` enforced in `createBannerAdCommand` (pre-wallet deduction), `createCpcCampaignCommand` (blocks `banner_ad`/`both` while permitting `search_feed`), and `toggleAdActiveCommand` (blocks non-admin banner resumption); subscribed both `TradesBannerAdStudio.tsx` and `TraderAdStudio.tsx` to `platform_config/advertising` with paused notices, disabled options/CTAs, and handler guards. | Closes Admin ↔ Advertising kill-switch gap (Phase 6). | `FIXED` |
| **P5-04** | **P1** | `src/components/PropertyPassportModal.tsx`; `src/components/anytrader/GothamHousingPortal.tsx`; `src/server/createJobCommand.ts`; `HomeHealthWidget.tsx`; `Portfolio.tsx`; `PropertyManager.tsx` | Audited all 11 direct `updateDoc` sites on `properties` & `tenant_issues` against `firestore.rules` (zero protected keys touched) and caught two real production bugs: (a) `PropertyPassportModal.tsx:handleSavePassport` replaced the entire `componentRegistry` map (erasing BOM `installedParts`), and (b) `GothamHousingPortal.tsx:handleAutoDispatchTicket` sent string `location` and unallowed top-level keys (`lat`, `lng`, `propertyName`, `fromPropertyPassport`, `tenantIssueId`) to `JOB_CREATE_INPUT_SCHEMA.strict()`, breaking 100% of Gotham 1-tap dispatches with HTTP 400. | Updated `PropertyPassportModal.tsx:handleSavePassport` to dot-notation (`componentRegistry.stopcockLocation`/`fuseboardLocation`/`paintCodes`) and linked `linkedPropertyId`/`tenantIssueId` on 1-tap dispatch; added `tenantIssueId` to `JOB_CREATE_INPUT_SCHEMA` in `createJobCommand.ts`; fixed `GothamHousingPortal.tsx:handleAutoDispatchTicket` to send valid `address`, `postcode`, `location: { lat, lng }`, `propertyId`/`linkedPropertyId`/`propertyPassportId`, `tenantIssueId`, and nested `metadata`. | Protects Landlord, Tenant & Gotham workflows from data loss and HTTP 400 dispatch failures. | `FIXED` |
| **P5-05** | **P2** | `src/components/ConsultancyManager.tsx`; `src/components/SiteVisitWorkspace.tsx`; `src/components/BookkeepingWorkspace.tsx`; `src/server/bookkeepingService.ts`; `src/server/flashDealsEngine.ts` | Cross-module handoff & role-guard verification across all 7 `/consultancy/*` routes + `/consultancy/bookkeeping`, `/portfolio/bookkeeping` & `/gotham-portal/bookkeeping` `?propertyId`/`?propertyLabel` prefill, Site Visit `/pay/invoice/:invoiceId` → Bookkeeping auto-sync, and Flash Deals active/daily claim caps. | Verified all route guards (`RoleRoute`), property filter query param propagation in `BookkeepingWorkspace.tsx`, paid Site Visit invoice auto-sync in `bookkeepingService.ts`, and `flashDealsEngine.ts` active-deal & daily claim caps with targeted unit/contract coverage in `tests/unit/phase5ProB2bRemediation.test.ts`. | Guarantees zero dead ends across all B2B/Pro modules. | `FIXED` |

#### Embedded Phase 5 Persona Walkthrough Checklist
- **Persona A — Landlord / Portfolio Manager:** Add property (`/api/properties` quota enforced) → edit EPC/CP12/EICR specs → initiate & revoke/complete Property Ownership Transfer (`/claim-passport`) → share Public Passport (`/passport/view/:id`, verify zero PII) → open `/portfolio/bookkeeping` filtered by property → export PDF + CSV Accountant Pack.
- **Persona B — Tenant:** Open `/tenant-report` → submit repair issue → Landlord sees it in Portfolio & Gotham Portal → 1-tap auto-dispatches job pre-loaded with property specs → resolves ticket.
- **Persona C — Housing Association (Gotham B2B):** Open `/gotham-portal` → verify per-door SaaS calculator matches `pricingCatalog.ts` → add estates up to door limit → track Awaab's Law 24h SLA tickets → open `/gotham-portal/bookkeeping`.
- **Persona D — Trade Business Owner & Engineer (Site Visits, BOM & Ads):** Create Site Visit customer, price book & visit → convert to Site Visit invoice → public link `/pay/invoice/:invoiceId` works → invoice syncs to Bookkeeping & Xero → place 1-click AI BOM order → order syncs installed parts to Property Passport via server API (zero `PERMISSION_DENIED`) → create Banner Ad & Search Feed CPC Ad → verify Admin kill-switch & `AdReport.tsx` → create & claim Flash Deal.
- **Persona E — Consultancy Business:** Navigate all 7 `/consultancy/*` views (`calendar`, `projects`, `clients`, `billing`, `portfolio`, `proposals`, `new`) + `/consultancy/bookkeeping` without bounces or Firestore permission errors.

#### Phase 5 Lock Gate Verification
- Run: `npx vitest run tests/unit/gothamPropertyQuotaApi.test.ts tests/unit/adversarialPlatformSecurity.test.ts` + site-visit, bookkeeping, ad-engine, BOM, and flash-deals test suites + new Phase 5 tests.
- Run `compile_applet` + `lint_applet` (0 errors).

---

### PHASE 6: Platform Admin Control Center ↔ Live App Sync & Final Cross-Persona Smoke Gate

#### Owned Modules
- **Frontend:** `src/components/MasterAdminLayout.tsx`, `src/components/AnyTraderAdmin.tsx`, `src/components/AdminTierManager.tsx`, `src/components/AdminAdvertsTab.tsx`, `src/components/AdminAiAgentsTab.tsx`, `src/components/AdminAiAuditLogsTab.tsx`, `src/components/AdminAlertThresholdsModal.tsx`, `src/components/AdminAlertToastContainer.tsx`, `src/components/AdminDemandSurgeTab.tsx`, `src/components/AdminFinancialReconciliationTab.tsx`, `src/components/AdminFlashDealsAndAiAnalyticsTab.tsx`, `src/components/AdminMaterialsArbitrageTab.tsx`, `src/components/AdminOperationalHealthTab.tsx`, `src/components/AdminSearchDemandTab.tsx`, `src/components/AdminTraderChurnTab.tsx`, `src/components/admin/AdminGdprRequestsTab.tsx`, `src/components/admin/AdminReviewsModerationTab.tsx`, `src/components/admin/AdminSystemToolsTab.tsx`, `src/components/EcosystemAdmin.tsx`, `src/components/AffiliatesManager.tsx`, `src/components/TraderOutreachAgent.tsx`, `src/components/SiteVisitAdminAnalyticsCard.tsx`
- **Services:** `src/services/adminAlertThresholdService.ts`, `src/services/adminAnalyticsService.ts`, `src/services/adminAuthSecurityService.ts`, `src/services/aiAgentEcosystemService.ts`, `src/services/categoryRegistrySync.ts`
- **Backend:** `src/server/adminControlCommands.ts`, `src/server/adminGovernance.ts`, `src/server/pricingConfigPublish.ts`, `src/server/maintenanceGate.ts`, `src/server/financialReconciliation.ts`, `src/server/financialReconciliationCollector.ts`, `src/server/reconciliationReport.ts`, `src/server/cronWorkers.ts`, `src/server/schedulerLock.ts`, `src/server/outreachQueue.ts`, `src/server/productionChecks.ts`, `server.ts` (crons + `/api/admin/*`)

#### Stage 0 Verified Defect Backlog

| ID | Sev | Location | Root Cause | Concrete Fix Specification | Cross-Link Impact | Status |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **P6-01** | **P1** | `src/server/aiBudgetGuard.ts`; `server.ts` (`/api/gemini/call`, `/api/gemini/stream`, `/api/bookkeeping/ai/scan-receipt`, `/api/admin/pricing-config/publish`) | Admin UI allowed toggling `aiBudgetEnabled` and setting `aiBudgetLimit` on `platform_config/global`, but ZERO server files checked the cap or incremented `aiCurrentSpend`. | Created `src/server/aiBudgetGuard.ts` (`resolveEstimatedAiCallCostGbp`, `assertAiBudgetAvailable`, `recordAiSpendIncrement`, `invalidateAiBudgetCache`); wired pre-execution cap checks (returning HTTP `503` `AI_BUDGET_EXCEEDED` when `aiBudgetEnabled && aiCurrentSpend >= aiBudgetLimit`) and atomic post-success spend metering into `/api/gemini/call`, `/api/gemini/stream` (before SSE headers), and `/api/bookkeeping/ai/scan-receipt`, plus immediate cache invalidation inside `/api/admin/pricing-config/publish`. | Ensures Admin AI budget kill-switch actively protects Gemini spend in production. | `FIXED` |
| **P6-02** | **P1** | `src/server/accountLifecycle.ts`; `server.ts`; `src/lib/adminCapabilities.ts`; `src/components/AnyTraderAdmin.tsx`; `src/components/AdminTierManager.tsx`; `src/components/AdminAdvertsTab.tsx`; `src/components/MasterAdminLayout.tsx` | (a) `AnyTraderAdmin.tsx` wrote `referralBoostUntil` directly to `users/{referrerId}` without syncing `public_profiles/{referrerId}.referralBoostUntil`. (b) `AnyTraderAdmin.tsx` wrote `verificationDocs` directly from client after AI Smart KYC. (c) `support_readonly` / `financial_operator` admin tiers lacked explicit UI capability guards matching `firestore.rules`. | Upgraded `verifyTraderAccountWithProjection` to atomically grant `referralBoostUntil` on BOTH `users/{referrerId}` and `public_profiles/{referrerId}` (with `referralRewardProcessed` idempotency, notification, and `grant_referral_boost` audit log); added transactional `saveTraderDocumentAiAnalysis` + `POST /api/admin/traders/:uid/documents/ai-analysis` and rewired `AnyTraderAdmin.tsx`; created `src/lib/adminCapabilities.ts` (`resolveClientAdminCapabilities` / `useAdminCapabilities`) and gated mutating UI controls & banners across `AnyTraderAdmin`, `AdminTierManager`, `AdminAdvertsTab`, and `MasterAdminLayout`. | Guarantees referral boosts take effect in search/matching and enforces RBAC cleanly. | `FIXED` |
| **P6-03** | **P1** | `tests/unit/phase6AdminSyncCronSmoke.test.ts`; `src/server/maintenanceGate.ts`; `src/server/pricingCatalog.ts`; `src/server/adEngine.ts`; `server.ts` | Every Admin toggle must provably propagate live across client UI & server enforcement without restart. | Verified and covered with automated integration tests (`phase6AdminSyncCronSmoke.test.ts`): live `maintenanceMode` toggle via `isMaintenanceModeActive`, live `platform_config/global_tiers` & `paidAddons` pricing/commission/cap propagation via `resolveAuthoritativeLineItem` & `resolveAnyTraderCommission`, live `platform_config/advertising.isBannerAdsEnabled` toggle via `isBannerAdsGloballyEnabled`, live AI budget cap cache invalidation, and authoritative server routes for Dispute Resolution, Review Moderation, GDPR, AI KYC, and Category Registry Sync. | Guarantees zero "Admin changed a setting and nothing happened" surprises on launch day. | `FIXED` |
| **P6-04** | **P2** | `server.ts` (`startBackgroundSchedulers`, `POST /api/cron/:jobName`, `GET /api/cron/status`); `src/server/cronWorkers.ts` | `POST /api/cron/lead-wave-expansion` (Cloud Scheduler mode) was missing `dispatchDeferredExclusiveWindowPushes`, and `site_visit_overdue_reminders` was missing from in-process `startBackgroundSchedulers()`. | Added `site_visit_overdue_reminders` (daily `0 9 * * *`) to `startBackgroundSchedulers()`, added `dispatchDeferredExclusiveWindowPushes` to `POST /api/cron/lead-wave-expansion` inside `runWithSchedulerLease` for full in-process ↔ Cloud Scheduler parity, exposed `registeredJobs` (all 14 canonical cron slugs) + `inProcessCronDisabled` on `GET /api/cron/status`, and verified lease/response formatting via `buildCronDispatchResponse`. | Locks production background reliability across single-instance and Cloud Scheduler deployments. | `FIXED` |

#### Embedded Phase 6 Final Cross-Persona Smoke Gate
Execute this final end-to-end verification across all AnyTrader roles once Phases 1–5 are `LOCKED`:
1. **Admin Config Mutation Test:** Change a Trader tier price, commission %, commission cap, Emergency Boost price, and `isBannerAdsEnabled` toggle → verify live update in Homeowner wizard, Trader Billing, Ad Studio, and Server `pricingCatalog.ts` / `quoteCommands.ts`.
2. **Maintenance Mode Test:** Flip `maintenanceMode = true` → non-admin UI shows System Maintenance & non-admin API returns `503` → Admin retains full access → flip back to `false`.
3. **Full Golden-Path Smoke Test:** Homeowner posts job → Fairness Engine notifies matched Trader → Trader submits quote → Homeowner compares & accepts → Escrow funds via Stripe Connect → Arrival PIN starts job → Mid-Job Variation approved & milestone reconciled → Two-Step Completion Sign-Off → Escrow releases → Official Invoice + Bookkeeping entry synced → Review submitted & visible on Public Profile → Admin Financial Reconciliation tab shows zero ledger drift.
4. **Full Automated Verification Gate:**
   - `npm test` (100% runnable unit suites passing)
   - `npm run audit:release` (0 critical failures)
   - `compile_applet` (clean production bundle)
   - `lint_applet` (`tsc --noEmit` — 0 errors)
   - `firestore.rules` & `firestore.indexes.json` ready for deployment to `ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a`.

---

## 6. Agent Handover & Progress Log

### How the Next Agent Should Start
1. Read `AGENTS.md`, the top of `DEVELOPMENT.md`, and this file (`/ANYTRADER_MASTER_AUDIT_MATRIX.md`).
2. Find the first phase in **Section 3** with status `NOT STARTED` or `IN PROGRESS`.
3. Follow **Section 1.2** strictly: fix all defects in that phase, run the embedded persona walkthrough, write targeted regression tests, pass the Lock Gate (`vitest` + `compile_applet` + `lint_applet`), and update this file + `DEVELOPMENT.md`.

### Execution History Log
- **2026-12-08 — Stage 0 (`LOCKED`):** Completed automated route/link sweep (57 routes), client→server API contract & HTTP method sweep (290 routes, 194 client calls), direct Firestore writes vs `firestore.rules` sweep (127 write sites), Admin config↔UI sync sweep, stub/popup sweep, and full 317-file AnyTrader module inventory. Triaged and verified 25 concrete items (`2 P0`, `16 P1`, `7 P2`) into 6 dependency-ordered phases with embedded persona walkthroughs and lock gates. Zero production code modified during Stage 0.
- **2026-12-08 — Phase 1 (`LOCKED`):** Fixed all 6 Phase 1 items (`P1-01` through `P1-05` plus Persona F Suspended Account Gate `P1-06`) across `Profile.tsx`, `BusinessDashboard.tsx`, `accountRoles.ts`, `App.tsx`, `Onboarding.tsx`, `onboardingFallback.ts`, and `FindTrades.tsx`. Verified with `tests/unit/phase1AuthNavigationRemediation.test.ts` (12 tests) and all 6 Phase 1 Vitest suites (`55/55` passed), `compile_applet`, and `lint_applet` (`0` errors). Zero AnyRoller behavior modified.
- **2026-12-08 — Phase 2 (`LOCKED`):** Fixed all 4 Phase 2 items (`P2-01` through `P2-04`) across `paidAddonPricing.ts`, `boosts.ts`, `PostJobWizard.tsx`, `EmergencyJobWizard.tsx`, `JobDetails.tsx`, `TradesDashboard.tsx`, `Layout.tsx`, and `Notifications.tsx` (canonical Emergency Boost `£5.00` & Instant Match `£2.99` pricing parity with `pricingCatalog.ts`, mutually exclusive boost toggles, removed `"Powered by Stripe (Mock)"`, removed disallowed `public_profiles` write on Priority Offers toggle, migrated `price_mock_*` checkout IDs, hardened toast/notification route sanitization & `visibleAt` auto-reveal timers). Verified with `tests/unit/phase2PostingMatchingRemediation.test.ts` (9 tests) and all 6 Phase 2 Vitest suites (`58/58` passed), `compile_applet`, and `lint_applet` (`0` errors). Zero AnyRoller or locked AI/Splash behavior modified.
- **2026-12-08 — Phase 3 (`LOCKED`):** Fixed all 4 Phase 3 items (`P3-01` through `P3-04`) across `gothamPricing.ts`, `subscriptionService.ts`, `pricingCatalog.ts`, `billingSubscriptionHelpers.ts`, `useEntitlements.ts`, and 10 AnyTrader checkout components (`BillingManager.tsx`, `TradesDashboard.tsx`, `Portfolio.tsx`, `Profile.tsx`, `TraderVideoVerificationCard.tsx`, `GothamHousingPortal.tsx`, `TraderAdStudio.tsx`, `TradesBannerAdStudio.tsx`, `PostJobWizard.tsx`, `JobDetails.tsx`): unified penny-exact Gotham SaaS client/server pricing with Admin overrides & removed dead `getSubscriptionStatus` stub; synchronized dynamic tier commission/quota copy, Site Visit Team price, and Priority Offers early-access minutes in `BillingManager.tsx`; audited all 14 AnyTrader paid products end-to-end and closed founding-member terminal-subscription revocation bypass in `useEntitlements.ts`; stripped all dead client-computed `price_data.unit_amount` payloads from checkout callers. Verified with `tests/unit/phase3BillingMonetizationRemediation.test.ts` (8 tests) and all 9 Phase 3 Vitest suites (`102/102` passed), `compile_applet`, and `lint_applet` (`0` errors). Zero AnyRoller behavior modified.
- **2026-12-08 — Phase 4 (`LOCKED`):** Fixed all 3 Phase 4 items (`P4-01` through `P4-03`) across `createJobCommand.ts`, `JobDetails.tsx`, `JobTimeline.tsx`, `googleCalendarService.ts`, `safeExternalUrl.ts`, `appointmentsEngine.ts`, `TraderCalendar.tsx`, `TraderUpcomingAppointments.tsx`, `ConsultancyCalendar.tsx`, `HomeHealthWidget.tsx`, `Chat.tsx`, `MyJobs.tsx`, and `ReviewReminder.tsx`: routed AI BOM attachment through `updateJobViaCommand` storing `aiEstimatedMaterialsCost` (protecting confirmed `materialsCost` on `labor_only` invoices), synced `JobTimeline.tsx` with active quote filtering, live `on_route`/`arrived` tracking, and Two-Step Sign-Off; hardened Google Calendar export URL validation & iFrame popup clipboard fallback across all 4 calendar callers and enforced server-side appointment slot overlap rejection (`409`); closed blocked-user media/voice upload gaps & added authoritative `{ conversationId, jobId }` notification context in `Chat.tsx`, added cancellation feedback toasts in `MyJobs.tsx`, and bounded/hardened `ReviewReminder.tsx` (`limit(50)`, `landlord` support, error catching). Verified with `tests/unit/phase4ExecutionChatCalendarRemediation.test.ts` (11 tests) and all 6 Phase 4 Vitest suites (`106/106` passed), `compile_applet`, and `lint_applet` (`0` errors). Zero AnyRoller behavior modified.
- **2026-12-08 — Phase 5 (`LOCKED`):** Fixed all 5 Phase 5 items (`P5-01` through `P5-05`) across `bomOrderLifecycle.ts`, `server.ts`, `bomMerchantService.ts`, `SiteVisitAccountingPanel.tsx`, `adEngine.ts`, `TradesBannerAdStudio.tsx`, `TraderAdStudio.tsx`, `PropertyPassportModal.tsx`, `createJobCommand.ts`, and `GothamHousingPortal.tsx`: moved BOM-to-Property-Passport sync to server-authoritative `POST /api/bom/orders/:orderId/sync-passport` (`syncBomOrderToPropertyPassportCommand`) with transactional anti-BOLA validation and idempotency; added Xero OAuth popup-blocked inline fallback banner (`Open Xero Sign-In`, `Copy Xero Link`, status refresh); enforced Admin `platform_config/advertising.isBannerAdsEnabled` kill-switch in `adEngine.ts` (`createBannerAdCommand`, `createCpcCampaignCommand`, `toggleAdActiveCommand`) and both Ad Studios; preserved BOM `installedParts` via dot-notation in `PropertyPassportModal.tsx`, fixed Gotham 1-tap dispatch strict-schema payload (`location: { lat, lng }`, `tenantIssueId`, nested `metadata`), and verified all 11 direct `properties`/`tenant_issues` `updateDoc` sites & cross-module Consultancy/Bookkeeping/Site Visit/Flash Deals handoffs. Verified with `tests/unit/phase5ProB2bRemediation.test.ts` (17 tests) and all 14 Phase 5 Vitest suites (`165/165` passed), `compile_applet`, and `lint_applet` (`0` errors). Zero AnyRoller behavior modified.
- **2026-12-09 — Phase 6 (`LOCKED` — ALL 6 PHASES COMPLETE):** Fixed all 4 Phase 6 items (`P6-01` through `P6-04`) plus dev-server bootstrap stability (`src/server/bootstrap.ts`, `src/lib/traderTierPricing.ts`): created `src/server/aiBudgetGuard.ts` and wired live AI budget cap (`503 AI_BUDGET_EXCEEDED`) + atomic spend metering into `/api/gemini/call`, `/api/gemini/stream`, and `/api/bookkeeping/ai/scan-receipt` with publish-time cache invalidation; moved referral boost grants (atomically syncing BOTH `users` and `public_profiles`) and AI KYC document analysis persistence (`POST /api/admin/traders/:uid/documents/ai-analysis`) to audited transactional server commands in `src/server/accountLifecycle.ts`; created `src/lib/adminCapabilities.ts` (`useAdminCapabilities`) and gated read-only / non-super-admin controls across `AnyTraderAdmin.tsx`, `AdminTierManager.tsx`, `AdminAdvertsTab.tsx`, and `MasterAdminLayout.tsx`; closed in-process ↔ Cloud Scheduler cron parity gaps (`site_visit_overdue_reminders` in `startBackgroundSchedulers()`, `dispatchDeferredExclusiveWindowPushes` on `POST /api/cron/lead-wave-expansion`, `registeredJobs` on `GET /api/cron/status`). Verified with `tests/unit/phase6AdminSyncCronSmoke.test.ts` (14/14 passed), full unit test suite **`npm test` (`186/186` runnable test files, `2,423/2,423` tests passing, 0 failed)**, **`npm run audit:release` (0 critical failures)**, `compile_applet`, and `lint_applet` (`0` errors). Zero AnyRoller or locked AI/Splash behavior modified.
