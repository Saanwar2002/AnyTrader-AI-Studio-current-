import React, { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  Plus,
  Trash2,
  Sparkles,
  ShoppingBag,
  Loader2,
  Store,
  Truck,
  Receipt,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/src/firebase";
import { getApiUrl } from "@/src/lib/apiUrl";
import { calculateMaterialMerchantAffiliateCommission } from "@/src/services/stripeIntegrationService";
import { BomOneClickOrderingModal } from "./BomOneClickOrderingModal";
import { BomOrderStatusTracker } from "./BomOrderStatusTracker";
import { BOMOrderRecord, fetchBOMOrderById, fetchBOMOrdersByIds } from "@/src/services/bomMerchantService";
import {
  computeItemsSubtotal,
  formatBomStatusLabel,
  sanitizeMaterialItemInput,
} from "@/src/lib/bomMaterialsHelpers";
import { resolveCategoryBomProfile } from "@/src/lib/bomCategoryProfiles";
import { useCategories } from "@/src/lib/CategoryProvider";

export interface MaterialItem {
  id: string;
  name: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  supplier?: string;
  status: "needed" | "ordered" | "purchased" | "delivered";
}

interface MaterialsTrackerProps {
  jobTitle?: string;
  category?: string;
  description?: string;
  materials: MaterialItem[];
  onUpdateMaterials: (materials: MaterialItem[]) => void;
  readOnly?: boolean;
  job?: any;
}

export function MaterialsTracker({
  jobTitle,
  category,
  description,
  materials,
  onUpdateMaterials,
  readOnly = false,
  job,
}: MaterialsTrackerProps) {
  const [newItemName, setNewItemName] = useState("");
  const [newItemQty, setNewItemQty] = useState(1);
  const [newItemCost, setNewItemCost] = useState("");
  const [newItemSupplier, setNewItemSupplier] = useState("");
  const [selectedMerchant, setSelectedMerchant] = useState("Screwfix Trade");
  const [isGenerating, setIsGenerating] = useState(false);
  const [showBomModal, setShowBomModal] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [activeBomOrder, setActiveBomOrder] = useState<BOMOrderRecord | null>(null);
  const [loadingBomOrder, setLoadingBomOrder] = useState(false);
  const [showOrderTracker, setShowOrderTracker] = useState(false);

  const { categories } = useCategories();
  const effectiveCategory = category || job?.category || "";
  const matchedCategoryDoc = categories.find(
    (c) => c.name.toLowerCase() === effectiveCategory.toLowerCase()
  );
  const bomProfile = resolveCategoryBomProfile(effectiveCategory, matchedCategoryDoc?.bomProfile);
  const [showOptionalServiceExpenses, setShowOptionalServiceExpenses] = useState(false);
  const [jobOrders, setJobOrders] = useState<BOMOrderRecord[]>([]);

  // Load real persisted BOM order(s) from Firestore when linked to job
  useEffect(() => {
    let cancelled = false;
    const linkedIds: string[] =
      Array.isArray(job?.bomOrderIds) && job.bomOrderIds.length > 0
        ? job.bomOrderIds
        : job?.bomOrderId
        ? [job.bomOrderId]
        : [];
    if (!job?.hasBOMOrder || linkedIds.length === 0) {
      setJobOrders([]);
      setActiveBomOrder(null);
      return;
    }
    setLoadingBomOrder(true);
    const loader =
      linkedIds.length > 1
        ? fetchBOMOrdersByIds(linkedIds)
        : fetchBOMOrderById(linkedIds[0]).then((single) => (single ? [single] : []));
    loader
      .then((orders) => {
        if (!cancelled) {
          setJobOrders(orders);
          setActiveBomOrder(orders.length > 0 ? orders[orders.length - 1] : null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingBomOrder(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [job?.hasBOMOrder, job?.bomOrderId, job?.bomOrderIds?.length]);

  const totalMaterialsCost = computeItemsSubtotal(materials);

  // Calculate 3% - 5% Merchant Affiliate Commission Breakdown
  const merchantAffiliate = calculateMaterialMerchantAffiliateCommission(
    totalMaterialsCost,
    selectedMerchant,
    materials.length
  );

  const handleAddItem = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const sanitized = sanitizeMaterialItemInput({
      name: newItemName,
      quantity: newItemQty,
      unitCost: parseFloat(newItemCost) || 0,
      supplier: newItemSupplier,
    });
    if (!sanitized) {
      toast.error("Please enter a material name");
      return;
    }

    const item: MaterialItem = {
      id: "mat_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
      name: sanitized.name,
      quantity: sanitized.quantity,
      unitCost: sanitized.unitCost,
      totalCost: sanitized.totalCost,
      supplier: sanitized.supplier,
      status: "needed",
    };

    onUpdateMaterials([...materials, item]);
    setNewItemName("");
    setNewItemQty(1);
    setNewItemCost("");
    setNewItemSupplier("");
    toast.success("Material added");
  };

  const handleRemoveItem = (id: string) => {
    onUpdateMaterials(materials.filter((m) => m.id !== id));
  };

  const handleStatusChange = (id: string, status: MaterialItem["status"]) => {
    onUpdateMaterials(
      materials.map((m) => (m.id === id ? { ...m, status } : m))
    );
  };

  const handleAISourceMaterials = async () => {
    if (!jobTitle && !description) {
      toast.error("Job details required to generate materials");
      return;
    }
    setIsGenerating(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (auth.currentUser) {
        const token = await auth.currentUser.getIdToken();
        headers.Authorization = `Bearer ${token}`;
      }

      const response = await fetch(getApiUrl("/api/job/procure-materials"), {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: jobTitle,
          category,
          description: description || jobTitle,
        }),
      });

      if (!response.ok) throw new Error(`API returned ${response.status}`);

      const data = await response.json();
      if (Array.isArray(data.materials) && data.materials.length > 0) {
        const generated: MaterialItem[] = data.materials
          .map((m: any, idx: number) => {
            const sanitized = sanitizeMaterialItemInput({
              name: m.item || m.name || "Material",
              quantity: parseInt(m.estimatedQuantity, 10) || 1,
              unitCost: parseFloat(m.estimatedUnitCost) || 15,
              supplier: m.suggestedSupplier || selectedMerchant,
            });
            if (!sanitized) return null;
            return {
              id: `ai_mat_${idx}_${Date.now()}`,
              name: sanitized.name,
              quantity: sanitized.quantity,
              unitCost: sanitized.unitCost,
              totalCost: sanitized.totalCost,
              supplier: sanitized.supplier,
              status: "needed" as const,
            };
          })
          .filter(Boolean) as MaterialItem[];

        if (generated.length > 0) {
          onUpdateMaterials([...materials, ...generated]);
          toast.success(`AI suggested ${generated.length} required materials!`);
          return;
        }
      }

      toast.info("No additional AI materials detected for this job description.");
    } catch (err) {
      console.error("AI Material sourcing error:", err);
      toast.error("Could not fetch AI materials right now. You can add items manually below.");
    } finally {
      setIsGenerating(false);
    }
  };

  if (
    bomProfile.profile === "service_only" &&
    materials.length === 0 &&
    !activeBomOrder &&
    !showOptionalServiceExpenses
  ) {
    return (
      <div className="p-4 bg-white rounded-2xl border border-black shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 bg-slate-100 text-black rounded-xl border border-black shrink-0">
            <Receipt className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h4 className="font-extrabold text-black text-xs">{bomProfile.sectionTitle}</h4>
            <p className="text-[11px] text-black/75">
              Service-led category — no merchant Bill of Materials required unless optional consumables apply.
            </p>
          </div>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => setShowOptionalServiceExpenses(true)}
            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-black font-black text-xs rounded-xl border border-black transition cursor-pointer"
          >
            + Add Optional Consumable / Expense
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="p-5 bg-white rounded-3xl border border-black shadow-sm space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="p-2.5 bg-blue-50 text-blue-700 rounded-xl border border-black">
            <ShoppingBag className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-extrabold text-black text-sm">{bomProfile.sectionTitle}</h4>
              <span className="text-[10px] font-bold text-black/70">· {bomProfile.shortLabel}</span>
            </div>
            <p className="text-xs text-black/75">{bomProfile.sectionSubtitle}</p>
          </div>
        </div>

        {!readOnly && bomProfile.showBomTab && (
          <button
            type="button"
            onClick={handleAISourceMaterials}
            disabled={isGenerating}
            className="py-2 px-3 bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs rounded-xl border border-black shadow-sm flex items-center gap-1.5 transition active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            {isGenerating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {isGenerating ? "Sourcing..." : "AI Materials Sourcing"}
          </button>
        )}
      </div>

      {/* Total Cost Summary Banner */}
      <div className="p-3.5 bg-slate-50 border border-black rounded-2xl flex items-center justify-between">
        <div>
          <p className="text-[10px] font-extrabold uppercase text-black/70">Total Material Expenses</p>
          <p className="text-lg font-black text-black">
            £{totalMaterialsCost.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[10px] font-extrabold uppercase text-black/70">Items Tracked</p>
          <p className="text-sm font-black text-blue-700">{materials.length} Items</p>
        </div>
      </div>

      {/* Merchant Partner Procurement Card (hidden on pure service-only categories) */}
      {!readOnly && bomProfile.showBomTab && (
        <div className="p-4 bg-gradient-to-r from-amber-50 via-amber-100/50 to-orange-50 border border-black rounded-2xl space-y-3 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-amber-400 text-black rounded-xl border border-black font-bold">
                <Store className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h5 className="font-black text-black text-xs">TradeOS Merchant Partner Sourcing</h5>
                  <span className="bg-amber-300 text-black font-black text-[9px] px-1.5 py-0.5 rounded border border-black">
                    Trade Counter & Courier
                  </span>
                </div>
                <p className="text-[10px] text-black/75">
                  Compare UK trade merchants and place a tracked Click & Collect or Category 84 Van delivery order.
                </p>
              </div>
            </div>

            <select
              value={selectedMerchant}
              onChange={(e) => setSelectedMerchant(e.target.value)}
              className="p-2 rounded-xl border border-black text-xs font-bold bg-white text-black shadow-xs cursor-pointer"
            >
              <option value="Screwfix Trade">Screwfix Trade</option>
              <option value="Travis Perkins">Travis Perkins</option>
              <option value="B&Q TradePoint">B&Q TradePoint</option>
              <option value="Toolstation">Toolstation</option>
              <option value="Jewson">Jewson</option>
              <option value="Wickes Trade">Wickes Trade</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs pt-1">
            <div className="p-2.5 bg-white rounded-xl border border-black">
              <p className="text-[9px] font-extrabold uppercase text-black/60">Preferred Merchant</p>
              <p className="font-extrabold text-black text-xs mt-0.5">{merchantAffiliate.merchantName}</p>
            </div>
            <div className="p-2.5 bg-white rounded-xl border border-black">
              <p className="text-[9px] font-extrabold uppercase text-black/60">Trade Discount Ref</p>
              <p className="font-extrabold text-emerald-800 text-xs mt-0.5">
                5% Trade Off <span className="text-[9px] text-black/70 font-mono">({merchantAffiliate.traderDiscountCode})</span>
              </p>
            </div>
            <div className="p-2.5 bg-white rounded-xl border border-black">
              <p className="text-[9px] font-extrabold uppercase text-black/60">Estimated Basket</p>
              <p className="font-extrabold text-black text-xs mt-0.5">
                £{totalMaterialsCost.toFixed(2)} ex. VAT
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowBomModal(true)}
            className="w-full py-2.5 bg-amber-400 hover:bg-amber-300 text-black font-black text-xs rounded-xl border border-black transition flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-black" />
            <span>
              {activeBomOrder
                ? jobOrders.length > 1
                  ? `View ${jobOrders.length} Split Merchant Orders & Passes`
                  : "View Active Merchant Order & Barcode"
                : bomProfile.actionButtonLabel}
            </span>
          </button>

          {loadingBomOrder && (
            <div className="pt-2 border-t border-black/15 flex items-center justify-center gap-2 text-xs text-black font-bold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Loading persisted materials order...</span>
            </div>
          )}

          {activeBomOrder && !loadingBomOrder && (
            <div className="pt-2 border-t border-black/15">
              <button
                type="button"
                onClick={() => setShowOrderTracker(!showOrderTracker)}
                className="w-full py-2 px-3 bg-purple-700 hover:bg-purple-800 text-white font-black text-xs rounded-xl border border-black flex items-center justify-between shadow-sm transition cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Truck className="w-4 h-4 text-amber-300 shrink-0" />
                  <span className="truncate">
                    Order ({activeBomOrder.pickupReferenceCode}) •{" "}
                    <strong className="uppercase text-amber-300">
                      {formatBomStatusLabel(activeBomOrder.status)}
                    </strong>
                  </span>
                </div>
                <span className="text-[10px] bg-purple-900 px-2 py-0.5 rounded-lg text-purple-100 font-extrabold shrink-0 ml-2">
                  {showOrderTracker ? "Hide Tracker" : "Track Order"}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Embedded Live Status Tracker */}
      {showOrderTracker && activeBomOrder && (
        <div className="pt-1">
          <BomOrderStatusTracker
            order={activeBomOrder}
            readOnly={readOnly}
            onStatusUpdate={(newStatus) => {
              setActiveBomOrder({
                ...activeBomOrder,
                status: newStatus,
              });
            }}
          />
        </div>
      )}

      {/* Add New Material Form */}
      {!readOnly && (
        <form onSubmit={handleAddItem} className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1">
          <input
            type="text"
            placeholder="Material name (e.g. 15mm Copper Pipe)"
            value={newItemName}
            onChange={(e) => setNewItemName(e.target.value)}
            className="sm:col-span-5 p-2.5 rounded-xl border border-black text-xs font-medium text-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
          />
          <input
            type="number"
            min="1"
            placeholder="Qty"
            value={newItemQty}
            onChange={(e) => setNewItemQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
            className="sm:col-span-2 p-2.5 rounded-xl border border-black text-xs font-bold text-black text-center bg-white"
          />
          <input
            type="number"
            min="0"
            step="0.01"
            placeholder="Unit £"
            value={newItemCost}
            onChange={(e) => setNewItemCost(e.target.value)}
            className="sm:col-span-2 p-2.5 rounded-xl border border-black text-xs font-bold text-black bg-white"
          />
          <input
            type="text"
            placeholder="Supplier"
            value={newItemSupplier}
            onChange={(e) => setNewItemSupplier(e.target.value)}
            className="sm:col-span-2 p-2.5 rounded-xl border border-black text-xs font-medium text-black bg-white"
          />
          <button
            type="submit"
            className="sm:col-span-1 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-black rounded-xl border border-black flex items-center justify-center transition cursor-pointer"
            title="Add Item"
          >
            <Plus className="w-4 h-4" />
          </button>
        </form>
      )}

      {/* Material Items List */}
      {materials.length === 0 ? (
        <p className="text-xs text-black/70 text-center py-4 bg-slate-50 rounded-2xl border border-dashed border-black">
          No materials recorded. Click &quot;AI Materials Sourcing&quot; or enter items manually above.
        </p>
      ) : (
        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
          {materials.map((item) => (
            <div
              key={item.id}
              className="p-3 bg-white rounded-2xl border border-black flex items-center justify-between gap-3 text-xs"
            >
              <div className="flex-1 min-w-0">
                <p className="font-extrabold text-black truncate">{item.name}</p>
                <p className="text-[10px] text-black/75">
                  Qty: {item.quantity} × £{Number(item.unitCost || 0).toFixed(2)}
                  {item.supplier ? ` • Supplier: ${item.supplier}` : ""}
                </p>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-black text-black text-xs">
                  £{Number(item.totalCost || item.quantity * item.unitCost).toFixed(2)}
                </span>

                {!readOnly ? (
                  <>
                    <select
                      value={item.status}
                      onChange={(e) => handleStatusChange(item.id, e.target.value as any)}
                      className="p-1 rounded-lg border border-black text-[10px] font-extrabold text-black bg-slate-50"
                    >
                      <option value="needed">Needed</option>
                      <option value="ordered">Ordered</option>
                      <option value="purchased">Purchased</option>
                      <option value="delivered">Delivered</option>
                    </select>
                    <Link
                      to={`/bookkeeping?tab=add_expense&desc=${encodeURIComponent(
                        `${item.name} (x${item.quantity})`
                      )}&amount=${encodeURIComponent(
                        Number(item.totalCost || item.quantity * item.unitCost).toFixed(2)
                      )}${item.supplier ? `&supplier=${encodeURIComponent(item.supplier)}` : ""}${
                        job?.id ? `&jobId=${encodeURIComponent(String(job.id))}` : ""
                      }`}
                      className="px-2 py-1 rounded-lg border border-black bg-amber-50 hover:bg-amber-100 text-black font-black text-[10px] inline-flex items-center gap-1 whitespace-nowrap transition"
                      title="Log this material cost into Bookkeeping"
                    >
                      <Receipt className="w-3 h-3" />
                      Log
                    </Link>
                  </>
                ) : (
                  <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-black border border-black">
                    {item.status}
                  </span>
                )}

                {!readOnly &&
                  (confirmDeleteId === item.id ? (
                    <div className="flex items-center gap-1 bg-red-50 p-0.5 rounded-lg border border-black">
                      <button
                        type="button"
                        onClick={() => {
                          handleRemoveItem(item.id);
                          setConfirmDeleteId(null);
                        }}
                        className="px-1.5 py-0.5 bg-red-600 hover:bg-red-700 text-white font-black text-[9px] rounded shadow-sm active:scale-95 transition cursor-pointer"
                        title="Confirm delete"
                      >
                        Delete?
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-1 py-0.5 bg-slate-200 hover:bg-slate-300 text-black font-bold text-[9px] rounded transition cursor-pointer"
                        title="Cancel"
                      >
                        ✕
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(item.id)}
                      className="p-1 text-red-600 hover:text-red-800 hover:bg-red-50 rounded transition cursor-pointer"
                      title="Delete material"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <BomOneClickOrderingModal
        isOpen={showBomModal}
        onClose={() => setShowBomModal(false)}
        job={job || { title: jobTitle, category, description }}
        onOrderCreated={(order) => {
          const newMaterials: MaterialItem[] = order.items.map((i) => ({
            id: i.id,
            name: i.name,
            quantity: i.quantity,
            unitCost: i.unitCost,
            totalCost: i.totalCost,
            supplier: order.selectedMerchant,
            status: "ordered" as const,
          }));
          onUpdateMaterials(newMaterials);
          setActiveBomOrder(order);
          setShowOrderTracker(true);
        }}
        onOrderStatusUpdated={(newStatus) => {
          setActiveBomOrder((prev) => (prev ? { ...prev, status: newStatus } : prev));
        }}
      />
    </div>
  );
}
