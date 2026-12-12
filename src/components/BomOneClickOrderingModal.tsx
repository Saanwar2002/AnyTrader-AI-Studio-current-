import React, { useState, useEffect } from "react";
import { 
  X, Sparkles, ShoppingBag, Store, Truck, Clock, CheckCircle2, ArrowRight, 
  Plus, Trash2, ShieldCheck, MapPin, Tag, FileText, Share2, Printer, 
  RotateCcw, ChevronRight, AlertCircle, QrCode, DollarSign, PackageCheck,
  Building2, Wrench, ExternalLink, ArrowUpRight, Loader2, Edit3, Check,
  Percent, RefreshCw
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { toast } from "sonner";
import { 
  BOMItem, MerchantQuoteComparison, CourierDispatchDetails, BOMOrderRecord,
  extractBillOfMaterials, compareMerchantsForBOM, calculateCourierDispatchQuote, 
  createBOMOrder, createShowroomVisitPass, fetchBOMOrderById, fetchBOMOrdersByIds,
  saveCollaborativeBomDraft, submitTraderBomSpecCheck, fetchRankedPartnerMerchants,
  broadcastBomAutoRfq, fetchJobBomRfqs, selectWinningBomRfqQuote, refreshExpiredBomRfqQuote,
  setJobBomContingencyCap, createUrgentVariationBom, respondToUrgentVariationBom,
  type PublicRankedPartnerMerchantClient, type BomRfqClient, TRADE_MERCHANTS 
} from "@/src/services/bomMerchantService";
import {
  computeMerchantPrepWindow,
  detectBulkyBomItems,
  formatFulfillmentModeLabel,
  isLabourOnlyScope,
  isSelfCollectFulfillment,
  resolveScheduledDeliveryLabel,
  type BomFulfillmentType,
  type BomPrepUrgency,
} from "@/src/lib/bomMaterialsHelpers";
import { resolveCategoryBomProfile } from "@/src/lib/bomCategoryProfiles";
import { BomOrderStatusTracker } from "./BomOrderStatusTracker";
import { useAuth } from "./AuthProvider";

interface BomOneClickOrderingModalProps {
  isOpen: boolean;
  onClose: () => void;
  job: any;
  quote?: any;
  propertyPassportSpecs?: any;
  onOrderCreated?: (order: BOMOrderRecord) => void;
  onOrderStatusUpdated?: (status: BOMOrderRecord["status"]) => void;
}

export function BomOneClickOrderingModal({
  isOpen,
  onClose,
  job,
  quote,
  propertyPassportSpecs,
  onOrderCreated,
  onOrderStatusUpdated
}: BomOneClickOrderingModalProps) {
  const { user, profile } = useAuth();
  const categoryBomProfile = resolveCategoryBomProfile(job?.category);
  const isHomeownerUser = Boolean(
    user?.uid &&
      (user.uid === job?.homeownerId ||
        user.uid === job?.userId ||
        user.uid === job?.ownerId)
  );
  const isTraderUser = Boolean(
    user?.uid &&
      (user.uid === job?.acceptedTradespersonId ||
        user.uid === job?.acceptedTraderId ||
        user.uid === job?.assignedTraderId ||
        user.uid === job?.assignedTradespersonId ||
        user.uid === job?.tradespersonId)
  );

  const [currentStep, setCurrentStep] = useState<1 | 2 | 3 | 4>(1);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<BOMItem[]>([]);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [merchantComparisons, setMerchantComparisons] = useState<MerchantQuoteComparison[]>([]);
  const [selectedMerchant, setSelectedMerchant] = useState<MerchantQuoteComparison | null>(null);
  const [jobOrders, setJobOrders] = useState<BOMOrderRecord[]>([]);

  // Phase 1 Collaborative BOM, Split-Order & Showroom Pass state
  const [bomApprovalStatus, setBomApprovalStatus] = useState<string>(job?.bomApprovalStatus || "approved");
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isRunningSpecCheck, setIsRunningSpecCheck] = useState(false);
  const [specVariationGbp, setSpecVariationGbp] = useState("");
  const [specNote, setSpecNote] = useState("");
  const [phaseLabel, setPhaseLabel] = useState("Phase 1 — Core Materials Order");
  const [neededByDate, setNeededByDate] = useState("");
  const [showShowroomPassForm, setShowShowroomPassForm] = useState(false);
  const [showroomName, setShowroomName] = useState("");
  const [showroomAddress, setShowroomAddress] = useState("");
  const [showroomNotes, setShowroomNotes] = useState("");
  const [isCreatingShowroomPass, setIsCreatingShowroomPass] = useState(false);

  // Step 3 Fulfillment + 2–3h Merchant Prep Lead-Time & Urgent Priority state
  const [fulfillmentType, setFulfillmentType] = useState<BomFulfillmentType>(
    isHomeownerUser ? "homeowner_collect" : "trader_collect"
  );
  const [prepUrgency, setPrepUrgency] = useState<BomPrepUrgency>("standard");
  const [urgentReason, setUrgentReason] = useState("");
  const [collectorDelegateName, setCollectorDelegateName] = useState("");
  const [vanType, setVanType] = useState<"small_van" | "swb_transit" | "lwb_luton">("small_van");
  const [deliveryWindow, setDeliveryWindow] = useState<"asap_90min" | "early_morning_0800" | "custom_slot">("early_morning_0800");
  const [deliveryAddress, setDeliveryAddress] = useState(job?.address?.line1 || job?.propertyName || "Site Address");
  const [courierInstructions, setCourierInstructions] = useState("");
  
  // Step 1 Custom Add Form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customQty, setCustomQty] = useState(1);
  const [customCost, setCustomCost] = useState("");
  const [customCategory, setCustomCategory] = useState<BOMItem["category"]>("Plumbing & Heating");
  const [customUnit, setCustomUnit] = useState("units");

  // Inline Editing State for existing items
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editFormData, setEditFormData] = useState<{
    name: string;
    category: BOMItem["category"];
    quantity: number;
    unitCost: number;
    unit: string;
    sku: string;
    compatibilityNotes: string;
    suggestedSupplier: string;
    isPassportComponent: boolean;
  }>({
    name: "",
    category: "Plumbing & Heating",
    quantity: 1,
    unitCost: 0,
    unit: "item",
    sku: "",
    compatibilityNotes: "",
    suggestedSupplier: "Screwfix Trade",
    isPassportComponent: false
  });

  // Step 4 Completed Order & Billing Source
  const [completedOrder, setCompletedOrder] = useState<BOMOrderRecord | null>(null);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);

  // Phase 4: 1-Tap Local Auto-RFQ & Mid-Job Urgent Variation Fast-Track
  const [jobRfqs, setJobRfqs] = useState<BomRfqClient[]>([]);
  const [isBroadcastingRfq, setIsBroadcastingRfq] = useState(false);
  const [selectingQuoteId, setSelectingQuoteId] = useState<string | null>(null);
  const [refreshingQuoteId, setRefreshingQuoteId] = useState<string | null>(null);
  const [contingencyEnabled, setContingencyEnabled] = useState<boolean>(
    Boolean(job?.bomContingencyEnabled)
  );
  const [contingencyCapInput, setContingencyCapInput] = useState<string>(
    String(Number(job?.bomContingencyCapGbp || 150))
  );
  const [contingencySpentGbp, setContingencySpentGbp] = useState<number>(
    Number(job?.bomContingencySpentGbp || 0)
  );
  const [isSavingContingency, setIsSavingContingency] = useState(false);
  const [pendingVariation, setPendingVariation] = useState<Record<string, any> | null>(
    job?.pendingVariationBom || null
  );
  const [showVariationForm, setShowVariationForm] = useState(false);
  const [variationReason, setVariationReason] = useState("");
  const [variationItemName, setVariationItemName] = useState("");
  const [variationItemQty, setVariationItemQty] = useState("1");
  const [variationItemCost, setVariationItemCost] = useState("");
  const [isSubmittingVariation, setIsSubmittingVariation] = useState(false);
  const [isRespondingVariation, setIsRespondingVariation] = useState(false);
  const [paymentSource, setPaymentSource] = useState<
    "homeowner_materials_escrow" | "trader_trade_credit" | "stripe_card"
  >(() =>
    isLabourOnlyScope(quote?.quoteScope)
      ? "homeowner_materials_escrow"
      : "trader_trade_credit"
  );
  const [submissionKey, setSubmissionKey] = useState<string>("");

  const createFreshSubmissionKey = (jobId?: string) =>
    `bom_${jobId || "adhoc"}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Initialize on open: show existing persisted BOM order if present, otherwise run AI extraction
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    setShowAddForm(false);
    setShowShowroomPassForm(false);
    setEditingItemId(null);
    setConfirmDeleteId(null);
    setBomApprovalStatus(job?.bomApprovalStatus || "approved");
    setPrepUrgency("standard");
    setUrgentReason("");
    setCollectorDelegateName("");
    setFulfillmentType(isHomeownerUser ? "homeowner_collect" : "trader_collect");
    setDeliveryAddress(job?.address?.line1 || job?.propertyName || "Site Address");
    setPaymentSource(
      isLabourOnlyScope(quote?.quoteScope)
        ? "homeowner_materials_escrow"
        : "trader_trade_credit"
    );
    setContingencyEnabled(Boolean(job?.bomContingencyEnabled));
    setContingencyCapInput(String(Number(job?.bomContingencyCapGbp || 150)));
    setContingencySpentGbp(Number(job?.bomContingencySpentGbp || 0));
    setPendingVariation(job?.pendingVariationBom || null);
    setShowVariationForm(false);
    setSubmissionKey(createFreshSubmissionKey(job?.id));
    if (job?.id) {
      fetchJobBomRfqs(job.id)
        .then((rows) => {
          if (!cancelled) setJobRfqs(rows);
        })
        .catch(() => {});
    } else {
      setJobRfqs([]);
    }

    const initializeModal = async () => {
      const linkedOrderIds: string[] = Array.isArray(job?.bomOrderIds) && job.bomOrderIds.length > 0
        ? job.bomOrderIds
        : job?.bomOrderId
        ? [job.bomOrderId]
        : [];

      if (job?.hasBOMOrder && linkedOrderIds.length > 0) {
        setLoading(true);
        try {
          const allOrders = await fetchBOMOrdersByIds(linkedOrderIds);
          if (cancelled) return;
          if (allOrders.length > 0) {
            setJobOrders(allOrders);
            setCompletedOrder(allOrders[allOrders.length - 1]);
            setPhaseLabel(`Phase ${allOrders.length + 1} — Split Materials Order`);
            setCurrentStep(4);
            setLoading(false);
            return;
          }
          const existing = await fetchBOMOrderById(linkedOrderIds[0]);
          if (cancelled) return;
          if (existing) {
            setJobOrders([existing]);
            setCompletedOrder(existing);
            setCurrentStep(4);
            setLoading(false);
            return;
          }
        } catch (err) {
          console.error("Failed to fetch existing BOM order(s):", err);
        }
      }
      if (cancelled) return;
      setJobOrders([]);
      setCompletedOrder(null);
      setPhaseLabel("Phase 1 — Core Materials Order");
      setCurrentStep(1);
      if (Array.isArray(job?.billOfMaterials) && job.billOfMaterials.length > 0) {
        const preExtracted: BOMItem[] = job.billOfMaterials;
        setItems(preExtracted);
        setSelectedItemIds(preExtracted.map((i) => i.id));
        const postcodeArea = job?.estimatePostcodeArea || job?.postcode || "SW1";
        const comparisons = compareMerchantsForBOM(preExtracted, postcodeArea);
        setMerchantComparisons(comparisons);
        setSelectedMerchant(comparisons.find(c => c.isBestPrice) || comparisons[0]);
        return;
      }
      await loadAI_BOM();
    };

    initializeModal();
    return () => {
      cancelled = true;
    };
  }, [isOpen, job?.id, job?.bomOrderId, job?.hasBOMOrder]);

  const loadAI_BOM = async () => {
    setLoading(true);
    try {
      const mergedQuoteMaterials: string[] = [
        ...(Array.isArray(quote?.materialList) ? quote.materialList : []),
        ...(Array.isArray(quote?.lineItems || quote?.materialsBreakdown)
          ? (quote?.lineItems || quote?.materialsBreakdown)
              .map((li: any) => {
                const desc = String(li?.description || li?.name || "").trim();
                const amt = Number(li?.amount || 0);
                return desc ? (amt > 0 ? `${desc} (£${amt})` : desc) : "";
              })
              .filter(Boolean)
          : []),
      ];

      const extracted = await extractBillOfMaterials({
        jobTitle: job?.title,
        category: job?.category,
        description: job?.description,
        quoteMessage: quote?.message,
        quoteMaterialList: mergedQuoteMaterials,
        propertyPassportSpecs: propertyPassportSpecs || job?.propertyPassportSpecs
      });
      setItems(extracted);
      setSelectedItemIds(extracted.map((i) => i.id));

      const postcodeArea = job?.estimatePostcodeArea || job?.postcode || "SW1";
      const assistComparisons: MerchantQuoteComparison[] = compareMerchantsForBOM(
        extracted,
        postcodeArea
      ).map((c) => ({
        ...c,
        isPartnerMerchant: false,
        assistMode: "self_purchase_assist" as const,
      }));
      let partnerComparisons: MerchantQuoteComparison[] = [];
      try {
        const livePartners: PublicRankedPartnerMerchantClient[] = await fetchRankedPartnerMerchants({
          postcode: postcodeArea,
          category: job?.category,
          bomProfile: resolveCategoryBomProfile(job?.category || "", job?.title || "").profile,
          items: extracted.map((i) => ({
            name: i.name,
            quantity: i.quantity,
            unitCost: i.unitCost,
            retailCost: i.retailCost,
          })),
        });
        partnerComparisons = livePartners.map((pm, idx) => {
          const basketTotal =
            pm.estimatedBasketTotalGbp > 0
              ? pm.estimatedBasketTotalGbp
              : extracted.reduce((s, i) => s + Number(i.totalCost || 0), 0);
          const retailTotal = Math.round(basketTotal * 1.18 * 100) / 100;
          const savings = Math.max(0, Math.round((retailTotal - basketTotal) * 100) / 100);
          return {
            merchantId: pm.merchantId,
            isPartnerMerchant: true,
            assistMode: "partner_live",
            accuracyScore: pm.accuracyScore,
            completedOrders: pm.completedOrders,
            prepWindowLabel: pm.prepWindowLabel,
            supportsUrgentPrep: pm.supportsUrgentPrep,
            merchantName: `${pm.businessName} — ${pm.branchName}`,
            brand: pm.brand || pm.businessName,
            logoColor: "bg-emerald-600",
            badge: `Verified Partner · ${pm.accuracyScore}% Accuracy`,
            distanceMiles: pm.distanceMiles,
            branchAddress: `${pm.address}, ${pm.postcode}`,
            openHours: pm.openHours,
            basketTotal,
            retailTotal,
            tradeSavingsAmount: savings,
            tradeSavingsPercent: retailTotal > 0 ? Math.round((savings / retailTotal) * 100) : 15,
            inStockCount: pm.matchedSkuCount,
            totalItems: pm.totalItems || extracted.length,
            pickSpeed: pm.prepWindowLabel,
            affiliateBreakdown: {
              materialTotal: basketTotal,
              merchantName: pm.businessName,
              affiliateRate: 0.04,
              affiliateCommissionAmount: Math.round(basketTotal * 0.04 * 100) / 100,
              traderDiscountRate: 0.05,
              traderDiscountAmount: savings,
              traderDiscountCode: `PARTNER-${pm.postcode.replace(/\s+/g, "").slice(0, 6)}`,
              affiliateNetwork: "AnyTrader Partner Network",
              itemCount: pm.totalItems || extracted.length,
            },
            isBestPrice: idx === 0,
            isClosest: idx === 0,
          };
        });
      } catch {
        partnerComparisons = [];
      }
      const mergedComparisons = [...partnerComparisons, ...assistComparisons];
      setMerchantComparisons(mergedComparisons);
      setSelectedMerchant(
        partnerComparisons[0] || assistComparisons.find((c) => c.isBestPrice) || assistComparisons[0]
      );
    } catch (err) {
      console.error("Failed to extract BOM:", err);
      toast.error("Failed to load materials");
    } finally {
      setLoading(false);
    }
  };

  // Re-calculate merchant comparisons when items change
  const refreshComparisons = (updatedItems: BOMItem[]) => {
    setItems(updatedItems);
    const postcodeArea = job?.estimatePostcodeArea || job?.postcode || "SW1";
    const assistComparisons: MerchantQuoteComparison[] = compareMerchantsForBOM(
      updatedItems,
      postcodeArea
    ).map((c) => ({
      ...c,
      isPartnerMerchant: false,
      assistMode: "self_purchase_assist" as const,
    }));
    const existingPartners = merchantComparisons
      .filter((m) => m.isPartnerMerchant)
      .map((pm) => {
        const nextTotal = Math.round(
          updatedItems.reduce((s, i) => s + Number(i.totalCost || 0), 0) * 100
        ) / 100;
        const nextRetail = Math.round(nextTotal * 1.18 * 100) / 100;
        const nextSavings = Math.max(0, Math.round((nextRetail - nextTotal) * 100) / 100);
        return {
          ...pm,
          basketTotal: nextTotal,
          retailTotal: nextRetail,
          tradeSavingsAmount: nextSavings,
          inStockCount: updatedItems.length,
          totalItems: updatedItems.length,
        };
      });
    const comparisons = [...existingPartners, ...assistComparisons];
    setMerchantComparisons(comparisons);
    if (selectedMerchant) {
      const updatedMatch = comparisons.find(c => c.merchantName === selectedMerchant.merchantName);
      if (updatedMatch) setSelectedMerchant(updatedMatch);
    }
  };

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim()) return;

    const unitCost = parseFloat(customCost) || 12.00;
    const newItem: BOMItem = {
      id: `bom_custom_${Date.now()}`,
      name: customName.trim(),
      sku: `CST-${Math.floor(10000 + Math.random() * 90000)}`,
      category: customCategory,
      quantity: Math.max(1, customQty),
      unit: customUnit,
      unitCost,
      retailCost: Math.round(unitCost * 1.25 * 100) / 100,
      totalCost: Math.max(1, customQty) * unitCost,
      suggestedSupplier: selectedMerchant?.merchantName || "Screwfix Trade",
      stockStatus: "in_stock_1hr",
      itemClass: isHomeownerUser ? "homeowner_finish_allowance" : "technical_locked"
    };

    const updated = [...items, newItem];
    refreshComparisons(updated);
    setSelectedItemIds((prev) => [...prev, newItem.id]);
    setCustomName("");
    setCustomQty(1);
    setCustomCost("");
    setShowAddForm(false);
    toast.success("Added material item to Bill of Materials");
  };

  const handleQuickAddPreset = (presetName: string, category: BOMItem["category"], unitCost: number, unit = "pack") => {
    const newItem: BOMItem = {
      id: `bom_preset_${Date.now()}`,
      name: presetName,
      sku: `PRESET-${Math.floor(1000 + Math.random() * 9000)}`,
      category,
      quantity: 1,
      unit,
      unitCost,
      retailCost: Math.round(unitCost * 1.2 * 100) / 100,
      totalCost: unitCost,
      suggestedSupplier: selectedMerchant?.merchantName || "Screwfix Trade",
      stockStatus: "in_stock_1hr",
      compatibilityNotes: "Standard trade site consumable",
      itemClass: isHomeownerUser ? "homeowner_finish_allowance" : "technical_locked"
    };
    const updated = [...items, newItem];
    refreshComparisons(updated);
    setSelectedItemIds((prev) => [...prev, newItem.id]);
    toast.success(`Added ${presetName} to BOM`);
  };

  const handleStartEdit = (item: BOMItem) => {
    setEditingItemId(item.id);
    setEditFormData({
      name: item.name,
      category: item.category,
      quantity: item.quantity,
      unitCost: item.unitCost,
      unit: item.unit || "item",
      sku: item.sku || "",
      compatibilityNotes: item.compatibilityNotes || "",
      suggestedSupplier: item.suggestedSupplier || "Screwfix Trade",
      isPassportComponent: Boolean(item.isPassportComponent)
    });
  };

  const handleCancelEdit = () => {
    setEditingItemId(null);
  };

  const handleSaveEdit = (id: string) => {
    if (!editFormData.name.trim()) {
      toast.error("Item name cannot be empty");
      return;
    }
    const safeQty = Math.max(1, editFormData.quantity);
    const safeUnitCost = Math.max(0.1, editFormData.unitCost);

    const updated = items.map(item => {
      if (item.id === id) {
        return {
          ...item,
          name: editFormData.name.trim(),
          category: editFormData.category,
          quantity: safeQty,
          unit: editFormData.unit,
          unitCost: safeUnitCost,
          retailCost: Math.round(safeUnitCost * 1.25 * 100) / 100,
          totalCost: safeQty * safeUnitCost,
          sku: editFormData.sku.trim() || item.sku,
          compatibilityNotes: editFormData.compatibilityNotes.trim() || undefined,
          suggestedSupplier: editFormData.suggestedSupplier,
          isPassportComponent: editFormData.isPassportComponent
        };
      }
      return item;
    });

    refreshComparisons(updated);
    setEditingItemId(null);
    toast.success("Material updated and basket recalculated");
  };

  const handleApplyWasteBuffer = (percentage: number) => {
    const updated = items.map(item => {
      const addedQty = Math.ceil(item.quantity * (percentage / 100));
      const newQty = item.quantity + addedQty;
      return {
        ...item,
        quantity: newQty,
        totalCost: newQty * item.unitCost
      };
    });
    refreshComparisons(updated);
    toast.success(`Applied +${percentage}% Trade Waste/Fitting Buffer across all items`);
  };

  const handleRemoveItem = (id: string) => {
    const updated = items.filter(i => i.id !== id);
    if (updated.length === 0) {
      toast.error("At least one material item is required");
      return;
    }
    refreshComparisons(updated);
    setSelectedItemIds((prev) => prev.filter((itemId) => itemId !== id));
    toast.info("Item removed from BOM");
  };

  const handleUpdateQuantity = (id: string, newQty: number) => {
    if (newQty < 1) return;
    const updated = items.map(item => {
      if (item.id === id) {
        return {
          ...item,
          quantity: newQty,
          totalCost: newQty * item.unitCost
        };
      }
      return item;
    });
    refreshComparisons(updated);
  };

  // Courier fee calculation
  const courierQuote = calculateCourierDispatchQuote({
    vanType,
    distanceMiles: selectedMerchant?.distanceMiles || 2.5,
    deliveryWindow
  });

  const activeBasketItems =
    selectedItemIds.length > 0
      ? items.filter((i) => selectedItemIds.includes(i.id))
      : items;
  const bulkyAdvisory = detectBulkyBomItems(activeBasketItems);
  const prepPreview = computeMerchantPrepWindow(prepUrgency);

  const handleSaveCollaborativeDraft = async () => {
    if (!job?.id || items.length === 0) {
      toast.info("BOM changes saved locally for this order.");
      return;
    }
    setIsSavingDraft(true);
    try {
      const res = await saveCollaborativeBomDraft(
        job.id,
        items,
        isHomeownerUser
          ? "Homeowner edited or added BOM items — requesting tradesperson spec check"
          : "Tradesperson updated BOM technical & allowance items"
      );
      setItems(res.items);
      setBomApprovalStatus(res.bomApprovalStatus);
      toast.success(
        res.bomApprovalStatus === "trader_spec_check"
          ? "Changes saved! Tradesperson notified for 1-tap compatibility spec check."
          : "BOM draft saved and shared with homeowner."
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to save BOM draft.");
    } finally {
      setIsSavingDraft(false);
    }
  };

  const handleRunTraderSpecCheck = async (
    decision: "approve_no_change" | "approve_with_labour_variation" | "flag_incompatible"
  ) => {
    if (!job?.id) return;
    setIsRunningSpecCheck(true);
    try {
      const labourVar = parseFloat(specVariationGbp);
      const res = await submitTraderBomSpecCheck(job.id, {
        decision,
        labourVariationGbp:
          decision === "approve_with_labour_variation" && Number.isFinite(labourVar)
            ? Math.max(0, labourVar)
            : undefined,
        note: specNote.trim() || undefined,
      });
      setBomApprovalStatus(res.bomApprovalStatus);
      setItems(res.items);
      setSpecVariationGbp("");
      setSpecNote("");
      toast.success(
        decision === "flag_incompatible"
          ? "Incompatible items flagged — homeowner notified."
          : "BOM specs approved — ready for ordering or showroom visit."
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to submit spec check.");
    } finally {
      setIsRunningSpecCheck(false);
    }
  };

  const handleCreateShowroomPass = async () => {
    if (!job?.id) {
      toast.error("A linked job is required to generate a Showroom Visit Pass.");
      return;
    }
    const passItems = activeBasketItems;
    if (passItems.length === 0) {
      toast.error("Select at least one item for your Showroom Visit Pass.");
      return;
    }
    setIsCreatingShowroomPass(true);
    try {
      const passOrder = await createShowroomVisitPass(job.id, {
        items: passItems,
        preferredShowroomName: showroomName.trim() || undefined,
        showroomAddress: showroomAddress.trim() || undefined,
        phaseLabel: phaseLabel.trim() || "Showroom / Finish Selection Pass",
        neededByDate: neededByDate || undefined,
        notes: showroomNotes.trim() || undefined,
      });
      setJobOrders((prev) => [...prev, passOrder]);
      setCompletedOrder(passOrder);
      setShowShowroomPassForm(false);
      setCurrentStep(4);
      onOrderCreated?.(passOrder);
      toast.success(
        `Showroom Visit Pass ${passOrder.visitPassCode || passOrder.pickupReferenceCode} created — payment held until you choose in store!`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not create Showroom Visit Pass.");
    } finally {
      setIsCreatingShowroomPass(false);
    }
  };

  const handleConfirmAndPlaceOrder = async () => {
    if (!selectedMerchant) {
      toast.error("Please select a merchant counter");
      return;
    }
    const orderItems = activeBasketItems;
    if (orderItems.length === 0) {
      toast.error("Select at least one material item to order.");
      return;
    }

    setIsSubmittingOrder(true);
    try {
      let courierDetails: CourierDispatchDetails | undefined = undefined;
      const scheduledLabel = resolveScheduledDeliveryLabel(deliveryWindow);

      if (fulfillmentType === "courier_dispatch") {
        courierDetails = {
          vanType,
          vanTypeLabel: courierQuote.vanTypeLabel,
          deliveryWindow,
          scheduledTime: scheduledLabel,
          pickupBranch: selectedMerchant.branchAddress,
          pickupAddress: selectedMerchant.branchAddress,
          deliveryAddress: deliveryAddress || "Site Location",
          estimatedDistanceMiles: selectedMerchant.distanceMiles,
          courierFee: courierQuote.courierFee,
          platformCommission: courierQuote.platformCommission,
          driverPayout: courierQuote.driverPayout,
          dispatchHoldState: "held_until_ready",
          status: "held_until_ready",
          trackingCode: `TRK-VAN-${Math.floor(100000 + Math.random() * 900000)}`,
          notes: courierInstructions.trim() || undefined
        };
      }

      // Recalculate basket subtotal cleanly if ordering a split subset of items
      const subsetRatio =
        items.length > 0 && orderItems.length < items.length
          ? orderItems.reduce((s, i) => s + i.totalCost, 0) /
            Math.max(1, items.reduce((s, i) => s + i.totalCost, 0))
          : 1;
      const effectiveMerchant: MerchantQuoteComparison =
        subsetRatio < 0.999
          ? {
              ...selectedMerchant,
              basketTotal: Math.round(selectedMerchant.basketTotal * subsetRatio * 100) / 100,
              tradeSavingsAmount: Math.round(selectedMerchant.tradeSavingsAmount * subsetRatio * 100) / 100,
            }
          : selectedMerchant;

      const idempotencyKey = submissionKey || createFreshSubmissionKey(job?.id);
      const collectorRole = collectorDelegateName.trim()
        ? "delegate"
        : fulfillmentType === "homeowner_collect"
        ? "homeowner"
        : "tradesperson";

      const order = await createBOMOrder({
        jobId: job?.id || undefined,
        jobTitle: job?.title || "Trade Renovation Project",
        tradespersonId: user?.uid || "",
        tradespersonName: profile?.firstName ? `${profile.firstName} ${profile.lastName || ''}`.trim() : "Verified Tradesperson",
        homeownerId: job?.homeownerId || job?.userId,
        homeownerName: job?.homeownerName || "Homeowner",
        propertyId: job?.propertyId || job?.linkedPropertyId,
        items: orderItems,
        selectedMerchant: effectiveMerchant,
        fulfillmentType,
        prepUrgency,
        urgentReason: prepUrgency === "urgent" ? urgentReason.trim() || undefined : undefined,
        phaseLabel: phaseLabel.trim() || undefined,
        neededByDate: neededByDate || undefined,
        authorizedCollectorRole: collectorRole,
        authorizedCollectorName:
          collectorDelegateName.trim() ||
          (fulfillmentType === "homeowner_collect"
            ? job?.homeownerName || profile?.firstName || "Homeowner"
            : profile?.firstName
            ? `${profile.firstName} ${profile.lastName || ""}`.trim()
            : "Assigned Tradesperson"),
        collectorDelegateName: collectorDelegateName.trim() || undefined,
        courierDetails,
        paymentSource,
        idempotencyKey
      });

      setJobOrders((prev) => [...prev.filter((o) => o.id !== order.id), order]);
      setCompletedOrder(order);
      setCurrentStep(4);
      if (onOrderCreated) onOrderCreated(order);
      if (order.courierDispatchWarning) {
        toast.warning(order.courierDispatchWarning);
      }
      toast.success(
        prepUrgency === "urgent"
          ? `URGENT order sent to ${selectedMerchant.merchantName}. Wait for Ready alert (target 30–60 mins) before travelling.`
          : `Order sent to ${selectedMerchant.merchantName}. Standard 2–3h merchant prep — please wait for Ready notification before travelling.`
      );
    } catch (err: any) {
      console.error("Order creation failed:", err);
      toast.error(err?.message || "Failed to place BOM order");
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  // Phase 4 Handlers: 1-Tap Local Auto-RFQ & Mid-Job Urgent Variation Fast-Track
  const handleBroadcastAutoRfq = async () => {
    if (!job?.id) {
      toast.error("A linked job is required to broadcast a local Auto-RFQ.");
      return;
    }
    const rfqItems = activeBasketItems;
    if (rfqItems.length === 0) {
      toast.error("Select at least one BOM item to request live merchant quotes.");
      return;
    }
    setIsBroadcastingRfq(true);
    try {
      const res = await broadcastBomAutoRfq(job.id, {
        items: rfqItems,
        prepUrgency,
        fulfillmentType,
        postcode: job?.estimatePostcodeArea || job?.postcode || "SW1",
        category: job?.category,
        bomProfile: categoryBomProfile.profile,
        responseWindowMinutes: 15,
      });
      const updatedRfqs = await fetchJobBomRfqs(job.id);
      setJobRfqs(updatedRfqs.length > 0 ? updatedRfqs : [res.rfq]);
      toast.success(
        `Auto-RFQ sent to ${res.invitedCount} nearby partner merchant${
          res.invitedCount === 1 ? "" : "s"
        } (15-min live quote window).`
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to broadcast local Auto-RFQ.");
    } finally {
      setIsBroadcastingRfq(false);
    }
  };

  const handleSelectRfqQuote = async (rfqId: string, quoteId: string) => {
    setSelectingQuoteId(quoteId);
    try {
      const res = await selectWinningBomRfqQuote(rfqId, quoteId, {
        fulfillmentType,
        prepUrgency,
        paymentSource,
      });
      setJobOrders((prev) => [...prev.filter((o) => o.id !== res.order.id), res.order]);
      setCompletedOrder(res.order);
      setCurrentStep(4);
      onOrderCreated?.(res.order);
      if (job?.id) {
        const refreshed = await fetchJobBomRfqs(job.id);
        setJobRfqs(refreshed);
      }
      toast.success(
        `Winning merchant quote selected — live BOM order ${res.order.pickupReferenceCode} created!`
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not select quote.");
    } finally {
      setSelectingQuoteId(null);
    }
  };

  const handleRefreshExpiredQuote = async (rfqId: string, quoteId: string) => {
    setRefreshingQuoteId(quoteId);
    try {
      await refreshExpiredBomRfqQuote(rfqId, quoteId);
      if (job?.id) {
        const refreshed = await fetchJobBomRfqs(job.id);
        setJobRfqs(refreshed);
      }
      toast.success("Price refresh requested — merchant notified via secure quote link.");
    } catch (err: any) {
      toast.error(err?.message || "Could not request price refresh.");
    } finally {
      setRefreshingQuoteId(null);
    }
  };

  const handleSaveContingencyCap = async () => {
    if (!job?.id) return;
    const capNum = Math.max(0, Number(contingencyCapInput) || 0);
    setIsSavingContingency(true);
    try {
      const res = await setJobBomContingencyCap(job.id, {
        enabled: contingencyEnabled,
        contingencyCapGbp: capNum,
      });
      setContingencyEnabled(res.bomContingencyEnabled);
      setContingencyCapInput(String(res.bomContingencyCapGbp));
      setContingencySpentGbp(res.bomContingencySpentGbp);
      toast.success(
        res.bomContingencyEnabled
          ? `Mid-job variation contingency cap saved (£${res.bomContingencyCapGbp.toFixed(2)}).`
          : "Pre-authorized contingency cap disabled (all variations require 1-tap approval)."
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not update contingency cap.");
    } finally {
      setIsSavingContingency(false);
    }
  };

  const handleCreateUrgentVariation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!job?.id) return;
    const unitCost = parseFloat(variationItemCost);
    const qty = Math.max(1, Number(variationItemQty) || 1);
    if (!variationReason.trim() || !variationItemName.trim() || !Number.isFinite(unitCost) || unitCost <= 0) {
      toast.error("Enter variation reason, item name, quantity, and valid ex-VAT unit cost.");
      return;
    }
    const subtotal = Math.round(unitCost * qty * 100) / 100;
    const merchantTarget = selectedMerchant || merchantComparisons[0];
    setIsSubmittingVariation(true);
    try {
      const res = await createUrgentVariationBom(job.id, {
        reason: variationReason.trim(),
        items: [
          {
            id: `var_${Date.now()}`,
            name: variationItemName.trim(),
            sku: `VAR-${Math.floor(1000 + Math.random() * 9000)}`,
            category: "Plumbing & Heating",
            quantity: qty,
            unit: "unit",
            unitCost,
            retailCost: Math.round(unitCost * 1.2 * 100) / 100,
            totalCost: subtotal,
            suggestedSupplier:
              completedOrder?.selectedMerchant || merchantTarget?.merchantName || "Local Partner",
            stockStatus: "in_stock_1hr",
          },
        ],
        selectedMerchant: {
          merchantId: completedOrder?.merchantId || merchantTarget?.merchantId,
          isPartnerMerchant: Boolean(
            completedOrder?.isPartnerMerchant || merchantTarget?.isPartnerMerchant
          ),
          brand: merchantTarget?.brand || completedOrder?.selectedMerchant || "Partner",
          merchantName:
            completedOrder?.selectedMerchant || merchantTarget?.merchantName || "Local Partner",
          branchAddress:
            completedOrder?.merchantBranch || merchantTarget?.branchAddress || "Local Trade Branch",
          basketTotal: subtotal,
        },
        fulfillmentType: completedOrder?.fulfillmentType || "trader_collect",
        prepUrgency: "urgent",
        paymentSource,
      });

      setShowVariationForm(false);
      setVariationReason("");
      setVariationItemName("");
      setVariationItemQty("1");
      setVariationItemCost("");

      if (res.mode === "auto_approved_order_created" && res.order) {
        setJobOrders((prev) => [...prev, res.order!]);
        setCompletedOrder(res.order);
        setContingencySpentGbp((prev) => Math.round((prev + res.variationTotalIncVatGbp) * 100) / 100);
        onOrderCreated?.(res.order);
        toast.success(
          `Urgent variation auto-approved under contingency cap (£${res.variationTotalIncVatGbp.toFixed(
            2
          )} inc. VAT) — live order created!`
        );
      } else {
        setPendingVariation({
          id: res.variationId,
          variationId: res.variationId,
          reason: variationReason.trim(),
          totalIncVatGbp: res.variationTotalIncVatGbp,
          variationTotalIncVatGbp: res.variationTotalIncVatGbp,
          status: "awaiting_homeowner_approval",
        });
        toast.success(
          `Variation (£${res.variationTotalIncVatGbp.toFixed(
            2
          )} inc. VAT) sent to homeowner for 1-tap approval.`
        );
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to create urgent variation.");
    } finally {
      setIsSubmittingVariation(false);
    }
  };

  const handleRespondVariation = async (decision: "approve" | "decline") => {
    const varId = pendingVariation?.id || pendingVariation?.variationId;
    if (!job?.id || !varId) return;
    setIsRespondingVariation(true);
    try {
      const res = await respondToUrgentVariationBom(job.id, {
        variationId: varId,
        decision,
      });
      setPendingVariation(null);
      if (decision === "approve" && res.order) {
        setJobOrders((prev) => [...prev, res.order!]);
        setCompletedOrder(res.order);
        onOrderCreated?.(res.order);
        toast.success("Mid-job urgent variation approved — live order dispatched to merchant!");
      } else {
        toast.info("Mid-job variation declined.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to respond to variation.");
    } finally {
      setIsRespondingVariation(false);
    }
  };

  const totalTradePrice = activeBasketItems.reduce((sum, i) => sum + i.totalCost, 0);
  const totalRetailPrice = activeBasketItems.reduce((sum, i) => sum + (i.retailCost * i.quantity), 0);
  const totalEstimatedSavings = Math.max(0, totalRetailPrice - (selectedMerchant?.basketTotal || totalTradePrice));

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md overflow-y-auto">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        className="w-full max-w-4xl bg-slate-900 text-white rounded-3xl border border-white/20 shadow-2xl overflow-hidden my-auto relative"
      >
        {/* Header Bar */}
        <div className="p-4 sm:p-6 bg-slate-950 border-b border-white/10 flex items-start justify-between gap-3 sm:gap-4 relative">
          <div className="flex items-start sm:items-center gap-2.5 sm:gap-3 flex-1 min-w-0 pr-2">
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-400 shrink-0 shadow-inner">
              <ShoppingBag className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h3 className="text-sm sm:text-lg font-black text-white tracking-tight leading-tight">
                  {categoryBomProfile.sectionTitle}
                </h3>
                <span className="text-[11px] text-amber-300 font-bold shrink-0">
                  · {categoryBomProfile.shortLabel}
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-300 mt-0.5 font-medium leading-snug">
                {categoryBomProfile.sectionSubtitle}
              </p>
            </div>
          </div>

          {/* Prominent High-Visibility Close Button */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close BOM Ordering Modal"
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-white/10 hover:bg-red-500/80 text-slate-300 hover:text-white transition-all border border-white/20 hover:border-red-400 flex items-center justify-center shrink-0 shadow-lg active:scale-95 cursor-pointer z-10 group"
            title="Close BOM modal"
          >
            <X className="w-5 h-5 group-hover:scale-110 transition-transform text-white" />
          </button>
        </div>

        {/* 4-Step Progress Navigation Bar */}
        <div className="grid grid-cols-4 bg-slate-950/80 border-b border-white/10 text-xs font-bold">
          {[
            { step: 1, label: "1. AI BOM Items", icon: Sparkles },
            { step: 2, label: "2. Compare Merchants", icon: Store },
            { step: 3, label: "3. 1-Click Fulfillment", icon: Truck },
            { step: 4, label: "4. VAT Receipt & Specs", icon: FileText }
          ].map(s => {
            const Icon = s.icon;
            const isActive = currentStep === s.step;
            const isDone = currentStep > s.step;
            return (
              <button
                key={s.step}
                onClick={() => {
                  if (currentStep !== 4 && s.step < currentStep) setCurrentStep(s.step as any);
                }}
                disabled={currentStep === 4}
                className={`py-3 px-2 flex items-center justify-center gap-1.5 transition text-center border-r border-white/10 last:border-r-0 ${
                  isActive 
                    ? "bg-amber-400 text-slate-950 font-black shadow-sm"
                    : isDone
                    ? "bg-emerald-500/20 text-emerald-300 font-extrabold"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline text-[11px] truncate">{s.label}</span>
                <span className="sm:hidden text-[10px]">Step {s.step}</span>
              </button>
            );
          })}
        </div>

        {/* Main Body */}
        <div className="p-5 sm:p-6 max-h-[70vh] overflow-y-auto space-y-6">
          {loading ? (
            <div className="py-16 text-center space-y-4">
              <Loader2 className="w-10 h-10 text-amber-400 animate-spin mx-auto" />
              <div className="space-y-1">
                <h4 className="text-base font-extrabold text-white">AI Gemini is parsing quote and specs...</h4>
                <p className="text-xs text-slate-400">Extracting raw materials, cross-referencing Property Passport, and checking local trade stock.</p>
              </div>
            </div>
          ) : (
            <>
              {/* ================= STEP 1: AI BOM ITEMS ================= */}
              {currentStep === 1 && (
                <div className="space-y-5">
                  {/* Top Stats Banner */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-3.5 bg-white/5 rounded-2xl border border-white/15">
                      <p className="text-[10px] font-extrabold uppercase text-slate-400">Parts Required</p>
                      <p className="text-lg font-black text-amber-400 mt-0.5">{items.length} Items</p>
                    </div>
                    <div className="p-3.5 bg-white/5 rounded-2xl border border-white/15">
                      <p className="text-[10px] font-extrabold uppercase text-slate-400">Trade Price Total</p>
                      <p className="text-lg font-black text-emerald-400 mt-0.5">£{totalTradePrice.toFixed(2)}</p>
                    </div>
                    <div className="p-3.5 bg-white/5 rounded-2xl border border-white/15">
                      <p className="text-[10px] font-extrabold uppercase text-slate-400">Standard Retail</p>
                      <p className="text-lg font-black text-slate-300 mt-0.5 line-through">£{totalRetailPrice.toFixed(2)}</p>
                    </div>
                    <div className="p-3.5 bg-gradient-to-br from-emerald-500/20 to-teal-500/10 rounded-2xl border border-emerald-400/30">
                      <p className="text-[10px] font-extrabold uppercase text-emerald-300">TradeOS Savings</p>
                      <p className="text-lg font-black text-emerald-300 mt-0.5">+£{totalEstimatedSavings.toFixed(2)}</p>
                    </div>
                  </div>

                  {/* Quote Scope & Billing Transparency Banner */}
                  {(() => {
                    const labourOnly = isLabourOnlyScope(quote?.quoteScope);
                    return (
                      <div className={`p-3.5 rounded-2xl border flex items-start gap-3 text-xs ${
                        labourOnly 
                          ? "bg-amber-500/10 border-amber-400/30 text-amber-200" 
                          : "bg-emerald-500/10 border-emerald-400/30 text-emerald-200"
                      }`}>
                        <ShieldCheck className={`w-4 h-4 shrink-0 mt-0.5 ${
                          labourOnly ? "text-amber-400" : "text-emerald-400"
                        }`} />
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <p className="font-extrabold text-white text-xs">
                              {labourOnly ? "Labour Only Quote Scope" : "All-Inclusive Package Scope"}
                            </p>
                            <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase ${
                              labourOnly 
                                ? "bg-amber-400 text-slate-950" 
                                : "bg-emerald-400 text-slate-950"
                            }`}>
                              {labourOnly ? "Homeowner Supplies Parts" : "Parts Included in Quote"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-300 leading-snug">
                            {labourOnly
                              ? "The agreed quote covers labour only. Materials are charged directly at merchant trade price with 0% AnyTrader markup."
                              : `Materials are funded out of the agreed all-inclusive quote (£${quote?.amount || quote?.total || 'Agreed'}). Homeowner will not be billed twice.`}
                          </p>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Phase 1 Collaborative Approval & Trader Spec-Check Guardrail */}
                  {bomApprovalStatus === "trader_spec_check" && (
                    <div className="p-4 rounded-2xl bg-amber-50 text-black border border-black space-y-3">
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <div>
                          <p className="text-xs font-black text-black">
                            Tradesperson Technical Spec-Check Required
                          </p>
                          <p className="text-xs text-black/80 mt-0.5">
                            Homeowner edited or added items to this BOM. Ordering is paused until the tradesperson confirms technical compatibility.
                          </p>
                        </div>
                      </div>
                      {isTraderUser && job?.id && (
                        <div className="space-y-2 pt-2 border-t border-black/15">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={specVariationGbp}
                              onChange={(e) => setSpecVariationGbp(e.target.value)}
                              placeholder="Optional labour variation £ (if upgraded finish adds labour)"
                              className="p-2 rounded-xl border border-black text-xs text-black bg-white"
                            />
                            <input
                              type="text"
                              value={specNote}
                              onChange={(e) => setSpecNote(e.target.value)}
                              placeholder="Compatibility note or reason (optional)"
                              className="p-2 rounded-xl border border-black text-xs text-black bg-white"
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={isRunningSpecCheck}
                              onClick={() => handleRunTraderSpecCheck("approve_no_change")}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl border border-black cursor-pointer disabled:opacity-50"
                            >
                              Approve Compatibility (No Labour Change)
                            </button>
                            <button
                              type="button"
                              disabled={isRunningSpecCheck}
                              onClick={() => handleRunTraderSpecCheck("approve_with_labour_variation")}
                              className="px-3 py-1.5 bg-slate-900 hover:bg-black text-white text-xs font-black rounded-xl border border-black cursor-pointer disabled:opacity-50"
                            >
                              Approve + Labour Variation
                            </button>
                            <button
                              type="button"
                              disabled={isRunningSpecCheck}
                              onClick={() => handleRunTraderSpecCheck("flag_incompatible")}
                              className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-black rounded-xl border border-black cursor-pointer disabled:opacity-50"
                            >
                              Flag Incompatible Spec
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {bomApprovalStatus === "changes_requested" && (
                    <div className="p-3.5 rounded-2xl bg-red-50 text-black border border-black text-xs">
                      <p className="font-black text-red-900">
                        Incompatible Spec Flagged by Tradesperson
                      </p>
                      <p className="text-black/80 mt-0.5">
                        Please adjust the flagged item(s) below and click &quot;Save Draft for Spec Check&quot; before ordering.
                      </p>
                    </div>
                  )}

                  {/* Split-Basket & Showroom Visit Pass Toolbar */}
                  <div className="p-3.5 bg-white text-black rounded-2xl border border-black space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-black text-black">
                          Split-Order &amp; Showroom Flexibility
                        </p>
                        <p className="text-[11px] text-black/75">
                          Order all items now, split into Phase 1 / Phase 2 baskets, or hold finishes for an in-person showroom visit.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {job?.id && (
                          <button
                            type="button"
                            disabled={isSavingDraft || items.length === 0}
                            onClick={handleSaveCollaborativeDraft}
                            className="px-3 py-1.5 bg-slate-900 hover:bg-black text-white text-xs font-bold rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                          >
                            {isSavingDraft
                              ? "Saving..."
                              : isHomeownerUser
                              ? "Save Edits for Spec Check"
                              : "Save Shared BOM Draft"}
                          </button>
                        )}
                        {categoryBomProfile.allowShowroomPass && job?.id && (
                          <button
                            type="button"
                            onClick={() => setShowShowroomPassForm(!showShowroomPassForm)}
                            className="px-3 py-1.5 bg-amber-300 hover:bg-amber-400 text-black text-xs font-black rounded-xl border border-black transition cursor-pointer"
                          >
                            {showShowroomPassForm ? "Close Showroom Pass" : "Visit Showroom First (Hold Order)"}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                      <input
                        type="text"
                        value={phaseLabel}
                        onChange={(e) => setPhaseLabel(e.target.value)}
                        placeholder="Order Phase Label (e.g. Phase 1 — Rough-In)"
                        className="sm:col-span-2 p-2 rounded-xl border border-black text-xs font-medium text-black bg-slate-50"
                      />
                      <input
                        type="date"
                        value={neededByDate}
                        onChange={(e) => setNeededByDate(e.target.value)}
                        title="Needed on site by date"
                        className="p-2 rounded-xl border border-black text-xs font-mono text-black bg-slate-50"
                      />
                    </div>

                    {showShowroomPassForm && (
                      <div className="p-3 bg-slate-50 rounded-xl border border-black space-y-2">
                        <p className="text-xs font-black text-black">
                          Generate Digital Showroom / Trade Counter Pass (No Payment Charged Now)
                        </p>
                        <p className="text-[11px] text-black/75">
                          Holds {activeBasketItems.length} selected item(s) while you visit the branch to inspect colours, sizes, and variants. Pay in-app later or upload your till receipt to prevent double-billing.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={showroomName}
                            onChange={(e) => setShowroomName(e.target.value)}
                            placeholder="Showroom / Merchant Name (e.g. Topps Tiles / City Plumbing)"
                            className="p-2 rounded-lg border border-black text-xs text-black bg-white"
                          />
                          <input
                            type="text"
                            value={showroomAddress}
                            onChange={(e) => setShowroomAddress(e.target.value)}
                            placeholder="Branch Location (optional)"
                            className="p-2 rounded-lg border border-black text-xs text-black bg-white"
                          />
                        </div>
                        <input
                          type="text"
                          value={showroomNotes}
                          onChange={(e) => setShowroomNotes(e.target.value)}
                          placeholder="Notes on colours/finishes to compare in store (optional)"
                          className="w-full p-2 rounded-lg border border-black text-xs text-black bg-white"
                        />
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={isCreatingShowroomPass}
                            onClick={handleCreateShowroomPass}
                            className="px-4 py-2 bg-slate-900 hover:bg-black text-white font-black text-xs rounded-xl border border-black transition cursor-pointer disabled:opacity-50"
                          >
                            {isCreatingShowroomPass
                              ? "Creating Pass..."
                              : `Create Showroom Pass (${activeBasketItems.length} Items)`}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* AI Extraction Context Banner */}
                  <div className="p-3.5 bg-blue-500/15 border border-blue-400/30 rounded-2xl flex items-start gap-3 text-xs">
                    <Sparkles className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-extrabold text-blue-200">
                        Extracted from accepted quote &quot;{job?.title || 'Job Scope'}&quot;
                      </p>
                      <p className="text-slate-300 text-[11px] mt-0.5">
                        Materials cross-referenced against UK Building Regulations (BS 7671, Part P/L) and local merchant inventory.
                        {propertyPassportSpecs?.boilerBrand && ` Spec matches ${propertyPassportSpecs.boilerBrand} heating specs.`}
                      </p>
                    </div>
                  </div>

                  {/* Materials Table Header & Quick Action Bar */}
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div>
                        <h4 className="text-xs font-black uppercase tracking-wider text-slate-300">
                          Bill of Materials (BOM) Itemized List
                        </h4>
                        <p className="text-[11px] text-slate-400">
                          Add, modify prices, tweak quantities, or customize before routing to suppliers.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleApplyWasteBuffer(10)}
                          className="px-2.5 py-1 bg-white/10 hover:bg-white/20 text-slate-200 text-[11px] font-bold rounded-xl border border-white/20 transition flex items-center gap-1"
                          title="Increase quantities by 10% to account for cuts and fitting waste"
                        >
                          <Percent className="w-3 h-3 text-amber-400" />
                          <span>+10% Waste Buffer</span>
                        </button>

                        <button
                          type="button"
                          onClick={loadAI_BOM}
                          className="px-2.5 py-1 bg-white/10 hover:bg-white/20 text-slate-300 text-[11px] font-bold rounded-xl border border-white/20 transition flex items-center gap-1"
                          title="Re-run AI extraction from the quote and Property Passport"
                        >
                          <RefreshCw className="w-3 h-3 text-blue-400" />
                          <span>Re-extract AI</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowAddForm(!showAddForm)}
                          className="px-3 py-1 bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black rounded-xl transition flex items-center gap-1 shadow-sm"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Custom Part</span>
                        </button>
                      </div>
                    </div>

                    {/* Quick Trade Consumables Chips */}
                    <div className="p-2.5 bg-slate-950/80 rounded-2xl border border-white/10 space-y-1.5">
                      <p className="text-[10px] font-black uppercase tracking-wider text-amber-400 flex items-center gap-1">
                        <Wrench className="w-3 h-3" /> Quick Add Site Consumables:
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleQuickAddPreset("PTFE Thread Seal Tape (Pack of 5)", "Plumbing & Heating", 2.20, "pack")}
                          className="text-[11px] bg-white/5 hover:bg-white/15 text-slate-200 border border-white/15 px-2.5 py-1 rounded-xl transition font-medium active:scale-95"
                        >
                          + PTFE Tape (£2.20)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQuickAddPreset("Wago 221 3-Way Connectors (Pack of 50)", "Electrical", 15.40, "box")}
                          className="text-[11px] bg-white/5 hover:bg-white/15 text-slate-200 border border-white/15 px-2.5 py-1 rounded-xl transition font-medium active:scale-95"
                        >
                          + Wago 221 Box (£15.40)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQuickAddPreset("Heavy Duty Rubble Sacks (Pack of 10)", "Tools & PPE", 4.50, "pack")}
                          className="text-[11px] bg-white/5 hover:bg-white/15 text-slate-200 border border-white/15 px-2.5 py-1 rounded-xl transition font-medium active:scale-95"
                        >
                          + Rubble Sacks (£4.50)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQuickAddPreset("Sanitary Silicone Sealant (White 310ml)", "Fixings & Consumables", 5.80, "tube")}
                          className="text-[11px] bg-white/5 hover:bg-white/15 text-slate-200 border border-white/15 px-2.5 py-1 rounded-xl transition font-medium active:scale-95"
                        >
                          + Silicone Sealant (£5.80)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQuickAddPreset("Assorted Wall Plugs & Screws Case (300 Pcs)", "Fixings & Consumables", 8.90, "kit")}
                          className="text-[11px] bg-white/5 hover:bg-white/15 text-slate-200 border border-white/15 px-2.5 py-1 rounded-xl transition font-medium active:scale-95"
                        >
                          + Screws & Plugs Kit (£8.90)
                        </button>
                      </div>
                    </div>

                    {/* Add Custom Item Form */}
                    <AnimatePresence>
                      {showAddForm && (
                        <motion.form
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          onSubmit={handleAddItem}
                          className="p-4 bg-white text-slate-900 rounded-2xl border border-black space-y-3 shadow-md"
                        >
                          <div className="flex items-center justify-between">
                            <h5 className="font-black text-xs text-slate-900 flex items-center gap-1.5">
                              <Plus className="w-3.5 h-3.5 text-amber-600" />
                              <span>Add Custom Material to BOM</span>
                            </h5>
                            <button 
                              type="button" 
                              onClick={() => setShowAddForm(false)} 
                              className="text-slate-500 hover:text-black p-1"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <input
                              type="text"
                              required
                              placeholder="Part Name & Spec (e.g. 15mm Chrome Lever Valves)"
                              value={customName}
                              onChange={(e) => setCustomName(e.target.value)}
                              className="sm:col-span-5 p-2 rounded-xl border border-black text-xs font-medium bg-slate-50"
                            />
                            <select
                              value={customCategory}
                              onChange={(e) => setCustomCategory(e.target.value as any)}
                              className="sm:col-span-3 p-2 rounded-xl border border-black text-xs font-bold bg-slate-50"
                            >
                              <option value="Plumbing & Heating">Plumbing & Heating</option>
                              <option value="Electrical">Electrical</option>
                              <option value="Building & Timber">Building & Timber</option>
                              <option value="Fixings & Consumables">Fixings & Consumables</option>
                              <option value="Tiling & Flooring">Tiling & Flooring</option>
                              <option value="Decorating">Decorating</option>
                              <option value="Tools & PPE">Tools & PPE</option>
                            </select>
                            <input
                              type="number"
                              min="1"
                              placeholder="Qty"
                              value={customQty}
                              onChange={(e) => setCustomQty(parseInt(e.target.value) || 1)}
                              className="sm:col-span-2 p-2 rounded-xl border border-black text-xs font-bold text-center bg-slate-50"
                            />
                            <input
                              type="number"
                              step="0.01"
                              placeholder="Unit £"
                              value={customCost}
                              onChange={(e) => setCustomCost(e.target.value)}
                              className="sm:col-span-2 p-2 rounded-xl border border-black text-xs font-bold text-center bg-slate-50"
                            />
                          </div>

                          <button
                            type="submit"
                            className="w-full py-2 bg-slate-900 hover:bg-black text-amber-400 font-extrabold text-xs rounded-xl transition"
                          >
                            Save Item to Bill of Materials
                          </button>
                        </motion.form>
                      )}
                    </AnimatePresence>

                    {/* Split-Basket Selection Summary Strip */}
                    {items.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-950/70 rounded-xl border border-white/15 text-xs">
                        <div className="flex items-center gap-2 text-slate-200 font-bold">
                          <span>
                            Selected for this order / showroom pass:{" "}
                            <strong className="text-amber-300 tabular-nums">
                              {activeBasketItems.length} of {items.length}
                            </strong>{" "}
                            item(s)
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedItemIds(items.map((i) => i.id))}
                            className="text-[11px] font-bold text-amber-300 hover:text-amber-200 underline cursor-pointer"
                          >
                            Select All
                          </button>
                          <span className="text-slate-600">|</span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedItemIds(
                                items
                                  .filter((i) => (i.itemClass || "technical_locked") === "technical_locked")
                                  .map((i) => i.id)
                              )
                            }
                            className="text-[11px] font-bold text-sky-300 hover:text-sky-200 underline cursor-pointer"
                          >
                            Technical Only
                          </button>
                          <span className="text-slate-600">|</span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedItemIds(
                                items
                                  .filter((i) => i.itemClass === "homeowner_finish_allowance")
                                  .map((i) => i.id)
                              )
                            }
                            className="text-[11px] font-bold text-emerald-300 hover:text-emerald-200 underline cursor-pointer"
                          >
                            Finishes Only
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Items Card List */}
                    <div className="space-y-2.5">
                      {items.map((item) => {
                        const isEditing = editingItemId === item.id;
                        const isSelected =
                          selectedItemIds.length === 0 || selectedItemIds.includes(item.id);
                        const itemClass = item.itemClass || "technical_locked";

                        if (isEditing) {
                          return (
                            <motion.div
                              key={item.id}
                              initial={{ opacity: 0, scale: 0.98 }}
                              animate={{ opacity: 1, scale: 1 }}
                              className="p-4 bg-amber-50 text-slate-900 rounded-2xl border-2 border-amber-400 shadow-lg space-y-3"
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <Edit3 className="w-4 h-4 text-amber-700" />
                                  <h5 className="text-xs font-black text-slate-950 uppercase tracking-wide">
                                    Modify Material Specification
                                  </h5>
                                </div>
                                <span className="text-[10px] bg-amber-200 text-amber-900 font-bold px-2 py-0.5 rounded-md">
                                  Editing SKU: {item.sku || 'TRADE-PART'}
                                </span>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                                <div className="sm:col-span-7">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Part Name & Technical Description
                                  </label>
                                  <input
                                    type="text"
                                    value={editFormData.name}
                                    onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-bold"
                                    placeholder="Part description..."
                                  />
                                </div>

                                <div className="sm:col-span-5">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Trade Category
                                  </label>
                                  <select
                                    value={editFormData.category}
                                    onChange={(e) => setEditFormData({ ...editFormData, category: e.target.value as any })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-bold"
                                  >
                                    <option value="Plumbing & Heating">Plumbing & Heating</option>
                                    <option value="Electrical">Electrical</option>
                                    <option value="Building & Timber">Building & Timber</option>
                                    <option value="Fixings & Consumables">Fixings & Consumables</option>
                                    <option value="Tiling & Flooring">Tiling & Flooring</option>
                                    <option value="Decorating">Decorating</option>
                                    <option value="Tools & PPE">Tools & PPE</option>
                                  </select>
                                </div>

                                <div className="sm:col-span-3">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Quantity
                                  </label>
                                  <input
                                    type="number"
                                    min="1"
                                    value={editFormData.quantity}
                                    onChange={(e) => setEditFormData({ ...editFormData, quantity: parseInt(e.target.value) || 1 })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-black text-center"
                                  />
                                </div>

                                <div className="sm:col-span-3">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Unit Type
                                  </label>
                                  <input
                                    type="text"
                                    value={editFormData.unit}
                                    onChange={(e) => setEditFormData({ ...editFormData, unit: e.target.value })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-medium text-center"
                                    placeholder="units / m / pack"
                                  />
                                </div>

                                <div className="sm:col-span-3">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Trade Price (£)
                                  </label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0.10"
                                    value={editFormData.unitCost}
                                    onChange={(e) => setEditFormData({ ...editFormData, unitCost: parseFloat(e.target.value) || 0 })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-black text-emerald-800 text-center"
                                  />
                                </div>

                                <div className="sm:col-span-3">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Supplier Code / SKU
                                  </label>
                                  <input
                                    type="text"
                                    value={editFormData.sku}
                                    onChange={(e) => setEditFormData({ ...editFormData, sku: e.target.value })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-mono"
                                    placeholder="e.g. 7428H"
                                  />
                                </div>

                                <div className="sm:col-span-8">
                                  <label className="text-[10px] font-bold text-slate-700 block mb-0.5">
                                    Compatibility & Installation Notes
                                  </label>
                                  <input
                                    type="text"
                                    value={editFormData.compatibilityNotes}
                                    onChange={(e) => setEditFormData({ ...editFormData, compatibilityNotes: e.target.value })}
                                    className="w-full p-2 bg-white rounded-xl border border-black text-xs font-medium"
                                    placeholder="e.g. Matches existing 22mm flow manifold..."
                                  />
                                </div>

                                <div className="sm:col-span-4 flex items-center pt-4">
                                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-800">
                                    <input
                                      type="checkbox"
                                      checked={editFormData.isPassportComponent}
                                      onChange={(e) => setEditFormData({ ...editFormData, isPassportComponent: e.target.checked })}
                                      className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
                                    />
                                    <span className="flex items-center gap-1 text-[11px]">
                                      <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
                                      Register in Property Passport
                                    </span>
                                  </label>
                                </div>
                              </div>

                              <div className="flex items-center justify-between pt-2 border-t border-amber-200">
                                <div className="text-xs text-slate-700">
                                  New Line Total: <strong className="text-emerald-700 font-mono">£{(Math.max(1, editFormData.quantity) * Math.max(0, editFormData.unitCost)).toFixed(2)}</strong>
                                </div>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={handleCancelEdit}
                                    className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded-xl transition"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEdit(item.id)}
                                    className="px-4 py-1.5 bg-slate-900 hover:bg-black text-amber-400 font-black text-xs rounded-xl transition flex items-center gap-1 shadow-sm"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Save Changes</span>
                                  </button>
                                </div>
                              </div>
                            </motion.div>
                          );
                        }

                        return (
                          <div
                            key={item.id}
                            className={`p-3 sm:p-3.5 bg-white text-slate-900 rounded-2xl border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm hover:border-amber-400 transition group overflow-hidden ${
                              isSelected ? "" : "opacity-60"
                            }`}
                          >
                            <div className="flex items-start gap-2.5 flex-1 min-w-0">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => {
                                  setSelectedItemIds((prev) => {
                                    const base = prev.length > 0 ? prev : items.map((i) => i.id);
                                    return base.includes(item.id)
                                      ? base.filter((id) => id !== item.id)
                                      : [...base, item.id];
                                  });
                                }}
                                aria-label={`Include ${item.name} in this order`}
                                className="mt-1 w-4 h-4 rounded border-black accent-slate-900 cursor-pointer shrink-0"
                              />
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                  <span className="font-black text-xs text-slate-950 leading-tight">
                                    {item.name}
                                  </span>
                                  <span className="text-[10px] text-slate-700 font-bold shrink-0">
                                    · {item.category}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={isHomeownerUser}
                                    onClick={() => {
                                      const nextClass =
                                        itemClass === "technical_locked"
                                          ? "homeowner_finish_allowance"
                                          : "technical_locked";
                                      setItems((prev) =>
                                        prev.map((row) =>
                                          row.id === item.id ? { ...row, itemClass: nextClass } : row
                                        )
                                      );
                                    }}
                                    title={
                                      isHomeownerUser
                                        ? itemClass === "technical_locked"
                                          ? "Technical spec set by tradesperson (edits trigger spec check)"
                                          : "Homeowner finish allowance (free to swap colour/style in store)"
                                        : "Click to toggle Technical (Locked) vs Homeowner Finish Allowance"
                                    }
                                    className={`text-[10px] font-black px-2 py-0.5 rounded-md border border-black shrink-0 ${
                                      itemClass === "homeowner_finish_allowance"
                                        ? "bg-amber-100 text-black"
                                        : "bg-slate-100 text-black"
                                    } ${isHomeownerUser ? "cursor-default" : "cursor-pointer hover:bg-amber-200"}`}
                                  >
                                    {itemClass === "homeowner_finish_allowance"
                                      ? "Finish Allowance"
                                      : "Technical Spec"}
                                  </button>
                                  {item.isPassportComponent && (
                                    <span className="text-[10px] bg-blue-100 text-blue-900 font-extrabold px-2 py-0.5 rounded-md border border-black flex items-center gap-1 shrink-0">
                                      <ShieldCheck className="w-2.5 h-2.5" /> Passport
                                    </span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-700">
                                  <span>SKU: <strong className="font-mono text-black">{item.sku || 'TRADE-PART'}</strong></span>
                                  <span>•</span>
                                  <span>Trade Unit: <strong className="text-emerald-800 tabular-nums">£{item.unitCost.toFixed(2)}</strong> {item.unit && `/${item.unit}`}</span>
                                  <span>•</span>
                                  <span>Suggested: <strong className="text-blue-800">{item.suggestedSupplier}</strong></span>
                                </div>

                                {item.selectedVariant &&
                                  (item.selectedVariant.colourOrFinish ||
                                    item.selectedVariant.sizeOrDimension ||
                                    item.selectedVariant.brandOrRange ||
                                    item.selectedVariant.notes) && (
                                    <p className="text-[10px] text-black font-bold bg-amber-50 px-2 py-0.5 rounded-md inline-block border border-black">
                                      Chosen Finish/Variant:{" "}
                                      {[
                                        item.selectedVariant.brandOrRange,
                                        item.selectedVariant.colourOrFinish,
                                        item.selectedVariant.sizeOrDimension,
                                        item.selectedVariant.notes,
                                      ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </p>
                                  )}

                                {item.compatibilityNotes && (
                                  <p className="text-[10px] text-emerald-900 font-bold bg-emerald-50 px-2 py-0.5 rounded-md inline-block border border-emerald-300">
                                    ✓ {item.compatibilityNotes}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Controls & Price - Arranged with Edit & Trash on left, Quantity in middle, Price on right */}
                            <div className="flex items-center justify-between sm:justify-end gap-3 pt-2.5 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                              {/* Left Column: Edit Button & Trash Button below it */}
                              <div className="flex flex-col items-center justify-center gap-1 shrink-0 min-w-[62px]">
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(item)}
                                  className="w-full px-2 py-1 text-xs font-bold text-slate-700 hover:text-slate-950 bg-slate-100 hover:bg-amber-100 hover:border-amber-300 border border-slate-200 rounded-xl transition flex items-center justify-center gap-1 cursor-pointer active:scale-95"
                                  title="Edit item name, unit cost, SKU or notes"
                                >
                                  <Edit3 className="w-3 h-3 text-amber-600" />
                                  <span>Edit</span>
                                </button>

                                {/* Double-confirmation Trash Button below edit tab */}
                                {confirmDeleteId === item.id ? (
                                  <div className="flex items-center gap-1 bg-red-50 p-1 rounded-xl border border-red-300 shadow-inner animate-in fade-in zoom-in-95 duration-150">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleRemoveItem(item.id);
                                        setConfirmDeleteId(null);
                                      }}
                                      className="px-1.5 py-0.5 bg-red-600 hover:bg-red-700 text-white font-black text-[9px] rounded-lg shadow-sm active:scale-95 transition flex items-center gap-0.5 cursor-pointer"
                                      title="Confirm delete this material"
                                    >
                                      <Trash2 className="w-2.5 h-2.5" />
                                      <span>Del</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-1 py-0.5 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-[9px] rounded-lg transition cursor-pointer"
                                      title="Cancel delete"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(item.id)}
                                    className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition flex items-center justify-center cursor-pointer"
                                    title="Delete Item (Tap to confirm)"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>

                              {/* Quantity Adjuster */}
                              <div className="flex items-center bg-slate-100 rounded-xl border border-slate-300 p-0.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQuantity(item.id, item.quantity - 1)}
                                  className="w-7 h-7 rounded-lg bg-white text-slate-900 font-black text-xs hover:bg-slate-200 transition flex items-center justify-center cursor-pointer shadow-xs"
                                  title="Decrease quantity"
                                >
                                  -
                                </button>
                                <span className="w-7 text-center text-xs font-black text-slate-900">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQuantity(item.id, item.quantity + 1)}
                                  className="w-7 h-7 rounded-lg bg-white text-slate-900 font-black text-xs hover:bg-slate-200 transition flex items-center justify-center cursor-pointer shadow-xs"
                                  title="Increase quantity"
                                >
                                  +
                                </button>
                              </div>

                              {/* Price on the right of quantity counter */}
                              <div className="text-right min-w-[65px] pl-1">
                                <p className="text-sm sm:text-base font-black text-slate-950 font-mono tracking-tight">
                                  £{item.totalCost.toFixed(2)}
                                </p>
                                <p className="text-[10px] text-slate-400 line-through">
                                  £{(item.retailCost * item.quantity).toFixed(2)}
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* ================= STEP 2: COMPARE MERCHANTS ================= */}
              {currentStep === 2 && (
                <div className="space-y-4">
                  <div className="p-3.5 bg-white/5 border border-white/20 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-black text-white uppercase tracking-wider">
                        Local Partner Merchants &amp; Self-Purchase Assist
                      </h4>
                      <p className="text-[11px] text-slate-300">
                        Ranked by distance, domain fit, prep SLA, and accuracy for {items.length} BOM items near {job?.estimatePostcodeArea || job?.postcode || "your job site"}.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const textList = items
                          .map(
                            (i) =>
                              `- ${i.quantity}x ${i.name}${i.sku ? ` [${i.sku}]` : ""} (est. £${Number(
                                i.unitCost || 0
                              ).toFixed(2)}/${i.unit})`
                          )
                          .join("\n");
                        navigator.clipboard
                          ?.writeText(`AnyTrader Materials Shopping List (${job?.title || "Job"}):\n${textList}`)
                          .then(() => toast.success("Shopping list copied for in-store / trade counter purchase"))
                          .catch(() => toast.error("Could not copy to clipboard"));
                      }}
                      className="text-xs font-black text-black bg-white hover:bg-slate-100 px-3 py-1.5 rounded-lg border border-black transition cursor-pointer"
                    >
                      Copy Shopping List
                    </button>
                  </div>

                  {/* Phase 4: 1-Tap Local Auto-RFQ (Broadcast to Top 3 Nearby Partners for 15-Min Confirmed Quotes) */}
                  {job?.id && (
                    <div className="p-4 bg-white text-black rounded-xl border border-black space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h5 className="text-xs font-black text-black uppercase tracking-wider">
                            1-Tap Local Auto-RFQ (Top 3 Nearby Partners · 15-Min Live Quotes)
                          </h5>
                          <p className="text-[11px] text-black/75 mt-0.5">
                            Broadcast your {activeBasketItems.length}-item BOM to the 3 closest matching partner branches to get confirmed live basket pricing, stock checks, and prep ETAs.
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              fetchJobBomRfqs(job.id)
                                .then((rows) => {
                                  setJobRfqs(rows);
                                  toast.success("Checked latest merchant RFQ quotes.");
                                })
                                .catch(() => {});
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-black bg-slate-100 hover:bg-slate-200 text-xs font-bold text-black cursor-pointer flex items-center gap-1"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Refresh Quotes
                          </button>
                          <button
                            type="button"
                            disabled={isBroadcastingRfq || activeBasketItems.length === 0}
                            onClick={() => void handleBroadcastAutoRfq()}
                            className="px-3 py-1.5 rounded-lg border border-black bg-black hover:bg-slate-800 text-white text-xs font-black cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                          >
                            {isBroadcastingRfq ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                            )}
                            Broadcast Auto-RFQ
                          </button>
                        </div>
                      </div>

                      {jobRfqs.length > 0 && (
                        <div className="space-y-2.5 pt-2 border-t border-black/15">
                          {jobRfqs.slice(0, 2).map((rfq) => (
                            <div key={rfq.id} className="rounded-lg border border-black bg-slate-50 p-3 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                                <span className="font-black text-black">
                                  RFQ #{rfq.id.slice(-6).toUpperCase()} · {rfq.invitedMerchants?.length || 0} Partner(s) Invited
                                </span>
                                <span className="font-bold text-black/75 uppercase text-[11px] tabular-nums">
                                  {rfq.status} · Target {new Date(rfq.quoteDeadlineAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                                </span>
                              </div>

                              {Array.isArray(rfq.quotes) && rfq.quotes.length > 0 ? (
                                <div className="space-y-2">
                                  {rfq.quotes.map((q) => {
                                    const expired = Boolean(
                                      q.isExpired ||
                                        (q.priceValidUntil &&
                                          new Date(q.priceValidUntil).getTime() <= Date.now())
                                    );
                                    return (
                                      <div
                                        key={q.id}
                                        className="p-2.5 rounded-lg border border-black bg-white flex flex-wrap items-center justify-between gap-2 text-xs"
                                      >
                                        <div className="space-y-0.5">
                                          <p className="font-black text-black">
                                            {q.merchantName} — {q.branchName}{" "}
                                            <span className="font-bold text-black/65">
                                              ({q.distanceMiles} mi · {q.accuracyScore}% accuracy)
                                            </span>
                                          </p>
                                          <p className="text-[11px] text-black/80 tabular-nums">
                                            Confirmed: <strong>£{Number(q.confirmedBasketTotalGbp).toFixed(2)} ex-VAT</strong> (£
                                            {Number(q.totalIncVatGbp).toFixed(2)} inc. VAT) ·{" "}
                                            {String(q.stockStatus || "").replace(/_/g, " ")} · Prep {q.prepEtaMinutes}m
                                          </p>
                                          {q.substituteNotes && (
                                            <p className="text-[11px] font-bold text-amber-800">
                                              Substitute: {q.substituteNotes}
                                            </p>
                                          )}
                                        </div>

                                        <div className="flex items-center gap-1.5 shrink-0">
                                          {rfq.status === "awarded" ? (
                                            <span className="text-[11px] font-black text-emerald-700">
                                              {rfq.selectedQuoteId === q.id ? "AWARDED" : "Closed"}
                                            </span>
                                          ) : expired ? (
                                            <button
                                              type="button"
                                              disabled={refreshingQuoteId === q.id}
                                              onClick={() => void handleRefreshExpiredQuote(rfq.id, q.id)}
                                              className="px-2.5 py-1.5 rounded-lg border border-black bg-amber-300 hover:bg-amber-400 text-black text-xs font-black cursor-pointer disabled:opacity-50"
                                            >
                                              {refreshingQuoteId === q.id ? "Requesting..." : "Price Expired · Refresh Price"}
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              disabled={selectingQuoteId === q.id}
                                              onClick={() => void handleSelectRfqQuote(rfq.id, q.id)}
                                              className="px-3 py-1.5 rounded-lg border border-black bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                                            >
                                              {selectingQuoteId === q.id ? "Creating Order..." : "Select Winning Quote"}
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <p className="text-[11px] font-bold text-black/70">
                                  Waiting for invited branches ({(rfq.invitedMerchants || []).map((m) => m.merchantName).join(", ")}) to reply with live prices...
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Verified Local Partner Merchants (Live Dispatch & Magic-Link Fulfillment) */}
                  {merchantComparisons.some((m) => m.isPartnerMerchant) && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <p className="text-[11px] font-black uppercase tracking-wider text-emerald-300">
                          Verified Local Partner Merchants (Live Order Dispatch)
                        </p>
                        <span className="text-[10px] font-bold text-slate-300">
                          Direct counter queue · Live ready alerts · Escrow protected
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {merchantComparisons
                          .filter((m) => m.isPartnerMerchant)
                          .map((m) => {
                            const isSelected = selectedMerchant?.merchantName === m.merchantName;
                            return (
                              <div
                                key={m.merchantId || m.merchantName}
                                onClick={() => setSelectedMerchant(m)}
                                className={`p-4 rounded-xl border transition cursor-pointer space-y-2.5 ${
                                  isSelected
                                    ? "bg-white text-black border-black ring-2 ring-emerald-400"
                                    : "bg-white/5 text-white border-white/20 hover:bg-white/10"
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <span className="text-[10px] font-black uppercase tracking-wider text-emerald-600">
                                      Live Partner Dispatch
                                    </span>
                                    <h5 className={`font-black text-sm ${isSelected ? "text-black" : "text-white"}`}>
                                      {m.merchantName}
                                    </h5>
                                  </div>
                                  <span
                                    className={`text-[11px] font-black tabular-nums px-2 py-0.5 rounded border ${
                                      isSelected
                                        ? "bg-emerald-50 text-black border-black"
                                        : "bg-emerald-500/20 text-emerald-200 border-white/20"
                                    }`}
                                  >
                                    {m.accuracyScore ?? 100}% Accuracy
                                  </span>
                                </div>
                                <div className="flex items-baseline justify-between tabular-nums">
                                  <p className={`text-xl font-black ${isSelected ? "text-black" : "text-amber-300"}`}>
                                    £{m.basketTotal.toFixed(2)}
                                  </p>
                                  <span className={`text-xs font-bold ${isSelected ? "text-black" : "text-slate-200"}`}>
                                    {m.distanceMiles} mi away
                                  </span>
                                </div>
                                <div
                                  className={`text-[11px] pt-2 border-t space-y-1 ${
                                    isSelected ? "border-black/20 text-black" : "border-white/15 text-slate-300"
                                  }`}
                                >
                                  <p className="font-bold flex items-center gap-1">
                                    <Clock className="w-3 h-3 shrink-0" />
                                    {m.prepWindowLabel || m.pickSpeed}
                                  </p>
                                  <p className="truncate text-[10px]">
                                    {m.branchAddress} · {m.openHours}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  )}

                  {/* Honest National Chain Self-Purchase / Trade Account Assist */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <p className="text-[11px] font-black uppercase tracking-wider text-amber-300">
                        Self-Purchase / Trade Account Assist (Non-Integrated National Chains)
                      </p>
                      <span className="text-[10px] text-slate-300">
                        Estimated guide pricing · Confirm live stock in-store &amp; upload receipt
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {merchantComparisons
                        .filter((m) => !m.isPartnerMerchant)
                        .map((m) => {
                          const isSelected = selectedMerchant?.merchantName === m.merchantName;
                          return (
                            <div
                              key={m.merchantName}
                              onClick={() => setSelectedMerchant(m)}
                              className={`p-4 rounded-xl border transition cursor-pointer relative space-y-3 ${
                                isSelected
                                  ? "bg-white text-black border-black ring-2 ring-amber-400 shadow-xl"
                                  : "bg-white/5 text-white border-white/20 hover:bg-white/10 hover:border-white/30"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className={`w-3 h-3 rounded-sm shrink-0 ${m.logoColor}`} />
                                  <h5 className={`font-black text-sm truncate ${isSelected ? "text-black" : "text-white"}`}>
                                    {m.merchantName}
                                  </h5>
                                </div>
                                <span
                                  className={`text-[10px] font-black px-2 py-0.5 rounded border shrink-0 ${
                                    isSelected
                                      ? "bg-slate-100 text-black border-black"
                                      : "bg-white/10 text-slate-200 border-white/20"
                                  }`}
                                >
                                  Self-Purchase Assist
                                </span>
                              </div>

                              <div className="flex items-baseline justify-between pt-1 tabular-nums">
                                <div>
                                  <p className={`text-2xl font-black ${isSelected ? "text-black" : "text-amber-400"}`}>
                                    £{m.basketTotal.toFixed(2)}
                                  </p>
                                  <p className={`text-[10px] font-bold ${isSelected ? "text-black/70" : "text-slate-400"}`}>
                                    Est. Retail Guide: <span className="line-through">£{m.retailTotal.toFixed(2)}</span>
                                  </p>
                                </div>
                                <div className="text-right">
                                  <span className="text-xs font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-300">
                                    Est. Save £{m.tradeSavingsAmount.toFixed(2)}
                                  </span>
                                  <p className={`text-[10px] mt-1 font-bold ${isSelected ? "text-black/70" : "text-slate-300"}`}>
                                    ~{m.distanceMiles} mi · Guide only
                                  </p>
                                </div>
                              </div>

                              <div
                                className={`text-[11px] pt-2 border-t space-y-1 ${
                                  isSelected ? "border-black/20 text-black" : "border-white/15 text-slate-300"
                                }`}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-amber-500" />
                                    <strong>2–3h prep or walk-in counter</strong>
                                  </span>
                                  <span className="font-bold">
                                    Check store stock
                                  </span>
                                </div>
                                <p className="truncate text-[10px]">
                                  {m.branchAddress} · {m.openHours}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </div>
              )}

              {/* ================= STEP 3: 1-CLICK FULFILLMENT ================= */}
              {currentStep === 3 && (
                <div className="space-y-5">
                  <div className="p-4 bg-white/5 border border-white/10 rounded-2xl">
                    <h4 className="text-xs font-black text-white uppercase tracking-wider">
                      Choose How Materials Reach the Site
                    </h4>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Selected Supplier: <strong className="text-amber-400">{selectedMerchant?.merchantName}</strong> (£{selectedMerchant?.basketTotal.toFixed(2)})
                    </p>
                  </div>

                  {/* 2–3 Hour Standard Merchant Prep Lead-Time vs Urgent Priority Selector */}
                  <div className="p-4 bg-white text-black rounded-2xl border border-black space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <h5 className="font-black text-xs text-black uppercase tracking-wider">
                          Merchant Preparation Lead-Time
                        </h5>
                        <p className="text-[11px] text-black/75 mt-0.5">
                          Give busy trade counters realistic packing time, or flag as urgently required for priority handling.
                        </p>
                      </div>
                      <span className="text-[11px] font-mono font-bold text-black">
                        {prepPreview.prepWindowLabel}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => setPrepUrgency("standard")}
                        className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                          prepUrgency === "standard"
                            ? "bg-slate-900 text-white border-black"
                            : "bg-slate-50 text-black border-black/40 hover:border-black"
                        }`}
                      >
                        <p className="text-xs font-black">Standard Prep (2–3 Hours · Recommended)</p>
                        <p className={`text-[11px] mt-0.5 ${prepUrgency === "standard" ? "text-slate-300" : "text-black/75"}`}>
                          Do not travel yet — you will receive a Ready alert once packed at the counter.
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPrepUrgency("urgent")}
                        className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                          prepUrgency === "urgent"
                            ? "bg-red-700 text-white border-black"
                            : "bg-red-50 text-black border-black/40 hover:border-black"
                        }`}
                      >
                        <p className="text-xs font-black">Urgently Required (Priority Prep · 30–60 Mins)</p>
                        <p className={`text-[11px] mt-0.5 ${prepUrgency === "urgent" ? "text-red-100" : "text-black/75"}`}>
                          Immediately flags the merchant counter that this material list is urgent.
                        </p>
                      </button>
                    </div>

                    {prepUrgency === "urgent" && (
                      <input
                        type="text"
                        value={urgentReason}
                        onChange={(e) => setUrgentReason(e.target.value)}
                        placeholder="Optional urgent note for merchant (e.g. Active leak / engineer on site now)"
                        className="w-full p-2.5 rounded-xl border border-black text-xs text-black bg-slate-50"
                      />
                    )}
                  </div>

                  {/* 4 Explicit Fulfillment Modes */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {/* Option 1: Homeowner Click & Collect */}
                    <div
                      onClick={() => setFulfillmentType("homeowner_collect")}
                      className={`p-4 rounded-2xl border transition cursor-pointer space-y-2.5 ${
                        fulfillmentType === "homeowner_collect"
                          ? "bg-white text-black border-amber-400 ring-2 ring-amber-400 shadow-xl"
                          : "bg-white/5 text-white border-white/20 hover:bg-white/10"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center">
                          <Store className="w-4 h-4" />
                        </div>
                        <span className="text-[11px] font-black font-mono">£0 Delivery</span>
                      </div>
                      <div>
                        <h5 className={`font-black text-sm ${fulfillmentType === "homeowner_collect" ? "text-black" : "text-white"}`}>
                          Homeowner Click &amp; Collect
                        </h5>
                        <p className={`text-xs mt-0.5 ${fulfillmentType === "homeowner_collect" ? "text-black/80" : "text-slate-300"}`}>
                          You collect from the branch once notified ready (with 6-digit handover PIN &amp; on-site confirmation).
                        </p>
                      </div>
                    </div>

                    {/* Option 2: Tradesperson Click & Collect */}
                    <div
                      onClick={() => setFulfillmentType("trader_collect")}
                      className={`p-4 rounded-2xl border transition cursor-pointer space-y-2.5 ${
                        fulfillmentType === "trader_collect" || fulfillmentType === "click_and_collect"
                          ? "bg-white text-black border-amber-400 ring-2 ring-amber-400 shadow-xl"
                          : "bg-white/5 text-white border-white/20 hover:bg-white/10"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
                          <Wrench className="w-4 h-4" />
                        </div>
                        <span className="text-[11px] font-black font-mono">£0 Delivery</span>
                      </div>
                      <div>
                        <h5 className={`font-black text-sm ${fulfillmentType === "trader_collect" || fulfillmentType === "click_and_collect" ? "text-black" : "text-white"}`}>
                          Tradesperson Click &amp; Collect
                        </h5>
                        <p className={`text-xs mt-0.5 ${fulfillmentType === "trader_collect" || fulfillmentType === "click_and_collect" ? "text-black/80" : "text-slate-300"}`}>
                          Assigned tradesperson collects on their way to site after the merchant marks the order packed.
                        </p>
                      </div>
                    </div>

                    {/* Option 3: Category 84 Courier Van Delivery */}
                    <div
                      onClick={() => setFulfillmentType("courier_dispatch")}
                      className={`p-4 rounded-2xl border transition cursor-pointer space-y-2.5 ${
                        fulfillmentType === "courier_dispatch"
                          ? "bg-white text-black border-amber-400 ring-2 ring-amber-400 shadow-xl"
                          : "bg-white/5 text-white border-white/20 hover:bg-white/10"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="w-9 h-9 rounded-xl bg-amber-500 text-black flex items-center justify-center">
                          <Truck className="w-4 h-4" />
                        </div>
                        <span className="text-[11px] font-black font-mono">£{courierQuote.courierFee.toFixed(2)}</span>
                      </div>
                      <div>
                        <h5 className={`font-black text-sm ${fulfillmentType === "courier_dispatch" ? "text-black" : "text-white"}`}>
                          AnyTrader Courier Delivery (Cat 84)
                        </h5>
                        <p className={`text-xs mt-0.5 ${fulfillmentType === "courier_dispatch" ? "text-black/80" : "text-slate-300"}`}>
                          Just-in-Time Dispatch: Courier job publishes automatically ONLY once the merchant confirms Packed &amp; Ready (zero wasted driver waits).
                        </p>
                      </div>
                    </div>

                    {/* Option 4: Merchant Fleet / Heavy Crane Direct */}
                    <div
                      onClick={() => setFulfillmentType("merchant_fleet")}
                      className={`p-4 rounded-2xl border transition cursor-pointer space-y-2.5 ${
                        fulfillmentType === "merchant_fleet"
                          ? "bg-white text-black border-amber-400 ring-2 ring-amber-400 shadow-xl"
                          : "bg-white/5 text-white border-white/20 hover:bg-white/10"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="w-9 h-9 rounded-xl bg-slate-700 text-white flex items-center justify-center">
                          <Building2 className="w-4 h-4" />
                        </div>
                        <span className="text-[11px] font-black">Heavy / Crane</span>
                      </div>
                      <div>
                        <h5 className={`font-black text-sm ${fulfillmentType === "merchant_fleet" ? "text-black" : "text-white"}`}>
                          Merchant Own Fleet / HIAB Drop
                        </h5>
                        <p className={`text-xs mt-0.5 ${fulfillmentType === "merchant_fleet" ? "text-black/80" : "text-slate-300"}`}>
                          Best for bulk pallets, plasterboard packs, timber loads, or kerbside crane offload.
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Bulky / Heavy Load Warning for Homeowner Self-Collect + Collector Delegation */}
                  {isSelfCollectFulfillment(fulfillmentType) && (
                    <div className="p-4 bg-white text-black rounded-2xl border border-black space-y-2.5">
                      {bulkyAdvisory.isBulky && fulfillmentType === "homeowner_collect" && (
                        <div className="p-3 bg-amber-100 rounded-xl border border-black text-xs space-y-1">
                          <p className="font-black text-black flex items-center gap-1.5">
                            <AlertCircle className="w-4 h-4 shrink-0" />
                            Vehicle &amp; Bulky Load Advisory
                          </p>
                          <p className="text-black/85">{bulkyAdvisory.warningMessage}</p>
                        </div>
                      )}
                      <div>
                        <label className="text-[11px] font-black text-black block mb-1">
                          Delegate Collection to Another Person (Optional)
                        </label>
                        <input
                          type="text"
                          value={collectorDelegateName}
                          onChange={(e) => setCollectorDelegateName(e.target.value)}
                          placeholder="Leave blank for primary collector, or enter authorised person's full name"
                          className="w-full p-2.5 rounded-xl border border-black text-xs text-black bg-slate-50"
                        />
                      </div>
                    </div>
                  )}

                  {/* If Courier Delivery Selected - Van & Slot Configuration */}
                  {fulfillmentType === "courier_dispatch" && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      className="p-4 bg-white text-slate-900 rounded-3xl border border-black space-y-3"
                    >
                      <h5 className="font-black text-xs text-slate-900 uppercase tracking-wider">
                        Configure Category 84 Courier Dispatch
                      </h5>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {[
                          { id: "small_van", label: "Small Van (Combo/Caddy)", price: "£18.00" },
                          { id: "swb_transit", label: "SWB Transit (Plasterboard)", price: "£28.00" },
                          { id: "lwb_luton", label: "LWB Luton (Bulky/Pallets)", price: "£42.00" }
                        ].map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => setVanType(v.id as any)}
                            className={`p-2.5 rounded-xl border text-xs font-bold transition text-left flex justify-between items-center ${
                              vanType === v.id
                                ? "bg-slate-900 text-white border-black"
                                : "bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100"
                            }`}
                          >
                            <span>{v.label}</span>
                            <span className="font-black">{v.price}</span>
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <div>
                          <label className="text-[10px] font-extrabold uppercase text-slate-500 block mb-1">
                            Delivery Window
                          </label>
                          <select
                            value={deliveryWindow}
                            onChange={(e) => setDeliveryWindow(e.target.value as any)}
                            className="w-full p-2.5 rounded-xl border border-black text-xs font-bold bg-slate-50"
                          >
                            <option value="early_morning_0800">Tomorrow Morning 08:00 AM on site</option>
                            <option value="asap_90min">⚡ ASAP Rush (Within 90 mins)</option>
                            <option value="custom_slot">Custom Slot (12:00 PM Midday)</option>
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] font-extrabold uppercase text-slate-500 block mb-1">
                            Site Delivery Address
                          </label>
                          <input
                            type="text"
                            value={deliveryAddress}
                            onChange={(e) => setDeliveryAddress(e.target.value)}
                            placeholder="Site Postcode / Street address"
                            className="w-full p-2.5 rounded-xl border border-black text-xs font-bold bg-slate-50"
                          />
                        </div>
                      </div>

                      {/* Custom Instructions for Courier */}
                      <div className="pt-2 border-t border-slate-200">
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[10px] font-extrabold uppercase text-slate-600 flex items-center gap-1.5">
                            <span>Courier Access & Site Delivery Instructions</span>
                            <span className="text-[9px] font-medium text-purple-700 bg-purple-100 px-1.5 py-0.2 rounded">Optional</span>
                          </label>
                          {courierInstructions && (
                            <button
                              type="button"
                              onClick={() => setCourierInstructions("")}
                              className="text-[10px] text-red-600 hover:text-red-700 font-bold transition cursor-pointer"
                            >
                              ✕ Clear
                            </button>
                          )}
                        </div>
                        <textarea
                          rows={2}
                          value={courierInstructions}
                          onChange={(e) => setCourierInstructions(e.target.value)}
                          placeholder="e.g. Leave materials beside the rear gate behind van. Call 07700 900482 upon arrival if gate is locked."
                          className="w-full p-2.5 rounded-xl border border-black text-xs font-medium text-slate-900 bg-slate-50 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-purple-600 resize-none shadow-inner"
                        />
                        {/* Quick preset suggestion chips */}
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <span className="text-[10px] text-slate-500 font-bold">Quick presets:</span>
                          {[
                            "Leave by side gate",
                            "Call on arrival",
                            "Knock loud / ring bell",
                            "Rear lane / back entrance",
                            "Under porch / keep dry"
                          ].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                setCourierInstructions(prev => {
                                  const trimmed = prev.trim();
                                  if (!trimmed) return preset;
                                  if (trimmed.includes(preset)) return trimmed;
                                  return `${trimmed}, ${preset}`;
                                });
                              }}
                              className="text-[10px] font-semibold bg-slate-100 hover:bg-purple-100 hover:text-purple-900 hover:border-purple-300 text-slate-700 px-2 py-1 rounded-lg border border-slate-300 transition-all cursor-pointer active:scale-95"
                            >
                              + {preset}
                            </button>
                          ))}
                        </div>
                      </div>
                    </motion.div>
                  )}

                  {/* Payment & Funding Source Selector */}
                  <div className="p-4 bg-white text-black rounded-2xl border border-black space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h5 className="font-black text-xs text-black uppercase tracking-wider">
                        Materials Funding Source
                      </h5>
                      <span className="text-[10px] font-bold text-slate-700">
                        {isLabourOnlyScope(quote?.quoteScope)
                          ? "Recommended: Homeowner Escrow"
                          : "Recommended: Trade Account"}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {[
                        {
                          id: "homeowner_materials_escrow" as const,
                          label: "Homeowner Escrow",
                          desc: "Funded directly by client",
                        },
                        {
                          id: "trader_trade_credit" as const,
                          label: "Trade Account Credit",
                          desc: "Covered by agreed quote",
                        },
                        {
                          id: "stripe_card" as const,
                          label: "Direct Payment Card",
                          desc: "Pay at merchant checkout",
                        },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPaymentSource(opt.id)}
                          className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                            paymentSource === opt.id
                              ? "bg-slate-900 text-white border-black"
                              : "bg-slate-50 text-black border-black/30 hover:border-black"
                          }`}
                        >
                          <p className="text-xs font-black leading-tight">{opt.label}</p>
                          <p
                            className={`text-[10px] mt-0.5 ${
                              paymentSource === opt.id ? "text-slate-300" : "text-slate-700"
                            }`}
                          >
                            {opt.desc}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* ================= STEP 4: ORDER CONFIRMATION & ANIMATED STATUS TRACKER ================= */}
              {currentStep === 4 && completedOrder && (
                <div className="space-y-5">
                  {/* Split-Basket Multi-Order Selector */}
                  {jobOrders.length > 1 && (
                    <div className="flex flex-wrap items-center gap-2 p-2.5 bg-white/5 rounded-2xl border border-white/15">
                      <span className="text-[11px] font-bold text-slate-300 px-1">
                        Job Orders ({jobOrders.length}):
                      </span>
                      {jobOrders.map((ord, idx) => (
                        <button
                          key={ord.id}
                          type="button"
                          onClick={() => setCompletedOrder(ord)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                            completedOrder.id === ord.id
                              ? "bg-amber-400 text-black"
                              : "bg-white/10 text-white hover:bg-white/20"
                          }`}
                        >
                          {ord.phaseLabel || `Order ${idx + 1}`}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Animated Status Tracker Component */}
                  <BomOrderStatusTracker
                    order={completedOrder}
                    onStatusUpdate={(newStatus) => {
                      setCompletedOrder((prev) =>
                        prev ? { ...prev, status: newStatus } : prev
                      );
                      setJobOrders((prev) =>
                        prev.map((o) => (o.id === completedOrder.id ? { ...o, status: newStatus } : o))
                      );
                      onOrderStatusUpdated?.(newStatus);
                    }}
                    onOrderPatched={(patch) => {
                      setCompletedOrder((prev) => (prev ? { ...prev, ...patch } : prev));
                      setJobOrders((prev) =>
                        prev.map((o) => (o.id === completedOrder.id ? { ...o, ...patch } : o))
                      );
                    }}
                  />

                  {/* VAT Invoice & Making Tax Digital (MTD) Summary */}
                  <div className="p-4 bg-white text-slate-900 rounded-3xl border border-black space-y-3">
                    <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                      <div className="flex items-center gap-2">
                        <FileText className="w-4 h-4 text-blue-600" />
                        <h5 className="font-black text-xs text-slate-900 uppercase tracking-wider">
                          Digital VAT Receipt ({completedOrder.vatInvoiceNumber})
                        </h5>
                      </div>
                      <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                        HMRC MTD Tax Tagged
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                        <p className="text-[9px] uppercase font-bold text-slate-400">Net Materials</p>
                        <p className="font-black text-slate-900">£{completedOrder.subtotalCost.toFixed(2)}</p>
                      </div>
                      <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                        <p className="text-[9px] uppercase font-bold text-slate-400">VAT (20%)</p>
                        <p className="font-black text-slate-900">£{completedOrder.vatAmount.toFixed(2)}</p>
                      </div>
                      <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                        <p className="text-[9px] uppercase font-bold text-slate-400">Trade Savings</p>
                        <p className="font-black text-emerald-700">-£{completedOrder.tradeDiscountAmount.toFixed(2)}</p>
                      </div>
                      <div className="p-2.5 bg-slate-900 text-white rounded-xl border border-black">
                        <p className="text-[9px] uppercase font-bold text-slate-300">Total Charged</p>
                        <p className="font-black text-amber-400">£{completedOrder.totalAmount.toFixed(2)}</p>
                      </div>
                    </div>
                  </div>

                  {/* Phase 4: Mid-Job Urgent Variation Fast-Track & Pre-Authorized Contingency Cap */}
                  {job?.id && (
                    <div className="p-4 bg-white text-black rounded-2xl border border-black space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/15 pb-2.5">
                        <div>
                          <h5 className="font-black text-xs text-black uppercase tracking-wider">
                            Mid-Job Urgent Variation Fast-Track &amp; Contingency Cap
                          </h5>
                          <p className="text-[11px] text-black/75 mt-0.5 tabular-nums">
                            {contingencyEnabled
                              ? `Pre-authorised cap active: £${contingencySpentGbp.toFixed(
                                  2
                                )} used of £${Number(contingencyCapInput || 0).toFixed(
                                  2
                                )} (fast add-ons under cap auto-approve immediately).`
                              : "No automatic contingency cap — any mid-job add-on materials require 1-tap homeowner approval."}
                          </p>
                        </div>
                        {isTraderUser && (
                          <button
                            type="button"
                            onClick={() => setShowVariationForm(!showVariationForm)}
                            className="px-3 py-1.5 rounded-lg border border-black bg-red-600 hover:bg-red-700 text-white text-xs font-black cursor-pointer"
                          >
                            {showVariationForm ? "Cancel Add-On" : "+ Urgent Mid-Job Add-On"}
                          </button>
                        )}
                      </div>

                      {/* Pending Over-Cap Variation Approval Card */}
                      {pendingVariation &&
                        ["awaiting_homeowner_approval", "pending_homeowner_approval"].includes(
                          String(pendingVariation.status || "")
                        ) && (
                        <div className="p-3 rounded-xl border border-black bg-amber-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="space-y-0.5">
                            <p className="font-black text-black">
                              Pending Mid-Job Variation (£
                              {Number(
                                pendingVariation.totalIncVatGbp ??
                                  pendingVariation.variationTotalIncVatGbp ??
                                  0
                              ).toFixed(2)}{" "}
                              inc. VAT)
                            </p>
                            <p className="text-black/80">{pendingVariation.reason}</p>
                          </div>
                          {isHomeownerUser && (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={isRespondingVariation}
                                onClick={() => void handleRespondVariation("approve")}
                                className="px-3 py-1.5 rounded-lg border border-black bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                              >
                                1-Tap Approve &amp; Order
                              </button>
                              <button
                                type="button"
                                disabled={isRespondingVariation}
                                onClick={() => void handleRespondVariation("decline")}
                                className="px-3 py-1.5 rounded-lg border border-black bg-white hover:bg-red-50 text-black text-xs font-black cursor-pointer disabled:opacity-50"
                              >
                                Decline
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Homeowner Contingency Cap Controls */}
                      {isHomeownerUser && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50 p-3 rounded-xl border border-black">
                          <label className="flex items-center gap-2 font-bold text-black cursor-pointer">
                            <input
                              type="checkbox"
                              checked={contingencyEnabled}
                              onChange={(e) => setContingencyEnabled(e.target.checked)}
                            />
                            Pre-authorise urgent mid-job materials cap up to £
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min="0"
                              max="2000"
                              step="10"
                              value={contingencyCapInput}
                              onChange={(e) => setContingencyCapInput(e.target.value)}
                              className="w-24 px-2 py-1 rounded-lg border border-black bg-white text-xs font-black text-black tabular-nums"
                            />
                            <button
                              type="button"
                              disabled={isSavingContingency}
                              onClick={() => void handleSaveContingencyCap()}
                              className="px-3 py-1.5 rounded-lg border border-black bg-black text-white text-xs font-black cursor-pointer disabled:opacity-50"
                            >
                              {isSavingContingency ? "Saving..." : "Save Cap"}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Trader Urgent Variation Add-On Form */}
                      {showVariationForm && isTraderUser && (
                        <form
                          onSubmit={handleCreateUrgentVariation}
                          className="p-3 rounded-xl border border-black bg-slate-50 space-y-2.5 text-xs"
                        >
                          <p className="font-black text-black">
                            Raise Fast Urgent Add-On BOM (Auto-Approves Under Cap or 1-Tap Client Alert)
                          </p>
                          <input
                            type="text"
                            required
                            value={variationReason}
                            onChange={(e) => setVariationReason(e.target.value)}
                            placeholder="Site discovery reason (e.g. Corroded stopcock discovered behind boxing)"
                            className="w-full p-2 rounded-lg border border-black bg-white text-xs text-black"
                          />
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              required
                              value={variationItemName}
                              onChange={(e) => setVariationItemName(e.target.value)}
                              placeholder="Part / Material name"
                              className="p-2 rounded-lg border border-black bg-white text-xs text-black"
                            />
                            <input
                              type="number"
                              min="1"
                              required
                              value={variationItemQty}
                              onChange={(e) => setVariationItemQty(e.target.value)}
                              placeholder="Qty"
                              className="p-2 rounded-lg border border-black bg-white text-xs font-bold text-black tabular-nums"
                            />
                            <input
                              type="number"
                              min="0.50"
                              step="0.01"
                              required
                              value={variationItemCost}
                              onChange={(e) => setVariationItemCost(e.target.value)}
                              placeholder="Unit cost ex-VAT £"
                              className="p-2 rounded-lg border border-black bg-white text-xs font-bold text-black tabular-nums"
                            />
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={isSubmittingVariation}
                              className="px-4 py-2 rounded-lg border border-black bg-black text-white text-xs font-black cursor-pointer disabled:opacity-50"
                            >
                              {isSubmittingVariation ? "Submitting..." : "Submit Urgent Variation BOM"}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Action Buttons */}
        <div className="p-4 sm:p-5 bg-slate-950 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-400 w-full sm:w-auto justify-between sm:justify-start">
            {currentStep < 4 ? (
              <span>
                Step {currentStep} of 3 • Total Trade Basket: <strong className="text-amber-400">£{(selectedMerchant?.basketTotal || totalTradePrice).toFixed(2)}</strong>
              </span>
            ) : (
              <span className="text-emerald-400 font-bold flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Order Completed & Dispatched
              </span>
            )}

            {/* Mobile Close shortcut in footer */}
            <button
              type="button"
              onClick={onClose}
              className="sm:hidden text-xs text-slate-400 hover:text-white underline decoration-slate-600"
            >
              Close
            </button>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            {/* Step 1: Close / Cancel Button */}
            {currentStep === 1 && (
              <button
                type="button"
                onClick={onClose}
                className="py-2.5 px-4 bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white font-bold text-xs rounded-xl border border-white/20 transition active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel / Close</span>
              </button>
            )}

            {/* Steps 2 & 3: Back Button */}
            {currentStep > 1 && currentStep < 4 && (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="py-2.5 px-3 bg-white/5 hover:bg-white/15 text-slate-400 hover:text-white font-semibold text-xs rounded-xl border border-white/10 transition active:scale-95 flex items-center justify-center gap-1 cursor-pointer"
                  title="Close and exit BOM modal"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Close</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentStep((currentStep - 1) as any)}
                  className="py-2.5 px-4 bg-white/10 hover:bg-white/20 text-white font-bold text-xs rounded-xl border border-white/20 transition active:scale-95 flex items-center justify-center gap-1 cursor-pointer"
                >
                  <span>← Back</span>
                </button>
              </>
            )}

            {/* Step 1 Next Button */}
            {currentStep === 1 && (
              <button
                type="button"
                onClick={() => setCurrentStep(2)}
                disabled={items.length === 0}
                className="w-full sm:w-auto py-2.5 px-5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs rounded-xl transition shadow-md flex items-center justify-center gap-2 active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                <span>Compare Local Merchants ({items.length} Parts)</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}

            {/* Step 2 Next Button */}
            {currentStep === 2 && (
              <button
                type="button"
                onClick={() => setCurrentStep(3)}
                className="w-full sm:w-auto py-2.5 px-5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs rounded-xl transition shadow-md flex items-center justify-center gap-2 active:scale-95 cursor-pointer"
              >
                <span>Proceed to 1-Click Fulfillment</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}

            {/* Step 3 Confirm Order Button */}
            {currentStep === 3 && (
              <button
                type="button"
                onClick={handleConfirmAndPlaceOrder}
                disabled={isSubmittingOrder}
                className="w-full sm:w-auto py-2.5 px-6 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs rounded-xl transition shadow-md flex items-center justify-center gap-2 active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                {isSubmittingOrder ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Placing Order via Merchant API...</span>
                  </>
                ) : (
                  <>
                    <PackageCheck className="w-4 h-4" />
                    <span>
                      {prepUrgency === "urgent" ? "Send URGENT Order · " : "Place Order (2–3h Prep) · "}
                      {formatFulfillmentModeLabel(fulfillmentType)}
                    </span>
                  </>
                )}
              </button>
            )}

            {/* Step 4 Done Button */}
            {currentStep === 4 && (
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setCompletedOrder(null);
                    setCurrentStep(1);
                    setSubmissionKey(createFreshSubmissionKey(job?.id));
                    loadAI_BOM();
                  }}
                  className="py-2.5 px-3.5 bg-white/10 hover:bg-white/20 text-amber-300 font-bold text-xs rounded-xl border border-white/20 transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Order</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    window.print();
                  }}
                  className="py-2.5 px-4 bg-white/10 hover:bg-white/20 text-white font-bold text-xs rounded-xl border border-white/20 transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Receipt</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto py-2.5 px-6 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs rounded-xl transition shadow-md cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <X className="w-4 h-4" />
                  <span>Done & Close Modal</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
