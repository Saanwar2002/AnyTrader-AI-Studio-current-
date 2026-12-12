import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { QRCodeSVG } from "qrcode.react";
import {
  PackageCheck,
  Truck,
  Store,
  CheckCircle2,
  Clock,
  MapPin,
  Phone,
  ShieldCheck,
  QrCode,
  FileText,
  ArrowRight,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Loader2,
  XCircle,
  AlertCircle,
  CreditCard,
  Flag,
  ExternalLink,
  Scale,
} from "lucide-react";
import { toast } from "sonner";
import {
  BOMOrderRecord,
  BomLineDisputeRecord,
  confirmBomInspection,
  confirmBomMaterialsOnSite,
  createBomStripeCheckoutSession,
  fetchBomLineDisputes,
  flagBomLineItemIssue,
  recordBomLeftoverMaterial,
  recordSelfPurchasedBomOrder,
  resolveBomLineDispute,
  respondToBomSubstituteProposal,
  switchBomOrderToExpressCourier,
  updateBOMOrderStatus,
} from "@/src/services/bomMerchantService";
import { isTrustedStripeOrAppRedirectUrl } from "@/src/lib/billingSubscriptionHelpers";
import {
  formatBomStatusLabel,
  formatFulfillmentModeLabel,
  getAllowedNextBomStatuses,
  getNextPrimaryBomAction,
  isDeliveryFulfillment,
  isPrepSlaOverdue,
  isTerminalBomStatus,
  mapBomStatusToTrackerStage,
  type BomOrderStatus,
  type BomTrackerStage,
} from "@/src/lib/bomMaterialsHelpers";

export type OrderTrackerStage = BomTrackerStage;

interface BomOrderStatusTrackerProps {
  order: BOMOrderRecord;
  onStatusUpdate?: (newStatus: BOMOrderRecord["status"]) => void;
  onOrderPatched?: (patch: Partial<BOMOrderRecord>) => void;
  readOnly?: boolean;
}

const STAGES: {
  id: OrderTrackerStage;
  label: string;
  shortLabel: string;
  description: string;
  clickAndCollectDesc: string;
  courierDesc: string;
  icon: any;
}[] = [
  {
    id: "processing",
    label: "Processing & API Routing",
    shortLabel: "Processing",
    description: "Order payload dispatched to merchant partner and stock allocated.",
    clickAndCollectDesc: "Merchant counter receiving electronic trade order and allocating stock.",
    courierDesc: "Order routed to nearest trade hub & Category 84 courier dispatch queued.",
    icon: RefreshCw,
  },
  {
    id: "merchant_ready",
    label: "Merchant Ready & Staged",
    shortLabel: "Merchant Ready",
    description: "Warehouse counter team has picked and bagged all required trade parts.",
    clickAndCollectDesc: "Items packed at trade counter. Fast-track pickup barcode active.",
    courierDesc: "Items ready at merchant loading bay for courier van collection.",
    icon: Store,
  },
  {
    id: "out_for_delivery",
    label: "Out for Delivery / Transit",
    shortLabel: "In Transit",
    description: "Materials en-route to site or staged at counter express lane.",
    clickAndCollectDesc: "Trade counter express lane open. Ready for immediate collection.",
    courierDesc: "Category 84 courier en-route to job site with materials basket.",
    icon: Truck,
  },
  {
    id: "delivered",
    label: "Delivered & Logged",
    shortLabel: "Complete",
    description: "Materials received on site and recorded against the job.",
    clickAndCollectDesc: "Trade materials collected from counter and logged.",
    courierDesc: "Delivered to job site work area and logged.",
    icon: PackageCheck,
  },
];

export function BomOrderStatusTracker({
  order,
  onStatusUpdate,
  onOrderPatched,
  readOnly = false,
}: BomOrderStatusTrackerProps) {
  const [currentStatus, setCurrentStatus] = useState<BOMOrderRecord["status"]>(order.status);
  const [onSiteConfirmed, setOnSiteConfirmed] = useState<boolean>(Boolean(order.onSiteConfirmed));
  const [showItemManifest, setShowItemManifest] = useState(false);
  const [showBarcodeModal, setShowBarcodeModal] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isConfirmingOnSite, setIsConfirmingOnSite] = useState(false);

  // Showroom In-Store Self-Purchase form state
  const [showSelfPurchaseForm, setShowSelfPurchaseForm] = useState(false);
  const [selfMerchantName, setSelfMerchantName] = useState(order.selectedMerchant || "");
  const [selfPaidAmount, setSelfPaidAmount] = useState(
    String(Number(order.allowanceTotalGbp ?? order.subtotalCost ?? 0).toFixed(2))
  );
  const [selfReceiptRef, setSelfReceiptRef] = useState("");
  const [selfVariantNotes, setSelfVariantNotes] = useState("");
  const [selfOnSiteNow, setSelfOnSiteNow] = useState(true);
  const [isSavingSelfPurchase, setIsSavingSelfPurchase] = useState(false);

  // Phase 2: Stripe Funding, Express Courier Upgrade, 24h Inspection & Fair Line-Item Disputes
  const [isStartingCheckout, setIsStartingCheckout] = useState(false);
  const [isSwitchingCourier, setIsSwitchingCourier] = useState(false);
  const [isReleasingInspection, setIsReleasingInspection] = useState(false);
  const [lineDisputes, setLineDisputes] = useState<BomLineDisputeRecord[]>([]);
  const [showIssueForm, setShowIssueForm] = useState(false);
  const [issueItemId, setIssueItemId] = useState<string>(order.items?.[0]?.id || "");
  const [issueReason, setIssueReason] = useState<
    "wrong_item" | "damaged" | "missing_qty" | "not_delivered" | "catastrophic_defect"
  >("wrong_item");
  const [issueQty, setIssueQty] = useState<number>(1);
  const [issueDesc, setIssueDesc] = useState("");
  const [issuePhotoUrl, setIssuePhotoUrl] = useState("");
  const [isSubmittingIssue, setIsSubmittingIssue] = useState(false);
  const [resolvingDisputeId, setResolvingDisputeId] = useState<string | null>(null);
  const [inspectionTimeRemaining, setInspectionTimeRemaining] = useState<string | null>(null);
  const [isRespondingSubstitute, setIsRespondingSubstitute] = useState(false);

  // Phase 4: Post-Job Leftover Materials Tracking (Return for Credit vs Store as Spare in Property Passport)
  const [showLeftoverForm, setShowLeftoverForm] = useState(false);
  const [leftoverItemId, setLeftoverItemId] = useState<string>(order.items?.[0]?.id || "");
  const [leftoverQty, setLeftoverQty] = useState<string>("1");
  const [leftoverDisposition, setLeftoverDisposition] = useState<
    "stored_as_spare" | "return_requested"
  >("stored_as_spare");
  const [leftoverLocation, setLeftoverLocation] = useState<string>("Garage / Utility Shelf");
  const [leftoverNotes, setLeftoverNotes] = useState<string>("");
  const [isSavingLeftover, setIsSavingLeftover] = useState(false);

  useEffect(() => {
    setCurrentStatus(order.status);
    setOnSiteConfirmed(Boolean(order.onSiteConfirmed));
    setIssueItemId(order.items?.[0]?.id || "");
  }, [order.id, order.status, order.onSiteConfirmed, order.items]);

  // Load line-item disputes when order is collected/delivered or already has disputes
  useEffect(() => {
    const shouldFetch =
      ["collected", "delivered", "self_purchased"].includes(String(currentStatus)) ||
      Number(order.openDisputeCount || 0) > 0;
    if (!shouldFetch || !order.id) return;
    let active = true;
    fetchBomLineDisputes(order.id)
      .then((rows) => {
        if (active) setLineDisputes(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [order.id, currentStatus, order.openDisputeCount]);

  // Live 24-hour inspection countdown formatter
  useEffect(() => {
    if (!order.inspectionWindowEndsAt) {
      setInspectionTimeRemaining(null);
      return;
    }
    const updateCountdown = () => {
      const endMs = new Date(order.inspectionWindowEndsAt!).getTime();
      const diffMs = endMs - Date.now();
      if (Number.isNaN(endMs)) {
        setInspectionTimeRemaining(null);
        return;
      }
      if (diffMs <= 0) {
        setInspectionTimeRemaining("Inspection window elapsed — ready for auto-release");
        return;
      }
      const hrs = Math.floor(diffMs / 3600000);
      const mins = Math.floor((diffMs % 3600000) / 60000);
      setInspectionTimeRemaining(`${hrs}h ${String(mins).padStart(2, "0")}m remaining`);
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 30000);
    return () => window.clearInterval(timer);
  }, [order.inspectionWindowEndsAt]);

  const isCourier = isDeliveryFulfillment(order.fulfillmentType);
  const isCancelled = currentStatus === "cancelled";
  const isShowroomPass = currentStatus === "showroom_visit_pending";
  const isSelfPurchased = currentStatus === "self_purchased";
  const isPreparing = currentStatus === "ordered" || currentStatus === "merchant_preparing";
  const isUrgentPrep = order.prepUrgency === "urgent";
  const prepOverdue = isPrepSlaOverdue({
    status: currentStatus,
    estimatedReadyByIso: order.estimatedReadyByIso,
  });
  const etaFormatted = order.estimatedReadyByIso
    ? new Date(order.estimatedReadyByIso).toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : null;
  const currentStage = mapBomStatusToTrackerStage(currentStatus);
  const stageIndex = STAGES.findIndex((s) => s.id === currentStage);
  const nextPrimaryAction = !readOnly && !isShowroomPass
    ? getNextPrimaryBomAction(currentStatus, order.fulfillmentType)
    : null;
  const canCancel =
    !readOnly &&
    getAllowedNextBomStatuses(currentStatus, order.fulfillmentType).includes("cancelled");
  const canConfirmOnSite =
    !readOnly &&
    !onSiteConfirmed &&
    ["collected", "delivered", "self_purchased"].includes(String(currentStatus));

  const handlePersistStatusTransition = async (targetStatus: BomOrderStatus) => {
    if (isUpdatingStatus || isTerminalBomStatus(currentStatus)) return;
    setIsUpdatingStatus(true);
    try {
      const result = await updateBOMOrderStatus(order.id, targetStatus);
      setCurrentStatus(result.status);
      onStatusUpdate?.(result.status);
      onOrderPatched?.({
        status: result.status,
        doNotTravelUntilReady: !["ready_for_pickup", "out_for_delivery", "collected", "delivered"].includes(
          result.status
        ),
      });
      toast.success(`Order updated: ${formatBomStatusLabel(result.status)}`);
    } catch (err: any) {
      console.error("Failed to update BOM order status:", err);
      toast.error(err?.message || "Failed to update materials order status.");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleConfirmOnSite = async () => {
    if (isConfirmingOnSite || onSiteConfirmed) return;
    setIsConfirmingOnSite(true);
    try {
      const res = await confirmBomMaterialsOnSite(order.id, {
        note: "Materials checked and placed safely at property",
      });
      setOnSiteConfirmed(true);
      onOrderPatched?.({
        onSiteConfirmed: true,
        onSiteConfirmedAt: res.onSiteConfirmedAt,
      });
      toast.success("Confirmed on site — tradesperson has been notified!");
    } catch (err: any) {
      toast.error(err?.message || "Could not confirm materials on site.");
    } finally {
      setIsConfirmingOnSite(false);
    }
  };

  const handleSubmitSelfPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountNum = parseFloat(selfPaidAmount);
    if (!selfMerchantName.trim() || !Number.isFinite(amountNum) || amountNum < 0) {
      toast.error("Please enter the merchant/showroom name and valid amount paid.");
      return;
    }
    setIsSavingSelfPurchase(true);
    try {
      const res = await recordSelfPurchasedBomOrder(order.id, {
        merchantName: selfMerchantName.trim(),
        actualAmountPaidGbp: amountNum,
        receiptReference: selfReceiptRef.trim() || undefined,
        chosenVariantsSummary: selfVariantNotes.trim() || undefined,
        confirmOnSiteImmediately: selfOnSiteNow,
      });
      setCurrentStatus("self_purchased");
      setOnSiteConfirmed(res.onSiteConfirmed);
      setShowSelfPurchaseForm(false);
      onStatusUpdate?.("self_purchased");
      onOrderPatched?.({
        status: "self_purchased",
        selectedMerchant: selfMerchantName.trim(),
        paidDirectlyInStore: true,
        actualAmountPaidGbp: amountNum,
        receiptReference: selfReceiptRef.trim() || null,
        upgradeDeltaGbp: res.upgradeDeltaGbp,
        onSiteConfirmed: res.onSiteConfirmed,
        propertyPassportSynced: res.propertyPassportSynced,
      });
      toast.success(
        `In-store purchase logged (£${amountNum.toFixed(2)}) — excluded from trader invoice & synced to Property Passport.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to record in-store self-purchase.");
    } finally {
      setIsSavingSelfPurchase(false);
    }
  };

  const handleStartStripeCheckout = async (paymentKind: "order_full" | "upgrade_delta" = "order_full") => {
    if (isStartingCheckout) return;
    setIsStartingCheckout(true);
    try {
      const returnPath = order.jobId ? `/job/${order.jobId}` : window.location.pathname;
      const res = await createBomStripeCheckoutSession(order.id, { paymentKind, returnPath });
      if (!isTrustedStripeOrAppRedirectUrl(res.url, window.location.origin)) {
        throw new Error("Blocked untrusted payment checkout redirect URL.");
      }
      toast.success(`Redirecting to Stripe Checkout (£${res.amountGbp.toFixed(2)})...`);
      window.location.href = res.url;
    } catch (err: any) {
      toast.error(err?.message || "Could not launch Stripe Checkout.");
      setIsStartingCheckout(false);
    }
  };

  const handleSwitchToExpressCourier = async () => {
    if (isSwitchingCourier) return;
    setIsSwitchingCourier(true);
    try {
      const res = await switchBomOrderToExpressCourier(order.id, {
        vanType: order.bulkyLoadAdvisory?.isBulky ? "lwb_van" : "swb_van",
      });
      onOrderPatched?.({
        fulfillmentType: "courier_dispatch",
        courierDetails: {
          ...(order.courierDetails || ({} as any)),
          courierFee: res.courierFeeGbp,
          dispatchHoldState: res.publishedImmediately ? "published" : "held_until_ready",
          status: res.publishedImmediately ? "searching_driver" : "held_until_ready",
          ...(res.linkedCourierJobId ? { linkedCourierJobId: res.linkedCourierJobId } : {}),
        },
      });
      toast.success(
        res.publishedImmediately
          ? `Upgraded to Express Courier (£${res.courierFeeGbp.toFixed(2)}) — Category 84 job live now!`
          : `Upgraded to Express Courier (£${res.courierFeeGbp.toFixed(2)}) — auto-dispatches once merchant marks Packed & Ready.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not switch to express courier.");
    } finally {
      setIsSwitchingCourier(false);
    }
  };

  const handleConfirmInspectionRelease = async () => {
    if (isReleasingInspection) return;
    setIsReleasingInspection(true);
    try {
      const res = await confirmBomInspection(order.id);
      onOrderPatched?.({
        releasedAmountGbp: res.releasedAmountGbp,
        heldAmountGbp: res.heldAmountGbp,
        escrowStatus: res.heldAmountGbp > 0 ? "partial_hold" : "released",
        settlementStatus: res.settlementStatus,
        inspectionConfirmedAt: new Date().toISOString(),
      });
      toast.success(
        res.heldAmountGbp > 0
          ? `Released £${res.releasedAmountGbp.toFixed(2)} in undisputed funds (£${res.heldAmountGbp.toFixed(2)} remains held for open line issue).`
          : `Inspection confirmed — £${res.releasedAmountGbp.toFixed(2)} released to ${order.selectedMerchant}.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not release merchant escrow funds.");
    } finally {
      setIsReleasingInspection(false);
    }
  };

  const handleRespondSubstitute = async (decision: "approve" | "decline") => {
    const proposal = order.pendingSubstitute;
    if (!proposal?.id || isRespondingSubstitute) return;
    setIsRespondingSubstitute(true);
    try {
      await respondToBomSubstituteProposal(order.id, {
        proposalId: proposal.id,
        decision,
      });
      onOrderPatched?.({
        pendingSubstitute: {
          ...proposal,
          status: decision === "approve" ? "approved" : "declined",
          respondedAt: new Date().toISOString(),
        },
      });
      toast.success(
        decision === "approve"
          ? `Approved substitute "${proposal.proposedName}" — merchant notified to continue packing.`
          : `Declined substitute for "${proposal.originalItemName}" — merchant notified.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not respond to substitute proposal.");
    } finally {
      setIsRespondingSubstitute(false);
    }
  };

  const handleSubmitLineIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!issueDesc.trim() || issueDesc.trim().length < 3) {
      toast.error("Please add a brief description of the issue.");
      return;
    }
    const isCatastrophic = issueReason === "not_delivered" || issueReason === "catastrophic_defect";
    const matchedItem = (order.items || []).find((i) => i.id === issueItemId);
    setIsSubmittingIssue(true);
    try {
      const res = await flagBomLineItemIssue(order.id, {
        ...(matchedItem ? { itemId: matchedItem.id, itemName: matchedItem.name } : {}),
        affectedQuantity: Math.max(1, Number(issueQty) || 1),
        reason: issueReason,
        description: issueDesc.trim(),
        photoProofUrl: issuePhotoUrl.trim() || null,
      });
      onOrderPatched?.({
        heldAmountGbp: res.disputedAmountGbp + Number(order.heldAmountGbp || 0),
        undisputedReleaseAmountGbp: res.undisputedReleaseAmountGbp,
        openDisputeCount: Number(order.openDisputeCount || 0) + 1,
        hasCatastrophicHold: order.hasCatastrophicHold || isCatastrophic,
        settlementStatus: isCatastrophic ? "full_order_held" : "partial_line_hold_active",
      });
      const updatedList = await fetchBomLineDisputes(order.id);
      setLineDisputes(updatedList);
      setShowIssueForm(false);
      setIssueDesc("");
      setIssuePhotoUrl("");
      toast.success(
        res.isMicroDispute
          ? `Micro-dispute logged (£${res.disputedAmountGbp.toFixed(2)} held; £${res.undisputedReleaseAmountGbp.toFixed(2)} undisputed stays releasable).`
          : `Issue logged — £${res.disputedAmountGbp.toFixed(2)} held cleanly while £${res.undisputedReleaseAmountGbp.toFixed(2)} remains undisputed.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not log line-item issue.");
    } finally {
      setIsSubmittingIssue(false);
    }
  };

  const handleResolveDispute = async (
    disputeId: string,
    resolution: "refund_without_return" | "free_replacement" | "dismiss_and_release"
  ) => {
    setResolvingDisputeId(disputeId);
    try {
      const res = await resolveBomLineDispute(disputeId, { resolution });
      const refreshed = await fetchBomLineDisputes(order.id);
      setLineDisputes(refreshed);
      const nextHeld = Math.max(
        0,
        Number(order.heldAmountGbp || 0) - Number(res.refundedGbp || 0) - Number(res.releasedGbp || 0)
      );
      onOrderPatched?.({
        heldAmountGbp: nextHeld,
        refundedAmountGbp: Number(order.refundedAmountGbp || 0) + Number(res.refundedGbp || 0),
        openDisputeCount: Math.max(0, Number(order.openDisputeCount || 1) - 1),
      });
      toast.success(
        resolution === "refund_without_return"
          ? `Instant credit issued (£${res.refundedGbp.toFixed(2)}) — no branch return trip needed!`
          : resolution === "free_replacement"
          ? "Free replacement dispatched — line dispute closed."
          : `Line hold dismissed — £${res.releasedGbp.toFixed(2)} released to merchant.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not resolve line-item dispute.");
    } finally {
      setResolvingDisputeId(null);
    }
  };

  const handleSaveLeftover = async (e: React.FormEvent) => {
    e.preventDefault();
    const matched = (order.items || []).find((i) => i.id === leftoverItemId) || order.items?.[0];
    if (!matched) {
      toast.error("Select a material line item first.");
      return;
    }
    const qtyNum = Math.max(0.1, Number(leftoverQty) || 1);
    setIsSavingLeftover(true);
    try {
      const res = await recordBomLeftoverMaterial(order.id, {
        itemId: matched.id,
        itemName: matched.name,
        sku: matched.sku,
        leftoverQuantity: qtyNum,
        unit: matched.unit || "unit",
        unitCost: Number(matched.unitCost || 0),
        disposition: leftoverDisposition,
        storageLocation:
          leftoverDisposition === "stored_as_spare" ? leftoverLocation.trim() || "Property Storage" : undefined,
        notes: leftoverNotes.trim() || undefined,
      });
      const existingLeftovers = Array.isArray(order.leftovers) ? order.leftovers : [];
      onOrderPatched?.({
        leftovers: [...existingLeftovers, res.leftover],
        propertyPassportSynced: order.propertyPassportSynced || res.passportUpdated,
      });
      setShowLeftoverForm(false);
      setLeftoverNotes("");
      toast.success(
        leftoverDisposition === "stored_as_spare"
          ? res.passportUpdated
            ? "Spare material logged and synced to Property Passport!"
            : "Spare material logged on this order."
          : "Merchant return-for-credit request logged!"
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to record leftover material.");
    } finally {
      setIsSavingLeftover(false);
    }
  };

  const hasAssignedDriver = Boolean(order.courierDetails?.driverName);
  const hasDriverPhone = Boolean(order.courierDetails?.driverPhone);
  const payableMaterialsAndCourierGbp =
    Number(order.totalAmount || 0) +
    (isCourier ? Number(order.courierDetails?.courierFee || 0) : 0);
  const canPayFullOrder =
    !readOnly &&
    !order.bomOrderPaid &&
    !["self_purchased", "showroom_visit_pending", "cancelled"].includes(String(currentStatus)) &&
    payableMaterialsAndCourierGbp >= 0.5;
  const canPayUpgradeDelta =
    !readOnly &&
    Number(order.upgradeDeltaGbp || 0) >= 0.5 &&
    !order.upgradeDeltaPaid;
  const canSwitchToExpressCourier =
    !readOnly &&
    !isCourier &&
    !isCancelled &&
    !isShowroomPass &&
    !["collected", "delivered", "self_purchased"].includes(String(currentStatus));
  const showInspectionPanel =
    !isCancelled &&
    ["collected", "delivered"].includes(String(currentStatus));

  return (
    <div className="space-y-4">
      {/* Main Order Tracker Card */}
      <motion.div
        layout
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="p-5 sm:p-6 bg-slate-950 text-white rounded-3xl border border-white/20 shadow-2xl relative overflow-hidden"
      >
        <div
          className={`absolute -top-24 -right-24 w-72 h-72 rounded-full blur-3xl opacity-25 pointer-events-none transition-colors duration-700 ${
            isCancelled
              ? "bg-red-600"
              : currentStage === "processing"
              ? "bg-blue-600"
              : currentStage === "merchant_ready"
              ? "bg-amber-500"
              : currentStage === "out_for_delivery"
              ? "bg-purple-600"
              : "bg-emerald-500"
          }`}
        />

        {/* Top Header Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/10 relative z-10">
          <div className="flex items-center gap-3">
            <div
              className={`w-11 h-11 rounded-2xl flex items-center justify-center font-bold text-white shadow-lg transition-colors duration-500 ${
                isCancelled
                  ? "bg-red-600"
                  : currentStage === "delivered"
                  ? "bg-emerald-500 text-slate-950"
                  : currentStage === "out_for_delivery"
                  ? "bg-purple-600"
                  : currentStage === "merchant_ready"
                  ? "bg-amber-500 text-slate-950"
                  : "bg-blue-600"
              }`}
            >
              {isCancelled ? (
                <XCircle className="w-6 h-6" />
              ) : currentStage === "delivered" ? (
                <CheckCircle2 className="w-6 h-6" />
              ) : isCourier ? (
                <Truck className="w-6 h-6" />
              ) : (
                <Store className="w-6 h-6" />
              )}
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm sm:text-base font-black text-white tracking-tight">
                  {order.phaseLabel || "Materials Order Tracker"}
                </h4>
                <span className="text-[11px] text-amber-300 font-bold">
                  · {formatBomStatusLabel(currentStatus)}
                </span>
                {isUrgentPrep && !isCancelled && (
                  <span className="text-[10px] bg-red-600 text-white font-black px-2 py-0.5 rounded-md border border-red-300 uppercase tracking-wide">
                    Urgent Priority
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 font-medium mt-0.5 tabular-nums">
                Ref: <strong className="font-mono text-amber-300">{order.visitPassCode || order.pickupReferenceCode}</strong> ·{" "}
                {order.selectedMerchant} · {formatFulfillmentModeLabel(order.fulfillmentType)}
                {order.neededByDate ? ` · Needed by ${order.neededByDate}` : ""}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="px-3 py-1.5 bg-white/10 rounded-xl border border-white/15 text-right tabular-nums">
              <span className="text-[10px] font-bold text-slate-300 block">
                {isCancelled
                  ? "Status"
                  : isShowroomPass
                  ? "Payment Held"
                  : isPreparing
                  ? isUrgentPrep
                    ? "Urgent Update ETA"
                    : "Standard Prep ETA"
                  : currentStage === "delivered"
                  ? "Site Status"
                  : isCourier
                  ? "Delivery Window"
                  : "Collection"}
              </span>
              <span className="text-xs font-black text-emerald-400 flex items-center justify-end gap-1">
                {isCancelled ? (
                  <span className="text-red-400">Cancelled</span>
                ) : isShowroomPass ? (
                  <span className="text-amber-300">Showroom Visit</span>
                ) : isPreparing ? (
                  <span className={prepOverdue ? "text-red-400" : "text-amber-300"}>
                    {etaFormatted ? `By ${etaFormatted}` : isUrgentPrep ? "30–60 mins" : "2–3 hours"}
                  </span>
                ) : currentStage === "delivered" ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />{" "}
                    {onSiteConfirmed ? "Confirmed On Site" : "Complete"}
                  </>
                ) : (
                  <>
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    {isCourier
                      ? order.courierDetails?.scheduledTime || "Scheduled"
                      : order.handoverPin
                      ? `PIN ${order.handoverPin}`
                      : "Ready at Counter"}
                  </>
                )}
              </span>
            </div>
          </div>
        </div>

        {/* 2–3 Hour Merchant Prep Lead-Time / Do Not Travel Notice */}
        {isPreparing && !isCancelled && (
          <div
            className={`mt-4 p-3.5 rounded-2xl border text-xs flex items-start gap-2.5 relative z-10 ${
              prepOverdue
                ? "bg-red-950/80 border-red-400/60 text-red-100"
                : isUrgentPrep
                ? "bg-red-950/60 border-red-400/50 text-red-50"
                : "bg-amber-500/15 border-amber-400/50 text-amber-100"
            }`}
          >
            <Clock className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
            <div className="space-y-1">
              <p className="font-black text-white">
                {prepOverdue
                  ? "Merchant Prep Window Passed — Checking Status"
                  : isUrgentPrep
                  ? "Urgent Request Sent — Please Wait for Ready Confirmation"
                  : "Do NOT Travel to the Branch Yet — Merchant Packing (2–3 Hours)"}
              </p>
              <p className="text-slate-200 leading-relaxed">
                {order.doNotTravelNotice ||
                  `Merchant notified — allow 2–3 hours for in-store picking. You will be alerted${etaFormatted ? ` by ${etaFormatted}` : ""} once ready for collection.`}
                {order.urgentReason ? ` Urgent note: "${order.urgentReason}".` : ""}
              </p>
            </div>
          </div>
        )}

        {/* Digital Showroom Visit Pass Banner & In-Store Self-Purchase Flow */}
        {isShowroomPass && (
          <div className="mt-4 p-4 rounded-2xl bg-white text-black border border-black space-y-3 relative z-10">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-black/15 pb-2.5">
              <div>
                <p className="text-[11px] font-bold text-slate-600">
                  Digital Showroom / Trade Counter Pass · Payment Held
                </p>
                <h5 className="text-sm font-black text-black font-mono">
                  Pass Code: {order.visitPassCode || order.pickupReferenceCode}
                </h5>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => setShowSelfPurchaseForm(!showSelfPurchaseForm)}
                  className="px-3 py-2 bg-slate-900 hover:bg-black text-white font-bold text-xs rounded-xl border border-black transition cursor-pointer whitespace-nowrap"
                >
                  {showSelfPurchaseForm ? "Hide Receipt Form" : "Purchased In-Store? Log Receipt"}
                </button>
              )}
            </div>

            <p className="text-xs text-black">
              Visit <strong>{order.selectedMerchant}</strong> to inspect colours, sizes, and finishes before paying.
              Share these technical rules with showroom staff so all items stay compatible:
            </p>

            {Array.isArray(order.showroomTechnicalRules) && order.showroomTechnicalRules.length > 0 && (
              <ul className="text-xs text-black bg-slate-50 border border-black rounded-xl p-3 space-y-1 list-disc list-inside">
                {order.showroomTechnicalRules.map((rule, idx) => (
                  <li key={idx} className="font-medium">
                    {rule}
                  </li>
                ))}
              </ul>
            )}

            {showSelfPurchaseForm && !readOnly && (
              <form
                onSubmit={handleSubmitSelfPurchase}
                className="p-3.5 bg-slate-50 rounded-xl border border-black space-y-2.5"
              >
                <p className="text-xs font-black text-black">
                  Record In-Store Self-Purchase (Prevents Double-Billing & Syncs Property Passport)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    required
                    value={selfMerchantName}
                    onChange={(e) => setSelfMerchantName(e.target.value)}
                    placeholder="Merchant / Showroom name"
                    className="p-2 rounded-lg border border-black text-xs text-black bg-white"
                  />
                  <input
                    type="number"
                    required
                    min="0"
                    step="0.01"
                    value={selfPaidAmount}
                    onChange={(e) => setSelfPaidAmount(e.target.value)}
                    placeholder="Amount paid (£)"
                    className="p-2 rounded-lg border border-black text-xs font-mono text-black bg-white"
                  />
                  <input
                    type="text"
                    value={selfReceiptRef}
                    onChange={(e) => setSelfReceiptRef(e.target.value)}
                    placeholder="Receipt / Till Ref (optional)"
                    className="p-2 rounded-lg border border-black text-xs text-black bg-white"
                  />
                </div>
                <input
                  type="text"
                  value={selfVariantNotes}
                  onChange={(e) => setSelfVariantNotes(e.target.value)}
                  placeholder="Chosen colours, tile SKUs, paint codes or tap model (saved to Property Passport)"
                  className="w-full p-2 rounded-lg border border-black text-xs text-black bg-white"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-2 text-xs font-bold text-black cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selfOnSiteNow}
                      onChange={(e) => setSelfOnSiteNow(e.target.checked)}
                      className="rounded border-black"
                    />
                    Materials are already on site at the property
                  </label>
                  <button
                    type="submit"
                    disabled={isSavingSelfPurchase}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                  >
                    {isSavingSelfPurchase ? "Saving..." : "Confirm In-Store Purchase"}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* Authorized Collector & On-Site Site-Readiness Strip */}
        {!isCancelled && !isShowroomPass && (
          <div className="mt-3 p-3 rounded-xl bg-white/5 border border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs relative z-10">
            <div className="text-slate-200 space-y-0.5">
              <span>
                Collector: <strong className="text-white">{order.authorizedCollectorName || order.tradespersonName || "Authorized Participant"}</strong>
              </span>
              {order.handoverPin && !isSelfPurchased && (
                <span className="ml-3 font-mono text-amber-300 font-bold">
                  Handover PIN: {order.handoverPin}
                </span>
              )}
              {isSelfPurchased && order.actualAmountPaidGbp != null && (
                <span className="ml-3 text-emerald-300 font-bold tabular-nums">
                  Paid Directly In-Store: £{Number(order.actualAmountPaidGbp).toFixed(2)} (Excluded from trader invoice)
                </span>
              )}
            </div>
            {canConfirmOnSite ? (
              <button
                type="button"
                disabled={isConfirmingOnSite}
                onClick={handleConfirmOnSite}
                className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs rounded-xl transition cursor-pointer disabled:opacity-50"
              >
                {isConfirmingOnSite ? "Confirming..." : "Confirm Materials Are On Site"}
              </button>
            ) : onSiteConfirmed ? (
              <span className="text-emerald-300 font-black flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Confirmed On Site
              </span>
            ) : null}
          </div>
        )}

        {/* Phase 3: Merchant SKU Substitute Proposal (1-Tap Approval) & Partial Ready Banner */}
        {order.pendingSubstitute && (
          <div className="mt-3 p-3.5 rounded-xl bg-amber-50 text-black border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3 relative z-10">
            <div className="space-y-0.5 text-xs">
              <p className="font-black text-black">
                Merchant Proposed Substitute ({order.pendingSubstitute.status.toUpperCase()}):{" "}
                {order.pendingSubstitute.originalItemName} → {order.pendingSubstitute.proposedName}
              </p>
              <p className="text-[11px] text-black/80 tabular-nums">
                SKU: {order.pendingSubstitute.proposedSku} · Price Delta:{" "}
                <strong>
                  {Number(order.pendingSubstitute.unitPriceDeltaGbp || 0) >= 0 ? "+" : ""}£
                  {Number(order.pendingSubstitute.unitPriceDeltaGbp || 0).toFixed(2)}/unit
                </strong>{" "}
                · {order.pendingSubstitute.reason}
              </p>
            </div>
            {order.pendingSubstitute.status === "pending" && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isRespondingSubstitute}
                  onClick={() => void handleRespondSubstitute("approve")}
                  className="px-3 py-1.5 rounded-lg border border-black bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  Approve Substitute
                </button>
                <button
                  type="button"
                  disabled={isRespondingSubstitute}
                  onClick={() => void handleRespondSubstitute("decline")}
                  className="px-3 py-1.5 rounded-lg border border-black bg-white hover:bg-red-50 text-black text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  Decline
                </button>
              </div>
            )}
          </div>
        )}

        {order.partialReadySummary && (
          <div className="mt-3 p-3 rounded-xl bg-slate-50 text-black border border-black text-xs relative z-10">
            <span className="font-black">Partial Merchant Pack Ready:</span>{" "}
            {order.partialReadySummary.readyItemIds?.length || 0} line(s) packed ·{" "}
            {order.partialReadySummary.backorderedItemIds?.length || 0} backordered —{" "}
            {order.partialReadySummary.backorderEtaNote}
          </div>
        )}

        {/* Phase 2: Real Stripe Escrow Funding & VAT Invoice Transparency Strip */}
        {(canPayFullOrder || order.bomOrderPaid || canPayUpgradeDelta || canSwitchToExpressCourier) && (
          <div className="mt-3 p-3.5 rounded-2xl bg-white text-black border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3 relative z-10">
            <div className="space-y-0.5 text-xs">
              {order.bomOrderPaid ? (
                <>
                  <p className="font-black text-emerald-800 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>
                      Stripe Escrow Funded: £{Number(order.paidAmountGbp || payableMaterialsAndCourierGbp).toFixed(2)}
                    </span>
                  </p>
                  <p className="text-[11px] text-black/80 tabular-nums">
                    VAT Invoice: <strong>{order.vatInvoiceRecipientName || order.homeownerName || "Payer"}</strong>
                    {" · "}Released: £{Number(order.releasedAmountGbp || 0).toFixed(2)}
                    {Number(order.heldAmountGbp || 0) > 0 && (
                      <span className="text-amber-800 font-bold">
                        {" · "}Line Hold: £{Number(order.heldAmountGbp).toFixed(2)}
                      </span>
                    )}
                    {Number(order.refundedAmountGbp || 0) > 0 && (
                      <span className="text-blue-800 font-bold">
                        {" · "}Credited: £{Number(order.refundedAmountGbp).toFixed(2)}
                      </span>
                    )}
                  </p>
                </>
              ) : canPayFullOrder ? (
                <>
                  <p className="font-black text-black flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4 text-blue-700 shrink-0" />
                    <span className="tabular-nums">
                      Fund Materials Escrow (£{payableMaterialsAndCourierGbp.toFixed(2)} inc. VAT
                      {isCourier && Number(order.courierDetails?.courierFee || 0) > 0
                        ? ` + £${Number(order.courierDetails?.courierFee).toFixed(2)} courier`
                        : ""})
                    </span>
                  </p>
                  <p className="text-[11px] text-black/75">
                    Held safely in escrow until handover + 24h inspection. VAT receipt issued in payer&apos;s name.
                  </p>
                </>
              ) : (
                <p className="font-bold text-black">
                  Need faster site delivery? Upgrade this collection order to a verified local Category 84 van courier.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {canPayFullOrder && (
                <button
                  type="button"
                  disabled={isStartingCheckout}
                  onClick={() => handleStartStripeCheckout("order_full")}
                  className="px-3.5 py-2 bg-slate-900 hover:bg-black text-white font-black text-xs rounded-xl border border-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50 tabular-nums"
                >
                  {isStartingCheckout ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CreditCard className="w-3.5 h-3.5" />
                  )}
                  <span>Pay £{payableMaterialsAndCourierGbp.toFixed(2)} via Stripe</span>
                </button>
              )}

              {canPayUpgradeDelta && (
                <button
                  type="button"
                  disabled={isStartingCheckout}
                  onClick={() => handleStartStripeCheckout("upgrade_delta")}
                  className="px-3.5 py-2 bg-amber-400 hover:bg-amber-300 text-black font-black text-xs rounded-xl border border-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50 tabular-nums"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Pay Upgrade Delta (£{Number(order.upgradeDeltaGbp).toFixed(2)})</span>
                </button>
              )}

              {canSwitchToExpressCourier && (
                <button
                  type="button"
                  disabled={isSwitchingCourier}
                  onClick={handleSwitchToExpressCourier}
                  className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-black font-bold text-xs rounded-xl border border-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isSwitchingCourier ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Truck className="w-3.5 h-3.5 text-blue-700" />
                  )}
                  <span>Switch to Express Courier</span>
                </button>
              )}
            </div>
          </div>
        )}

        {order.courierDispatchWarning && (
          <div className="mt-4 p-3 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-amber-100 text-xs flex items-start gap-2 relative z-10">
            <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <span>{order.courierDispatchWarning}</span>
          </div>
        )}

        {/* Multi-Step Progress Bar */}
        {!isCancelled && (
          <div className="py-6 relative z-10">
            <div className="relative">
              <div className="absolute top-1/2 left-0 right-0 -translate-y-1/2 h-2 bg-slate-800 rounded-full" />
              <motion.div
                className={`absolute top-1/2 left-0 -translate-y-1/2 h-2 rounded-full bg-gradient-to-r ${
                  currentStage === "delivered"
                    ? "from-blue-500 via-purple-500 to-emerald-400"
                    : "from-blue-500 to-amber-400"
                }`}
                initial={false}
                animate={{
                  width: `${(stageIndex / (STAGES.length - 1)) * 100}%`,
                }}
                transition={{ type: "spring", stiffness: 70, damping: 15 }}
              />

              <div className="relative flex justify-between items-center">
                {STAGES.map((s, idx) => {
                  const isPassed = idx < stageIndex;
                  const isCurrent = idx === stageIndex;
                  const Icon = s.icon;

                  return (
                    <div key={s.id} className="flex flex-col items-center">
                      <div
                        className={`w-10 h-10 sm:w-11 sm:h-11 rounded-2xl flex items-center justify-center transition-all duration-300 relative border ${
                          isCurrent
                            ? "bg-amber-400 text-slate-950 border-amber-300 ring-4 ring-amber-400/30 shadow-lg"
                            : isPassed
                            ? "bg-emerald-500 text-slate-950 border-emerald-400 shadow-md"
                            : "bg-slate-900 text-slate-500 border-slate-700"
                        }`}
                      >
                        {isPassed ? (
                          <CheckCircle2 className="w-5 h-5" />
                        ) : (
                          <Icon className="w-5 h-5" />
                        )}
                      </div>
                      <span
                        className={`text-[10px] sm:text-xs font-black mt-2 text-center max-w-[80px] sm:max-w-none ${
                          isCurrent
                            ? "text-amber-300"
                            : isPassed
                            ? "text-emerald-400"
                            : "text-slate-500"
                        }`}
                      >
                        {s.shortLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Active Stage Detail Card */}
        <AnimatePresence mode="wait">
          <motion.div
            key={currentStatus}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className={`p-4 sm:p-5 rounded-2xl border transition-all relative z-10 ${
              isCancelled
                ? "bg-red-950/70 border-red-500/40 text-red-100 mt-4"
                : currentStage === "delivered"
                ? "bg-emerald-950/70 border-emerald-500/40 text-emerald-100"
                : currentStage === "out_for_delivery"
                ? "bg-purple-950/70 border-purple-500/40 text-purple-100"
                : currentStage === "merchant_ready"
                ? "bg-amber-950/70 border-amber-500/40 text-amber-100"
                : "bg-blue-950/70 border-blue-500/40 text-blue-100"
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <span
                  className={`inline-block text-[10px] font-black uppercase px-2 py-0.5 rounded-md ${
                    isCancelled
                      ? "bg-red-400 text-slate-950"
                      : currentStage === "delivered"
                      ? "bg-emerald-400 text-slate-950"
                      : currentStage === "out_for_delivery"
                      ? "bg-purple-400 text-slate-950"
                      : currentStage === "merchant_ready"
                      ? "bg-amber-400 text-slate-950"
                      : "bg-blue-400 text-slate-950"
                  }`}
                >
                  {isCancelled
                    ? "Order Cancelled"
                    : `Stage ${stageIndex + 1} of 4: ${STAGES[stageIndex].label}`}
                </span>

                <h5 className="text-sm sm:text-base font-black text-white">
                  {isCancelled
                    ? "This materials order has been cancelled."
                    : isCourier
                    ? STAGES[stageIndex].courierDesc
                    : STAGES[stageIndex].clickAndCollectDesc}
                </h5>
                <p className="text-xs text-slate-300">
                  {isCancelled
                    ? "No further fulfillment actions are required for this order."
                    : STAGES[stageIndex].description}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!isCancelled && (
                  <button
                    type="button"
                    onClick={() => setShowBarcodeModal(true)}
                    className="px-3 py-2 bg-white text-black hover:bg-slate-100 font-black text-xs rounded-xl transition flex items-center gap-1.5 shadow-md active:scale-95 border border-black cursor-pointer"
                  >
                    <QrCode className="w-4 h-4 text-black" />
                    <span>Pickup QR Code</span>
                  </button>
                )}

                {isCourier && hasDriverPhone && !isCancelled && (
                  <a
                    href={`tel:${order.courierDetails?.driverPhone}`}
                    className="px-3 py-2 bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs rounded-xl transition flex items-center gap-1.5 shadow-md active:scale-95"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>Call Courier</span>
                  </a>
                )}
              </div>
            </div>

            {/* Courier Dispatch Details */}
            {isCourier && order.courierDetails && !isCancelled && (
              <div className="mt-4 p-3 bg-slate-900/90 rounded-xl border border-white/15 space-y-2">
                <div className="flex items-center justify-between text-xs gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-slate-200">
                    <Truck className="w-4 h-4 text-purple-400 shrink-0" />
                    {hasAssignedDriver ? (
                      <span>
                        Driver: <strong>{order.courierDetails.driverName}</strong>
                        {order.courierDetails.vehiclePlate && (
                          <>
                            {" "}•{" "}
                            <strong className="font-mono text-purple-300">
                              {order.courierDetails.vehiclePlate}
                            </strong>
                          </>
                        )}
                      </span>
                    ) : order.courierDetails.dispatchHoldState === "held_until_ready" || isPreparing ? (
                      <span>
                        <strong>{order.courierDetails.vanTypeLabel || "Category 84 Van Courier"}</strong> •{" "}
                        <span className="text-amber-300 font-bold">
                          Just-in-Time Hold — Courier dispatches automatically once Merchant marks Packed &amp; Ready
                        </span>
                      </span>
                    ) : (
                      <span>
                        <strong>{order.courierDetails.vanTypeLabel || "Category 84 Van Courier"}</strong> •{" "}
                        <span className="text-emerald-300 font-bold">
                          Live Category 84 Job ({order.courierDetails.linkedCourierJobId || "Active"}) — Awaiting driver
                        </span>
                      </span>
                    )}
                  </div>
                  {order.courierDetails.courierFee != null && (
                    <span className="text-[11px] text-emerald-400 font-black font-mono tabular-nums">
                      Fee: £{Number(order.courierDetails.courierFee).toFixed(2)}
                    </span>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between text-[11px] text-slate-300 border-t border-white/10 pt-1.5 gap-1">
                  <span className="flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-amber-400 shrink-0" />
                    From: {order.courierDetails.pickupAddress || order.selectedMerchant}
                  </span>
                  <span className="flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-emerald-400 shrink-0" />
                    To: {order.courierDetails.deliveryAddress || "Job Site"}
                  </span>
                </div>

                {order.courierDetails.podPhotoUrl && (
                  <div className="text-[11px] text-emerald-200 bg-emerald-950/60 p-2 rounded-lg border border-emerald-500/40 flex items-center justify-between gap-2">
                    <span className="font-bold">Proof of Delivery (POD) Photo Verified</span>
                    <a
                      href={order.courierDetails.podPhotoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-black text-emerald-300 hover:underline"
                    >
                      <span>View POD</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}

                {order.courierDetails.notes && (
                  <div className="text-[11px] text-purple-200 bg-purple-950/60 p-2 rounded-lg border border-purple-800/40 flex items-start gap-1.5 mt-1">
                    <FileText className="w-3.5 h-3.5 text-purple-400 shrink-0 mt-0.5" />
                    <span className="leading-snug">
                      <strong className="text-purple-300">Delivery Notes:</strong>{" "}
                      {order.courierDetails.notes}
                    </span>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        {/* Server-Persisted Order Fulfillment Controls */}
        {!readOnly && (nextPrimaryAction || canCancel) && (
          <div className="mt-4 pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs relative z-10">
            <span className="text-slate-300 font-medium">
              Update Order Progress:
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {canCancel && (
                <button
                  type="button"
                  disabled={isUpdatingStatus}
                  onClick={() => handlePersistStatusTransition("cancelled")}
                  className="px-3 py-1.5 bg-white/10 hover:bg-red-500/30 disabled:opacity-40 text-red-200 border border-white/20 text-xs font-bold rounded-xl transition cursor-pointer"
                >
                  Cancel Order
                </button>
              )}
              {nextPrimaryAction && (
                <button
                  type="button"
                  disabled={isUpdatingStatus}
                  onClick={() => handlePersistStatusTransition(nextPrimaryAction.status)}
                  className="px-3.5 py-1.5 bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-slate-950 text-xs font-black rounded-xl transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                >
                  {isUpdatingStatus ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <>
                      <span>{nextPrimaryAction.label}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        )}
      </motion.div>

      {/* Phase 2: 24-Hour Post-Handover Inspection & Fair Line-Item Partial Hold Panel */}
      {showInspectionPanel && (
        <div className="p-4 sm:p-5 bg-white text-black rounded-3xl border border-black shadow-sm space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-black/15 pb-3">
            <div className="space-y-0.5">
              <h5 className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
                <Scale className="w-4 h-4 text-blue-700" />
                24-Hour Handover Inspection &amp; Fair Line-Item Escrow
              </h5>
              <p className="text-xs text-black/80 tabular-nums">
                {order.escrowStatus === "released"
                  ? `All undisputed funds (£${Number(order.releasedAmountGbp || order.paidAmountGbp || order.totalAmount || 0).toFixed(2)}) released to ${order.selectedMerchant}.`
                  : inspectionTimeRemaining
                  ? `Inspection window: ${inspectionTimeRemaining}. Only flagged items are held — undisputed goods release normally.`
                  : "Check items on site. Only an affected line item is held if something is wrong or missing."}
              </p>
            </div>

            {!readOnly && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {order.bomOrderPaid && order.escrowStatus !== "released" && (
                  <button
                    type="button"
                    disabled={isReleasingInspection}
                    onClick={handleConfirmInspectionRelease}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl border border-black transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isReleasingInspection ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    <span>All Good — Release Merchant Funds</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowIssueForm(!showIssueForm)}
                  className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-black font-bold text-xs rounded-xl border border-black transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5 text-red-700" />
                  <span>{showIssueForm ? "Cancel Issue Form" : "Report Line-Item Issue"}</span>
                </button>
              </div>
            )}
          </div>

          {showIssueForm && !readOnly && (
            <form
              onSubmit={handleSubmitLineIssue}
              className="p-3.5 bg-slate-50 rounded-2xl border border-black space-y-2.5 text-xs"
            >
              <p className="font-black text-black">
                Fair Partial Line-Item Hold — Never Freezes Whole Order for Small Errors
              </p>
              <p className="text-[11px] text-black/80">
                Only the affected item&apos;s value is held. Low-value issues (≤ £25 default) unlock 1-tap{" "}
                <strong>Refund Without Return</strong> so nobody wastes time driving back to the branch.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] font-black text-black uppercase block mb-1">
                    Issue Type
                  </label>
                  <select
                    value={issueReason}
                    onChange={(e) => setIssueReason(e.target.value as any)}
                    className="w-full p-2 rounded-xl border border-black bg-white text-black text-xs font-bold"
                  >
                    <option value="wrong_item">Wrong Item Supplied (Line Hold)</option>
                    <option value="damaged">Damaged Item (Line Hold)</option>
                    <option value="missing_qty">Missing Quantity (Line Hold)</option>
                    <option value="not_delivered">Whole Order Not Delivered (Full Hold)</option>
                    <option value="catastrophic_defect">Major / Catastrophic Defect (Full Hold)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-black text-black uppercase block mb-1">
                    Affected Line Item
                  </label>
                  <select
                    value={issueItemId}
                    disabled={issueReason === "not_delivered" || issueReason === "catastrophic_defect"}
                    onChange={(e) => setIssueItemId(e.target.value)}
                    className="w-full p-2 rounded-xl border border-black bg-white text-black text-xs font-bold disabled:opacity-50"
                  >
                    {(order.items || []).map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.quantity}x {it.name} (£{Number(it.unitCost || 0).toFixed(2)} ea)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-black text-black uppercase block mb-1">
                    Affected Qty
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    disabled={issueReason === "not_delivered" || issueReason === "catastrophic_defect"}
                    value={issueQty}
                    onChange={(e) => setIssueQty(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full p-2 rounded-xl border border-black bg-white text-black font-mono text-xs font-bold disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={issueDesc}
                  onChange={(e) => setIssueDesc(e.target.value)}
                  placeholder="Describe the issue (e.g. Received 15mm elbow instead of 22mm compression fitting)"
                  className="p-2 rounded-xl border border-black bg-white text-black text-xs"
                />
                <input
                  type="url"
                  value={issuePhotoUrl}
                  onChange={(e) => setIssuePhotoUrl(e.target.value)}
                  placeholder="Optional HTTPS photo proof URL"
                  className="p-2 rounded-xl border border-black bg-white text-black text-xs"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isSubmittingIssue}
                  className="px-4 py-2 bg-slate-900 hover:bg-black text-white font-black text-xs rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingIssue ? "Logging Hold..." : "Log Line-Item Hold"}
                </button>
              </div>
            </form>
          )}

          {lineDisputes.length > 0 && (
            <div className="space-y-2">
              {lineDisputes.map((d) => (
                <div
                  key={d.id}
                  className="p-3 rounded-2xl bg-slate-50 border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-black text-black">
                        {d.affectedQuantity}x {d.itemName}
                      </span>
                      <span className="font-mono font-black text-red-700 tabular-nums">
                        Held: £{Number(d.disputedAmountGbp).toFixed(2)}
                      </span>
                      <span className="text-[10px] font-bold text-black/75">
                        · {d.isMicroDispute ? `Micro-Dispute (≤ £${d.microDisputeThresholdGbp})` : d.holdType === "full_order" ? "Full Order Hold" : "Partial Line Hold"}
                      </span>
                      <span className="text-[10px] font-black uppercase text-blue-800">
                        · {d.status === "resolved" ? `Resolved: ${String(d.resolution || "").replace(/_/g, " ")}` : "Open"}
                      </span>
                    </div>
                    <p className="text-[11px] text-black/80">{d.description}</p>
                  </div>

                  {d.status === "open" && !readOnly && (
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {d.isMicroDispute && (
                        <button
                          type="button"
                          disabled={resolvingDisputeId === d.id}
                          onClick={() => handleResolveDispute(d.id, "refund_without_return")}
                          className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[11px] rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                        >
                          Refund Without Return
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={resolvingDisputeId === d.id}
                        onClick={() => handleResolveDispute(d.id, "free_replacement")}
                        className="px-2.5 py-1.5 bg-white hover:bg-slate-100 text-black font-bold text-[11px] rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                      >
                        Free Replacement
                      </button>
                      <button
                        type="button"
                        disabled={resolvingDisputeId === d.id}
                        onClick={() => handleResolveDispute(d.id, "dismiss_and_release")}
                        className="px-2.5 py-1.5 bg-slate-200 hover:bg-slate-300 text-black font-bold text-[11px] rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                      >
                        Dismiss &amp; Release
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Phase 4: Post-Job Leftover Materials (Return for Credit vs Store as Spare in Property Passport) */}
      {!isCancelled && ["collected", "delivered", "self_purchased"].includes(String(currentStatus)) && (
        <div className="p-4 sm:p-5 bg-white text-black rounded-3xl border border-black shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h5 className="text-xs font-black text-black uppercase tracking-wider">
                Post-Job Leftover Materials &amp; Spare Inventory
              </h5>
              <p className="text-xs text-black/80 mt-0.5">
                Log unused unopened packs for merchant credit return, or save leftover tiles/paint/fittings directly into the Property Passport as spares.
              </p>
            </div>
            {!readOnly && (
              <button
                type="button"
                onClick={() => setShowLeftoverForm(!showLeftoverForm)}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-black font-black text-xs rounded-xl border border-black transition cursor-pointer shrink-0"
              >
                {showLeftoverForm ? "Close Leftover Form" : "Log Leftover / Spare"}
              </button>
            )}
          </div>

          {showLeftoverForm && !readOnly && (
            <form
              onSubmit={handleSaveLeftover}
              className="p-3.5 bg-slate-50 rounded-2xl border border-black space-y-2.5 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  value={leftoverItemId}
                  onChange={(e) => setLeftoverItemId(e.target.value)}
                  className="p-2 rounded-xl border border-black bg-white text-black font-bold text-xs"
                >
                  {(order.items || []).map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} (£{Number(it.unitCost || 0).toFixed(2)}/{it.unit || "unit"})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="0.1"
                  step="0.1"
                  value={leftoverQty}
                  onChange={(e) => setLeftoverQty(e.target.value)}
                  placeholder="Leftover qty"
                  className="p-2 rounded-xl border border-black bg-white text-black font-bold text-xs tabular-nums"
                />
                <select
                  value={leftoverDisposition}
                  onChange={(e) => setLeftoverDisposition(e.target.value as any)}
                  className="p-2 rounded-xl border border-black bg-white text-black font-bold text-xs"
                >
                  <option value="stored_as_spare">Store as Spare in Property Passport</option>
                  <option value="return_requested">Request Return to Merchant for Credit</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {leftoverDisposition === "stored_as_spare" && (
                  <input
                    type="text"
                    value={leftoverLocation}
                    onChange={(e) => setLeftoverLocation(e.target.value)}
                    placeholder="Storage location (e.g. Garage Shelf, Under Stairs, Loft)"
                    className="p-2 rounded-xl border border-black bg-white text-black text-xs"
                  />
                )}
                <input
                  type="text"
                  value={leftoverNotes}
                  onChange={(e) => setLeftoverNotes(e.target.value)}
                  placeholder="Batch / colour code or condition note (optional)"
                  className={`p-2 rounded-xl border border-black bg-white text-black text-xs ${
                    leftoverDisposition === "return_requested" ? "sm:col-span-2" : ""
                  }`}
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isSavingLeftover}
                  className="px-4 py-2 bg-black hover:bg-slate-800 text-white font-black text-xs rounded-xl border border-black cursor-pointer disabled:opacity-50"
                >
                  {isSavingLeftover ? "Saving..." : "Record Leftover Material"}
                </button>
              </div>
            </form>
          )}

          {Array.isArray(order.leftovers) && order.leftovers.length > 0 && (
            <div className="space-y-1.5">
              {order.leftovers.map((lv: any) => (
                <div
                  key={lv.id}
                  className="p-2.5 rounded-xl bg-slate-50 border border-black flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <p className="font-black text-black">
                      {lv.leftoverQuantity}× {lv.itemName}{" "}
                      <span className="font-bold text-black/70">
                        ({lv.disposition === "stored_as_spare" ? `Stored: ${lv.storageLocation || "Property"}` : "Return Requested"})
                      </span>
                    </p>
                    {lv.notes && <p className="text-[11px] text-black/75">{lv.notes}</p>}
                  </div>
                  <span className="font-mono font-black text-black tabular-nums">
                    Est. £{Number(lv.estimatedValueGbp || 0).toFixed(2)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Property Passport & Manifest Summary */}
      <div className="p-4 bg-white text-black rounded-3xl border border-black shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-blue-50 text-blue-700 flex items-center justify-center font-bold shrink-0 border border-black">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h5 className="text-xs font-black text-black uppercase tracking-wider">
                {order.propertyPassportSynced
                  ? "Property Passport Digital Twin Synced"
                  : "Job Materials Manifest Recorded"}
              </h5>
              <span className="text-[10px] font-black bg-blue-100 text-black px-2 py-0.5 rounded-full border border-black">
                {order.items?.length || 0} Parts Tracked
              </span>
            </div>
            <p className="text-xs text-black/80 mt-0.5">
              {order.propertyPassportSynced
                ? "Ordered components and warranty records are synced to the linked Property Passport."
                : "Itemized parts, SKUs, and VAT totals are stored securely on this job record."}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowItemManifest(!showItemManifest)}
          className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-black font-bold text-xs rounded-xl border border-black transition flex items-center justify-center gap-1 shrink-0 cursor-pointer"
        >
          <span>{showItemManifest ? "Hide Manifest" : "View Manifest"}</span>
          {showItemManifest ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Collapsible Item Manifest */}
      <AnimatePresence>
        {showItemManifest && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="p-4 bg-slate-50 text-black rounded-3xl border border-black space-y-2.5 overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-black/20 pb-2">
              <h5 className="font-black text-xs text-black uppercase tracking-wide flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-blue-700" />
                Itemized Order Manifest ({order.items?.length || 0} Line Items)
              </h5>
              <span className="font-mono text-xs font-black text-black">
                Total: £{Number(order.totalAmount || 0).toFixed(2)} (Inc. VAT)
              </span>
            </div>

            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {(order.items || []).map((item, idx) => (
                <div
                  key={item.id || idx}
                  className="p-2.5 bg-white rounded-xl border border-black flex items-center justify-between text-xs"
                >
                  <div className="flex-1 min-w-0 pr-2">
                    <p className="font-bold text-black truncate">
                      {item.quantity}x {item.name}
                    </p>
                    <p className="text-[10px] text-black/70">
                      SKU: <span className="font-mono text-black">{item.sku || "TRADE-PART"}</span> •{" "}
                      {item.category || "Materials"}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-black text-emerald-800">
                      £{Number(item.totalCost ?? (item.quantity || 1) * (item.unitCost || 0)).toFixed(2)}
                    </p>
                    <p className="text-[10px] text-black/60">
                      £{Number(item.unitCost || 0).toFixed(2)} / {item.unit || "unit"}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Local Vector QR Code Modal (zero external QR image tracking) */}
      <AnimatePresence>
        {showBarcodeModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="w-full max-w-sm bg-white text-black p-6 rounded-3xl border border-black shadow-2xl text-center space-y-4"
            >
              <div className="space-y-1">
                <span className="text-[10px] font-black uppercase bg-slate-100 text-black px-2.5 py-1 rounded-full border border-black">
                  Trade Counter Fast-Track QR
                </span>
                <h4 className="text-lg font-black text-black font-mono mt-1">
                  {order.pickupReferenceCode}
                </h4>
                <p className="text-xs text-black/80">
                  Show at the {order.selectedMerchant} express collection counter.
                </p>
              </div>

              <div className="p-4 bg-white rounded-2xl border-2 border-black inline-block shadow-inner">
                <QRCodeSVG
                  value={order.pickupReferenceCode || order.id}
                  size={192}
                  level="M"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowBarcodeModal(false)}
                className="w-full py-2.5 bg-slate-900 hover:bg-black text-white font-black text-xs rounded-xl transition cursor-pointer"
              >
                Close QR Code
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
