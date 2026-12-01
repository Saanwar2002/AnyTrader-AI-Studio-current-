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
} from "lucide-react";
import { toast } from "sonner";
import { BOMOrderRecord, updateBOMOrderStatus } from "@/src/services/bomMerchantService";
import {
  formatBomStatusLabel,
  getAllowedNextBomStatuses,
  getNextPrimaryBomAction,
  isTerminalBomStatus,
  mapBomStatusToTrackerStage,
  type BomOrderStatus,
  type BomTrackerStage,
} from "@/src/lib/bomMaterialsHelpers";

export type OrderTrackerStage = BomTrackerStage;

interface BomOrderStatusTrackerProps {
  order: BOMOrderRecord;
  onStatusUpdate?: (newStatus: BOMOrderRecord["status"]) => void;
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
  readOnly = false,
}: BomOrderStatusTrackerProps) {
  const [currentStatus, setCurrentStatus] = useState<BOMOrderRecord["status"]>(order.status);
  const [showItemManifest, setShowItemManifest] = useState(false);
  const [showBarcodeModal, setShowBarcodeModal] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  useEffect(() => {
    setCurrentStatus(order.status);
  }, [order.id, order.status]);

  const isCourier = order.fulfillmentType === "courier_dispatch";
  const isCancelled = currentStatus === "cancelled";
  const currentStage = mapBomStatusToTrackerStage(currentStatus);
  const stageIndex = STAGES.findIndex((s) => s.id === currentStage);
  const nextPrimaryAction = !readOnly
    ? getNextPrimaryBomAction(currentStatus, order.fulfillmentType)
    : null;
  const canCancel =
    !readOnly &&
    getAllowedNextBomStatuses(currentStatus, order.fulfillmentType).includes("cancelled");

  const handlePersistStatusTransition = async (targetStatus: BomOrderStatus) => {
    if (isUpdatingStatus || isTerminalBomStatus(currentStatus)) return;
    setIsUpdatingStatus(true);
    try {
      const result = await updateBOMOrderStatus(order.id, targetStatus);
      setCurrentStatus(result.status);
      if (onStatusUpdate) {
        onStatusUpdate(result.status);
      }
      toast.success(`Order updated: ${formatBomStatusLabel(result.status)}`);
    } catch (err: any) {
      console.error("Failed to update BOM order status:", err);
      toast.error(err?.message || "Failed to update materials order status.");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const hasAssignedDriver = Boolean(order.courierDetails?.driverName);
  const hasDriverPhone = Boolean(order.courierDetails?.driverPhone);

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
                  1-Click Materials Order Tracker
                </h4>
                <span className="text-[10px] bg-white/10 text-amber-300 font-extrabold px-2 py-0.5 rounded-full border border-white/20 uppercase tracking-wider">
                  {formatBomStatusLabel(currentStatus)}
                </span>
              </div>
              <p className="text-xs text-slate-300 font-medium mt-0.5">
                Ref: <strong className="font-mono text-amber-300">{order.pickupReferenceCode}</strong> •{" "}
                {order.selectedMerchant}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="px-3 py-1.5 bg-white/10 rounded-2xl border border-white/15 text-right">
              <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider block">
                {isCancelled
                  ? "Status"
                  : currentStage === "delivered"
                  ? "Fulfillment"
                  : isCourier
                  ? "Delivery Window"
                  : "Collection"}
              </span>
              <span className="text-xs font-black text-emerald-400 flex items-center justify-end gap-1">
                {isCancelled ? (
                  <span className="text-red-400">Cancelled</span>
                ) : currentStage === "delivered" ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" /> Complete
                  </>
                ) : (
                  <>
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    {isCourier
                      ? order.courierDetails?.scheduledTime || "Scheduled"
                      : "Counter Fast-Track"}
                  </>
                )}
              </span>
            </div>
          </div>
        </div>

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
                    ) : (
                      <span>
                        <strong>{order.courierDetails.vanTypeLabel || "Category 84 Van Courier"}</strong> •{" "}
                        <span className="text-amber-300 font-bold">
                          Awaiting local courier driver assignment
                        </span>
                      </span>
                    )}
                  </div>
                  {order.courierDetails.courierFee != null && (
                    <span className="text-[11px] text-emerald-400 font-black font-mono">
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
