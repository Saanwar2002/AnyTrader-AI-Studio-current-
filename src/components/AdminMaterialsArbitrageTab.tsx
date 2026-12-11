import React, { useState, useEffect } from "react";
import {
  ShoppingBag, RefreshCw, Sparkles, Send, CheckCircle2, TrendingDown,
  Store, MapPin, Tag, Database, Plus, Trash2, Upload, ChevronDown, ChevronUp, Mail, Bell
} from "lucide-react";
import {
  MaterialArbitrageItem,
  MerchantCatalogRecord,
  runMaterialsArbitrageScan,
  executeAgentAction,
  fetchMerchantPriceCatalog,
  upsertMerchantPriceCatalog,
  deleteMerchantPriceCatalogItem
} from "../services/aiAgentEcosystemService";
import { cn } from "@/src/lib/utils";
import { useAdminCapabilities } from "@/src/lib/adminCapabilities";

interface AdminMaterialsArbitrageTabProps {
  onShowNotice?: (text: string, type?: "success" | "error" | "info") => void;
}

export default function AdminMaterialsArbitrageTab({ onShowNotice }: AdminMaterialsArbitrageTabProps) {
  const { canMutate, isReadOnly } = useAdminCapabilities();
  const [items, setItems] = useState<MaterialArbitrageItem[]>([]);
  const [summary, setSummary] = useState<string>("");
  const [topCategory, setTopCategory] = useState<string>("");
  const [selectedRegion, setSelectedRegion] = useState<string>("Greater Manchester");
  const [loading, setLoading] = useState<boolean>(false);
  const [executingId, setExecutingId] = useState<string | null>(null);
  const [broadcastedIds, setBroadcastedIds] = useState<Set<string>>(new Set());
  const [alsoEmail, setAlsoEmail] = useState<boolean>(false);
  const [alsoPush, setAlsoPush] = useState<boolean>(false);

  // Verified UK Merchant Price Catalog state
  const [catalogOpen, setCatalogOpen] = useState<boolean>(false);
  const [catalogItems, setCatalogItems] = useState<MerchantCatalogRecord[]>([]);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);
  const [savingCatalog, setSavingCatalog] = useState<boolean>(false);
  const [deletingCatalogId, setDeletingCatalogId] = useState<string | null>(null);
  const [csvPaste, setCsvPaste] = useState<string>("");
  const [skuForm, setSkuForm] = useState({
    materialName: "",
    sku: "",
    category: "Plumbing & Heating",
    merchantName: "Screwfix",
    unit: "each",
    tradePrice: "",
    retailPrice: "",
    region: "UK Wide",
  });

  const loadCatalog = async () => {
    setCatalogLoading(true);
    try {
      const list = await fetchMerchantPriceCatalog();
      setCatalogItems(list);
    } catch (err) {
      console.warn("Failed to load merchant catalog:", err);
    } finally {
      setCatalogLoading(false);
    }
  };

  const fetchArbitrageData = async (region: string) => {
    setLoading(true);
    try {
      const data = await runMaterialsArbitrageScan(region);
      setItems(data.items || []);
      setSummary(data.executiveSummary || "");
      setTopCategory(data.topSavingsCategory || "");
    } catch (err) {
      console.warn("Failed to fetch arbitrage data:", err);
      onShowNotice?.("Failed to run materials arbitrage scan", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCatalog();
  }, []);

  useEffect(() => {
    fetchArbitrageData(selectedRegion);
  }, [selectedRegion]);

  const handleAddCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) {
      onShowNotice?.("Read-only admins cannot edit the verified merchant catalog.", "error");
      return;
    }
    const tradePriceNum = Number(skuForm.tradePrice);
    const retailPriceNum = Number(skuForm.retailPrice || tradePriceNum);
    if (!skuForm.materialName.trim() || !skuForm.merchantName.trim() || !Number.isFinite(tradePriceNum) || tradePriceNum <= 0) {
      onShowNotice?.("Enter a material name, merchant name, and valid trade price (£).", "error");
      return;
    }
    setSavingCatalog(true);
    try {
      const res = await upsertMerchantPriceCatalog([
        {
          materialName: skuForm.materialName.trim(),
          sku: skuForm.sku.trim(),
          category: skuForm.category.trim() || "General Trade",
          merchantName: skuForm.merchantName.trim(),
          unit: skuForm.unit.trim() || "each",
          tradePrice: tradePriceNum,
          retailPrice: Number.isFinite(retailPriceNum) && retailPriceNum >= tradePriceNum ? retailPriceNum : tradePriceNum,
          region: skuForm.region.trim() || "UK Wide",
        },
      ]);
      onShowNotice?.(`Saved ${res.upsertedCount} verified SKU to Merchant Price Catalog.`, "success");
      setSkuForm({
        materialName: "",
        sku: "",
        category: skuForm.category,
        merchantName: skuForm.merchantName,
        unit: "each",
        tradePrice: "",
        retailPrice: "",
        region: skuForm.region,
      });
      await loadCatalog();
    } catch (err: any) {
      onShowNotice?.(err?.message || "Failed to save catalog SKU.", "error");
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleImportCsv = async () => {
    if (!canMutate) {
      onShowNotice?.("Read-only admins cannot import catalog rows.", "error");
      return;
    }
    const lines = csvPaste
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.toLowerCase().startsWith("materialname,"));
    if (lines.length === 0) {
      onShowNotice?.("Paste at least one CSV line: MaterialName,SKU,Category,Merchant,Unit,TradePrice,RetailPrice,Region", "info");
      return;
    }
    const parsed: Array<Partial<MerchantCatalogRecord>> = [];
    for (const line of lines) {
      const cols = line.split(",").map((c) => c.trim());
      if (cols.length < 6) continue;
      const tradePrice = Number(cols[5]);
      const retailPrice = Number(cols[6] || cols[5]);
      if (!cols[0] || !cols[3] || !Number.isFinite(tradePrice) || tradePrice <= 0) continue;
      parsed.push({
        materialName: cols[0],
        sku: cols[1] || "",
        category: cols[2] || "General Trade",
        merchantName: cols[3],
        unit: cols[4] || "each",
        tradePrice,
        retailPrice: Number.isFinite(retailPrice) && retailPrice >= tradePrice ? retailPrice : tradePrice,
        region: cols[7] || "UK Wide",
      });
    }
    if (parsed.length === 0) {
      onShowNotice?.("No valid CSV rows found. Expected: MaterialName,SKU,Category,Merchant,Unit,TradePrice,RetailPrice,Region", "error");
      return;
    }
    setSavingCatalog(true);
    try {
      const res = await upsertMerchantPriceCatalog(parsed);
      onShowNotice?.(`Imported ${res.upsertedCount} verified merchant SKU(s).`, "success");
      setCsvPaste("");
      await loadCatalog();
    } catch (err: any) {
      onShowNotice?.(err?.message || "CSV import failed.", "error");
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleDeleteCatalogItem = async (id: string) => {
    if (!canMutate) return;
    setDeletingCatalogId(id);
    try {
      const ok = await deleteMerchantPriceCatalogItem(id);
      if (ok) {
        setCatalogItems((prev) => prev.filter((item) => item.id !== id));
        onShowNotice?.("Removed SKU from Verified Merchant Price Catalog.", "success");
      } else {
        onShowNotice?.("Could not remove SKU.", "error");
      }
    } finally {
      setDeletingCatalogId(null);
    }
  };

  const handleBroadcastAlert = async (item: MaterialArbitrageItem) => {
    if (!canMutate) {
      onShowNotice?.("Read-only admins cannot broadcast material price alerts.", "error");
      return;
    }
    setExecutingId(item.id);
    try {
      const res = await executeAgentAction(
        "BROADCAST_ARBITRAGE_ALERT",
        {
          materialId: item.id,
          materialName: item.materialName,
          category: item.category,
          region: selectedRegion,
          merchantName: item.bestMerchant,
          bestPrice: item.bestPrice,
          savingsAmount: item.savingsAmount,
          suggestedBroadcast: item.suggestedTraderBroadcast,
          channels: {
            email: alsoEmail,
            push: alsoPush,
          },
        },
        "MATERIALS_ARBITRAGE_AGENT"
      );

      if (res.success) {
        setBroadcastedIds(prev => new Set(prev).add(item.id));
        onShowNotice?.(res.outcomeMessage, "success");
      } else {
        onShowNotice?.(res.outcomeMessage || "Could not enqueue material arbitrage broadcast.", "info");
      }
    } catch (err: any) {
      onShowNotice?.(err?.message || "Could not enqueue material arbitrage broadcast.", "error");
    } finally {
      setExecutingId(null);
    }
  };

  return (
    <div className="space-y-6" id="admin-materials-arbitrage-root">
      {/* Header Banner */}
      <div className="bg-white rounded-3xl p-6 border border-black shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="p-2 bg-emerald-500/10 rounded-xl border border-emerald-500/20 text-emerald-700">
              <ShoppingBag className="w-5 h-5" />
            </div>
            <h3 className="font-black text-black text-lg">AI Material Price Arbitrage & Sourcing</h3>
            <span className="bg-emerald-100 text-black text-[10px] font-black px-2.5 py-0.5 rounded-full border border-black uppercase">
              {catalogItems.length} Verified SKUs + AI Benchmarks
            </span>
          </div>
          <p className="text-xs text-black/75 font-medium max-w-2xl">
            Prioritises Admin-verified UK merchant SKUs (grounding both Materials Arbitrage and live Job BOM extraction) and supplements uncovered materials with AI trade merchant benchmarks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            id="arbitrage-region-select"
            value={selectedRegion}
            onChange={(e) => setSelectedRegion(e.target.value)}
            className="text-xs font-bold bg-slate-50 border border-black rounded-xl px-3 py-2.5 text-black"
          >
            <option value="Greater Manchester">Greater Manchester</option>
            <option value="London & M25">London & M25</option>
            <option value="West Midlands">West Midlands</option>
            <option value="Yorkshire & Humber">Yorkshire & Humber</option>
            <option value="North West">North West</option>
          </select>

          <button
            id="arbitrage-rescan-btn"
            onClick={() => fetchArbitrageData(selectedRegion)}
            disabled={loading}
            className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-all flex items-center gap-2 border border-black shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            {loading ? "Scanning Merchants..." : "Scan Trade Merchants"}
          </button>
        </div>
      </div>

      {/* Collapsible Verified UK Merchant Price Catalog */}
      <div className="bg-white rounded-3xl border border-black shadow-sm overflow-hidden" id="verified-merchant-catalog-panel">
        <button
          type="button"
          onClick={() => setCatalogOpen((prev) => !prev)}
          className="w-full p-5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
        >
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-100 rounded-xl border border-black text-black">
              <Database className="w-4 h-4" />
            </div>
            <div>
              <h4 className="font-black text-black text-sm flex items-center gap-2">
                Verified UK Merchant Price Catalog
                <span className="bg-emerald-100 text-black text-[10px] font-black px-2 py-0.5 rounded-full border border-black">
                  {catalogItems.length} Active SKUs
                </span>
              </h4>
              <p className="text-[11px] text-black/70 font-medium">
                Manage verified Screwfix, Toolstation, Travis Perkins, or Selco SKU trade prices used by both Arbitrage Scans and Quote BOM Extraction.
              </p>
            </div>
          </div>
          {catalogOpen ? <ChevronUp className="w-4 h-4 text-black" /> : <ChevronDown className="w-4 h-4 text-black" />}
        </button>

        {catalogOpen && (
          <div className="border-t border-black p-5 space-y-5 bg-slate-50/60">
            {/* Quick-Add Single SKU Form */}
            <form onSubmit={handleAddCatalogItem} className="bg-white rounded-2xl p-4 border border-black space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" /> Add or Update Verified SKU
                </span>
                {isReadOnly && (
                  <span className="text-[10px] font-bold text-amber-800">Read-only admin mode</span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <input
                  type="text"
                  placeholder="Material name (e.g. 15mm Copper Pipe 3m)"
                  value={skuForm.materialName}
                  onChange={(e) => setSkuForm((p) => ({ ...p, materialName: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <input
                  type="text"
                  placeholder="Merchant SKU (e.g. SF-42812)"
                  value={skuForm.sku}
                  onChange={(e) => setSkuForm((p) => ({ ...p, sku: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <input
                  type="text"
                  placeholder="Merchant (Screwfix, Toolstation...)"
                  value={skuForm.merchantName}
                  onChange={(e) => setSkuForm((p) => ({ ...p, merchantName: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <input
                  type="text"
                  placeholder="Category (e.g. Plumbing & Heating)"
                  value={skuForm.category}
                  onChange={(e) => setSkuForm((p) => ({ ...p, category: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="Trade Price (£)"
                  value={skuForm.tradePrice}
                  onChange={(e) => setSkuForm((p) => ({ ...p, tradePrice: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="Retail Benchmark (£)"
                  value={skuForm.retailPrice}
                  onChange={(e) => setSkuForm((p) => ({ ...p, retailPrice: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <input
                  type="text"
                  placeholder="Unit (each, bag, 3m length)"
                  value={skuForm.unit}
                  onChange={(e) => setSkuForm((p) => ({ ...p, unit: e.target.value }))}
                  className="px-3 py-2 rounded-xl border border-black bg-white text-black font-medium"
                  disabled={!canMutate || savingCatalog}
                />
                <button
                  type="submit"
                  disabled={!canMutate || savingCatalog}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-black border border-black disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {savingCatalog ? "Saving..." : "Save SKU"}
                </button>
              </div>
            </form>

            {/* CSV Bulk Import */}
            <div className="bg-white rounded-2xl p-4 border border-black space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-black uppercase tracking-wider flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" /> Bulk CSV Paste Import
                </span>
                <span className="text-[10px] font-mono text-black/70">
                  MaterialName,SKU,Category,Merchant,Unit,TradePrice,RetailPrice,Region
                </span>
              </div>
              <textarea
                rows={2}
                value={csvPaste}
                onChange={(e) => setCsvPaste(e.target.value)}
                placeholder="15mm Copper Pipe 3m,SF-42812,Plumbing & Heating,Screwfix,3m length,14.50,18.99,UK Wide"
                disabled={!canMutate || savingCatalog}
                className="w-full px-3 py-2 rounded-xl border border-black bg-slate-50 text-black text-xs font-mono"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleImportCsv}
                  disabled={!canMutate || savingCatalog || !csvPaste.trim()}
                  className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black border border-black disabled:opacity-50 flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import CSV Rows
                </button>
              </div>
            </div>

            {/* Catalog List Table */}
            <div className="bg-white rounded-2xl border border-black overflow-x-auto">
              {catalogLoading ? (
                <div className="p-6 text-center text-xs font-bold text-black/70">Loading verified merchant catalog...</div>
              ) : catalogItems.length === 0 ? (
                <div className="p-6 text-center text-xs font-bold text-black/70">
                  No verified SKUs stored yet. Add SKUs above to ground Arbitrage and BOM extraction with live trade prices.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-black bg-slate-100 text-black font-black">
                      <th className="py-2.5 px-3">Material & SKU</th>
                      <th className="py-2.5 px-3">Merchant</th>
                      <th className="py-2.5 px-3">Category</th>
                      <th className="py-2.5 px-3 text-right">Trade £</th>
                      <th className="py-2.5 px-3 text-right">Retail £</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {catalogItems.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-bold text-black">
                          {rec.materialName}
                          {rec.sku && <span className="ml-1.5 text-[10px] font-mono text-black/60">({rec.sku})</span>}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-black">{rec.merchantName}</td>
                        <td className="py-2.5 px-3 text-black/80">{rec.category}</td>
                        <td className="py-2.5 px-3 text-right font-black text-emerald-700">£{Number(rec.tradePrice || 0).toFixed(2)}</td>
                        <td className="py-2.5 px-3 text-right text-black/70 line-through">£{Number(rec.retailPrice || 0).toFixed(2)}</td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteCatalogItem(rec.id)}
                            disabled={!canMutate || deletingCatalogId === rec.id}
                            className="p-1.5 rounded-lg border border-black bg-rose-50 hover:bg-rose-100 text-rose-700 disabled:opacity-40"
                            title="Delete SKU"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Multi-Channel Broadcast Delivery Options */}
      <div className="bg-white rounded-2xl px-5 py-3.5 border border-black shadow-sm flex flex-wrap items-center justify-between gap-3 text-xs">
        <span className="font-black text-black">Alert Delivery Channels (in addition to In-App Broadcast):</span>
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2 font-bold text-black cursor-pointer">
            <input
              type="checkbox"
              checked={alsoEmail}
              onChange={(e) => setAlsoEmail(e.target.checked)}
              disabled={!canMutate}
              className="rounded border-black accent-slate-900"
            />
            <Mail className="w-3.5 h-3.5 text-indigo-700" />
            Queue Email Alert
          </label>
          <label className="inline-flex items-center gap-2 font-bold text-black cursor-pointer">
            <input
              type="checkbox"
              checked={alsoPush}
              onChange={(e) => setAlsoPush(e.target.checked)}
              disabled={!canMutate}
              className="rounded border-black accent-slate-900"
            />
            <Bell className="w-3.5 h-3.5 text-emerald-700" />
            Queue Mobile Push
          </label>
        </div>
      </div>

      {/* AI Executive Summary Box */}
      {summary && (
        <div className="bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 rounded-3xl p-6 text-white border border-white/20 shadow-lg space-y-3">
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-emerald-400" />
              <h4 className="font-black text-white text-base">Gemini Arbitrage Intelligence & Market Insight</h4>
            </div>
            {topCategory && (
              <span className="text-[11px] font-black text-emerald-300 bg-emerald-500/20 px-3 py-1 rounded-full border border-emerald-400/30">
                Top Savings Sector: {topCategory}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-200 leading-relaxed font-medium">
            {summary}
          </p>
        </div>
      )}

      {/* Arbitrage Items Grid */}
      <div className="space-y-4">
        {items.map((item) => {
          const isBroadcasted = broadcastedIds.has(item.id);
          const isExecuting = executingId === item.id;
          const isVerified = item.priceSource === "verified_catalog";
          const benchmarkPrice = Number(item.retailBenchmarkPrice ?? item.averageMarketPrice ?? item.bestPrice ?? 0);
          const bestPrice = Number(item.bestPrice ?? 0);
          const savingsAmount = Number(item.savingsAmount ?? Math.max(0, benchmarkPrice - bestPrice));
          const ratingLabel = item.arbitrageOpportunityRating || (savingsAmount >= 10 ? "high" : "medium");

          const normalizedMerchants = Array.isArray(item.merchants) && item.merchants.length > 0
            ? item.merchants.map((m) => ({
                merchantName: m.merchantName,
                price: Number(m.price ?? 0),
                discountPct: Number(m.discountPct ?? (benchmarkPrice > 0 ? ((benchmarkPrice - Number(m.price ?? 0)) / benchmarkPrice) * 100 : 0)),
                distanceLabel: `${m.distanceMiles ?? 0} miles`,
                inStock: m.inStock !== false,
              }))
            : (item.merchantsCompared || []).map((m) => ({
                merchantName: m.merchantName,
                price: Number(m.price ?? 0),
                discountPct: benchmarkPrice > 0 ? Math.max(0, ((benchmarkPrice - Number(m.price ?? 0)) / benchmarkPrice) * 100) : 0,
                distanceLabel: m.distanceLabel || selectedRegion,
                inStock: (m.stockStatus || "In Stock").toLowerCase().includes("stock"),
              }));

          return (
            <div key={item.id} className="bg-white rounded-3xl p-6 border border-black shadow-sm space-y-4" id={`arbitrage-item-${item.id}`}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-black text-black text-base">{item.materialName}</span>
                    {item.sku && (
                      <span className="text-[10px] font-mono font-bold text-black/70 bg-slate-100 px-2 py-0.5 rounded border border-black">
                        {item.sku}
                      </span>
                    )}
                    <span className="text-[10px] font-bold text-black bg-slate-100 px-2.5 py-0.5 rounded-full border border-slate-300">
                      {item.category}
                    </span>
                    <span className={cn(
                      "text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase border border-black",
                      isVerified ? "bg-emerald-100 text-black" : "bg-amber-100 text-black"
                    )}>
                      {isVerified ? "Verified SKU" : "AI Benchmark"}
                    </span>
                    <span className={cn(
                      "text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase border border-black",
                      ratingLabel === "high" ? "bg-emerald-100 text-black" : "bg-amber-100 text-black"
                    )}>
                      {ratingLabel} Arbitrage
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-black/75">
                    <span>Retail Benchmark: <strong className="text-black line-through">£{benchmarkPrice.toFixed(2)}</strong></span>
                    <span>•</span>
                    <span>Best Trade Price: <strong className="text-emerald-700 font-black">£{bestPrice.toFixed(2)}</strong> ({item.bestMerchant})</span>
                  </div>
                </div>

                <div className="text-right flex sm:flex-col items-center sm:items-end justify-between sm:justify-center">
                  <span className="text-[11px] font-bold text-black/65">Trader Savings:</span>
                  <p className="text-xl font-black text-emerald-700 flex items-center gap-1">
                    <TrendingDown className="w-5 h-5 text-emerald-600" />
                    Save £{savingsAmount.toFixed(2)}
                  </p>
                </div>
              </div>

              {/* Merchant Comparison Table */}
              {normalizedMerchants.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {normalizedMerchants.map((m, idx) => {
                    const isBest = Math.abs(m.price - bestPrice) < 0.01;
                    return (
                      <div
                        key={idx}
                        className={cn(
                          "p-4 rounded-2xl border transition-all flex flex-col justify-between space-y-2",
                          isBest ? "bg-emerald-50/70 border-black shadow-sm" : "bg-slate-50 border-black/30"
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black text-black flex items-center gap-1.5">
                            <Store className="w-3.5 h-3.5 text-black" />
                            {m.merchantName}
                          </span>
                          {isBest && (
                            <span className="bg-emerald-600 text-white text-[9px] font-black px-2 py-0.5 rounded-full uppercase">
                              Lowest Price
                            </span>
                          )}
                        </div>

                        <div className="flex items-baseline justify-between pt-1">
                          <span className="text-lg font-black text-black">£{m.price.toFixed(2)}</span>
                          <span className="text-xs font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-md">
                            -{m.discountPct.toFixed(1)}%
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-black/70 pt-1 border-t border-slate-200">
                          <span className="flex items-center gap-1">
                            <MapPin className="w-3 h-3" /> {m.distanceLabel}
                          </span>
                          <span className={cn("font-bold", m.inStock ? "text-emerald-700" : "text-amber-700")}>
                            {m.inStock ? "✓ In Stock" : "Pre-order"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Action and Broadcast Row */}
              <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-black/80">
                  <Tag className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="italic font-medium">{item.suggestedTraderBroadcast}</span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    id={`broadcast-arbitrage-btn-${item.id}`}
                    onClick={() => handleBroadcastAlert(item)}
                    disabled={isExecuting || isBroadcasted || !canMutate}
                    title={isReadOnly ? "Read-only admin access" : "Broadcast deal to local tradespeople"}
                    className={cn(
                      "px-4 py-2 rounded-xl font-black transition-all border border-black flex items-center gap-1.5 text-xs shadow-sm disabled:opacity-50",
                      isBroadcasted
                        ? "bg-slate-100 text-black/70 cursor-default"
                        : "bg-emerald-600 hover:bg-emerald-500 text-white"
                    )}
                  >
                    {isExecuting ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        Broadcasting...
                      </>
                    ) : isBroadcasted ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        Alert Broadcasted
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        Broadcast Deal to Local Traders
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
