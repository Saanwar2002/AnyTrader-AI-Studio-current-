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
| **C12** | **Verification Center & Document Compliance Lifecycle** | `TrustVerificationCard.tsx`, `DocumentComplianceReminderBanner.tsx`, `TraderDocumentViewerModal.tsx`, `Profile.tsx`, `storage.rules` | **NEXT** |
| **C13** | **Trader Video Credential Verification** | `TraderVideoVerificationCard.tsx`, `storage.rules`, matching/badge sync | `PENDING` |
| **C14** | **Bio, Professional Badges, Specialist Skills, Services & Drag-and-Drop Portfolio** | `BioOfferingsCard.tsx`, `Profile.tsx`, `publicProfileProjection.ts` | `PENDING` |
| **C15** | **Standard Rates, Mini-Profile & Customer FAQs** | `RatesFaqsCard.tsx`, `Profile.tsx`, `PublicProfile.tsx` | `PENDING` |
| **C16** | **Public Trader Profile (`/profile/:id`) & Share Link** | `PublicProfile.tsx`, `ShareViewModal.tsx`, `SEO.tsx` | `PENDING` |
| **C17** | **AI Profile Optimizer / Profile Coach** | `AiProfileOptimizerSection.tsx`, `searchOptimizationService.ts` | `PENDING` |

### Phase Group D — Growth Tools, Analytics & Secondary Features
| # | Feature / Scope | Primary Files | Status |
|---|---|---|---|
| **D18** | **Job Analytics (`/analytics`)** | `Analytics.tsx` | `PENDING` |
| **D19** | **Trader Monetization Banners & Partner Perks** | `TraderMonetizationBanners.tsx`, `PartnerPerks.tsx`, `BnplFinancingModal.tsx` | `PENDING` |
| **D20** | **Trader Outreach Agent (`/trader/outreach`)** | `TraderOutreachAgent.tsx`, server routes | `PENDING` |
| **D21** | **Subscription Tier Selector, Usage Quotas & Billing Manager (`/billing`)** | `Profile.tsx`, `BillingManager.tsx`, `BillingTab.tsx`, `server.ts` | `PENDING` |
| **D22** | **Hybrid Offline Alerts, Quiet Hours & Notification Preferences** | `OfflineAlertsCard.tsx`, `GrowthNotificationsCard.tsx`, `Notifications.tsx`, `pushNotifications.ts` | `PENDING` |
| **D23** | **Minor Profile Utilities & Account Settings** | Biometrics pref, Classic/Mobile UI toggle, User Guide, Help & Support tickets, `phantomFeesSaved` counter, `My Hiring Projects` | `PENDING` |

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
