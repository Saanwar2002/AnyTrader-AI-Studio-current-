import { collection, query, where, orderBy, limit } from 'firebase/firestore';
import { db, auth } from '@/src/firebase';
import ngeohash from 'ngeohash';

// Higher precision = smaller area (precision 5 is ~4.9km x 4.9km)
const GEOHASH_PRECISION = 5;

async function callRideApi(endpoint: string, payload: Record<string, unknown>, fallbackError: string) {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not authenticated");

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || fallbackError);
  }
  return response.json().catch(() => ({}));
}

export function getEmergencyRideRequestsQuery() {
  return query(
    collection(db, 'ride_requests'),
    where('urgency', '==', 'emergency'),
    where('status', '==', 'pending'),
    orderBy('createdAt', 'desc'),
    limit(50)
  );
}

/**
 * Manually dispatches a ride request to a specific driver via the authoritative Admin dispatch endpoint.
 */
export async function assignDriverToRide(rideId: string, driverId: string) {
  if (!driverId) throw new Error("A target driverId is required for manual dispatch.");
  return callRideApi(
    `/api/admin/rides/${encodeURIComponent(rideId)}/manual-dispatch`,
    { driverId },
    "Failed to manually dispatch ride to driver"
  );
}

/**
 * Marks a ride as 'in_progress' after pickup via the authoritative server endpoint.
 */
export async function pickupRider(rideId: string) {
  return callRideApi(
    '/api/rides/transition',
    { rideId, action: 'in_progress' },
    "Failed to mark rider as picked up"
  );
}

/**
 * Completes a ride via the authoritative server endpoint.
 */
export async function completeRideWithHandshake(rideId: string, _driverId: string) {
  return callRideApi(
    '/api/rides/complete',
    { rideId, action: 'qr_manual_close' },
    "Failed to complete ride"
  );
}

/**
 * Cancels a ride request via the authoritative server endpoint.
 */
export async function cancelRide(rideId: string, _driverId?: string) {
  return callRideApi(
    '/api/rides/cancel',
    { rideId, cancelledBy: 'admin' },
    "Failed to cancel ride"
  );
}

/**
 * Generates a geohash for a given location.
 */
export function generateGeohash(latitude: number, longitude: number): string {
  return ngeohash.encode(latitude, longitude, GEOHASH_PRECISION);
}

/**
 * Gets the range of geohashes to query based on location.
 * Given a geohash, it returns the hash and its neighbors to cover the immediate area.
 */
export function getQueryableGeohashes(latitude: number, longitude: number): string[] {
  const hash = generateGeohash(latitude, longitude);
  const neighbors = ngeohash.neighbors(hash);
  return [hash, ...neighbors];
}
