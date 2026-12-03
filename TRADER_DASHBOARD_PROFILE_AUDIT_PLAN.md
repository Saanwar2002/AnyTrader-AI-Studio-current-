# AnyTrader — Tradesperson Dashboard & Profile Master Audit & Fix Plan

- **Scope**: **AnyTrader Only** (Tradesperson Dashboard, Tradesperson Profile, and linked Trader workflows/sub-pages).
- **Out of Scope**: AnyRoller screens/workflows/rides logic, plus Owner-Locked AnyTrader subsystems (`aiRecommendationService.ts`, `TradeBot.tsx`, `fuzzyMatch.ts`).
- **Methodology**: Audit and harden **one item at a time**, end-to-end (UI + client logic + Express server authority + Firestore rules + unit/regression tests + `compile_applet` & `lint_applet` + `DEVELOPMENT.md` update).

---

## Already Deep-Audited & Closed (Baseline Complete)
- [x] **Advertising Carousel & Banner Ad Studio** (`/trader/banner-ads`, `PartnerAdvertisement`, `IllustratedAdTicker`, `adEngine.ts`, `projectionSync.ts`, `firestore.rules`) — *Completed Nov 29, 2026*
- [x] **Search-Feed Promoted Profiles & CPC Studio** (`/ad-studio`, `FindTrades.tsx` Top-3, `AdReport.tsx`, `adFairness.ts`, `adEngine.ts`) — *Completed Nov 30, 2026*
- [x] **AnyTrader AI Bot (`TradeBot`) & Hard Domain Gate** — *Locked & Verified*
- [x] **Core Stripe Escrow, Payment Ledger & Onboarding/Role Isolation** — *Verified across Tasks 4–12 & Slices 1B–2B*

---

## Master Audit Queue (23 Phases Across 4 Groups)

### Phase Group A — High-Impact Revenue, Leads & Dispatch Features
| # | Feature / Scope | Primary Files | Status |
|---|---|---|---|
| **A1** | **Quiet Period Off-Peak Flash Deals** | `TradesDashboard.tsx`, `src/lib/flashDeals.ts`, `src/server/flashDealsEngine.ts`, `src/server/createJobCommand.ts`, `src/server/stage1Commands.ts`, `PostJobWizard.tsx`, `PublicProfile.tsx`, `FindTrades.tsx`, `firestore.rules` | **COMPLETED (Nov 30, 2026)** |
| **A2** | **Instant Match Emergency Dispatch (End-to-End)** | `TradesDashboard.tsx`, `InstantMatchTraderAlert.tsx`, `GlobalInstantMatchOverlay.tsx`, `Layout.tsx`, `Profile.tsx`, `JobDetails.tsx`, `instantMatchWorker.ts`, `src/server/instantMatchEligibility.ts`, `server.ts` | **COMPLETED (Nov 30, 2026)** |
| **A3** | **Priority Offers (Exclusive Leads Add-on)** | `TradesDashboard.tsx`, `JobFeed.tsx`, `src/lib/unifiedJobMatching.ts`, `src/server/createJobCommand.ts`, `src/server/quoteCommands.ts`, `server.ts` | **COMPLETED (Nov 30, 2026)** |
| **A4** | **TradeOS Invoicing & Cash Flow Engine** | `FinancialDashboardWidget.tsx`, `src/server/invoiceCreation.ts`, `src/services/invoiceService.ts`, `src/components/ShareViewModal.tsx`, `src/utils/shareUtils.ts`, `firestore.rules` | **COMPLETED (Nov 30, 2026)** |
| **A5** | **AI Recommended Jobs & Background Match Notifications** | `TradesDashboard.tsx`, `TraderNotificationPreferencesModal.tsx`, `traderNotificationEngine.ts`, `unifiedJobMatching.ts`, `geminiServer.ts`, `AuthProvider.tsx`, `firestore.rules` | **COMPLETED (Nov 30, 2026)** |
| **A6** | **Incoming Direct Requests & 1-on-1 Invites** | `TradesDashboard.tsx`, `JobDetails.tsx`, `PublicProfile.tsx`, `PostJobWizard.tsx`, `src/lib/directRequests.ts`, `src/server/stage1Commands.ts`, `src/server/createJobCommand.ts`, `src/server/quoteCommands.ts`, `src/server/authorization.ts`, `firestore.rules` | **COMPLETED (Nov 30, 2026)** |

### Phase Group B — Daily Job Execution, Quotes & Scheduling Pages
| # | Feature / Scope | Primary Files | Status |
|---|---|---|---|
| **B7** | **Job Feed (`/job-feed`)** | `JobFeed.tsx`, `src/components/job-feed/QuickQuoteModal.tsx`, `src/lib/jobFeedHelpers.ts`, `matchingEngine.ts`, `unifiedJobMatching.ts` | **COMPLETED (Dec 1, 2026)** |
| **B8** | **My Quotes (`/my-quotes`) & Trade Jobs (`/trade-jobs`)** | `MyQuotes.tsx`, `TradeJobs.tsx`, `src/lib/quotesAndJobsHelpers.ts`, `src/server/quoteCommands.ts`, `src/App.tsx` | **COMPLETED (Dec 1, 2026)** |
| **B9** | **Availability Manager (`/availability`) & Trader Calendar (`/trader/calendar`)** | `Availability.tsx`, `TraderCalendar.tsx`, `TraderUpcomingAppointments.tsx`, `PublicProfile.tsx`, `src/lib/availabilityCalendarHelpers.ts`, `src/server/appointmentsEngine.ts`, `src/lib/unifiedJobMatching.ts`, `src/lib/publicProfileProjection.ts`, `firestore.rules`, `server.ts` | **COMPLETED (Dec 1, 2026)** |
| **B10** | **Recurring Service Contracts** | `src/lib/recurringContractsHelpers.ts`, `src/server/recurringContractsEngine.ts`, `src/server/stage1Commands.ts`, `server.ts`, `firestore.rules`, `src/services/recurringJobs.ts`, `src/components/profile/RecurringContractsCard.tsx`, `GrowthNotificationsCard.tsx`, `Profile.tsx`, `JobDetails.tsx`, `MyQuotes.tsx` | **COMPLETED (Dec 1, 2026)** |
| **B11** | **Materials Tracker & BOM One-Click Ordering** | `src/lib/bomMaterialsHelpers.ts`, `src/server/bomOrderLifecycle.ts`, `src/server/stage1Commands.ts`, `server.ts`, `src/services/bomMerchantService.ts`, `MaterialsTracker.tsx`, `BomOneClickOrderingModal.tsx`, `BomOrderStatusTracker.tsx`, `JobDetails.tsx` | **COMPLETED (Dec 1, 2026)** |

### Phase Group C — Trader Profile, Trust, Verification & Public Presence
| # | Feature / Scope | Primary Files | Status |
|---|---|---|---|
| **C12** | **Verification Center & Document Compliance Lifecycle** | `src/lib/verificationComplianceHelpers.ts`, `src/server/verificationLifecycle.ts`, `src/server/accountLifecycle.ts`, `src/server/slice1AccountCommands.ts`, `src/lib/trustBadges.ts`, `src/lib/traderCompliance.ts`, `TrustVerificationCard.tsx`, `DocumentComplianceReminderBanner.tsx`, `TraderDocumentViewerModal.tsx`, `Profile.tsx`, `AuthProvider.tsx`, `firestore.rules`, `server.ts` | **COMPLETED (Dec 2, 2026)** |
| **C13** | **Trader Video Credential Verification** | `src/lib/videoVerificationHelpers.ts`, `src/server/videoVerificationLifecycle.ts`, `src/server/adminControlCommands.ts`, `src/server/slice1AccountCommands.ts`, `src/lib/unifiedJobMatching.ts`, `src/lib/trustBadges.ts`, `TraderVideoVerificationCard.tsx`, `PublicProfile.tsx`, `AnyTraderAdmin.tsx`, `Profile.tsx`, `firestore.rules`, `server.ts` | **COMPLETED (Dec 2, 2026)** |
| **C14** | **Bio, Professional Badges, Specialist Skills, Services & Drag-and-Drop Portfolio + Cross-Card Badge Overhaul** | `src/lib/profileOfferingsAndBadges.ts`, `src/lib/badges.tsx`, `src/lib/publicProfileProjection.ts`, `src/server/accountLifecycle.ts`, `src/server/jobLifecycleCommands.ts`, `BioOfferingsCard.tsx`, `TraderIdentityCard.tsx`, `Profile.tsx`, `PublicProfile.tsx`, `FindTrades.tsx`, `JobDetails.tsx`, `QuoteComparisonModal.tsx`, `firestore.rules` | **COMPLETED (Dec 2, 2026)** |
| **C15** | **Standard Rates, Mini-Profile & Customer FAQs** | `src/lib/ratesAndFaqsHelpers.ts`, `src/lib/publicProfileProjection.ts`, `src/server/accountLifecycle.ts`, `RatesFaqsCard.tsx`, `Profile.tsx`, `PublicProfile.tsx`, `FindTrades.tsx`, `firestore.rules` | **COMPLETED (Dec 2, 2026)** |
| **C16** | **Public Trader Profile (`/profile/:id`) & Share Link** | `src/lib/publicProfileHelpers.ts`, `PublicProfile.tsx`, `SEO.tsx`, `ShareViewModal.tsx`, `shareUtils.ts`, `TradesDashboard.tsx`, `App.tsx` | **COMPLETED (Dec 2, 2026)** |
| **C17** | **AI Profile Optimizer / Profile Coach** | `src/lib/profileCoachHelpers.ts`, `AiProfileOptimizerSection.tsx`, `aiProfileOptimizationService.ts`, `searchOptimizationService.ts`, `geminiServer.ts`, `server.ts`, `TraderVideoVerificationCard.tsx`, `BioOfferingsCard.tsx`, `TrustVerificationCard.tsx`, `Profile.tsx` | **COMPLETED (Dec 2, 2026)** |

### Phase Group D — Growth Tools, Analytics & Secondary Features
| # | Feature / Scope | Primary Files | Status |
|---|---|---|---|
| **D18** | **Job Analytics (`/analytics`)** | `src/lib/jobAnalyticsHelpers.ts`, `Analytics.tsx` | **COMPLETED (Dec 2, 2026)** |
| **D19** | **Trader Monetization Banners & Partner Perks** | `src/lib/monetizationPerksHelpers.ts`, `TraderMonetizationBanners.tsx`, `PartnerPerks.tsx`, `BnplFinancingModal.tsx`, `TradesDashboard.tsx`, `server.ts` | **COMPLETED (Dec 2, 2026)** |
| **D20** | **Trader Outreach Agent (`/trader/outreach`)** | `src/lib/outreachAgentHelpers.ts`, `TraderOutreachAgent.tsx`, `src/server/outreachQueue.ts`, `geminiServer.ts`, `aiAgentEcosystemService.ts`, `App.tsx` | **COMPLETED (Dec 2, 2026)** |
| **D21** | **Subscription Tier Selector, Usage Quotas & Billing Manager (`/billing`)** | `src/lib/billingSubscriptionHelpers.ts`, `BillingManager.tsx`, `Profile.tsx`, `src/server/pricingCatalog.ts`, `server.ts` | **COMPLETED (Dec 2, 2026)** |
| **D22** | **Hybrid Offline Alerts, Quiet Hours & Notification Preferences** | `src/lib/notificationPreferencesHelpers.ts`, `OfflineAlertsCard.tsx`, `GrowthNotificationsCard.tsx`, `Notifications.tsx`, `TraderNotificationPreferencesModal.tsx`, `Profile.tsx`, `pushNotifications.ts`, `src/server/notificationEngine.ts`, `src/server/whatsappNotificationEngine.ts`, `server.ts` | **COMPLETED (Dec 3, 2026)** |
| **D23** | **Minor Profile Utilities & Account Settings** | `src/lib/profileUtilitiesHelpers.ts`, `src/services/biometricService.ts`, `src/components/profile/SupportTicketPanel.tsx`, `src/components/common/AppUpdateModal.tsx`, `Profile.tsx`, `TradesDashboard.tsx`, `BillingManager.tsx` | **COMPLETED (Dec 3, 2026) — 23/23 COMPLETE** |

---

## Detailed Audit & Fix Blueprint — Phase A1: Quiet Period Off-Peak Flash Deals

### Verified Bugs, Security Gaps & Missing Links Found

1. **CRITICAL — `firestore.rules` Field-Name Mismatch (`maxBookings` vs `maxClaims`) Breaks Sold-Out Caps**:
   - `TradesDashboard.tsx`, `PostJobWizard.tsx`, and `src/lib/flashDeals.ts` all store the capacity limit in **`maxClaims`**, while `firestore.rules` (lines 1534–1542) checks **`maxBookings`**.
   - Because `maxBookings` is absent (`0`), Firestore rejects the final homeowner claim that tries to transition `status` to `"sold_out"` with `PERMISSION_DENIED` (silently swallowed in `PostJobWizard.tsx`), AND allows unlimited claims beyond `maxClaims`.

2. **CRITICAL — Spoofable `claimedDeal` Payload & Non-Atomic Client-Side Claim Race Condition**:
   - `executeCreateJobCommand` (`src/server/createJobCommand.ts`) accepts `claimedDeal: z.record(z.any())` directly from the client without verifying the deal exists, belongs to `targetTradespersonId`, is active, is not expired, or has remaining capacity.
   - A malicious client can attach a fabricated 90%-off `claimedDeal` to any trader's direct job request.
   - Simultaneously, `PostJobWizard.tsx` increments `claimedCount` *after* job creation in a non-atomic client `getDoc` + `updateDoc`, so two concurrent homeowners claiming the last slot both succeed and oversell the trader's daily cap.
   - In addition, claiming via `PublicProfile.tsx` into an existing job (`inviteToJob`) never increments `claimedCount` at all.

3. **HIGH — Direct Client Writes to `flash_deals` Bypass Role, Status, Pricing & Spam Validation**:
   - `firestore.rules` allows any signed-in user (including homeowners, disabled traders, or traders with `acceptingNewWork: false`) to create `flash_deals` directly with arbitrary `rating: 5.0`, `discountPercentage` outside `5–70%`, negative/zero `originalPrice`, or unlimited spam deals.
   - `discountedPrice` is unrounded (`originalPrice * (1 - pct/100)`), and trader metadata (`traderName`, `rating`, `city`, `postcode`) is trusted from the client.

4. **HIGH — Daily Booking Limit Never Actually Resets Daily**:
   - UI promises *"bookings max per day"* and *"spots remaining today"*, yet there is no `claimResetDate` (`YYYY-MM-DD`) field or automatic daily rollover — once a deal sells out today, it stays stuck at `sold_out` on future days until the trader manually clicks `Reset Count`.

5. **HIGH — Competitor Slot-Draining Abuse (No Per-Homeowner Claim Cooldown)**:
   - A single homeowner or rival account can repeatedly claim the same deal and exhaust all 5 slots in seconds.

6. **MEDIUM — Broken `isDealActive` / `isDealPaused` & `expiresAt` Handling**:
   - `isDealActive(deal)` returns `true` for `status: "paused_account_deleted"`, `status: "expired"`, or `revokedByAdmin: true`, and ignores `expiresAt`.
   - `FindTrades.tsx` shows deals from disabled/paused traders or expired deals without filtering them out.
   - `PublicProfile.tsx` queries only `status == "active"`, so sold-out deals disappear instead of showing the intended grayed-out Sold Out state.

7. **MEDIUM — Trader Dashboard UX Bugs**:
   - Clicking `+3 Slots` or `+5 Slots` on an **Unlimited** deal (`maxClaims: null`) accidentally shrinks it to a cap of `3` or `5`.
   - Traders cannot **edit** an existing deal's service, discount %, schedule, description, typical price, or optional expiry date (only capacity limit).
   - No optional **expiry date** picker in the builder even though `DealCountdownBadge` already supports real `expiresAt` countdowns.
   - Clicking **Create Flash Deal** silently switches the schedule to `"All Week"` while initial state is `"Tuesday"`.

---

### Proposed End-to-End Fix Plan for Phase A1

1. **Create Server-Authoritative Flash Deals Engine (`src/server/flashDealsEngine.ts` + Express routes in `server.ts`)**:
   - `POST /api/flash-deals` (`createFlashDealCommand`): verifies authenticated active trade provider (`!isDisabled`, `acceptingNewWork !== false`), enforces max 5 active deals per trader, validates `discountPercentage` (`5–70%`), positive `originalPrice` (computing rounded `discountedPrice`), valid schedule option, optional future `expiresAt`, and stamps authoritative trader snapshot (`traderName`, `traderBusinessName`, `traderAvatarUrl`, `rating`, `totalReviews`, `city`, `postcode`, `category`, `claimResetDate`).
   - `PATCH /api/flash-deals/:dealId` (`updateFlashDealCommand`): owner/admin-only transactional edits for full deal details, pause/resume, reset daily claims, add slots (hiding/rejecting `+3/+5` on unlimited deals cleanly), or update capacity.
   - `DELETE /api/flash-deals/:dealId` (`deleteFlashDealCommand`): owner/admin-only clean deletion.
   - `claimFlashDealInTransaction(...)`: shared transactional helper invoked **inside `executeCreateJobCommand`** whenever a job carries `claimedDeal.id` (and available as `POST /api/flash-deals/:dealId/claim` if needed).
     - Reads `flash_deals/{dealId}` + `flash_deal_claims/{dealId}__{homeownerUid}__{todayUtc}` inside the Firestore transaction **before** writing the job.
     - Automatically rolls over `claimedCount = 0` and restores `status = "active"` if `claimResetDate !== todayUtc` (real daily booking limit!).
     - Verifies deal is active, not paused/revoked/expired, belongs to `targetTradespersonId`, has remaining capacity, and homeowner has not already claimed this same deal today (anti-slot-draining).
     - Atomically increments `claimedCount`, transitions `status` to `"sold_out"` when `claimedCount >= maxClaims`, records the per-homeowner daily claim receipt, and **replaces the client's `claimedDeal` object on the job with the server-verified canonical deal snapshot** (zero price/discount spoofing!).

2. **Harden `firestore.rules` (Deploy via `fax.DeployRules`)**:
   - Lock `flash_deals` client `create`, `update`, and `delete` (or strictly fix `maxClaims` + lock client mutations to server-authoritative API routes while keeping `allow read: if true` for public discovery). Locking `flash_deals` client writes to `false` (Admin SDK server-only via the new Express endpoints) eliminates ALL direct-write spoofing, role bypasses, and client race conditions in one stroke!
   - Keep `flash_deal_claims` strictly server-only (covered by default deny).

3. **Upgrade `src/lib/flashDeals.ts`**:
   - Add `getEffectiveDailyClaimCount(deal, nowMs)` so UI immediately reflects a fresh `0` count on a new UTC day even before the first claim writes back.
   - Tighten `isDealActive(deal, nowMs)` and `isDealPaused(deal)` to require `status === "active"`, reject `paused_account_deleted` / `revokedByAdmin` / `isActive === false`, and check `expiresAt > nowMs`.
   - Export `isDealExpired(deal, nowMs)`.

4. **Upgrade Trader & Homeowner UI (`TradesDashboard.tsx`, `PostJobWizard.tsx`, `FindTrades.tsx`, `PublicProfile.tsx`)**:
   - `TradesDashboard.tsx`: wire Create / Edit / Pause / Resume / Add Slots / Reset Count / Delete through the new server endpoints; add full **Edit Deal** form + optional **Offer Expiry Date** picker; hide `+3/+5 Slots` on Unlimited deals (show "Convert to Limited Cap" inside Edit instead); display clear daily-cap reset info.
   - `PostJobWizard.tsx`: remove the broken non-atomic client `updateDoc(dealRef, ...)` block (since `POST /api/jobs` now atomically claims and verifies the deal inside the job-creation transaction!) and surface clear error toasts if a deal just sold out or was already claimed today.
   - `FindTrades.tsx` & `PublicProfile.tsx`: filter out expired/revoked/disabled-trader deals cleanly, show today's live reset capacity via `getEffectiveDailyClaimCount`, and query `status in ["active", "sold_out"]` on `PublicProfile.tsx` so sold-out deals properly display their grayed-out state rather than vanishing.

5. **Unit & Regression Tests + Live Verification**:
   - Add `/tests/unit/flashDealsHardening.test.ts` testing: role/disabled-trader rejection, discount/price validation & rounding, max-5-active-deals cap, atomic last-slot race defense, `claimedDeal` price-spoofing rejection inside `executeCreateJobCommand`, automatic next-day daily-cap rollover, same-day duplicate-claim anti-draining, and `firestore.rules` write lock.
   - Run full relevant regression tests, deploy `firestore.rules`, co-execute `compile_applet` + `lint_applet`, and update `DEVELOPMENT.md` + mark Phase A1 `[x]` in this plan.

---

## Completed Summary — Phase A2: Instant Match Emergency Dispatch (Nov 30, 2026)
- Mounted app-wide AnyTrader `<GlobalInstantMatchOverlay />` inside `Layout.tsx` (excluding AnyRoller routes) and removed the dashboard-only listener so active traders receive 60-second emergency dispatches on every AnyTrader page.
- Upgraded `InstantMatchTraderAlert.tsx` with real distance, outward postcode area, category, description, preset rate reminders, sound + haptic alerts, dynamic countdown arc, single-fire expiry handling, and double-tap button locking (removing hardcoded `"0.8 miles away"`, `"123 Maple Street"`, and `"Burst Pipe"` placeholders).
- Added server-authoritative `POST /api/instant-match/settings` (`updateInstantMatchSettingsCommand`) wired to `TradesDashboard.tsx` (with inline Edit Rates gear + `£0` call-out support) and `Profile.tsx` (fixing stale `instantMatchPricing.enabled` overwrite), syncing `users` + `public_profiles` atomically.
- Hardened `instantMatchEligibility.ts`, `instantMatchWorker.ts`, and `server.ts`: strict opt-in (`imRequireOptIn: true`), self-match/self-accept block, cryptographic arrival PIN (`crypto.randomInt`), stamping agreed `instantMatchPricing` + `isInstantMatchAccepted: true` on accept, halting dispatch on cancelled/closed jobs, and notifying homeowners on automatic refund expiry.
- Fixed `JobDetails.tsx` so the Homeowner Live Instant Match Radar Banner renders on `"open"` jobs with live `instant_matches` attempt count, matched preset rates summary, and automatic refund status banner. Verified with `tests/unit/instantMatchHardening.test.ts` (8/8 passing; 53/53 across all 6 Instant Match & matching suites).

---

## Completed Summary — Phase A3: Priority Offers (Exclusive Leads Add-on) (Nov 30, 2026)
- Added canonical `computeExclusiveUntilIso(globalConfig, nowMs)` in `src/lib/unifiedJobMatching.ts` (respecting `paywallEnabled`, `paidAddons.exclusiveLeads.enabled`, and clamped `5..120m` early-access window, defaulting to 30m) and wired `executeCreateJobCommand` (`src/server/createJobCommand.ts`) to stamp server-authoritative `exclusiveUntil` onto newly created standard public broadcast jobs and their `public_job_cards/{jobId}` projections (while keeping emergency jobs, direct 1-to-1 invites, and derived system jobs exempt so emergencies are never delayed).
- Unified `hasExclusiveLeadAccess(trader, nowMs)` across UI and server to strictly require an active paid `hasExclusiveAddon: true`, `isExclusiveActive !== false`, healthy `exclusiveSubscriptionStatus` (blocking `canceled`/`unpaid`/`incomplete_expired`), and unexpired `exclusiveSubscriptionPeriodEnd` — removing the broken non-addon Pro/Gold/Enterprise and phantom `priorityOffersEnabled` UI bypasses.
- Hardened both `src/server/quoteCommands.ts` and `server.ts` quote pre-checks to respect `paidAddons.exclusiveLeads.enabled !== false`, enforce `hasExclusiveLeadAccess` (blocking paused/cancelled/expired subscribers), align daily slot resets to UTC, and remove legacy `"Fast Pass members"` copy.
- Fixed `TradesDashboard.tsx` to display the real server-authoritative price (`£29` / admin config override instead of misleading `£19` Enterprise claim), dynamic early-access minutes, feature-flag hiding when disabled, subscription health validation, and dual sync of `isExclusiveActive` to `users` + `public_profiles`; upgraded `JobFeed.tsx` to use `parseTimestampToMs` and respect `paidAddons.exclusiveLeads.enabled`.
- Verified with `/tests/unit/priorityOffersHardening.test.ts` (12/12 passing; 106/106 across all 6 job, quote, matching, and subscription regression suites).

---

## Completed Summary — Phase A4: TradeOS Invoicing & Cash Flow Engine (Nov 30, 2026)
- Hardened `createManualInvoiceCommand` (`src/server/invoiceCreation.ts`) to require an active trade-provider account (blocking consumers and suspended/disabled traders), validate ISO calendar `dueDate`, stamp canonical `invoiceNumber`, `source: "manual"`, `tradespersonId`, 48-char cryptographic `shareToken`, `totalAmount`, optional `notes`, and verified Pro bank details.
- Added server-authoritative manual invoice lifecycle commands & Express endpoints (`PATCH /api/invoices/:invoiceId/status`, `DELETE /api/invoices/:invoiceId`, and timing-safe capability-token `GET /api/invoices/shared/:invoiceId?token=...`), allowing tradespeople to record offline payment (`bank_transfer`/`cash`/`card`), revert accidental paid marks, void unpaid invoices, or delete unpaid/void manual invoices while **strictly blocking** any manual payment override or deletion on job-linked escrow invoices (`jobId` / `INV_*`) or paid audit records.
- Hardened `/invoices/{id}` in `firestore.rules` (deployed live via `fax.DeployRules`) to lock `shareToken`, `jobId`, `source`, `invoiceNumber`, `paidAt`, and `voidedAt` on update and block client deletion of paid or job-linked invoices.
- Fixed broken Strategy 1 WhatsApp share links for standalone invoices by passing `?token=<shareToken>` in `shareUtils.ts` and rendering sanitized itemized line items, VAT summary, status badge, due date, and Pro bank details inside `ShareViewModal.tsx`.
- Upgraded `downloadInvoicePDF` (`src/services/invoiceService.ts`) to export itemized manual invoices accurately with original invoice dates, and upgraded `FinancialDashboardWidget.tsx` with newest-first sorting, status filter tabs, overdue badges, job-invoice schema normalization (`jobTitle`/`homeownerName`), ex-VAT UK tax reserve math, PDF download, due-date & notes inputs, and inline Mark Paid / Void / Delete controls.
- Verified with `/tests/unit/tradeOsInvoicingHardening.test.ts` (7/7 passing; 63/63 across all 5 AnyTrader invoicing, tax, escrow, and security-rules suites).

---

## Completed Summary — Phase A5: AI Recommended Jobs & Background Match Notifications (Nov 30, 2026)
- Added owner/admin-only `/users/{userId}/recommendations/{recId}` rule in `firestore.rules` (deployed live via `fax.DeployRules`), fixing the live `PERMISSION_DENIED` crash when `TradesDashboard.tsx` checked the 24-hour recommendations cache on mount before loading `public_job_cards`.
- Fixed a critical inverted boolean predicate in `evaluateCertificationEligibility` (`src/lib/unifiedJobMatching.ts`) that previously inverted `explicitJobCerts.filter(...)` and allowed uncertified traders to pass explicit regulated certification gates.
- Unified eligibility filtering via `filterEligibleRecommendedJobs` in `src/services/traderNotificationEngine.ts` (excluding 5-quote-capped jobs, already-quoted jobs, direct 1-to-1 jobs targeted at other traders, self-posted jobs, uncertified regulated jobs, and active exclusive-window jobs when Priority Offers is enabled) and applied it consistently to both cached and fresh recommendations in `TradesDashboard.tsx`.
- Hardened `checkAndNotifyTraderMatches` with an in-memory per-UID concurrency lock (`inFlightChecksByUid`), 60-second client cooldown, persisted + in-session emergency job deduplication (`notifiedEmergencyJobIds`, eliminating repeated tab-focus emergency notification spam), dual-role trade-provider support (`isTradeProviderAccount` + `AuthProvider.tsx`), ms-normalized `postedDate` sorting, and real `soundEnabled` silencing.
- Upgraded `TraderNotificationPreferencesModal.tsx` to re-sync state on open/profile updates, preserve `lastNotifiedAt` & `notifiedEmergencyJobIds` on save, wire a real **Alert Sound & Vibration** toggle, use unified `extractTraderCategories`, route test alerts to `/job-feed`, and trigger live recommendation refresh on radius updates.
- Fixed `getRecommendedJobs` in `src/services/geminiServer.ts` to pass `postcodeArea`/`city`/`distanceMiles` and safe timestamp parsing instead of `Postcode: undefined`, and stabilized `TradesDashboard.tsx` effect dependencies so background `lastNotifiedAt` updates never re-trigger Gemini loops.
- Verified with `/tests/unit/aiRecommendationsAndAlertsHardening.test.ts` (8/8 passing; 61/61 across all 5 matching, alerts, Priority Offers, Instant Match, and security-rules regression suites).

---

## Completed Summary — Phase A6: Incoming Direct Requests & 1-on-1 Invites (Nov 30, 2026) — *Group A Complete!*
- Hardened `firestore.rules` (deployed live via `fax.DeployRules`) to split `isJobAssignedTradesperson` vs `isJobInvitedTradesperson` (including `request.auth.uid in jobData.get('invitedTraderIds', [])`), restoring read/list access for secondary invited traders, restricting operational job updates strictly to assigned traders, and protecting `invitedTraderIds`, `declinedTraderIds`, and `declinedInvites` from direct client forgery.
- Added `/src/lib/directRequests.ts` (`mergeAndSortDirectRequests`, `isTraderInvitedToJob`, `hasTraderDeclinedJob`, `isExclusiveDirectJob`, `DECLINE_INVITE_REASONS`) and upgraded `TradesDashboard.tsx` to subscribe to both `targetTradespersonId` and `invitedTraderIds` (via automatic single-field array-contains index), exclude declined/closed/self-posted jobs, distinguish unquoted pending requests from already-quoted requests, and provide an inline **Decline** flow with reason & note.
- Added server-authoritative `POST /api/jobs/:jobId/decline-invite` (`executeDeclineJobInviteCommand`) and `POST /api/jobs/:jobId/open-to-public` (`executeOpenDirectJobToPublicCommand`) in `src/server/stage1Commands.ts` + `server.ts`, and hardened `executeInviteTraderToJobCommand` to preserve multi-invites and reject disabled, unavailable (`acceptingNewWork: false`), or previously declined traders.
- Hardened `createJobCommand.ts` (blocking self-targeting and stamping canonical `invitedTraderIds: [targetTradespersonId]`), `quoteCommands.ts` (allowing secondary `invitedTraderIds` to quote with the 5-quote exemption while blocking uninvited and declined traders), and `authorization.ts` (`assertCanAccessJob` now protects open private/direct jobs from uninvited third parties while honoring `invitedTraderIds`).
- Fixed `PublicProfile.tsx` (`inviteToJob` now runs `/api/jobs/:jobId/invite-trader` BEFORE writing chat messages, removes misleading Flash Deal copy on standard invites, increments `unreadCounts[id]`, and guards self-invites/unavailable traders), fixed `PostJobWizard.tsx` (passing `{ jobId: currentJobId }` to `sendNotification` so H3-A server authorization succeeds), and upgraded `JobDetails.tsx` with multi-invite recognition, private direct-request guard, trader decline UI, and a homeowner **"Invited Tradesperson Declined"** banner with 1-tap **"Open to All Local Traders"**.
- Verified with `/tests/unit/directRequestsAndInvitesHardening.test.ts` (8/8 passing; 111/111 across all 7 direct-invite, job creation, quote, Flash Deals, and adversarial security regression suites).

---

## Completed Summary — Phase B7: Job Feed (`/job-feed`) & Quick Quote Modal (Dec 1, 2026)
- Added `/src/lib/jobFeedHelpers.ts` providing pure, tested helpers for ISO/Timestamp parsing (`getJobPostedTimestampMs`), active quote filtering (`isActiveTraderQuote`), boost expiry checks (`isJobBoostActive`), canonical Firestore query category expansion (`resolveQueryCategoriesForTrader`), unified urgency/price/saved-filter evaluation (`matchesUrgencySelection`, `matchesPriceSelection`, `matchesSavedFilter`), AI natural-language urgency mapping (`mapAiUrgencyToFilter`), clean UI formatting (`formatUrgencyLabel`, `formatJobBudgetRange`), feed sorting (`sortJobFeedItems`), and penny-accurate milestone splitting (`buildQuickQuoteMilestones`).
- Fixed the critical React Rules of Hooks crash in `src/components/job-feed/QuickQuoteModal.tsx` by moving all hooks above the conditional `if (!isOpen || !job) return null;`, resetting form state cleanly on job switch, ignoring withdrawn/rejected quotes when detecting `existingQuoteId` (preventing `409 Conflict` on re-quote), adding live `pricingType` and `quoteScope` selectors, penny-exact milestones, pending-verification and self-job guards, and invited-trader 5-quote exemption.
- Hardened `src/components/JobFeed.tsx`: fixed the broken 1-arg `onQuoteSubmitted` callback (now 2-arg `(jobId, submittedQuote)`), unified dual-role & business trader visibility via `isTradeProviderAccount(profile)`, fixed ISO-date sorting/Lead-Locked/Posted-date parsing (eliminating `NaN`m and `Date.now()` fallbacks), unpinned expired boosts, expanded trader trade synonyms to canonical Firestore categories (with safe `>10` fallback), enforced UID-only direct-job isolation (`isTraderInvitedToJob`), added regulated certification gating in Strict `"Best Match Only"` mode while preserving owner-locked Strict vs Relaxed behavior, wired `handleAiSearch` urgency + keywords, honored `distanceFilter` and `"this_month"` in Saved Filters, gated `"Priority Access"` badges on `isExclusiveFeatureEnabled`, guarded nullable titles/descriptions and invalid `jobDate`, and replaced `"£0 - £0"` / raw snake_case urgency labels with clean formatting.
- Verified with `/tests/unit/jobFeedAndQuickQuoteHardening.test.ts` (17/17 passing; 53/53 across all 5 matching, Priority Offers, AI alerts, direct invites, and Job Feed suites).

---

## Completed Summary — Phase B8: My Quotes (`/my-quotes`) & Trade Jobs (`/trade-jobs`) (Dec 1, 2026)
- Added `/src/lib/quotesAndJobsHelpers.ts` providing pure, tested normalization, filtering, sorting, formatting, and assigned-job banner helpers (`normalizeQuoteRecord`, `matchesQuoteFilterTab`, `getQuoteStatusDisplay`, `sortQuotesByNewest`, `formatQuoteTimestampGb`, `formatQuoteIsoDate`, `matchesTradeJobFilterTab`, `mergeAndSortAssignedTradeJobs`, `formatRelativeTimeSafe`, `getTradeJobHeaderBanner`).
- Hardened `/src/server/quoteCommands.ts`: stamped `jobTitle` and `jobCategory` onto quotes during `CreateQuote` (so `MyQuotes` always shows the real job title even after a job is awarded to another trader and becomes private), synchronized `public_job_cards/{jobId}` (`quoteCount` & `status`) and reopened `"quoted"` -> `"open"` when `quoteCount` hits `0` across `WithdrawQuote`, `DeleteQuote`, and `RejectQuote` (fixing 5-capped jobs getting permanently stuck hidden from the Job Feed), and upgraded `AcceptQuote` arrival PIN generation from `Math.random()` to `crypto.randomInt(1000, 10000)`.
- Guarded `/my-quotes` behind `<RoleRoute allowed="trader">` in `src/App.tsx` (matching `/trade-jobs`).
- Upgraded `src/components/MyQuotes.tsx`: added resilient unordered fallback on the `collectionGroup("quotes")` listener, derived missing `jobId` from parent doc ref, kept `"requoted"` and `"submitted"` quotes visible inside the `"Pending"` tab with clear `"Revised Quote"` badges, added highlighted `"Action Needed • Homeowner Requested Revised Quote"` and homeowner rejection-reason panels, fixed ISO date formatting across cards and Google Sheets export (with error/success toasts), linked empty-state CTA to `/job-feed`, bounded live parent job listeners to 30 recent jobs, and moved Withdraw/Delete controls into dedicated non-overlapping action buttons.
- Upgraded `src/components/TradeJobs.tsx`: merged both `acceptedTradespersonId` (with resilient fallback) and `assignedTraderId` queries, added live counts across `"Active"`, `"Completed"`, `"Disputed / Cancelled"`, and `"All"` tabs so disputed/cancelled assignments are never hidden, replaced broken copy-pasted `"Standard Job Opportunity"` / `"Open For Quotes"` banners with truthful assigned-job banners (including `"Action Required • Confirm Start Date"` and `"Dispute Open"`), and surfaced agreed amounts, escrow status badges, scheduled dates, and safe relative timestamps.
- Verified with `/tests/unit/myQuotesAndTradeJobsHardening.test.ts` (10/10 passing; 97/97 across all 7 quote command, AcceptQuote, lifecycle, and Job Feed regression suites).

---

## Completed Summary — Phase B9: Availability Manager (`/availability`) & Trader Calendar (`/trader/calendar`) (Dec 1, 2026)
- Added `/src/lib/availabilityCalendarHelpers.ts` providing pure, tested calendar date parsing (`parseCalendarDateSafe`, `toLocalDateKey`, `formatCalendarDateSafe`), standard hours validation (`validateWeeklyAvailabilityHours`), off-day-aware day resolution (`resolveCalendarDayStatus`, `buildNextDateOverrides`), dual-query job merging (`mergeCalendarTradeJobs`), truthful job date/time extraction, fixed date-range appointment filtering (`filterAppointmentsForDateRange`), real schedule gap insights (`computeRealScheduleInsights`), and RFC 5545 `.ics` export with injection escaping (`buildIcsCalendarExport`).
- Fixed `isTraderCalendarAvailableForDate` (`src/lib/unifiedJobMatching.ts`) to recognize `Availability.tsx`'s `{ active: false }` weekly off-days across Job Feed, AI Recommendations, and ProMatchmakerModal.
- Added `dateOverrides` (owner-writable) and `appointmentSettings` (strictly server-only) to `PUBLIC_PROFILE_ALLOWED_KEYS` (`src/lib/publicProfileProjection.ts`) and `firestore.rules` (deployed live via `fax.DeployRules`), and locked `/appointments/{appointmentId}` client `create`/`update`/`delete` to Admin SDK/admin so customers cannot self-confirm or tamper with booking prices.
- Created server-authoritative `/src/server/appointmentsEngine.ts` and mounted `POST /api/appointments`, `PATCH /api/appointments/:appointmentId/status`, and `PUT /api/appointments/settings` in `server.ts`, plus synced `appointmentSettings` to `public_profiles/{userId}` on Stripe fulfillment/subscription lifecycle events and synced `dateOverrides` to `public_profiles/{traderId}` in `src/server/jobLifecycleCommands.ts` during booking confirmations and reschedules.
- Upgraded `Availability.tsx` (`?tab=` deep linking, dual `acceptedTradespersonId` + `assignedTraderId` job listeners, resilient `appointments` fallback, standard Day Off distinction & override support, working-hours validation, dual `users` + `public_profiles` `dateOverrides` sync, server-authoritative Confirm/Decline/Cancel, and Bookable Services Catalog manager), `TraderCalendar.tsx` (fixed broken `assignedTradespersonId` query, fixed `"Today"` appointment range bug, replaced fake hardcoded London mock AI sidebar & fake Apple/Outlook toggles with real live Schedule Gap insights and real `.ics` calendar export, added Unscheduled Active Jobs section & clickable `/job/:id` links), `TraderUpcomingAppointments.tsx`, and `PublicProfile.tsx` booking flow.
- Verified with `/tests/unit/availabilityAndCalendarHardening.test.ts` (13/13 passing; 113/113 across all 7 availability, matching, projection, subscription, and lifecycle regression suites).

---

## Completed Summary — Phase B10 & Phase B11 (Dec 1, 2026) — *Group B Complete!*
- **Phase B10 (Recurring Service Contracts)**: Locked `/recurring_schedules/{scheduleId}` in `firestore.rules` (deployed live), added server-authoritative `POST /api/recurring-schedules` & `PATCH /api/recurring-schedules/:scheduleId/status` (`src/server/recurringContractsEngine.ts`), hardened `executeGenerateRecurringJobCommand` with cryptographic PINs and zero-drift cadence anchoring, and extracted `RecurringContractsCard` so both homeowners and traders can manage proposals cleanly. Verified 12/12 tests (58/58 across 5 suites).
- **Phase B11 (Materials Tracker & BOM One-Click Ordering)**: Hardened `executeCreateBomOrderCommand` with server-side itemized basket total verification, capped discounts/affiliate rates, idempotency replay protection, cryptographic IDs/barcodes, and atomic server-side Property Passport sync; added `PATCH /api/bom/orders/:orderId/status` (`src/server/bomOrderLifecycle.ts`); fixed TDZ crash, external QR leak, missing auth headers, and fake courier details across `MaterialsTracker.tsx`, `BomOrderStatusTracker.tsx`, `BomOneClickOrderingModal.tsx`, and `JobDetails.tsx`. Verified 14/14 tests (61/61 across 5 suites).

---

## Completed Summary — Phase C12: Verification Center & Document Compliance Lifecycle (Dec 2, 2026)
- Added `/src/lib/verificationComplianceHelpers.ts` providing end-of-day UTC expiry evaluation (`parseExpiryEndOfDayMs`), future expiry validation (today..+15y), file validation (<=15MB + safe MIME/ext), deduplicated base + trade + subcategory checklists (`getRequiredVerificationChecklist`), renewal eligibility (`canDocumentBeUploadedOrRenewed`), authoritative credential flag derivation (`deriveVerifiedCredentialFlags`), and health summaries (`summarizeTraderDocumentHealth`).
- Added server-authoritative `POST /api/account/verification-docs` (`src/server/verificationLifecycle.ts`, mounted in `server.ts`) enforcing non-anonymous auth, Firebase Storage URL & owner-scoped `storagePath` checks, valid expiry & UK GDPR consent, forced `status: "pending"` (blocking self-approval), pre-expiry status preservation vs `unverified`/`rejected`/`expired` -> `pending` promotion, `public_profiles` sync, and `audit_logs`.
- Locked `users/{userId}` `verificationDocs` & `verificationStatus` for ALL AnyTrader owners in `firestore.rules` (deployed live via `fax.DeployRules`) while strictly preserving AnyRoller `driver`/`fleet_driver` compliance uploads untouched.
- Hardened `reviewTraderVerificationDocument` (`accountLifecycle.ts`), `executeSyncExpiredVerificationDocsCommand` (`slice1AccountCommands.ts`), `evaluateTraderDocumentCompliance` (`traderCompliance.ts`), and `AuthProvider.tsx` to block approving already-expired docs, synchronize `publicLiabilityVerified`/`insuranceVerified`/`isGasSafeRegistered`/`isNiceicApproved`/`idVerified` across `users` and `public_profiles` on approval & expiry, link notifications to `/profile#verification`, and exclude expired docs from grace compliance.
- Overhauled `trustBadges.ts` and `TraderDocumentViewerModal.tsx`: eliminated all fake `role === "tradesperson"` auto-approvals, stock Unsplash/Mixkit URLs, fabricated policy numbers/dates, and raw photo ID URL leaks (enforcing UK GDPR privacy-protected verification records), and fixed the React Rules of Hooks crash in `TraderDocumentViewerModal.tsx`.
- Upgraded `TrustVerificationCard.tsx`, `Profile.tsx`, and `DocumentComplianceReminderBanner.tsx` with deduplicated checklists, 4-box compliance health summary, renewal uploads for expired/expiring-soon certs, optional Policy/Registration # capture, owner-only file preview, expired/expiring-soon banners, and zero `placehold.co` simulation.
- Verified with `/tests/unit/verificationCenterHardening.test.ts` (17/17 passing; 44/44 across all 4 verification, onboarding, account, and anti-mod suites).

---

## Completed Summary — Phase C13: Trader Video Credential Verification (Dec 2, 2026)
- Added `/src/lib/videoVerificationHelpers.ts` providing codec-aware MIME normalization (`normalizeVideoMimeType`), matching file extension resolution (`resolveVideoFileExtension`, fixing WebM-labelled-as-MP4 Safari playback failures), <=50MB safe video validation (`validateVerificationVideoFile`), owner-scoped storage path checks (`isValidVideoStoragePath`), canonical status resolution (`getEffectiveVideoVerificationStatus` / `isCanonicalTraderVideoVerified`), active Video Pro subscription checks (`hasActiveVideoProSubscription`), and public showcase gating (`isPublicVideoShowcaseVisible`).
- Added server-authoritative `POST /api/account/video-verification` (`src/server/videoVerificationLifecycle.ts`, mounted in `server.ts`) rejecting anonymous/disabled callers, untrusted URLs, cross-user storage paths, and self-verification payloads; forcing `videoVerificationStatus: "pending"` / `videoVerified: false` / `isVideoVerified: false`; immediately retracting stale `public_profiles/{uid}.videoVerificationUrl` on re-upload until Admin re-approves; and writing `audit_logs`.
- Locked `videoVerificationUrl`, `videoVerificationTimestamp`, and `videoVerificationStatus` on `users/{userId}` in `firestore.rules` (deployed live via `fax.DeployRules`).
- Fixed `executeAdminVideoVerificationCommand` (`src/server/adminControlCommands.ts`) to sync BOTH `videoVerified` and `isVideoVerified` across `users` and `public_profiles`, clear `videoVerificationRejectionReason` on approval, retract `public_profiles.videoVerificationUrl: null` on rejection, and use collision-free notification/audit document IDs; hardened `executeRemoveVideoVerificationCommand` (`slice1AccountCommands.ts`) to clear all video metadata and emit `audit_logs`.
- Aligned `unifiedJobMatching.ts` (`isTraderVideoVerified`) and `trustBadges.ts` with canonical status so rejected/pending videos never inherit stale verified flags; gated `PublicProfile.tsx` with `isPublicVideoShowcaseVisible(profile)` so only genuinely verified videos appear publicly.
- Overhauled `TraderVideoVerificationCard.tsx` (server-authoritative upload, real WebM/MP4/MOV MIME & extension, 50MB + 60s duration check, `URL.revokeObjectURL` leak cleanup, `getApiUrl`, `safeExternalUrl`, `onSnapshot` error handler, clear Rejected banner with Admin note + immediate Re-upload/Replace controls, accurate Video Pro entitlement & feature-flag gating) and added optional Admin rejection-note input in `AnyTraderAdmin.tsx`.
- Verified with `/tests/unit/videoVerificationHardening.test.ts` (10/10 passing; 54/54 across all 5 verification, video, onboarding, account, and anti-mod suites).

---

## Completed Summary — Phase C14: Bio, Professional Badges, Specialist Skills, Services, Portfolio & Cross-Card Badge Integrity (Dec 2, 2026)
- Added `/src/lib/profileOfferingsAndBadges.ts` as the single canonical source of truth separating **Self-Selectable Service Guarantees** (`no_call_out`, `emergency_24_7`, `free_estimates`, `guaranteed_work`, `local_business`, `senior_discount`) from **Server-Awarded Verification & Activity Badges** (`id_verified`, `fully_insured`, `community_hero`, `video_verified`, `top_rated`, `fast_responder`, `milestone_10`, `milestone_50`, `auditioned_pro`, `vetted_pro`, `verified_pro`, `guarantee_1k`, `guarantee_500`, `founding_member`, `local_favorite`), with anti-spoofing sanitizers (`sanitizeSelectableProfessionalBadges`, `sanitizeSearchFeedBadges`, `resolveTraderCardBadges`), canonical truthful metrics (`getCanonicalRating`, `getCanonicalReviewCount`, `getCanonicalResponseRate`, `getCanonicalCompletedJobsCount`, `getCanonicalTrustScore`, `getMemberSinceYear`), offerings normalization (`normalizeOfferingsList` dedupe + `#` strip + max 15), and safe portfolio validation (`validatePortfolioImageFile` blocking SVG XSS & >10MB + `dedupePortfolioUrls` max 20).
- Updated `/src/lib/badges.tsx` so `getTraderBadges` reads canonical server facts (adding `Video Verified` and `Fully Insured` badges without fake triggers), exported `resolveBadgeChipForCard` for consistent Search Feed card chips, and tightened `BadgeOverlay` border/contrast styling.
- Hardened `/src/lib/publicProfileProjection.ts`, `/src/server/accountLifecycle.ts`, `/src/server/jobLifecycleCommands.ts`, and `/firestore.rules` (deployed live via `fax.DeployRules`): allowed sanitized owner-writable `professionalBadges` (max 6, guarantee IDs only) and `searchFeedBadges` (max 4, bounded allowlist) on `users` and `public_profiles`; locked server-earned badge fields (`idVerified`, `boostedEmergencyJobsDone`, `isFoundingMember`, `isLocalFavorite`, `acceptanceRate`, `completedJobs`, `jobsCompleted`, `videoVerificationUrl`, `badges`) as strictly server-only; and synced `boostedEmergencyJobsDone` + `completedJobsCount` to `public_profiles` on job completion so `Community Hero` renders publicly.
- Upgraded `BioOfferingsCard.tsx` and `Profile.tsx`: separated clickable Service Guarantees from read-only Awarded/Locked verification & activity badges, fixed the Edit Profile modal silently dropping badge changes (while preserving `delete finalData.badges;` security defense), enabled multi-file validated portfolio uploads (removing anonymous `placehold.co` fakes, capping at 20 with counter/rollback/public sync), fixed drag-and-drop reorder bounds & `public_profiles` sync, and fixed `handleSaveServices`, `handleRemoveTradeOrSkill`, and `handleRemoveTag` to sync to `public_profiles` for ALL tradespeople (`roleView.shouldSyncPublicProfile`).
- Overhauled badge & metric truthfulness across EVERY profile card:
  - `TraderIdentityCard.tsx`: removed hardcoded fake `"Top Rated — 5.0"` card and fake `"5.0"`/`"100%"`/`"95"` fallbacks, moved `BadgeOverlay` outside avatar `overflow-hidden`, and fixed ISO `createdAt` year parsing.
  - `PublicProfile.tsx`: rendered BOTH earned badges AND selectable guarantees, fixed icon/color lookup, and removed fake `"100%"` / `"95"` fallbacks.
  - `FindTrades.tsx`: wired dead `searchFeedBadgeObjects` onto the front of Search Cards (max 4 curated chips), synchronized flipped INFO card and expanded Preview Sheet with canonical `earnedBadges` + `selectableGuarantees`, and removed fake `"5.0"`, `"95"`, `"100%"`, and `"Verified AnyTrader Member"` fallbacks for unverified/new traders.
  - `JobDetails.tsx` & `QuoteComparisonModal.tsx`: moved `BadgeOverlay` outside avatar `overflow-hidden`, removed fake `"5.0"` rating for 0-review traders, and gated `"Video Verified"` with `isCanonicalTraderVideoVerified` so pending/rejected videos never leak verified badges.
- Verified with `/tests/unit/profileBadgesAndOfferingsHardening.test.ts` (15/15 passing; 65/65 across all 5 badge/verification/video/account/anti-mod suites).

---

## Completed Summary — Phase C15: Standard Rates, Mini-Profile Pricing & Customer FAQs (Dec 2, 2026)
- Added `/src/lib/ratesAndFaqsHelpers.ts` as the canonical pure module for standard rates (`callOutFee`, `hourlyRate`, `dayRate`, `extraInfo`), Instant Match emergency rate resolution, and Customer FAQs validation/sanitization (`MAX_STANDARD_RATE_GBP = 5000`, `MAX_DAY_RATE_GBP = 25000`, `MAX_EXTRA_INFO_LENGTH = 160`, `MAX_PROFILE_FAQS = 15`, `MAX_FAQ_QUESTION_LENGTH = 160`, `MAX_FAQ_ANSWER_LENGTH = 600`), strictly distinguishing explicit `£0` ("Free") call-out from unset (`null` -> `"Not set"` / `"On request"` / `"Free quotes"`).
- Hardened `/src/lib/publicProfileProjection.ts`, `/src/server/accountLifecycle.ts`, and `/firestore.rules` (deployed live via `fax.DeployRules`): sanitized `faqs`, `miniProfileSettings`, `miniProfilePricing`, `callOutFee`, `hourlyRate`, `dayRate`, and `extraInfo` on client & server projections; enforced `isValidOptionalRate`, `isValidMiniProfilePricingMap`, and `isValidFaqsList` on `users/{userId}` and `public_profiles/{userId}`.
- Upgraded `RatesFaqsCard.tsx` and `Profile.tsx`:
  - Replaced the broken `isEditingMiniProfile` flow (which previously failed to hydrate `editData`, couldn't display/save `£0` Free call-out, and overwrote unrelated fields via `handleSave()`) with a dedicated `miniProfileDraft` + `handleSaveMiniProfileRates()` handler supporting explicit `£0` Free call-out, optional hourly & day rates, extra pricing note (`0/160`), validation, and dual `users` + `public_profiles` sync.
  - Fixed `handleSaveFaqs()` to validate against half-filled/duplicate rows and **sync FAQs to `public_profiles/{uid}`** (previously never synced, making FAQs invisible to public visitors!).
  - Added FAQ unsaved-changes badge + Discard button, Up/Down FAQ reordering, `X/15` cap indicator, live question/answer character counters, `"Added"` preset states, removed fake `"£45/hr"` / `"£50/hr"` defaults, and fixed `#faqs` / `#rates` deep-link hash scrolling after profile load.
- Upgraded `PublicProfile.tsx` and `FindTrades.tsx`:
  - Added a truthful **Standard Rates & Pricing Guide** card (`id="rates"`) to `PublicProfile.tsx` with Call-Out, Hourly, optional Day Rate, Pricing Note, and owner `"Edit Rates"` link.
  - Fixed the permanently-locked FAQ accordion bug in `PublicProfile.tsx` (`openFaqIds` now seeds up to the first 3 FAQs once per profile so every FAQ smoothly collapses and expands) and removed remaining fake `"95 Trust Score"`, `"Top Rated 5.0"`, and `"100% response rate"` fallbacks in the expandable Achievements and Reviews headers.
  - Replaced all 5 fake `"£0"` / `"5.0"` fallbacks across `FindTrades.tsx` (search autocomplete, map popups, flipped INFO card, expanded preview bar, and Compare Traders modal) with canonical truthful formatters.
- Verified with `/tests/unit/ratesAndFaqsHardening.test.ts` (10/10 passing; 75/75 across all 6 rates/FAQs, badges, verification, video, account, and anti-mod suites).

---

## Completed Summary — Phase C16: Public Trader Profile (`/profile/:id`), SEO & Privacy Share Link (Dec 2, 2026)
- Added `/src/lib/publicProfileHelpers.ts` as the canonical pure module for public profile SEO, JSON-LD XSS escaping (`safeJsonLdStringify`), safe external image URL sanitization (`getSafePublicImageUrl`), truthful display headings (`resolvePublicProfileDisplayHeader`), canonical URL building (`buildCanonicalProfileUrl`), `VALID_SHARE_TYPES` allowlist validation (`isValidShareType`), and resilient iframe-safe sharing (`copyTextWithFallback` & `shareProfileWithFallback`).
- Hardened `/src/components/SEO.tsx`:
  - Replaced raw `JSON.stringify(structuredData)` with `safeJsonLdStringify` (escaping `<`, `>`, `&`, `\u2028`, `\u2029` to prevent `</script>` XSS breakout).
  - Sanitized `canonical` and `ogImage` URLs, added `<meta property="og:url" />`, and added `noindex?: boolean` support (`noindex, nofollow` for unavailable/suspended profiles).
- Hardened `/src/components/PublicProfile.tsx`:
  - Replaced fake `"| Verified Trader"` SEO title and hardcoded `"🏢 Verified Trading Business"` label with `buildPublicProfileSeoData` and `resolvePublicProfileDisplayHeader` so unverified accounts never claim verified status, and added `<SEO title="Profile Unavailable" noindex />` on unavailable/suspended views.
  - Added route-change cancellation guard (`let cancelled = false;`) and state reset on `:id` transitions, wrapped `/api/appointments` with `getApiUrl(...)`, sanitized avatar and portfolio URLs with `getSafePublicImageUrl`, fixed ISO `createdAt` year parsing via `getMemberSinceYear`, and added a click-to-zoom fullscreen Portfolio Lightbox modal.
  - Blocked self-messaging and self-quote requests (`currentUser.uid === id`) and added a dedicated **Viewing Your Public Profile** owner preview bar (`Edit Profile` -> `/profile` + `Share Profile`) in the fixed bottom bar.
  - Wired both `PublicProfile.tsx` and `TradesDashboard.tsx` Share buttons to `shareProfileWithFallback` so sharing always uses the clean canonical `/profile/:id` URL and cleanly falls back to clipboard copy inside iframes/desktops when `navigator.share` throws `NotAllowedError`.
- Hardened Strategy 1 Privacy Share flow (`shareUtils.ts`, `ShareViewModal.tsx`, `App.tsx`):
  - Added `"profile"` to `ShareType` and `ShareViewModal.tsx` (reading `public_profiles/{shareId}`, blocking disabled profiles, and linking to full public profile), enhanced `maskSensitiveInfo` to mask UK landlines alongside mobiles/emails, validated `isValidShareType(shareType)` in both `App.tsx` and `ShareViewModal.tsx`, cleaned `token`/`jobId` params on close, used `getApiUrl` for chat blocks & shared invoices, and hid `"Contact via In-App Chat"` on self-owned shared records (`isSelfRecord`).
- Verified with `/tests/unit/publicProfileAndShareHardening.test.ts` (16/16 passing; 91/91 across all 7 public profile, rates/FAQs, badges, verification, video, account, and anti-mod suites).

---

## Completed Summary — Phase C17: AI Profile Optimizer / Profile Coach (Dec 2, 2026) — *Group C Complete*
- Added `/src/lib/profileCoachHelpers.ts` as the canonical pure module for coach state normalization (`normalizeCoachStateResponse`), strict coach action allowlist (`ALLOWED_COACH_ACTIONS`), truthful video/payout status indicators (`getCoachVideoStatus`, `getCoachPayoutStatus`), truthful default bio generation (`buildTruthfulDefaultBio` — never fabricates insurance/emergency claims or leaks full postcodes), PII-free demand-gap sanitization & category filtering (`sanitizeDemandGapItems`, `filterRelevantDemandGaps`), and bounded skill merging (`normalizeCoachSkillsToSave`).
- Hardened `/server.ts` & `/src/services/geminiServer.ts`:
  - Fixed the response-shape mismatch on `GET /api/profile/coach/state` and `POST /api/profile/coach/acknowledge` (returning both top-level fields and `state` object so dismissals/acknowledgments persist reliably across refreshes), added strict action validation (`acknowledge | dismiss | record_audit | reset_dismissed`), and persisted `lastHealthScore`.
  - Mounted `GET /api/profile/coach/demand-gaps` (`requireAuth`, `generalLimiter`) to serve PII-free aggregated local demand gaps from `unmatched_search_telemetry` via Admin SDK (fixing the `PERMISSION_DENIED` bug where non-admin traders could not read the admin-only collection directly).
  - Upgraded `polishBio` in `geminiServer.ts` from `gemini-2.5-flash` to `DEFAULT_FAST_AI_MODEL` (`gemini-4-hydrogen`) with input sanitization, quote stripping, strict 300-char cap, and anti-fabrication/no-PII guardrails.
- Hardened `/src/services/aiProfileOptimizationService.ts` & `/src/services/searchOptimizationService.ts`:
  - Replaced broken `profile.role === "trader"` check with canonical `isTradeProviderAccount(profile)` and replaced direct Firestore reads with `fetchCoachDemandGaps(25)`.
  - Aligned readiness checks with Phase C12–C15 canonical helpers: video credential status (`getCoachVideoStatus`), expired verification document detection (`summarizeTraderDocumentHealth`), unpublished Standard Rates (`hasConfiguredStandardRates`), empty Customer FAQs (`sanitizeFaqsList`), truthful Stripe Connect payout status, and removed misleading `"12% split fees"` / `"+50% Match Rate"` copy.
  - Stopped manual Re-Audit clicks from dispatching self-notifications while keeping 14-day throttled notifications for automatic audits.
- Hardened `/src/components/AiProfileOptimizerSection.tsx`, `TraderVideoVerificationCard.tsx`, `BioOfferingsCard.tsx`, `TrustVerificationCard.tsx`, and `Profile.tsx`:
  - Wired `getApiUrl`, `normalizeCoachStateResponse`, SPA `useNavigate()` (`/billing`, `/ad-studio`), `#ai-profile-optimizer` auto-expansion, **"Restore Dismissed"** button, write-first Firestore persistence with rollback-safe error toasts, and added missing DOM anchors (`id="trader-video-verification"`, `id="portfolio"`, `id="payments"`) plus verification/payments/edit callbacks so every Coach action lands on its exact real control.
- Verified with `/tests/unit/aiProfileOptimizerHardening.test.ts` (13/13 passing; 104/104 across all 8 Group C, account, and anti-mod suites).

---

## Completed Summary — Phase D18: Job Analytics (`/analytics`) (Dec 2, 2026)
- Added `/src/lib/jobAnalyticsHelpers.ts` as the pure, NaN-safe analytics engine (`parseAnalyticsTimestampMs`, `resolveJobMonetaryValue`, `resolveQuoteMonetaryValue`, `resolveInvoiceMonetaryValue`, `computeSafePercentage`, `formatCurrencyGbp`, `buildRollingSixMonthBuckets`, `computeTraderAnalytics`, `computeHomeownerAnalytics`).
  - Eliminated all `NaN` bugs (`(estimateMin + estimateMax) / 2` with missing fields, `0/0` status bar percentages) and `>100%` progress-bar overflow (`amount / 5000`).
  - Dedupes paid invoices linked to completed jobs on the same `jobId` so trader earnings are never double-counted, excludes `void`/`cancelled` invoices, tracks outstanding invoices & active pipeline separately, and computes real rolling 6-month series (`earnings`, `quotesSent`, `quotesWon`, `jobsCompleted` for tradespeople; `spend`, `jobsPosted`, `quotesReceived` for homeowners).
- Rebuilt `/src/components/Analytics.tsx` to be fully **role-aware** via `isTradeProviderAccount(profile)`:
  - **Tradesperson / Business view**: subscribes to owner-scoped Firestore listeners (`jobs` where `acceptedTradespersonId == uid` merged with `assignedTraderId == uid`, `collectionGroup("quotes")` where `tradespersonId == uid`, and `invoices` where `traderId == uid`) with full cleanup and error resilience. Displays live Total Earned, Quote Win Rate, Active & Completed Jobs, and Avg Quote Value KPIs, Job & Quote Status Breakdown, 3 working tabs (`Earnings`, `Quotes`, `Categories`), truthful data-driven insights, and working CTAs (`Browse Job Feed` -> `/job-feed`, `Manage My Quotes` -> `/my-quotes`).
  - **Homeowner view**: subscribes to owner-scoped `jobs` where `homeownerId == uid`, removes all fabricated demo numbers (`savedVsMarket`, `4.2h`, `£9,700`, `£240`, static Oct–Apr chart) and the dead `AI Price Check` button, and renders live Total Spent, Jobs Posted, Avg Job Cost, and Quotes Received KPIs, 3 working tabs (`Spend`, `Quotes`, `Categories`), truthful insights, and working CTAs (`Post New Job` -> `/post-job`, `Find Local Trades` -> `/find-trades`).
  - Aligned all surfaces with `AGENTS.md` styling (`border border-black` and readable `text-black` on light surfaces, `border border-white/20` on the dark header, safe back navigation).
- Verified with `/tests/unit/jobAnalyticsHardening.test.ts` (13/13 passing; 52/52 across Phase C15–D18 suites).

---

## Completed Summary — Phase D19: Trader Monetization Banners, Partner Perks & BNPL Hardening (Dec 2, 2026)
- Added `/src/lib/monetizationPerksHelpers.ts` as the pure helper module for FlexiPay BNPL calculations (`clampFlexiPayAmount`, `calculateFlexiPayPlan`, `formatGbpExact`), live admin monetization config resolution (`resolveTraderMonetizationConfig`), strict partner campaign URL sanitization (`sanitizeCampaignPerk`), and deterministic UTC daily partner lead deduplication (`buildPartnerLeadDedupeKey`).
- Hardened `/src/components/BnplFinancingModal.tsx`:
  - Strictly clamped repair amounts to the eligible `£1,000–£25,000` range (fixing the old `£500` floor, unbounded upper input, and broken backspace/typing UX via controlled numeric draft input).
  - Eliminated IEEE 754 negative-zero interest drift on 0% APR plans, unified on `motion/react`, added backdrop-click close alongside `useDialogA11y` Escape/focus handling, formatted GBP totals with thousands separators, and aligned light/dark contrast with `AGENTS.md`.
- Hardened `/src/components/TraderMonetizationBanners.tsx` & `/src/components/TradesDashboard.tsx`:
  - Replaced hardcoded `"£15.00 / month"` and stale `"+35 match score points"` claims with live `platform_config/global` pricing/feature flags (`paidAddons.verifiedVideoPro`, `paidAddons.materialsAffiliate`, `flexiPayMode`) and truthful `+25 reputation match score points` matching `unifiedJobMatching.ts`.
  - Adapted the Video Pro banner truthfully for already video-verified traders (`isCanonicalTraderVideoVerified`), routed `TradesDashboard.tsx` directly to `/profile#trader-video-verification`, added `useDialogA11y` (`role="dialog"`, `aria-modal="true"`, Escape & backdrop close) to both Materials Sourcing and Video Pro modals, removed duplicate click toast spam, added direct CTAs to `/trade-jobs` and `/billing`, and fixed dark card borders (`border border-white/20`).
- Hardened `/src/components/PartnerPerks.tsx` & `/server.ts`:
  - Gated the `campaigns` Firestore listener on `user?.uid` (preventing unauthenticated `PERMISSION_DENIED`), validated every campaign link through `sanitizeCampaignPerk` (dropping `javascript:`, `data:`, `//evil`, and non-HTTPS external links before rendering `href`), fixed popup-blocker issues by navigating synchronously inside the click gesture before firing session-deduped `trackClick`/`generateLead`, updated Verification perk link to `/profile#verification`, and added a `View All` / `Show Less` toggle plus non-duplicative `Search Ads` + `Banner Studio` buttons.
  - Hardened `/api/partner-leads` and `/api/partner-campaigns/:campaignId/click` in `server.ts` with `campaignId` traversal validation and transactional same-day per-user-per-campaign lead deduplication (`buildPartnerLeadDedupeKey`).
- Verified with `/tests/unit/monetizationPerksHardening.test.ts` (11/11 passing; 59/59 across all 5 monetization, leads, discovery, marketplace, and analytics suites).

---

## Completed Summary — Phase D20: Trader Outreach Agent (`/trader/outreach`) (Dec 2, 2026)
- Added `/src/lib/outreachAgentHelpers.ts` as the pure helper module for UK/international E.164 WhatsApp normalization (`formatUkWhatsAppNumber`, `buildWhatsAppOutreachUrl`), CRLF-safe email/mailto validation (`isValidOutreachEmail`, `buildMailtoOutreachUrl`), deterministic daily server queue idempotency keys (`buildOutreachQueueIdempotencyKey`), real platform scope compliance auditing & auto-sanitization (`auditAndSanitizeOutreachPack`), UTC-deterministic campaign schedule evaluation (`evaluateOutreachScheduleStatus`), and scope-compliant test campaign payload generation (`buildAdminTestCampaignPayload`).
- Fixed critical role authorization leak in `/src/App.tsx` (`trader/outreach` changed from `RoleRoute allowed="trader"` to `RoleRoute allowed="admin"`) and added an explicit in-component `isAdminAccount(profile)` guard inside `/src/components/TraderOutreachAgent.tsx` so non-admins never render admin outreach controls or fire `/api/admin/outreach/*` calls.
- Hardened `/src/server/outreachQueue.ts`:
  - Added strict recipient validation (rejecting CRLF/control characters, invalid emails, and invalid phone numbers) and normalized UK phone numbers to E.164 (`+44...`) for WhatsApp/SMS channels.
  - Added deterministic daily idempotency per `leadId + channel + UTC day` (`buildOutreachQueueIdempotencyKey`), returning `deduplicated: true` on repeat Autopilot ticks instead of creating infinite duplicate Firestore records.
- Upgraded `/src/services/geminiServer.ts` & `/src/services/aiAgentEcosystemService.ts`:
  - Upgraded `trader_outreach_pack`, `parse_raw_leads`, and `community_campaign_pack` from legacy `"gemini-2.5-flash"` to `DEFAULT_FAST_AI_MODEL` (`gemini-4-hydrogen`) and aligned every JSON response schema directly with `aiAgentEcosystemService.ts` (`emailSubject`, `emailBody`, `whatsappMessage`, `callScript`, `valueHighlights`, `onboardingStrategyBlueprint`, `propertyPassportInvite`, `voucherReferralCampaign`, `localPrintFlyerCopy`).
  - Replaced the no-op `sanitizeAndValidatePlatformScope` stub with real `auditAndSanitizeOutreachPack` scanning (detecting and scrubbing unauthorized job guarantees, `0% commission on first 3 jobs`, stale `+35% match boost`, statutory verification bypasses, and free tool/cash bonus promises), and removed fake `"07700 900000"` phone placeholders from `parseUnstructuredTraderText`.
- Hardened `/src/components/TraderOutreachAgent.tsx`:
  - Started prospect lists empty `[]` by default with an explicit **"Load 3 Sample Leads"** action (`isSample: true` badge); Autopilot strictly skips sample leads and already-queued leads.
  - Rendered the **Durable Server Outbound Queue** panel (`serverQueueItems`) with channel, recipient, honest `deliveryStatus` badges (`queued` vs `skipped_no_provider`), `providerNotice`, and a **Refresh Queue** button using `getApiUrl(...)`.
  - Replaced all iframe-prohibited `alert()` / `confirm()` calls with Sonner `toast` notifications and inline row delete confirmation, replaced raw clipboard writes with `copyTextWithFallback`, wired all WhatsApp/mailto links through E.164 & email validators, honored `adminTestType` (`trader` / `homeowner` / `both`) with truthful copy, rendered real `complianceAudit` findings in the AI Pack modal, wired `useDialogA11y` (`role="dialog"`, `aria-modal="true"`, Escape & backdrop close) on all 4 modals, and removed legacy `"Gemini 2.5 Flash"` UI labels.
- Verified with `/tests/unit/outreachAgentHardening.test.ts` (7/7 passing; 42/42 across outreach, batch13, monetization, and analytics suites).

---

## Completed Summary — Phase D21: Subscription Tier Selector, Usage Quotas & Billing Manager (`/billing`) (Dec 2, 2026)
- Created `/src/lib/billingSubscriptionHelpers.ts` as the single canonical pure helper module shared by `BillingManager.tsx`, `Profile.tsx`, and `server.ts`:
  - Canonical tier normalization & display names (`normalizeCanonicalTraderTier`, `resolveEffectiveTraderTier`, `resolveTraderSubscriptionTiers`, `resolveCommissionCapGbp`) handling Founding PRO lock (`£9.99`) and case-insensitive terminal statuses (`canceled`, `cancelled`, `unpaid`, `incomplete_expired`, `free`).
  - Safe Firestore Timestamp + ISO string + epoch ms quote counting (`parseFirestoreTimestampToMs`, `countPeriodQuotesSafely`, `resolveTierQuotaConfig`, `formatQuotaDisplay`) fixing ISO-string quote undercounting and preventing `/ 9999` or `NaN` quota bars.
  - Unified add-on status derivation (`resolveAddonSubscriptionState`), trusted Stripe/same-origin redirect validation (`isTrustedStripeOrAppRedirectUrl`), UK period date formatting (`formatBillingPeriodDate`), and server free-tier account eligibility (`resolveFreeTierAccountEligibility`).
- Hardened backend (`/server.ts`, `/src/server/pricingCatalog.ts`):
  - Fixed `/api/select-free-tier` so property-only business accounts (`businessLayer: "properties"`) can select the Standard free tier and `"contractor"` accounts can select Free Explorer (`payg`), while checking terminal statuses case-insensitively (including UK `"cancelled"`).
  - Included `appointmentsCurrentPeriodEnd` in the `/api/cancel-subscription` mock response chain and updated `price_video_pro` in `pricingCatalog.ts` from stale `"+35 match score points"` to truthful `"+25 reputation match score points and verified video selfie badge"`.
- Hardened `/src/components/BillingManager.tsx`:
  - Added error callbacks to both `platform_config/global` and `platform_config/global_tiers` `onSnapshot` listeners so loading never hangs.
  - Added a live **Usage Quotas & Plan Entitlements** summary strip (monthly/lifetime quotes sent & accepted quotes bars, commission rate & per-job cap, portfolio photo limit & team seats) and clean human-readable current plan display (`effectiveTier.displayName`).
  - Replaced immediate 1-tap cancellation across all plans and add-ons with an accessible confirmation dialog (`useDialogA11y`, `role="dialog"`, `aria-modal="true"`, Escape & backdrop close).
  - Eliminated false-positive add-on activation toasts when checkout does not return `data.url`, wrapped all `/api/*` calls with `getApiUrl(...)` + `encodeURIComponent(...)` + `response.ok` checks + trusted redirect validation, handled checkout return query params (`?subscription=success`, `?exclusive=success`, `?video_pro=success`, `?appointments=success`, `?driver_gold=success`) with toast feedback & URL cleanup, updated Video Pro copy to `+25 Reputation Match Score Points`, and aligned card borders/contrast with `AGENTS.md`.
- Hardened `/src/components/Profile.tsx`:
  - Unified `activeTiers` and `isSelectedProfileTier` via canonical tier keys so current tier selection, checkmarks, and usage quota bars match accurately across `globalTiers` and `platformConfig.feeTiers`.
  - Fixed monthly quote usage to count both Firestore Timestamps and ISO strings (`countPeriodQuotesSafely`), fixed `fetchPaymentMethods` to preserve `defaultPaymentMethodId`, wrapped billing fetches with `getApiUrl(...)` and trusted redirect checks, added a **Resume Auto-Renewal** button and **Full Billing** link on the Subscription Plan card, and wired `useDialogA11y` on both Checkout and Cancel Subscription modals.
- Confirmed `BillingTab.tsx` is an unused AnyRoller passenger `ride_requests` tab -> left untouched per AnyTrader-only scope.
- Verified with `/tests/unit/billingAndQuotasHardening.test.ts` (15/15 passing; 61/61 across billing, entitlements, Stripe Connect financial audit, Stripe redirect integrity, and monetization suites).

---

## Completed Summary — Phase D22: Hybrid Offline Alerts, Quiet Hours & Notification Preferences (Dec 3, 2026)
- Created `/src/lib/notificationPreferencesHelpers.ts` as the single canonical pure helper module shared by frontend components and Node.js server engines:
  - Unified `notificationSettings` (`quietHoursEnabled`, `quietHoursStart`, `quietHoursEnd`, `pushEnabled`, `emailEnabled`) with legacy top-level `pushNotifications` / `emailNotifications` user fields (`normalizeUserNotificationSettings`), including `isDomOrSyntheticEvent` protection against accidental React event writes.
  - Strict `HH:MM` Quiet Hours validation (`isValidQuietHourTime`), degenerate equal-start/end window detection (`isQuietHoursWindowDegenerate`), and half-open `[start, end)` overnight/daytime evaluation (`isQuietHoursActiveNow`).
  - Server-side alert suppression (`shouldSuppressAlertForPreferences`) enforcing push opt-out and Quiet Hours while preserving emergency bypass opt-in and never suppressing AnyRoller ride notifications.
  - Open-redirect / XSS-safe notification route sanitization (`sanitizeNotificationTargetRoute`), client UK mobile phone validation (`validateWhatsAppMobileInput`), and trader match settings normalization (`normalizeMatchNotificationSettings`).
- Hardened backend alert engines (`/src/server/notificationEngine.ts`, `/src/server/whatsappNotificationEngine.ts`, `/server.ts`, `/src/lib/pushNotifications.ts`):
  - `dispatchAuthoritativeFcmPush` now checks recipient push opt-out and Quiet Hours before sending FCM messages (logging `skipped_preferences` receipts while still allowing emergency bypass and AnyRoller rides).
  - `enqueueWhatsAppFallback` and `processWhatsAppFallbackQueue` now respect Quiet Hours (`quiet_hours_active` / `skipped_quiet_hours`, persisting `urgent` on queued items while leaving `anyroller_ride` untouched).
  - `getUserNotificationPreferences` and `updateUserNotificationPreferences` reconcile `notificationSettings` with top-level `pushNotifications`/`emailNotifications`, expose Quiet Hours fields, validate `HH:MM` inputs strictly, and fix the `snap.exists` function/boolean check.
  - Added `fetchNotificationPreferencesResult()` in `pushNotifications.ts` so UI can surface network/auth load failures cleanly.
- Hardened frontend notification UI (`/src/components/shared/OfflineAlertsCard.tsx`, `/src/components/profile/GrowthNotificationsCard.tsx`, `/src/components/TraderNotificationPreferencesModal.tsx`, `/src/components/Notifications.tsx`, `/src/components/Profile.tsx`):
  - **Profile.tsx**: Fixed critical `onClick={handleSaveNotifications}` bug passing a React `MouseEvent` into Firestore `updateDoc`, synced `notificationSettings` on async profile load, wrote unified `notificationSettings` + `pushNotifications` + `emailNotifications` fields with toast feedback, and added Quiet Hours start/end selectors in the Profile accordion.
  - **OfflineAlertsCard.tsx**: Separated **Update Number** from **Pause WhatsApp** when typing a new mobile while enabled, added client UK mobile validation, surfaced fetch errors with **Retry**, added **Sync This Device** when browser permission is granted with 0 registered devices, added Quiet Hours status banner, and added 1-tap Copy for activation codes.
  - **GrowthNotificationsCard.tsx**: Bound Quiet Hours `<label htmlFor>` selects, added `aria-label` to all switches, disabled controls while saving, flagged equal start/end times with a warning, showed live Quiet Hours active/scheduled badge, and aligned contrast to `AGENTS.md`.
  - **TraderNotificationPreferencesModal.tsx**: Added `useDialogA11y`, resolved `uid` via `useAuth().user?.uid || traderProfile?.uid`, upgraded **Enable** to register real FCM tokens via `enableWebPushNotifications`, converted schedule cards to accessible `role="radio"` buttons, and normalized saved settings.
  - **Notifications.tsx**: Sanitized all notification target links via `sanitizeNotificationTargetRoute`, fixed the Settings button role gate to `isTradeProviderAccount(profile)`, fixed `!user` infinite loading spinner, added safe history back fallback, added All / Unread filter tabs, and replaced uncaught `handleFirestoreError` delete throws with clean error toasts.
- Confirmed `firestore.rules` already enforces server-only notification creation, owner-only read/delete/read-status update, and protected WhatsApp verification timestamps -> no rules change needed.
- Verified with `/tests/unit/notificationPreferencesHardening.test.ts` (22/22 passing; 82/82 across all 7 notification, push, WhatsApp, and matching regression suites).

---

## Completed Summary — Phase D23: Minor Profile Utilities & Account Settings (Dec 3, 2026) — *All 23/23 Phases Complete*
- Created `/src/lib/profileUtilitiesHelpers.ts` as the canonical pure helper module for Profile utilities and dashboard counters:
  - Safe `localStorage` guards (`readSafeLocalStorage`, `writeSafeLocalStorage`, `removeSafeLocalStorage`) so private browsing and restricted iframe contexts never throw uncaught `SecurityError`s.
  - Display mode normalization (`normalizeUiMode`), federated vs. email/password provider detection (`hasPasswordAuthProvider`), NaN-safe GBP formatting for `phantomFeesSaved` (`formatPhantomFeesSaved`), null-safe multi-underscore job status formatting (`formatHiringProjectStatus`), Firestore-safe `support_tickets` payload validation (`validateAndBuildSupportTicketPayload`, guaranteeing zero admin-protected fields), and UK GDPR account deletion confirmation validation (`validateGdprDeleteConfirmation`).
- Hardened `/src/services/biometricService.ts` and `BiometricSettings` in `/src/components/Profile.tsx`:
  - Replaced raw `localStorage` calls with safe wrappers and email validation in `BiometricService`.
  - Fixed federated/Google Sign-In accounts being blocked by an unreachable password re-authentication prompt via `hasPasswordAuthProvider` (email/password accounts still re-authenticate with bound `<label htmlFor>`), and added `aria-label="Toggle Device Quick-Sign-In Preference"`.
- Added in-app Help & Support ticket submission and live owner-scoped history (`/src/components/profile/SupportTicketPanel.tsx`, mounted inside `Profile.tsx` `#help`):
  - Queries `support_tickets` scoped strictly to `where("userId", "==", user.uid)` with `limit(20)`, client-side timestamp sorting (no missing composite index), explicit `onSnapshot` error handling, and validated ticket creation with zero admin-protected fields (`priority`, `adminAssigned`, `internalNotes`).
- Hardened App Updates, UI Mode Selector, Rate App, GDPR Controls & Profile Modals (`/src/components/common/AppUpdateModal.tsx`, `/src/components/Profile.tsx`):
  - Fixed `AppUpdateModal` manual update check lying `"Update Available v1.0.0 -> v1.0.0"` by rendering a truthful **"You're on the Latest Version"** state when up to date, plus `useDialogA11y` (`role="dialog"`, `aria-modal="true"`, Escape & backdrop dismiss) and safe storage guards.
  - Hardened `uiMode` state & persistence with safe storage wrappers, toast confirmation, `aria-pressed` layout buttons, and working web feedback toast on **Rate App**.
  - Wrapped `/api/account/gdpr/export` and `/api/account/gdpr/delete-account` with `getApiUrl(...)`, validated confirmation via `validateGdprDeleteConfirmation`, cleared saved biometric email via `BiometricService.disable()` on permanent deletion, and wired `useDialogA11y` + crisp `AGENTS.md` borders/contrast on the **Platform User Guide**, **UK GDPR Delete Account**, and **Logout Confirmation** modals.
- Hardened `phantomFeesSaved` & `My Hiring Projects` (`/src/components/TradesDashboard.tsx`, `/src/components/BillingManager.tsx`):
  - Replaced uncaught `handleFirestoreError` in `unsubscribePostedJobs` with clean state reset, upgraded `phantomFeesSaved` on both `TradesDashboard` and `BillingManager` to use `formatPhantomFeesSaved` with truthful zero-savings copy and accessible `aria-expanded` toggle, and upgraded `My Hiring Projects` to use `formatHiringProjectStatus`, live project count, fallback titles, and crisp `AGENTS.md` contrast/borders.
- Confirmed `firestore.rules` already enforces owner-scoped `support_tickets` access and protects `phantomFeesSaved` -> no rules change needed.
- Verified with `/tests/unit/profileUtilitiesAndSettingsHardening.test.ts` (14/14 passing; 51/51 across D21–D23 suites) and co-executed `compile_applet` + `lint_applet` (0 errors).
