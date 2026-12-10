/**
 * Generates and triggers a clean browser file download for an AnyRoller trip receipt.
 * Uses Blob + temporary <a download> click (iframe-safe, never calls window.open).
 */

export interface RideReceiptFallbackPricing {
  priorityFee?: number;
  petFee?: number;
  waitRatePerMinute?: number;
}

export function formatRideReceiptText(
  ride: Record<string, any>,
  fallbackWaitRateOrPricing: number | RideReceiptFallbackPricing = 0.25
): string {
  const pricing: RideReceiptFallbackPricing =
    typeof fallbackWaitRateOrPricing === "number"
      ? { waitRatePerMinute: fallbackWaitRateOrPricing }
      : fallbackWaitRateOrPricing || {};

  const rideId = String(ride.id || ride.rideId || "TRIP").slice(0, 16);
  const createdRaw = ride.createdAt?.toDate
    ? ride.createdAt.toDate()
    : ride.createdAt
      ? new Date(ride.createdAt)
      : new Date();
  const dateStr = Number.isNaN(createdRaw.getTime())
    ? new Date().toLocaleString("en-GB")
    : createdRaw.toLocaleString("en-GB");

  const priorityFee = Number(ride.priorityFee ?? pricing.priorityFee ?? 3);
  const petFee = Number(ride.petFee ?? pricing.petFee ?? 3);
  const waitRate = Number(ride.waitRatePerMinute ?? pricing.waitRatePerMinute ?? 0.25);
  const paidWaitSeconds = Number(ride.paidWaitSeconds || 0);
  const waitCharge = (paidWaitSeconds / 60) * waitRate;
  const tipAmount = Number(ride.tipAmount || 0);
  const cancelFee = Number(ride.unpaidCancellationFeesOwed || ride.cancellationFee || 0);

  const surgeMultiplier = Number(ride.surgeMultiplier || 1);
  const surgeFixedAmount = Number(ride.surgeFixedAmount || 0);
  const surgeModel = String(ride.surgeModel || "");
  const hasFixedSurge = surgeModel === "fixed" && surgeFixedAmount > 0;
  const hasMultiplierSurge = surgeModel !== "fixed" && surgeMultiplier > 1.001;

  const isV2 =
    ride.fareContractVersion === "v2_excl_tip" ||
    (ride.totalFarePaid !== undefined && ride.totalFarePaid !== null);

  const totalPaid =
    ride.totalFarePaid !== undefined && ride.totalFarePaid !== null
      ? Number(ride.totalFarePaid)
      : ride.finalFare !== undefined && ride.finalFare !== null
        ? ride.fareContractVersion === "v2_excl_tip"
          ? Number(ride.finalFare) + tipAmount
          : Number(ride.finalFare)
        : Number(ride.fareEstimate || ride.price || 0) + waitCharge + tipAmount + cancelFee;

  const appliedPriority = ride.isPriority ? priorityFee : 0;
  const appliedPet = ride.isPetFriendly ? petFee : 0;
  const appliedFixedSurge = hasFixedSurge ? surgeFixedAmount : 0;

  const baseAndDistance =
    ride.finalFare !== undefined && ride.finalFare !== null
      ? isV2
        ? Number(ride.finalFare) - cancelFee - appliedPriority - appliedPet - waitCharge - appliedFixedSurge
        : Number(ride.finalFare) - tipAmount - cancelFee - appliedPriority - appliedPet - waitCharge - appliedFixedSurge
      : Number(ride.fareEstimate || ride.price || 0) - appliedPriority - appliedPet - appliedFixedSurge;

  const paymentLabel =
    ride.paymentMethod === "cash"
      ? "Cash"
      : ride.paymentMethod === "stripe_qr" || (!ride.paymentMethod && !ride.hasCardOnFile)
        ? "Card / QR Code"
        : "Auto Payment (Card)";

  const rawCategory = String(ride.carCategory || ride.vehicleCategory || "standard").toLowerCase();
  const categoryLabel = rawCategory === "luxury" ? "LUXUR" : rawCategory.toUpperCase();

  const stopsLines = Array.isArray(ride.stops)
    ? ride.stops
        .filter((s: any) => s && (s.address || s.name))
        .map((s: any, idx: number) => `Stop ${idx + 1}:      ${s.address || s.name}`)
    : [];

  const surgeLines: string[] = [];
  if (hasFixedSurge) {
    surgeLines.push(`Surge Fee:   +£${surgeFixedAmount.toFixed(2)}`);
  } else if (hasMultiplierSurge) {
    surgeLines.push(`Demand Surge:${surgeMultiplier.toFixed(2)}x (included in base fare)`);
  }

  const lines = [
    "========================================",
    "           ANYROLLER TRIP RECEIPT       ",
    "========================================",
    `Receipt ID:  ${rideId}`,
    `Date:        ${dateStr}`,
    `Status:      ${String(ride.status || "completed").toUpperCase()}`,
    `Category:    ${categoryLabel}`,
    `Trip Type:   ${ride.rideContext === "business" ? "Business" : "Personal"}`,
    "----------------------------------------",
    `Pickup:      ${ride.pickup || ride.pickupAddress || "N/A"}`,
    ...stopsLines,
    `Dropoff:     ${ride.dropoff || ride.dropoffAddress || "N/A"}`,
    "----------------------------------------",
    `Driver:      ${ride.driverName || "AnyRoller Driver"}`,
    `Vehicle:     ${ride.vehicleInfo || "N/A"} (${ride.vehiclePlate || "N/A"})`,
    "----------------------------------------",
    `Payment:     ${paymentLabel}`,
    `Base Fare:   £${Math.max(0, baseAndDistance).toFixed(2)}`,
    ...surgeLines,
    ...(ride.isPriority ? [`Priority:    +£${priorityFee.toFixed(2)}`] : []),
    ...(ride.isPetFriendly ? [`Pet Friendly:+£${petFee.toFixed(2)}`] : []),
    ...(paidWaitSeconds > 0
      ? [`Paid Wait:   +£${waitCharge.toFixed(2)} (${Math.floor(paidWaitSeconds / 60)}m)`]
      : []),
    ...(cancelFee > 0 ? [`Prior Fee:   +£${cancelFee.toFixed(2)}`] : []),
    ...(tipAmount > 0 ? [`Driver Tip:  +£${tipAmount.toFixed(2)}`] : []),
    "----------------------------------------",
    `TOTAL PAID:  £${Math.max(0, totalPaid).toFixed(2)}`,
    "========================================",
    "Thank you for riding with AnyRoller.",
  ];

  return lines.join("\n");
}

export function downloadRideReceipt(
  ride: Record<string, any>,
  fallbackWaitRateOrPricing: number | RideReceiptFallbackPricing = 0.25
): boolean {
  if (!ride || typeof document === "undefined") return false;

  const rideId = String(ride.id || ride.rideId || "TRIP").slice(0, 16);
  const receiptText = formatRideReceiptText(ride, fallbackWaitRateOrPricing);

  try {
    const blob = new Blob([receiptText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `AnyRoller-Receipt-${rideId}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
