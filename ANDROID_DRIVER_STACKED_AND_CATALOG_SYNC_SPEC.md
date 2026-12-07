# AnyRoller Android Driver App — 6-Category Catalog, Live Fare/Surge & Stacked Rides Real-Time Sync Handover

**Target Repository:** `https://github.com/Saanwar2002/Drivers-App-Android-.git`  
**Firestore Project / Named DB:** `anytradercombined` / `ai-studio-anytrader-44dab8b3-bbc9-4352-b725-2cbe7a1dfd2a`  
**Supersedes:** The 7-category (`executive` / `Luxury / VIP`) vehicle tables in `ANDROID_DRIVER_PRICING_AND_LIVE_SYNC_SPEC.md` and `ANDROID_DRIVER_MATCHING_SYNC_SPEC.md`. All other payment, tip-cap (£50), mid-journey edit (`journeyRevision`), and Coffee Cup Break rules from those specs remain active.

---

## Why This Handover Is Required

The AnyRoller web platform, Admin Control Center, Passenger Terminal, and backend dispatch/lifecycle servers received major upgrades on **December 7, 2026**. The Android Driver App **must apply the P0/P1 changes below** so that vehicle categories, live Admin multipliers/surge, stacked-ride offers, stacked-ride cancellations/switches, and ride promotion stay 100% synchronized in real time.

---

## P0-1: Migrate to 6 Canonical Vehicle Categories (Remove `executive`, Rename `luxury` → `Luxur`) & Bind Live Admin Multipliers

**Affected Files:** `data/model/DriverModels.kt`, `data/repository/DriverFirestoreRepository.kt`, `data/repository/DriverPreferencesStore.kt`, Onboarding & Vehicle/Service Tiers UI screens.

### Exact Canonical Catalog (Source of Truth: `platform_config/rides`)

| Canonical ID | Display Name | Short Name | Default Multiplier | Seats |
|---|---|---|---|---|
| `standard` | `Standard Car` | `Standard` | `1.0` | 4 |
| `electric` | `Electric` | `Electric` | `1.15` | 4 |
| `luxury` | **`Luxur`** | **`Luxur`** | `2.2` | 4 |
| `6seater` | `6-Seater XL` | `6-Seater` | `1.4` | 6 |
| `8seater` | `8-Seater Max` | `8-Seater` | `2.0` | 8 |
| `wav` | `Wheelchair WAV` | `WAV` | `2.5` | 4 |

### Required Android Changes
1. **Remove `executive` completely** from `defaultVehicleTypes()`, Onboarding, Driver Menu Vehicle Tiers, and offer filter dropdowns.
2. **Rename `luxury` display label to `"Luxur"`** everywhere in the Android UI (keep Firestore canonical ID `"luxury"` unchanged!).
3. **Update default multipliers** for `8seater` (`2.0`) and `wav` (`2.5`) to match server defaults.
4. **Normalize legacy IDs at read-time & migrate local prefs**:
   - `"executive"`, `"executiveclass"`, `"vip"`, `"luxur"`, `"luxuryvip"` → `"luxury"`
   - `"mpv"`, `"xl"`, `"6seaterxl"` → `"6seater"`
   - `"van"`, `"minibus"`, `"8seaterminibus"`, `"8seatermax"` → `"8seater"`
   - `"ev"`, `"electricev"` → `"electric"`
   - `"wheelchair"`, `"wheelchairaccessible"`, `"wheelchairwav"` → `"wav"`
5. **Live Admin Sync**:
   - Always listen to `platform_config/rides` and overlay `vehicleMultipliers` (and `vehicleTypes`) onto the 6 canonical categories in real time so any Admin multiplier change (including discounts `< 1.0x`) updates Driver Onboarding, Driver Menu, and Offer payout previews immediately without an app release.

---

## P0-2: Stacked Ride Offer Eligibility, Toggle Sync & Double-Stacking Guardrails

**Affected Files:** `data/model/DriverModels.kt`, `data/repository/DriverFirestoreRepository.kt`, `viewmodel/DriverTerminalViewModel.kt`, `service/AnyRollerMessagingService.kt`, `ui/screens/DriverTerminalScreen.kt`, `service/FloatingRideOverlayController.kt`.

### Backend Constants Now Enforced
- `STACKING_DROPOFF_MAX_MILES = 3.5` (maximum distance from Ride #1's drop-off to Ride #2's pickup)
- `STACKING_MAX_REMAINING_ACTIVE_MILES = 5.0` (maximum remaining distance from driver's current GPS to Ride #1's drop-off)
- **Strict Single-Stack Cap**: A driver who already has `live_tracking/{uid}.queuedRideId` set will **never** be offered a third ride.

### Required Android Changes
1. **Mirror Dispatch Toggles Immediately to `live_tracking/{uid}`**:
   - Whenever the driver changes **Stacked Rides (`isStackingEnabled`)**, **Last Job (`isLastJob`)**, **Pet Friendly (`driverPetFriendly`)**, **Vehicle Categories (`vehicleCategories`)**, **Working Zone (`zoneEnabled`, `homeLat`, `homeLng`, `zoneMaxDistance`)**, or **Destination Mode (`destinationModeActive`)**, immediately merge those fields into **both** `users/{uid}` AND `live_tracking/{uid}`.
   - If `isStackingEnabled == false` OR `isLastJob == true` OR `queuedRide != null`: suppress all stacked offer modals, floating overlays, and auto-accept for stacked rides.
2. **Handle FCM `type == "stacked_ride_offer"`**:
   - The backend now sends `data.type = "stacked_ride_offer"` (channel `ride_offers_urgent`) for stacked offers and `data.type = "ride_offer"` for idle offers.
   - Ensure `AnyRollerMessagingService` routes **both** `"ride_offer"` and `"stacked_ride_offer"` to the urgent offer handler, passing `isStacked = (type == "stacked_ride_offer" || activeRide != null)`.
3. **Client-Side Stacked Eligibility Check (`isOfferEligibleForDriver`)**:
   - When `isStacked == true`:
     - Reject if `queuedRide != null` (already has a stacked ride).
     - Reject if `!state.profile.isStackingEnabled` or `state.profile.lastJob`.
     - Reject if `dist(driverLocation, activeRide.dropoff) > 5.0 miles`.
     - Reject if `dist(activeRide.dropoff, offer.pickup) > 3.5 miles`.
4. **Accurate Stacked Offer Card & Floating Overlay**:
   - Display a prominent **"STACKED NEXT RIDE"** badge when `isStacked == true`.
   - Compute and display pickup distance from **current active drop-off → next pickup** (NOT from current GPS location), labelled clearly (e.g., `"1.2 mi from current drop-off"`).
   - Display real `passengerRating`, canonical vehicle category badge (showing `"Luxur"` for `"luxury"`), **`🐾 PET FRIENDLY`** badge (`isPetFriendly`), **`⚡ PRIORITY`** badge (`isPriority`), multi-stop count (`stopCount`), and live Standard/Gold net take-home payout.

---

## P0-3: Stacked Ride Real-Time Lifecycle — Preserve Active Drop-Off, Handle Free Passenger Cancel/Switch & Seamless Promotion

**Affected Files:** `viewmodel/DriverTerminalViewModel.kt`, `data/repository/DriverFirestoreRepository.kt`, `ui/screens/DriverTerminalScreen.kt`.

### Exact Server & Firestore Contract
1. **On Stacked Accept (`POST /api/rides/accept`)**:
   - Backend keeps `live_tracking/{uid}.activeRideId`, `passengerId`, `dropoffLat`, and `dropoffLng` pointing at **Ride #1**.
   - Backend sets `live_tracking/{uid}.queuedRideId = ride2Id` and `queuedPassengerId = passenger2Id`.
   - Backend stamps `ride_requests/{ride2Id}` with:
     - `isStacked: true`
     - `isFinishingTrip: true`
     - `stackedActiveDropoffLat` / `stackedActiveDropoffLng` (Ride #1's drop-off coordinates)
   - **CRITICAL Android Requirement**: Do **NOT** call `syncActiveRideDropoff()` with Ride #2's drop-off when accepting a stacked ride! Keep Ride #1's drop-off active until Ride #1 ends.
2. **Real-Time Listener on `ride_requests/{queuedRideId}` (CRITICAL — Free Stacked Cancel & Switch)**:
   - Because stacked passengers now get **guaranteed £0.00 free cancellation & free driver switching** at any time while `isFinishingTrip == true` or delayed, Passenger #2 can cancel or switch to a faster nearby driver while the driver is still finishing Ride #1.
   - The backend atomically clears `live_tracking/{uid}.queuedRideId` and `queuedPassengerId`, restores `isStackingEnabled` from `users/{uid}`, and sets Ride #2's `status = "cancelled"` (with `cancellationFee: 0` and `cancellationFeeWaivedReason: "stacked_finishing_trip" | "stacked_driver_delayed"`) OR reassigns Ride #2 to another driver (`assignedDriverId != uid`).
   - **Android Handling**:
     - Attach a real-time Firestore snapshot listener to `ride_requests/{queuedRideId}` whenever `queuedRide != null`.
     - If `doc.status == "cancelled"` OR `doc.assignedDriverId != uid` OR `live_tracking/{uid}.queuedRideId` becomes null/different:
       - Immediately clear local `queuedRide` state and remove the queued-ride pill/banner.
       - Show a non-blocking toast (`"Next queued ride was cancelled or reassigned"`).
       - **Do NOT interrupt active Ride #1 navigation or payment state.**
3. **Automatic Promotion on Ride #1 Completion (`POST /api/rides/complete`) or Cancellation (`POST /api/rides/cancel`)**:
   - Backend transaction (`releaseOrPromoteTrackingInTx`) atomically:
     - Moves `activeRideId = queuedRideId`, `passengerId = queuedPassengerId`, and updates `live_tracking/{uid}.dropoffLat/dropoffLng` to Ride #2's drop-off.
     - Deletes `queuedRideId` / `queuedPassengerId` and restores `isStackingEnabled` from `users/{uid}`.
     - Updates `ride_requests/{ride2Id}` with:
       - `isFinishingTrip: false`
       - `promotedAt: serverTimestamp()` *(restarts Passenger #2's 2-minute free grace window from promotion)*
       - Deletes `stackedDriverDelay`, `stackedActiveDropoffLat`, `stackedActiveDropoffLng`.
     - Dispatches FCM push `type: "ride_stacked_promoted"` to Passenger #2.
   - **Android Handling**:
     - On successful completion/cancellation of Ride #1 when `queuedRide != null` (or when `live_tracking/{uid}.activeRideId` switches to `queuedRideId`):
       - Immediately promote `queuedRide` → `activeRide` (`isFinishingTrip = false`).
       - Invalidate Google Directions cache/throttle and immediately route to Ride #2's pickup (`pickupLat/pickupLng`).
4. **Mid-Journey Drop-Off Changes on Ride #1**:
   - When Passenger #1 edits their drop-off mid-journey (`POST /api/rides/:rideId/passenger-update`), the server automatically updates `ride_requests/{queuedRideId}.stackedActiveDropoffLat/Lng` and `stackedDriverDelay` and pushes `type: "ride_stacked_delayed"` to Passenger #2.
   - Android Driver App must **never** attempt direct Firestore writes to `ride_requests/{queuedRideId}`.
   - If the driver manually reports a delay on a queued ride, call `POST /api/rides/transition` with `{ rideId: queuedRideId, action: "update_eta", stackedDriverDelay: delayMins }`.

---

## P1-1: Live Surge Display, Wait Policy (`0` Free Mins), Pickup No-Show Protection & Live Traffic Parity

1. **Surge Pricing Parity (`platform_config/rides`)**:
   - Bind `surgeEnabled`, `surgeModel` (`"multiplier"` | `"fixed"`), `surgeMultiplier`, `surgeFixedAmount`, `dispatchRadiusMiles`, `dispatchTimeoutSeconds`, and `maxDailyDriverHours` (default `12`).
   - On Job History / Trip Summary / Offer Cards: display `surgeFixedAmount` when fixed surge applies, and **hide** any surge line item when `surgeFixedAmount <= 0 && surgeMultiplier <= 1.0`.
2. **Wait Policy Parity**:
   - Respect `freeWaitMinutes == 0` faithfully (never treat `0` as falsy and fall back to `3`!).
   - Respect `driverWaitTimeLimitMins` and dynamic `abandonmentFee` from `platform_config/rides`.
3. **Pickup No-Show Driver Cancellation Protection**:
   - When a driver cancels a ride in `status == "arrived"` after waiting past `driverWaitTimeLimitMins`, `POST /api/rides/cancel` automatically charges the passenger `abandonmentFee` (via `pendingCharges`) and credits `driver_metrics/{uid}.dailyEarnings`.
   - Read `cancellationFee` from the `/api/rides/cancel` JSON response and show confirmation (e.g., `"No-show cancellation fee £5.00 credited to your earnings"`).
4. **Google Maps Live Traffic Parity**:
   - Pass `departure_time=now` and `traffic_model=best_guess` on Directions API requests and prefer `duration_in_traffic` over static `duration` so Driver HUD ETA stays synchronized with Passenger Terminal's 2-leg ETA.
5. **Locked Navigation HUD Styling (DO NOT ALTER)**:
   - Keep turn-by-turn heads-up navigation text over the map with transparent background, dark blue `#2563EB` text color, faint white drop shadow, no text stroke, and no black background box.

---

## Verification Checklist for Android Driver App Builder Agent

- [ ] Vehicle catalog shows exactly **6 categories** (`Standard Car`, `Electric`, **`Luxur`**, `6-Seater XL`, `8-Seater Max`, `Wheelchair WAV`) with `executive` removed and legacy IDs normalized cleanly.
- [ ] Changing any vehicle multiplier in Admin Control updates Onboarding, Driver Menu, and Offer Payout previews in real time via `platform_config/rides`.
- [ ] Toggling **Stacked Rides** (`isStackingEnabled`) OFF immediately writes `false` to `live_tracking/{uid}` and stops stacked offers.
- [ ] Driver with an active stacked `queuedRide` never receives or displays a second stacked offer.
- [ ] Stacked offer card & floating overlay handle FCM `type == "stacked_ride_offer"`, show **"STACKED NEXT RIDE"**, display distance from **active drop-off → next pickup** (`<= 3.5 mi`), and reject offers when active remaining leg `> 5.0 mi`.
- [ ] Accepting a stacked ride preserves Ride #1's `dropoffLat/Lng` in `live_tracking/{uid}`.
- [ ] When Passenger #2 cancels or switches drivers for free while Ride #1 is still in progress, the queued-ride banner clears immediately without interrupting Ride #1 navigation.
- [ ] Completing Ride #1 seamlessly promotes Ride #2 to `activeRide`, clears `isFinishingTrip`, invalidates Directions cache, and starts live-traffic routing to Passenger #2's pickup.
- [ ] `freeWaitMinutes = 0` works without falling back to `3`, and Pickup No-Show cancellations display the credited `abandonmentFee` from the server response.
