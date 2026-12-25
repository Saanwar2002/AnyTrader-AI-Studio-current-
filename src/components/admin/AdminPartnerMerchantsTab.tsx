import React, { useEffect, useState, useCallback } from "react";
import {
  Store,
  Plus,
  CheckCircle2,
  PauseCircle,
  ShieldCheck,
  MapPin,
  Clock,
  Loader2,
  RefreshCw,
  Edit2,
} from "lucide-react";
import { toast } from "sonner";
import {
  fetchAdminTradeMerchants,
  saveAdminTradeMerchant,
  updateAdminTradeMerchantStatus,
  type TradeMerchantClientRecord,
} from "@/src/services/bomMerchantService";

const MERCHANT_DOMAINS: Array<{ id: string; label: string }> = [
  { id: "builders_merchant", label: "Builders" },
  { id: "plumbing_heating", label: "Plumbing/Heating" },
  { id: "electrical_wholesaler", label: "Electrical" },
  { id: "timber_flooring", label: "Timber/Flooring" },
  { id: "decorating_paint", label: "Decorating" },
  { id: "automotive_parts", label: "Automotive" },
  { id: "glazing_bespoke", label: "Glazing/Bespoke" },
  { id: "hire_plant_skips", label: "Plant/Skips" },
  { id: "landscaping_garden", label: "Landscaping" },
  { id: "event_catering", label: "Events/Catering" },
  { id: "general_hardware", label: "Hardware" },
];

export function AdminPartnerMerchantsTab({
  canMutate,
  onMerchantsLoaded,
}: {
  canMutate: boolean;
  onMerchantsLoaded?: (merchants: TradeMerchantClientRecord[]) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [merchants, setMerchants] = useState<TradeMerchantClientRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending_verification" | "active" | "suspended">("all");
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingMerchantId, setEditingMerchantId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const [businessName, setBusinessName] = useState("");
  const [branchName, setBranchName] = useState("");
  const [address, setAddress] = useState("");
  const [postcode, setPostcode] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [commissionPct, setCommissionPct] = useState("4");
  const [prepMin, setPrepMin] = useState("120");
  const [prepMax, setPrepMax] = useState("180");
  const [supportsUrgent, setSupportsUrgent] = useState(true);
  const [merchantTypes, setMerchantTypes] = useState<string[]>(["builders_merchant"]);

  const resetForm = () => {
    setEditingMerchantId(null);
    setBusinessName("");
    setBranchName("");
    setAddress("");
    setPostcode("");
    setContactEmail("");
    setContactPhone("");
    setCommissionPct("4");
    setPrepMin("120");
    setPrepMax("180");
    setSupportsUrgent(true);
    setMerchantTypes(["builders_merchant"]);
  };

  const openEditMerchant = (m: TradeMerchantClientRecord) => {
    setEditingMerchantId(m.id);
    setBusinessName(m.businessName || "");
    setBranchName(m.branchName || "");
    setAddress(m.address || "");
    setPostcode(m.postcode || "");
    setContactEmail(m.contactEmail || "");
    setContactPhone(m.contactPhone || "");
    setCommissionPct(String(Number(((m.commissionRate || 0.04) * 100).toFixed(2))));
    setPrepMin(String(m.prepWindowMinMinutes || 120));
    setPrepMax(String(m.prepWindowMaxMinutes || 180));
    setSupportsUrgent(Boolean(m.supportsUrgentPrep));
    setMerchantTypes(
      Array.isArray(m.merchantTypes) && m.merchantTypes.length > 0
        ? m.merchantTypes
        : ["builders_merchant"]
    );
    setShowAddForm(true);
  };

  const loadMerchants = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchAdminTradeMerchants();
      setMerchants(list);
      onMerchantsLoaded?.(list);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load partner merchants.");
    } finally {
      setLoading(false);
    }
  }, [onMerchantsLoaded]);

  useEffect(() => {
    void loadMerchants();
  }, [loadMerchants]);

  const handleAddMerchant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      toast.error("Read-only admin session cannot onboard or edit merchants.");
      return;
    }
    if (merchantTypes.length === 0) {
      toast.error("Select at least one merchant domain.");
      return;
    }
    setSaving(true);
    try {
      const commRate = Math.max(0.01, Math.min(0.15, (Number(commissionPct) || 4) / 100));
      const existing = editingMerchantId
        ? merchants.find((item) => item.id === editingMerchantId)
        : null;
      await saveAdminTradeMerchant({
        ...(editingMerchantId ? { id: editingMerchantId } : {}),
        businessName: businessName.trim(),
        branchName: branchName.trim(),
        address: address.trim(),
        postcode: postcode.trim().toUpperCase(),
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim(),
        merchantTypes,
        prepWindowMinMinutes: Number(prepMin) || 120,
        prepWindowMaxMinutes: Number(prepMax) || 180,
        supportsUrgentPrep: supportsUrgent,
        urgentPrepMaxMinutes: 60,
        commissionRate: commRate,
        status: existing ? existing.status : "active",
      });
      toast.success(
        editingMerchantId
          ? "Partner merchant details updated."
          : "Partner merchant added and activated."
      );
      resetForm();
      setShowAddForm(false);
      await loadMerchants();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save merchant.");
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (
    merchantId: string,
    nextStatus: "active" | "suspended"
  ) => {
    if (!canMutate) {
      toast.error("Read-only admin session cannot change merchant status.");
      return;
    }
    setUpdatingId(merchantId);
    try {
      await updateAdminTradeMerchantStatus(merchantId, { status: nextStatus });
      toast.success(`Merchant status updated to ${nextStatus}.`);
      await loadMerchants();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update status.");
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="bg-white p-6 rounded-2xl border border-black space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl border border-black bg-slate-50 flex items-center justify-center">
            <Store className="w-5 h-5 text-black" />
          </div>
          <div>
            <h3 className="text-base font-black text-black">
              Partner Merchant Directory (AnyTrader Supply Network)
            </h3>
            <p className="text-xs text-black/75">
              Onboard real local suppliers with Haversine distance ranking, 2–3h / urgent prep SLAs, Stripe Connect payouts, and Order Accuracy tracking.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadMerchants()}
            className="px-3 py-2 rounded-lg border border-black bg-white text-black text-xs font-black hover:bg-slate-100 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          {canMutate && (
            <button
              type="button"
              onClick={() => {
                if (showAddForm) {
                  resetForm();
                  setShowAddForm(false);
                } else {
                  resetForm();
                  setShowAddForm(true);
                }
              }}
              className="px-3.5 py-2 rounded-lg border border-black bg-black text-white text-xs font-black hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {showAddForm ? "Close Form" : "Onboard Partner Merchant"}
            </button>
          )}
        </div>
      </div>

      {/* Status Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: "all", label: `All (${merchants.length})` },
            {
              id: "pending_verification",
              label: `Pending (${merchants.filter((m) => m.status === "pending_verification").length})`,
            },
            {
              id: "active",
              label: `Active (${merchants.filter((m) => m.status === "active").length})`,
            },
            {
              id: "suspended",
              label: `Suspended (${merchants.filter((m) => m.status === "suspended").length})`,
            },
          ] as const
        ).map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => setStatusFilter(chip.id)}
            className={`px-3 py-1 rounded-lg border border-black text-xs font-black cursor-pointer min-h-0 ${
              statusFilter === chip.id
                ? "bg-black text-white"
                : "bg-slate-50 text-black hover:bg-slate-100"
            }`}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {showAddForm && canMutate && (
        <form
          onSubmit={handleAddMerchant}
          className="rounded-xl border border-black bg-slate-50 p-4 space-y-4"
        >
          <p className="text-xs font-black uppercase tracking-wider text-black">
            {editingMerchantId ? "Edit Local Supplier Branch" : "Add Verified Local Supplier Branch"}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              required
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="Business Name (e.g. City Heating Depot)"
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
            />
            <input
              required
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="Branch Name (e.g. Fulham Trade Desk)"
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
            />
            <input
              required
              value={postcode}
              onChange={(e) => setPostcode(e.target.value)}
              placeholder="Postcode (e.g. SW6 4LP)"
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black uppercase"
            />
            <input
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Full Branch Street Address"
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black md:col-span-2"
            />
            <input
              required
              type="email"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              placeholder="Counter Email"
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
            />
            <input
              required
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="Counter Phone"
              className="px-3 py-2 rounded-lg border border-black bg-white text-xs text-black"
            />
            <div className="flex items-center gap-2">
              <label className="text-[11px] font-black text-black shrink-0">Comm %</label>
              <input
                type="number"
                step="0.5"
                min="1"
                max="15"
                value={commissionPct}
                onChange={(e) => setCommissionPct(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg border border-black bg-white text-xs text-black tabular-nums"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-[11px] font-black text-black shrink-0">Prep (m)</label>
              <input
                type="number"
                value={prepMin}
                onChange={(e) => setPrepMin(e.target.value)}
                className="w-20 px-2 py-2 rounded-lg border border-black bg-white text-xs text-black tabular-nums"
              />
              <span className="text-xs font-bold text-black">–</span>
              <input
                type="number"
                value={prepMax}
                onChange={(e) => setPrepMax(e.target.value)}
                className="w-20 px-2 py-2 rounded-lg border border-black bg-white text-xs text-black tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {MERCHANT_DOMAINS.map((d) => {
              const checked = merchantTypes.includes(d.id);
              return (
                <label
                  key={d.id}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-black text-[11px] font-bold text-black cursor-pointer ${
                    checked ? "bg-black text-white" : "bg-white"
                  }`}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={checked}
                    onChange={() =>
                      setMerchantTypes((prev) =>
                        prev.includes(d.id)
                          ? prev.filter((x) => x !== d.id)
                          : [...prev, d.id]
                      )
                    }
                  />
                  {d.label}
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs font-black text-black cursor-pointer">
              <input
                type="checkbox"
                checked={supportsUrgent}
                onChange={(e) => setSupportsUrgent(e.target.checked)}
              />
              Supports Urgent Priority Prep (30–60 mins)
            </label>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg border border-black bg-black text-white text-xs font-black hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              {saving ? "Saving..." : editingMerchantId ? "Update Partner Merchant" : "Save & Activate Partner Merchant"}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="py-8 flex justify-center">
          <Loader2 className="w-5 h-5 animate-spin text-black" />
        </div>
      ) : merchants.filter((m) => statusFilter === "all" || m.status === statusFilter).length === 0 ? (
        <div className="rounded-xl border border-black bg-slate-50 p-5 text-xs font-bold text-black/75">
          {merchants.length === 0
            ? "No local partner merchants onboarded yet. Add your first verified local supplier above; national chains automatically remain labeled as Self-Purchase Assist until integrated."
            : `No partner merchants match the '${statusFilter.replace(/_/g, " ")}' filter.`}
        </div>
      ) : (
        <div className="space-y-2.5">
          {merchants
            .filter((m) => statusFilter === "all" || m.status === statusFilter)
            .map((m) => (
            <div
              key={m.id}
              className="rounded-xl border border-black bg-white p-4 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-black text-black">{m.businessName}</span>
                  <span className="text-xs font-bold text-black/70">· {m.branchName}</span>
                  <span
                    className={`px-2 py-0.5 rounded border border-black text-[10px] font-black uppercase ${
                      m.status === "active"
                        ? "bg-emerald-50 text-emerald-900"
                        : m.status === "pending_verification"
                        ? "bg-amber-50 text-amber-900"
                        : "bg-red-50 text-red-900"
                    }`}
                  >
                    {m.status.replace(/_/g, " ")}
                  </span>
                </div>
                <p className="text-xs text-black/75 flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5" /> {m.postcode}
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Clock className="w-3.5 h-3.5" /> {m.prepWindowMinMinutes}–{m.prepWindowMaxMinutes}m
                    {m.supportsUrgentPrep ? " + Urgent" : ""}
                  </span>
                  <span className="inline-flex items-center gap-1 font-black text-emerald-800 tabular-nums">
                    <ShieldCheck className="w-3.5 h-3.5" /> {m.accuracyScore ?? 100}% Accuracy (
                    {m.completedOrders || 0} orders)
                  </span>
                  <span className="tabular-nums font-bold">
                    Comm: {(Number(m.commissionRate || 0.04) * 100).toFixed(1)}%
                  </span>
                  <span className="font-bold">
                    Connect: {m.payoutsEnabled ? "Active" : m.stripeConnectAccountId ? "Pending" : "Not linked"}
                  </span>
                </p>
              </div>

              {canMutate && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditMerchant(m)}
                    className="px-3 py-1.5 rounded-lg border border-black bg-slate-50 text-black text-xs font-black hover:bg-slate-200 flex items-center gap-1 cursor-pointer min-h-0"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    Edit
                  </button>
                  {m.status !== "active" ? (
                    <button
                      type="button"
                      disabled={updatingId === m.id}
                      onClick={() => void handleStatusChange(m.id, "active")}
                      className="px-3 py-1.5 rounded-lg border border-black bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 flex items-center gap-1 cursor-pointer disabled:opacity-50 min-h-0"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Approve &amp; Activate
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={updatingId === m.id}
                      onClick={() => void handleStatusChange(m.id, "suspended")}
                      className="px-3 py-1.5 rounded-lg border border-black bg-white text-black text-xs font-black hover:bg-red-50 flex items-center gap-1 cursor-pointer disabled:opacity-50 min-h-0"
                    >
                      <PauseCircle className="w-3.5 h-3.5" />
                      Suspend
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
