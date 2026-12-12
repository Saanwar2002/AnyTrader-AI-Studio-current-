import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Store,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Package,
  Truck,
  KeyRound,
  RefreshCw,
  ArrowLeftRight,
  Layers,
  ShieldCheck,
  PoundSterling,
  Loader2,
  ExternalLink,
  BellRing,
} from "lucide-react";
import { toast } from "sonner";
import {
  fetchMerchantPortalDashboard,
  registerLocalPartnerMerchant,
  createMerchantConnectOnboardingLink,
  submitMerchantFulfillmentAction,
  submitMerchantRfqQuote,
  type TradeMerchantClientRecord,
  type MerchantFulfillmentActionInput,
} from "@/src/services/bomMerchantService";
import { playSound } from "@/src/lib/sound";

const DOMAIN_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "builders_merchant", label: "Builders Merchant" },
  { id: "plumbing_heating", label: "Plumbing & Heating" },
  { id: "electrical_wholesaler", label: "Electrical Wholesaler" },
  { id: "timber_flooring", label: "Timber & Flooring" },
  { id: "decorating_paint", label: "Decorating & Paint" },
  { id: "automotive_parts", label: "Automotive Parts & Tyres" },
  { id: "glazing_bespoke", label: "Glazing & Made-to-Measure" },
  { id: "hire_plant_skips", label: "Plant, Scaffold & Skip Hire" },
  { id: "landscaping_garden", label: "Landscaping & Fencing" },
  { id: "event_catering", label: "Events & Catering Supply" },
  { id: "general_hardware", label: "General Hardware & Fixings" },
];

function formatCountdown(iso?: string | null): string {
  if (!iso) return "Awaiting ETA";
  const diffMs = new Date(iso).getTime() - Date.now();
  const absMins = Math.round(Math.abs(diffMs) / 60000);
  const hrs = Math.floor(absMins / 60);
  const mins = absMins % 60;
  const label = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  return diffMs >= 0 ? `${label} remaining` : `${label} overdue`;
}

export interface MerchantOrderActionCardProps {
  order: Record<string, any>;
  onExecuteAction: (orderId: string, payload: MerchantFulfillmentActionInput) => Promise<void>;
  isUrgent?: boolean;
}

export function MerchantOrderActionCard({
  order,
  onExecuteAction,
  isUrgent = false,
}: MerchantOrderActionCardProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [readyMins, setReadyMins] = useState<string>(
    String(isUrgent ? order.prepWindowMaxMinutes || 45 : order.prepWindowMaxMinutes || 150)
  );
  const [bayRef, setBayRef] = useState<string>(order.bayReference || "Trade Counter Bay 1");
  const [handoverPinInput, setHandoverPinInput] = useState<string>("");
  const [activePanel, setActivePanel] = useState<"none" | "substitute" | "partial" | "handover">("none");

  const items: any[] = Array.isArray(order.items) ? order.items : [];
  const [subItemId, setSubItemId] = useState<string>(items[0]?.id ? String(items[0].id) : "");
  const [subName, setSubName] = useState<string>("");
  const [subSku, setSubSku] = useState<string>("");
  const [subDelta, setSubDelta] = useState<string>("0");
  const [subReason, setSubReason] = useState<string>("");

  const [readyIds, setReadyIds] = useState<string[]>(items.map((i) => String(i.id)));
  const [backorderNote, setBackorderNote] = useState<string>("Arriving on next morning branch van");

  const runAction = async (actionKey: string, payload: MerchantFulfillmentActionInput) => {
    setBusyAction(actionKey);
    try {
      await onExecuteAction(order.id, payload);
      setActivePanel("none");
      setHandoverPinInput("");
    } finally {
      setBusyAction(null);
    }
  };

  const status = String(order.status || "ordered").toLowerCase();
  const isCourier = order.fulfillmentType === "courier_dispatch";
  const isCompleted = ["collected", "delivered", "cancelled"].includes(status);

  return (
    <div
      className={`rounded-xl border border-black p-4 space-y-4 ${
        isUrgent ? "bg-red-50/70" : "bg-white"
      }`}
    >
      {/* Top Order Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            {isUrgent && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-black uppercase tracking-wider">
                <BellRing className="w-3 h-3" />
                URGENT PRIORITY
              </span>
            )}
            <span className="text-xs font-black uppercase tracking-wider text-black tabular-nums">
              {order.pickupReferenceCode}
            </span>
            <span className="text-xs font-bold text-black/70">
              · {status.replace(/_/g, " ").toUpperCase()}
            </span>
          </div>
          <h3 className="text-base font-black text-black">{order.jobTitle || order.phaseLabel}</h3>
          <p className="text-xs text-black/80">
            Collector: <strong className="text-black">{order.authorizedCollectorName}</strong> ·{" "}
            {isCourier ? "Category 84 Courier Dispatch" : "Counter Click & Collect"} ·{" "}
            {order.bomOrderPaid ? "Escrow Funded" : "Payment Pending"}
          </p>
          {order.urgentReason && (
            <p className="text-xs font-bold text-red-800">Urgent note: {order.urgentReason}</p>
          )}
        </div>

        <div className="text-right space-y-1">
          <p className="text-lg font-black text-black tabular-nums">
            £{Number(order.totalAmount || 0).toFixed(2)}
          </p>
          <p className="text-xs font-bold text-black tabular-nums flex items-center justify-end gap-1">
            <Clock className="w-3.5 h-3.5" />
            {formatCountdown(order.estimatedReadyByIso)}
          </p>
        </div>
      </div>

      {/* Itemized BOM Table */}
      <div className="rounded-lg border border-black bg-white overflow-hidden">
        <div className="px-3 py-2 bg-slate-50 border-b border-black flex items-center justify-between">
          <span className="text-xs font-black text-black uppercase tracking-wider">
            Picking List ({items.length} {items.length === 1 ? "line" : "lines"})
          </span>
          {order.bayReference && (
            <span className="text-xs font-bold text-black">Bay: {order.bayReference}</span>
          )}
        </div>
        <div className="divide-y divide-black/15">
          {items.map((item, idx) => (
            <div key={item.id || idx} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <p className="font-bold text-black truncate">{item.name}</p>
                <p className="text-black/70">
                  SKU: {item.sku || "Standard Trade"} · {item.category || "Materials"}
                </p>
              </div>
              <div className="text-right shrink-0 tabular-nums">
                <p className="font-black text-black">
                  {item.quantity} × {item.unit || "unit"}
                </p>
                <p className="text-black/70">£{Number(item.unitCost ?? 0).toFixed(2)} ea</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Pending Substitute / Partial Pack Callouts */}
      {order.pendingSubstitute && (
        <div className="rounded-lg border border-black bg-amber-50 p-3 text-xs text-black space-y-1">
          <p className="font-black">
            Substitute Proposal ({order.pendingSubstitute.status.toUpperCase()}):{" "}
            {order.pendingSubstitute.originalItemName} → {order.pendingSubstitute.proposedName}
          </p>
          <p>
            SKU: {order.pendingSubstitute.proposedSku} · Delta:{" "}
            <span className="tabular-nums font-bold">
              {Number(order.pendingSubstitute.unitPriceDeltaGbp) >= 0 ? "+" : ""}£
              {Number(order.pendingSubstitute.unitPriceDeltaGbp || 0).toFixed(2)}/unit
            </span>{" "}
            · {order.pendingSubstitute.reason}
          </p>
        </div>
      )}

      {order.partialReadySummary && (
        <div className="rounded-lg border border-black bg-slate-50 p-3 text-xs text-black">
          <span className="font-black">Partial Ready Logged:</span>{" "}
          {order.partialReadySummary.readyItemIds?.length || 0} ready ·{" "}
          {order.partialReadySummary.backorderedItemIds?.length || 0} backordered —{" "}
          {order.partialReadySummary.backorderEtaNote}
        </div>
      )}

      {/* 1-Tap Counter Actions */}
      {!isCompleted && (
        <div className="space-y-3 pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {["ordered", "ready_to_pay"].includes(status) && (
              <div className="flex items-center gap-1.5 sm:col-span-2">
                <input
                  type="number"
                  min={15}
                  max={480}
                  value={readyMins}
                  onChange={(e) => setReadyMins(e.target.value)}
                  className="w-20 px-2 py-2 rounded-lg border border-black bg-white text-xs font-bold text-black tabular-nums"
                  aria-label="Estimated prep minutes"
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runAction("accept_order", {
                      action: "accept_order",
                      readyInMinutes: Math.max(15, Math.min(480, Number(readyMins) || 150)),
                    })
                  }
                  className="flex-1 py-2 px-3 rounded-lg border border-black bg-black text-white text-xs font-black hover:bg-slate-800 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busyAction === "accept_order" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  Accept &amp; Confirm Stock
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setActivePanel(activePanel === "substitute" ? "none" : "substitute")}
              className="py-2 px-3 rounded-lg border border-black bg-white text-black text-xs font-black hover:bg-slate-100 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              Propose Substitute
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setActivePanel(activePanel === "partial" ? "none" : "partial")}
              className="py-2 px-3 rounded-lg border border-black bg-white text-black text-xs font-black hover:bg-slate-100 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              Mark Partial Ready
            </button>

            {status !== "ready_for_pickup" ? (
              <div className="flex items-center gap-1.5 sm:col-span-2">
                <input
                  type="text"
                  value={bayRef}
                  onChange={(e) => setBayRef(e.target.value)}
                  placeholder="Bay / Counter Ref"
                  className="w-36 px-2 py-2 rounded-lg border border-black bg-white text-xs font-bold text-black"
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runAction("mark_ready_for_pickup", {
                      action: "mark_ready_for_pickup",
                      bayReference: bayRef.trim() || "Trade Counter Bay 1",
                    })
                  }
                  className="flex-1 py-2 px-3 rounded-lg border border-black bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busyAction === "mark_ready_for_pickup" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isCourier ? (
                    <Truck className="w-3.5 h-3.5" />
                  ) : (
                    <Package className="w-3.5 h-3.5" />
                  )}
                  {isCourier ? "Packed — Dispatch Courier" : "Mark Packed & Ready"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setActivePanel(activePanel === "handover" ? "none" : "handover")}
                className="sm:col-span-2 py-2 px-3 rounded-lg border border-black bg-blue-700 text-white text-xs font-black hover:bg-blue-800 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Confirm Handover (6-Digit PIN)
              </button>
            )}
          </div>

          {/* Inline Substitute Proposal Panel */}
          {activePanel === "substitute" && (
            <div className="rounded-lg border border-black bg-slate-50 p-3 space-y-2.5">
              <p className="text-xs font-black text-black">Propose Substitute SKU (1-Tap Buyer Approval)</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={subItemId}
                  onChange={(e) => setSubItemId(e.target.value)}
                  className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs font-bold text-black"
                >
                  {items.map((item) => (
                    <option key={item.id} value={String(item.id)}>
                      Replace: {item.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  placeholder="Proposed replacement product name"
                  className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs text-black"
                />
                <input
                  type="text"
                  value={subSku}
                  onChange={(e) => setSubSku(e.target.value)}
                  placeholder="Proposed SKU (e.g. MP-4421)"
                  className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs text-black"
                />
                <input
                  type="number"
                  step="0.01"
                  value={subDelta}
                  onChange={(e) => setSubDelta(e.target.value)}
                  placeholder="Unit price delta (£)"
                  className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs text-black tabular-nums"
                />
              </div>
              <input
                type="text"
                value={subReason}
                onChange={(e) => setSubReason(e.target.value)}
                placeholder="Reason (e.g. Exact spec equivalent in stock today)"
                className="w-full px-2.5 py-2 rounded-lg border border-black bg-white text-xs text-black"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActivePanel("none")}
                  className="px-3 py-1.5 rounded-lg border border-black bg-white text-xs font-bold text-black cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!subItemId || !subName.trim() || !subReason.trim() || busyAction !== null}
                  onClick={() =>
                    runAction("propose_substitute", {
                      action: "propose_substitute",
                      substitute: {
                        originalItemId: subItemId,
                        proposedName: subName.trim(),
                        proposedSku: subSku.trim() || "SUB-SKU",
                        unitPriceDeltaGbp: Number(subDelta) || 0,
                        reason: subReason.trim(),
                      },
                    })
                  }
                  className="px-3 py-1.5 rounded-lg border border-black bg-black text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  Send Substitute Proposal
                </button>
              </div>
            </div>
          )}

          {/* Inline Partial Ready Panel */}
          {activePanel === "partial" && (
            <div className="rounded-lg border border-black bg-slate-50 p-3 space-y-2.5">
              <p className="text-xs font-black text-black">Select Items Packed &amp; Ready Now</p>
              <div className="space-y-1.5">
                {items.map((item) => {
                  const id = String(item.id);
                  const checked = readyIds.includes(id);
                  return (
                    <label key={id} className="flex items-center gap-2 text-xs text-black cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setReadyIds((prev) =>
                            prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                          )
                        }
                      />
                      <span className="font-bold">{item.name}</span>
                      <span className="text-black/60">({checked ? "Ready" : "Backordered"})</span>
                    </label>
                  );
                })}
              </div>
              <input
                type="text"
                value={backorderNote}
                onChange={(e) => setBackorderNote(e.target.value)}
                placeholder="Backorder ETA note"
                className="w-full px-2.5 py-2 rounded-lg border border-black bg-white text-xs text-black"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActivePanel("none")}
                  className="px-3 py-1.5 rounded-lg border border-black bg-white text-xs font-bold text-black cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => {
                    const allIds = items.map((i) => String(i.id));
                    const backorderedItemIds = allIds.filter((id) => !readyIds.includes(id));
                    return runAction("mark_partial_ready", {
                      action: "mark_partial_ready",
                      partialReady: {
                        readyItemIds: readyIds,
                        backorderedItemIds,
                        backorderEtaNote: backorderNote.trim(),
                      },
                    });
                  }}
                  className="px-3 py-1.5 rounded-lg border border-black bg-black text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  Save Partial Ready Status
                </button>
              </div>
            </div>
          )}

          {/* Inline 6-Digit Handover PIN Verification */}
          {activePanel === "handover" && (
            <div className="rounded-lg border border-black bg-blue-50 p-3 space-y-2.5">
              <p className="text-xs font-black text-black">
                Ask collector ({order.authorizedCollectorName}) for their 6-digit Handover PIN
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  maxLength={6}
                  value={handoverPinInput}
                  onChange={(e) => setHandoverPinInput(e.target.value.replace(/[^0-9]/g, ""))}
                  placeholder="6-digit PIN"
                  className="w-40 px-3 py-2 rounded-lg border border-black bg-white text-sm font-black tracking-widest text-black tabular-nums"
                />
                <button
                  type="button"
                  disabled={handoverPinInput.length !== 6 || busyAction !== null}
                  onClick={() =>
                    runAction("confirm_handover", {
                      action: "confirm_handover",
                      handoverPin: handoverPinInput,
                    })
                  }
                  className="px-4 py-2 rounded-lg border border-black bg-black text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  Verify PIN &amp; Complete Handover
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function MerchantPortal() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [merchant, setMerchant] = useState<TradeMerchantClientRecord | null>(null);
  const [stats, setStats] = useState({
    urgentActiveCount: 0,
    standardActiveCount: 0,
    readyForPickupCount: 0,
    completedCount: 0,
    accuracyScore: 100,
    totalPaidOutGbp: 0,
    pendingPayoutGbp: 0,
  });
  const [urgentOrders, setUrgentOrders] = useState<Record<string, any>[]>([]);
  const [standardOrders, setStandardOrders] = useState<Record<string, any>[]>([]);
  const [completedOrders, setCompletedOrders] = useState<Record<string, any>[]>([]);
  const [recentPayouts, setRecentPayouts] = useState<Record<string, any>[]>([]);
  const [openRfqs, setOpenRfqs] = useState<Record<string, any>[]>([]);
  const [rfqDrafts, setRfqDrafts] = useState<
    Record<
      string,
      {
        confirmedBasketTotal: string;
        stockStatus: "all_in_stock" | "partial_stock" | "substitutes_proposed";
        prepEtaMinutes: string;
        notes: string;
      }
    >
  >({});
  const [submittingRfqId, setSubmittingRfqId] = useState<string | null>(null);
  const [connectBusy, setConnectBusy] = useState(false);
  const [regBusy, setRegBusy] = useState(false);
  const chimedUrgentRef = useRef(false);

  // Registration form state
  const [businessName, setBusinessName] = useState("");
  const [branchName, setBranchName] = useState("");
  const [address, setAddress] = useState("");
  const [postcode, setPostcode] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [selectedTypes, setSelectedTypes] = useState<string[]>(["builders_merchant"]);
  const [prepMin, setPrepMin] = useState("120");
  const [prepMax, setPrepMax] = useState("180");
  const [supportsUrgent, setSupportsUrgent] = useState(true);

  const loadDashboard = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const data = await fetchMerchantPortalDashboard();
      setMerchant(data.merchant);
      setStats(data.stats);
      setUrgentOrders(data.urgentOrders || []);
      setStandardOrders(data.standardOrders || []);
      setCompletedOrders(data.completedOrders || []);
      setRecentPayouts(data.recentPayouts || []);
      const incomingRfqs = Array.isArray(data.openRfqs) ? data.openRfqs : [];
      setOpenRfqs(incomingRfqs);
      setRfqDrafts((prev) => {
        const next = { ...prev };
        for (const r of incomingRfqs) {
          if (!next[r.id]) {
            next[r.id] = {
              confirmedBasketTotal: Number(r.estimatedSubtotalGbp || 0).toFixed(2),
              stockStatus: "all_in_stock",
              prepEtaMinutes: String(r.prepUrgency === "urgent" ? 45 : 150),
              notes: "",
            };
          }
        }
        return next;
      });
      if ((data.urgentOrders || []).length > 0 && !chimedUrgentRef.current) {
        chimedUrgentRef.current = true;
        try {
          playSound("alert");
        } catch {
          // Ignore browser autoplay restrictions
        }
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load Merchant Portal.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard(false);
  }, [loadDashboard]);

  const handleOrderAction = async (orderId: string, payload: MerchantFulfillmentActionInput) => {
    try {
      const res = await submitMerchantFulfillmentAction(orderId, payload);
      if (res.courierJobPublished) {
        toast.success("Order marked Packed & Ready — Category 84 Courier dispatched automatically!");
      } else {
        toast.success(`Updated order (${payload.action.replace(/_/g, " ")})`);
      }
      await loadDashboard(true);
    } catch (err: any) {
      toast.error(err?.message || "Action failed.");
    }
  };

  const handleSubmitPortalRfqQuote = async (rfqId: string) => {
    const draft = rfqDrafts[rfqId];
    const totalNum = parseFloat(draft?.confirmedBasketTotal || "0");
    if (!Number.isFinite(totalNum) || totalNum <= 0) {
      toast.error("Enter a valid confirmed basket total ex-VAT (£).");
      return;
    }
    setSubmittingRfqId(rfqId);
    try {
      await submitMerchantRfqQuote(rfqId, {
        merchantId: merchant?.id,
        confirmedBasketTotalGbp: totalNum,
        stockStatus: draft?.stockStatus || "all_in_stock",
        prepEtaMinutes: Math.max(15, Math.min(720, Number(draft?.prepEtaMinutes) || 150)),
        priceValidMinutes: 240,
        notes: draft?.notes?.trim() || undefined,
      });
      toast.success("Confirmed live RFQ quote sent to buyer!");
      await loadDashboard(true);
    } catch (err: any) {
      toast.error(err?.message || "Failed to send live RFQ quote.");
    } finally {
      setSubmittingRfqId(null);
    }
  };

  const handleConnectOnboarding = async () => {
    setConnectBusy(true);
    try {
      const res = await createMerchantConnectOnboardingLink(merchant?.id);
      window.location.assign(res.onboardingUrl);
    } catch (err: any) {
      toast.error(err?.message || "Stripe Connect onboarding is unavailable right now.");
    } finally {
      setConnectBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTypes.length === 0) {
      toast.error("Please select at least one merchant trade domain.");
      return;
    }
    setRegBusy(true);
    try {
      await registerLocalPartnerMerchant({
        businessName: businessName.trim(),
        branchName: branchName.trim(),
        address: address.trim(),
        postcode: postcode.trim().toUpperCase(),
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim(),
        merchantTypes: selectedTypes,
        prepWindowMinMinutes: Number(prepMin) || 120,
        prepWindowMaxMinutes: Number(prepMax) || 180,
        supportsUrgentPrep: supportsUrgent,
        urgentPrepMaxMinutes: 60,
      });
      toast.success("Partner merchant application submitted for AnyTrader review.");
      await loadDashboard(true);
    } catch (err: any) {
      toast.error(err?.message || "Registration failed.");
    } finally {
      setRegBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto p-6 flex items-center justify-center min-h-[50vh]">
        <Loader2 className="w-7 h-7 animate-spin text-black" />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 space-y-6">
      {/* Header Bar */}
      <div className="rounded-xl border border-black bg-white p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl border border-black bg-slate-50 flex items-center justify-center">
            <Store className="w-6 h-6 text-black" />
          </div>
          <div>
            <h1 className="text-xl font-black text-black">
              {merchant ? `${merchant.businessName} — Counter Portal` : "AnyTrader Partner Merchant Portal"}
            </h1>
            <p className="text-xs text-black/75">
              {merchant
                ? `${merchant.branchName} · ${merchant.postcode} · Standard prep ${Math.round(
                    merchant.prepWindowMinMinutes / 60
                  )}–${Math.round(merchant.prepWindowMaxMinutes / 60)}h`
                : "Receive local BOM orders, manage 2–3h & urgent queues, and get paid automatically via Stripe Connect."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {merchant && (
            <button
              type="button"
              disabled={connectBusy}
              onClick={handleConnectOnboarding}
              className="px-3 py-2 rounded-lg border border-black bg-white text-black text-xs font-black hover:bg-slate-100 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              {connectBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ExternalLink className="w-3.5 h-3.5" />
              )}
              {merchant.payoutsEnabled ? "Manage Stripe Payouts" : "Connect Stripe Payouts"}
            </button>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadDashboard(true)}
            className="px-3 py-2 rounded-lg border border-black bg-black text-white text-xs font-black hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh Queue
          </button>
        </div>
      </div>

      {/* Onboarding Registration Form if no merchant linked */}
      {!merchant && urgentOrders.length === 0 && standardOrders.length === 0 && (
        <form
          onSubmit={handleRegister}
          className="rounded-xl border border-black bg-white p-6 space-y-5"
        >
          <div>
            <h2 className="text-lg font-black text-black">Become a Local Partner Merchant</h2>
            <p className="text-xs text-black/75 mt-1">
              Onboard your branch to receive verified local BOM orders from AnyTrader tradespeople &amp; homeowners with zero manual invoicing.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-black text-black mb-1">Business Name</label>
              <input
                required
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="e.g. Thames Valley Builders Supplies"
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-black mb-1">Branch Name</label>
              <input
                required
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="e.g. Wandsworth Trade Counter"
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-black mb-1">Branch Street Address</label>
              <input
                required
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Unit 4, Garratt Lane Industrial Estate, London"
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-black mb-1">UK Postcode</label>
              <input
                required
                value={postcode}
                onChange={(e) => setPostcode(e.target.value)}
                placeholder="SW18 4AQ"
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-black mb-1">Trade Counter Email</label>
              <input
                required
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="counter@thamesbuilders.co.uk"
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-black mb-1">Trade Counter Phone</label>
              <input
                required
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="020 7946 0821"
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-black text-black mb-2">
              Trade Supply Domains (select all stocked categories)
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {DOMAIN_OPTIONS.map((opt) => {
                const active = selectedTypes.includes(opt.id);
                return (
                  <label
                    key={opt.id}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border border-black text-xs font-bold text-black cursor-pointer ${
                      active ? "bg-slate-100" : "bg-white"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() =>
                        setSelectedTypes((prev) =>
                          prev.includes(opt.id)
                            ? prev.filter((x) => x !== opt.id)
                            : [...prev, opt.id]
                        )
                      }
                    />
                    {opt.label}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-black text-black mb-1">
                Standard Prep Min (mins)
              </label>
              <input
                type="number"
                min={30}
                max={360}
                value={prepMin}
                onChange={(e) => setPrepMin(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-black text-black mb-1">
                Standard Prep Max (mins)
              </label>
              <input
                type="number"
                min={45}
                max={480}
                value={prepMax}
                onChange={(e) => setPrepMax(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-black bg-white text-sm text-black tabular-nums"
              />
            </div>
            <label className="flex items-center gap-2 pt-5 text-xs font-black text-black cursor-pointer">
              <input
                type="checkbox"
                checked={supportsUrgent}
                onChange={(e) => setSupportsUrgent(e.target.checked)}
              />
              Accept Urgent Priority Orders (30–60m)
            </label>
          </div>

          <button
            type="submit"
            disabled={regBusy}
            className="px-5 py-2.5 rounded-lg border border-black bg-black text-white text-sm font-black hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            {regBusy ? "Submitting..." : "Submit Partner Merchant Application"}
          </button>
        </form>
      )}

      {/* Pending Verification Notice */}
      {merchant && merchant.status === "pending_verification" && (
        <div className="rounded-xl border border-black bg-amber-50 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-black space-y-1">
            <p className="font-black">Partner Verification Pending</p>
            <p>
              Your branch listing for <strong>{merchant.businessName}</strong> ({merchant.postcode}) is under review by the AnyTrader Supply Network team. Once approved, live local BOM orders will route straight to this counter queue.
            </p>
          </div>
        </div>
      )}

      {/* Active KPI Strip & Order Queues */}
      {(merchant || urgentOrders.length > 0 || standardOrders.length > 0) && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-black bg-white p-4">
              <p className="text-[11px] font-black uppercase tracking-wider text-black/60">
                Urgent Priority
              </p>
              <p className="text-2xl font-black text-red-700 tabular-nums mt-1">
                {stats.urgentActiveCount}
              </p>
            </div>
            <div className="rounded-xl border border-black bg-white p-4">
              <p className="text-[11px] font-black uppercase tracking-wider text-black/60">
                Standard 2–3h Queue
              </p>
              <p className="text-2xl font-black text-black tabular-nums mt-1">
                {stats.standardActiveCount}
              </p>
            </div>
            <div className="rounded-xl border border-black bg-white p-4">
              <p className="text-[11px] font-black uppercase tracking-wider text-black/60 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" /> Order Accuracy
              </p>
              <p className="text-2xl font-black text-emerald-700 tabular-nums mt-1">
                {stats.accuracyScore}%
              </p>
            </div>
            <div className="rounded-xl border border-black bg-white p-4">
              <p className="text-[11px] font-black uppercase tracking-wider text-black/60 flex items-center gap-1">
                <PoundSterling className="w-3.5 h-3.5" /> Released Payouts
              </p>
              <p className="text-2xl font-black text-black tabular-nums mt-1">
                £{stats.totalPaidOutGbp.toFixed(2)}
              </p>
              {stats.pendingPayoutGbp > 0 && (
                <p className="text-[11px] font-bold text-amber-800 tabular-nums">
                  £{stats.pendingPayoutGbp.toFixed(2)} awaiting Connect
                </p>
              )}
            </div>
          </div>

          {/* INCOMING 1-TAP LOCAL AUTO-RFQ REQUESTS */}
          {openRfqs.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-black uppercase tracking-wider text-black flex items-center gap-2">
                  <Package className="w-4 h-4" />
                  Incoming Local Auto-RFQ Requests ({openRfqs.length} Open · 15m Quote Target)
                </h2>
              </div>
              <div className="space-y-3">
                {openRfqs.map((rfq) => {
                  const draft = rfqDrafts[rfq.id] || {
                    confirmedBasketTotal: Number(rfq.estimatedSubtotalGbp || 0).toFixed(2),
                    stockStatus: "all_in_stock" as const,
                    prepEtaMinutes: String(rfq.prepUrgency === "urgent" ? 45 : 150),
                    notes: "",
                  };
                  const rfqItems: any[] = Array.isArray(rfq.items) ? rfq.items : [];
                  return (
                    <div
                      key={rfq.id}
                      className={`rounded-xl border border-black p-4 space-y-3 ${
                        rfq.prepUrgency === "urgent" ? "bg-red-50/70" : "bg-white"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            {rfq.prepUrgency === "urgent" && (
                              <span className="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] font-black uppercase">
                                URGENT RFQ
                              </span>
                            )}
                            <span className="text-xs font-black text-black">
                              {rfq.jobTitle || "Local BOM Request"}
                            </span>
                            <span className="text-xs text-black/70">
                              · {rfq.postcode} · {rfqItems.length} lines
                            </span>
                          </div>
                          <p className="text-[11px] text-black/75 mt-0.5">
                            {rfqItems
                              .slice(0, 4)
                              .map((i) => `${i.quantity}× ${i.name}`)
                              .join(" · ")}
                            {rfqItems.length > 4 ? ` (+${rfqItems.length - 4} more)` : ""}
                          </p>
                        </div>
                        <div className="text-right text-xs tabular-nums">
                          <p className="font-black text-black">
                            Guide £{Number(rfq.estimatedSubtotalGbp || 0).toFixed(2)} ex-VAT
                          </p>
                          <p className="text-black/70 font-bold">
                            {formatCountdown(rfq.quoteDeadlineAt)}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0.50"
                          value={draft.confirmedBasketTotal}
                          onChange={(e) =>
                            setRfqDrafts((prev) => ({
                              ...prev,
                              [rfq.id]: { ...draft, confirmedBasketTotal: e.target.value },
                            }))
                          }
                          placeholder="Confirmed ex-VAT £"
                          className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs font-black text-black tabular-nums"
                        />
                        <select
                          value={draft.stockStatus}
                          onChange={(e) =>
                            setRfqDrafts((prev) => ({
                              ...prev,
                              [rfq.id]: { ...draft, stockStatus: e.target.value as any },
                            }))
                          }
                          className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs font-bold text-black"
                        >
                          <option value="all_in_stock">All In Stock</option>
                          <option value="partial_stock">Partial Stock</option>
                          <option value="substitutes_proposed">Substitutes Proposed</option>
                        </select>
                        <input
                          type="number"
                          min="15"
                          max="720"
                          value={draft.prepEtaMinutes}
                          onChange={(e) =>
                            setRfqDrafts((prev) => ({
                              ...prev,
                              [rfq.id]: { ...draft, prepEtaMinutes: e.target.value },
                            }))
                          }
                          placeholder="Prep mins"
                          className="px-2.5 py-2 rounded-lg border border-black bg-white text-xs font-bold text-black tabular-nums"
                        />
                        <button
                          type="button"
                          disabled={submittingRfqId === rfq.id}
                          onClick={() => void handleSubmitPortalRfqQuote(rfq.id)}
                          className="px-3 py-2 rounded-lg border border-black bg-black text-white text-xs font-black hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                        >
                          {submittingRfqId === rfq.id ? "Sending..." : "Submit Live Quote"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* PINNED URGENT PRIORITY QUEUE */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black uppercase tracking-wider text-red-700 flex items-center gap-2">
                <BellRing className="w-4 h-4" />
                Pinned Urgent Priority Queue ({urgentOrders.length})
              </h2>
            </div>
            {urgentOrders.length === 0 ? (
              <div className="rounded-xl border border-black bg-slate-50 p-4 text-xs font-bold text-black/70">
                No urgent priority orders waiting right now.
              </div>
            ) : (
              <div className="space-y-3">
                {urgentOrders.map((order) => (
                  <MerchantOrderActionCard
                    key={order.id}
                    order={order}
                    isUrgent
                    onExecuteAction={handleOrderAction}
                  />
                ))}
              </div>
            )}
          </section>

          {/* STANDARD 2-3 HOUR QUEUE */}
          <section className="space-y-3">
            <h2 className="text-sm font-black uppercase tracking-wider text-black flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Standard 2–3 Hour Prep Queue ({standardOrders.length})
            </h2>
            {standardOrders.length === 0 ? (
              <div className="rounded-xl border border-black bg-white p-4 text-xs font-bold text-black/70">
                No standard BOM orders currently in queue.
              </div>
            ) : (
              <div className="space-y-3">
                {standardOrders.map((order) => (
                  <MerchantOrderActionCard
                    key={order.id}
                    order={order}
                    onExecuteAction={handleOrderAction}
                  />
                ))}
              </div>
            )}
          </section>

          {/* RECENT PAYOUTS LEDGER */}
          {recentPayouts.length > 0 && (
            <section className="rounded-xl border border-black bg-white overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-black">
                <h2 className="text-xs font-black uppercase tracking-wider text-black">
                  Automated Stripe Connect Payouts ({recentPayouts.length})
                </h2>
              </div>
              <div className="divide-y divide-black/15">
                {recentPayouts.map((p) => (
                  <div
                    key={p.id}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-black"
                  >
                    <div>
                      <p className="font-black">Order {p.orderId}</p>
                      <p className="text-black/70">
                        Gross £{Number(p.grossReleasedGbp || 0).toFixed(2)} · Commission (
                        {Math.round(Number(p.commissionRate || 0.04) * 100)}%) £
                        {Number(p.platformCommissionGbp || 0).toFixed(2)}
                      </p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="font-black text-emerald-700">
                        Net £{Number(p.netPayoutGbp || 0).toFixed(2)}
                      </p>
                      <p className="text-[11px] font-bold uppercase text-black/70">
                        {String(p.payoutStatus || "").replace(/_/g, " ")}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
