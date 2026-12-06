/**
 * Shared AnyRoller Account Status & Mutual Blocking Guards
 *
 * Used identically across server commands, Passenger Terminal, Driver Terminal,
 * and Admin Control Center so suspension and mutual blocking semantics never drift.
 */

export const MAX_MUTUAL_BLOCKLIST_ENTRIES = 200;

/**
 * Canonical account suspension / disable check covering every legacy & current flag.
 */
export function isUserAccountSuspended(userData: Record<string, any> | null | undefined): boolean {
  if (!userData || typeof userData !== "object") return false;
  const status = typeof userData.status === "string" ? userData.status.trim().toLowerCase() : "";
  const accountStatus =
    typeof userData.accountStatus === "string" ? userData.accountStatus.trim().toLowerCase() : "";
  const driverStatus =
    typeof userData.driverStatus === "string" ? userData.driverStatus.trim().toLowerCase() : "";

  return (
    userData.isDisabled === true ||
    userData.disabled === true ||
    userData.isSuspended === true ||
    userData.suspended === true ||
    userData.isBanned === true ||
    userData.banned === true ||
    userData.isDeactivated === true ||
    userData.deactivated === true ||
    accountStatus === "suspended" ||
    accountStatus === "disabled" ||
    accountStatus === "banned" ||
    accountStatus === "deactivated" ||
    status === "suspended" ||
    status === "disabled" ||
    status === "banned" ||
    status === "deactivated" ||
    driverStatus === "suspended" ||
    driverStatus === "disabled" ||
    driverStatus === "banned" ||
    driverStatus === "deactivated"
  );
}

export function normalizeUidList(raw: unknown, maxEntries = MAX_MUTUAL_BLOCKLIST_ENTRIES): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxEntries) break;
  }
  return out;
}

/**
 * Bidirectional mutual block check between a passenger and a driver.
 * Returns true if the passenger blocked the driver OR the driver blocked the passenger.
 */
export function areUsersMutuallyBlocked(params: {
  passengerData?: Record<string, any> | null;
  driverData?: Record<string, any> | null;
  passengerId?: string | null;
  driverId?: string | null;
}): boolean {
  const passengerId = typeof params.passengerId === "string" ? params.passengerId.trim() : "";
  const driverId = typeof params.driverId === "string" ? params.driverId.trim() : "";
  if (!passengerId || !driverId) return false;

  const passengerBlockedDrivers = normalizeUidList(params.passengerData?.blockedDrivers);
  if (passengerBlockedDrivers.includes(driverId)) {
    return true;
  }

  const driverBlockedPassengers = normalizeUidList(params.driverData?.blockedPassengers);
  if (driverBlockedPassengers.includes(passengerId)) {
    return true;
  }

  return false;
}
