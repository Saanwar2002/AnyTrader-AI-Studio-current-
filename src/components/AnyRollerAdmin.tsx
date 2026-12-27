import React, { useState, useEffect } from "react";
import { collection, onSnapshot, doc, setDoc, query, where, limit } from "firebase/firestore";
import { auth, db } from "../firebase";
import { toast } from "sonner";
import { motion, AnimatePresence } from "motion/react";
import { 
  BarChart3, Car, DollarSign, Star, 
  Tag, Users, UserCircle, Settings, ShieldCheck, MapPin, 
  Activity, ShieldAlert, Ticket, Lock, Search, Bell
} from "lucide-react";
import RidesCommandCenter from "./RidesCommandCenter";
import AnyRollerDashboard from "./anyroller/AnyRollerDashboard";
import PaymentsRevenue from "./anyroller/PaymentsRevenue";
import PricingFares from "./anyroller/PricingFares";
import VehicleManagement from "./anyroller/VehicleManagement";
import PrioritySettings from "./anyroller/PrioritySettings";
import DispatchEngine from "./anyroller/DispatchEngine";
import ZonesGeofences from "./anyroller/ZonesGeofences";
import DriversList from "./anyroller/DriversList";
import RidersList from "./anyroller/RidersList";
import DocumentCompliance from "./anyroller/DocumentCompliance";
import SOSManager from "./anyroller/SOSManager";
import SupportTickets from "./anyroller/SupportTickets";
import GlobalSettings from "./anyroller/GlobalSettings";
import AdminTierManager from "./AdminTierManager";
import { useAdminCapabilities } from "../lib/adminCapabilities";

const VISIBLE_SIDEBAR_ITEMS = [
  { id: "dashboard", label: "Dashboard", icon: BarChart3, category: "Core" },
  { id: "active_rides", label: "Active Rides", icon: Car, category: "Core" },

  { id: "payments", label: "Payments & Revenue", icon: DollarSign, category: "Financials" },
  { id: "priority", label: "Priority Settings", icon: Star, category: "Financials" },
  { id: "pricing", label: "Pricing & Fares", icon: Tag, category: "Financials" },
  { id: "tiers", label: "Tiers, Perks & Privileges", icon: Star, category: "Financials" },

  { id: "drivers", label: "Drivers", icon: Users, category: "Users" },
  { id: "riders", label: "Riders", icon: UserCircle, category: "Users" },
  { id: "vehicles", label: "Vehicles", icon: Car, category: "Users" },
  { id: "documents", label: "Documents & Compliance", icon: ShieldCheck, category: "Users" },

  { id: "zones", label: "Zones & Geofences", icon: MapPin, category: "Operations" },
  { id: "dispatch", label: "Dispatch Engine", icon: Activity, category: "Operations" },

  { id: "sos", label: "SOS & Safety", icon: ShieldAlert, category: "Support" },
  { id: "tickets", label: "Support Tickets", icon: Ticket, category: "Support" },

  { id: "settings", label: "Settings", icon: Settings, category: "System" },
];

export default function AnyRollerAdmin() {
  const {
    canMutate,
    isReadOnly,
    label: capabilityLabel,
    tier: capabilityTier,
    assignedLocation,
    canAccessPortal,
    hasPermission,
    canViewAnyRollerScreen,
  } = useAdminCapabilities();
  const hasAnyRollerAccess = canAccessPortal("anyroller");
  const canToggleRidesConfig = canMutate && hasPermission("manage_rides");

  const permittedSidebarItems = React.useMemo(
    () => VISIBLE_SIDEBAR_ITEMS.filter((item) => canViewAnyRollerScreen(item.id)),
    [canViewAnyRollerScreen]
  );

  const [activeScreen, setActiveScreen] = useState("dashboard");

  useEffect(() => {
    if (permittedSidebarItems.length > 0 && !permittedSidebarItems.some((i) => i.id === activeScreen)) {
      setActiveScreen(permittedSidebarItems[0].id);
    }
  }, [activeScreen, permittedSidebarItems]);

  const [pendingVehicleCount, setPendingVehicleCount] = useState(0);
  const [pendingDocCount, setPendingDocCount] = useState(0);
  const [activeSosCount, setActiveSosCount] = useState(0);
  const [openTicketCount, setOpenTicketCount] = useState(0);
  
  const [globalAutoDispatch, setGlobalAutoDispatch] = useState(true);
  const [globalAutoSurge, setGlobalAutoSurge] = useState(true);
  const [confirmToggleType, setConfirmToggleType] = useState<"dispatch" | "surge" | null>(null);
  const [confirmPendingValue, setConfirmPendingValue] = useState<boolean | null>(null);
  
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchFocused, setIsSearchFocused] = useState(false);

  const searchResults = React.useMemo(() => {
    if (!searchQuery.trim()) return [];
    
    const keywordMap: Record<string, string[]> = {
      "zones": ["surge", "serge", "heatmap", "pricing", "multiplier", "dynamic", "geofence", "map", "radius"],
      "payments": ["stripe", "revenue", "commission", "fee", "payout", "balance", "money"],
      "dispatch": ["queue", "timeout", "matching", "radius", "stacked", "waves", "algorithm"],
      "priority": ["newcomer", "fairness", "penalty", "boost", "complain"],
      "vehicles": ["approval", "car", "van", "fleet", "class", "pet"],
      "documents": ["license", "insurance", "mot", "background check", "compliance"],
      "drivers": ["ban", "suspend", "block", "approve", "live", "status"],
      "riders": ["passenger", "customer", "user", "ban"],
      "sos": ["emergency", "police", "help", "alert", "danger", "crash"],
      "tickets": ["support", "safety", "lost", "report"],
      "dashboard": ["overview", "stats", "volume", "active"],
      "pricing": ["fare", "rate", "commission", "gold", "bookkeeping", "wait"],
      "tiers": ["gold", "standard", "perk", "limit", "subscription"],
      "settings": ["global", "simulator", "remote", "config", "general"]
    };

    const q = searchQuery.toLowerCase();
    
    return permittedSidebarItems.filter(item => {
      if (item.label.toLowerCase().includes(q)) return true;
      if (item.category.toLowerCase().includes(q)) return true;
      const kw = keywordMap[item.id];
      if (kw && kw.some(word => word.includes(q))) return true;
      return false;
    });
  }, [searchQuery, permittedSidebarItems]);

  useEffect(() => {
    if (!hasAnyRollerAccess) return;
    const unsubDrivers = onSnapshot(
      query(collection(db, "users"), where("isDriver", "==", true), limit(250)),
      (snapshot) => {
        const drivers = snapshot.docs.map((d) => d.data());
        const pendingApprovalDrivers = drivers.filter(
          (d: any) => d.requestedVehicleCategories && d.requestedVehicleCategories.length > 0
        );
        setPendingVehicleCount(pendingApprovalDrivers.length);

        let docCount = 0;
        drivers.forEach((u: any) => {
          if (u.verificationDocs && Array.isArray(u.verificationDocs)) {
            u.verificationDocs.forEach((d: any) => {
              if (d?.status === "pending" || d?.pendingRenewal?.status === "pending") {
                docCount++;
              }
            });
          }
        });
        setPendingDocCount(docCount);
      }
    );

    const unsubSos = onSnapshot(
      query(collection(db, "sos_alerts"), where("status", "==", "active"), limit(50)),
      (snapshot) => {
        setActiveSosCount(snapshot.size);
      }
    );

    const unsubTickets = onSnapshot(
      query(collection(db, "support_tickets"), where("status", "in", ["open", "investigating"]), limit(50)),
      (snapshot) => {
        setOpenTicketCount(snapshot.size);
      }
    );

    return () => {
      unsubDrivers();
      unsubSos();
      unsubTickets();
    };
  }, [hasAnyRollerAccess]);

  useEffect(() => {
    if (!hasAnyRollerAccess) return;
    const unsub = onSnapshot(doc(db, "platform_config", "rides"), (snapshot) => {
      if (snapshot.exists()) {
        const data = snapshot.data();
        setGlobalAutoDispatch(data.autoDispatchEnabled !== false);
        setGlobalAutoSurge(data.surgeEnabled !== false);
      }
    }, (error) => {
      console.error("Error subscribing to global admin toggles config:", error);
    });
    return () => unsub();
  }, [hasAnyRollerAccess]);

  if (!hasAnyRollerAccess) {
    return (
      <div className="max-w-lg mx-auto my-12 bg-white border border-black rounded-2xl p-8 text-center space-y-3 shadow-sm">
        <Lock className="w-10 h-10 text-red-600 mx-auto" />
        <h2 className="text-xl font-black text-black">AnyRoller Portal Restricted</h2>
        <p className="text-sm text-black/70">
          Your admin account is not authorized to access the AnyRoller Command Center. Contact a Super Admin if you require AnyRoller portal scope.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full bg-slate-50 overflow-hidden text-sm">
      {/* Sidebar */}
      <div className="w-64 bg-slate-900 text-slate-300 flex flex-col h-full overflow-y-auto no-scrollbar shrink-0">
        <div className="p-6">
          <h1 className="text-xl font-black text-white flex items-center gap-2">
            <Car className="w-6 h-6 text-emerald-500" />
            AnyRoller
            <span className="text-[10px] uppercase font-bold text-slate-500 tracking-widest block -mt-1">Command Center</span>
          </h1>
          {assignedLocation && (
            <div className="mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 border border-white/20 text-[10px] font-bold text-white uppercase tracking-wider">
              <MapPin className="w-3 h-3 text-emerald-400" />
              <span>{assignedLocation}</span>
            </div>
          )}
        </div>

        <nav className="flex-1 px-4 space-y-6 pb-8">
          {["Core", "Financials", "Users", "Operations", "Support", "Marketing", "System"]
            .filter(category => permittedSidebarItems.some(item => item.category === category))
            .map(category => (
            <div key={category}>
              <h2 className="text-[10px] font-black uppercase text-slate-500 tracking-widest mb-2 px-3">
                {category}
              </h2>
              <div className="space-y-0.5">
                {permittedSidebarItems.filter(item => item.category === category).map(item => (
                  <button
                    key={item.id}
                    onClick={() => setActiveScreen(item.id)}
                    className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-colors text-left ${
                      activeScreen === item.id 
                        ? "bg-emerald-500/10 text-emerald-400 font-medium" 
                        : "hover:bg-white/5 hover:text-white"
                    }`}
                  >
                    <item.icon className="w-4 h-4" />
                    <span className="flex-1">{item.label}</span>
                    {item.id === "vehicles" && pendingVehicleCount > 0 && (
                      <span className="bg-red-500 text-white font-black text-[10px] px-2 py-0.5 rounded-full flex items-center justify-center min-w-[20px] h-5 animate-pulse">
                        {pendingVehicleCount}
                      </span>
                    )}
                    {item.id === "documents" && pendingDocCount > 0 && (
                      <span className="bg-amber-500 text-slate-950 font-black text-[10px] px-2 py-0.5 rounded-full flex items-center justify-center min-w-[20px] h-5 animate-pulse">
                        {pendingDocCount}
                      </span>
                    )}
                    {item.id === "sos" && activeSosCount > 0 && (
                      <span className="bg-red-600 text-white font-black text-[10px] px-2 py-0.5 rounded-full flex items-center justify-center min-w-[20px] h-5 animate-pulse">
                        {activeSosCount}
                      </span>
                    )}
                    {item.id === "tickets" && openTicketCount > 0 && (
                      <span className="bg-amber-500 text-slate-950 font-black text-[10px] px-2 py-0.5 rounded-full flex items-center justify-center min-w-[20px] h-5">
                        {openTicketCount}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-slate-50">
        {/* Top Header */}
        <header className="h-16 bg-white border-b border-black flex items-center justify-between px-6 shrink-0 z-10 shadow-sm">
          <h2 className="text-lg font-bold text-slate-900">
            {VISIBLE_SIDEBAR_ITEMS.find(i => i.id === activeScreen)?.label || "Dashboard"}
          </h2>
          <div className="flex items-center gap-4">
            <div className="relative z-50">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input 
                type="text" 
                placeholder="Search settings (e.g. surge)..." 
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => setIsSearchFocused(true)}
                onBlur={() => setTimeout(() => setIsSearchFocused(false), 200)}
                className="w-64 pl-9 pr-4 py-1.5 bg-slate-100 border border-transparent rounded-full text-sm outline-none focus:ring-2 focus:border-emerald-500 focus:bg-white transition-all shadow-sm"
              />
              
              <AnimatePresence>
                {isSearchFocused && searchQuery.trim() && (
                  <motion.div 
                    initial={{ opacity: 0, y: 10, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 10, scale: 0.95 }}
                    transition={{ duration: 0.15 }}
                    className="absolute top-full lg:right-0 right-auto left-auto lg:left-auto pt-2 w-80 transform lg:translate-x-0 -translate-x-1/2 mr-2"
                  >
                    <div className="bg-white border md:border-black border-slate-200 rounded-xl shadow-xl overflow-hidden max-h-[350px] overflow-y-auto">
                      {searchResults.length > 0 ? (
                        <div className="py-2">
                          <h3 className="px-4 py-2 text-[10px] font-black uppercase text-slate-400 tracking-widest bg-slate-50/50">
                            Search Results ({searchResults.length})
                          </h3>
                          {searchResults.map((item) => (
                            <button
                              key={item.id}
                              onClick={() => {
                                setActiveScreen(item.id);
                                setSearchQuery("");
                                setIsSearchFocused(false);
                              }}
                              className="w-full flex items-center gap-3 px-4 py-3 hover:bg-emerald-50/80 active:bg-emerald-100 transition-colors text-left border-b border-slate-50 last:border-0 group"
                            >
                              <div className="w-8 h-8 rounded-full bg-slate-100 group-hover:bg-emerald-100 flex items-center justify-center text-slate-500 group-hover:text-emerald-600 transition-colors shrink-0">
                                <item.icon className="w-4 h-4" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-bold text-slate-800 truncate group-hover:text-emerald-700">{item.label}</p>
                                <p className="text-[11px] text-slate-500 truncate">{item.category}</p>
                              </div>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="p-6 flex flex-col items-center justify-center text-center">
                          <Search className="w-8 h-8 text-slate-200 mb-2" />
                          <p className="text-sm font-bold text-slate-800">No results found</p>
                          <p className="text-xs text-slate-500 mt-1">Try searching for "surge" or "drivers"</p>
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <span
              className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider border border-black ${
                capabilityTier === "super_admin"
                  ? "bg-emerald-50 text-black"
                  : capabilityTier === "financial_operator"
                    ? "bg-blue-50 text-black"
                    : "bg-amber-50 text-black"
              }`}
            >
              {isReadOnly && <Lock className="w-3 h-3" />}
              {capabilityLabel}
            </span>
            <button
              onClick={() => setActiveScreen(activeSosCount > 0 ? "sos" : "tickets")}
              title={
                activeSosCount > 0
                  ? `${activeSosCount} Active SOS Alert(s)`
                  : openTicketCount > 0
                    ? `${openTicketCount} Open Support Ticket(s)`
                    : "Safety & Support Alerts"
              }
              className="relative p-2 text-slate-600 hover:text-black transition-colors border border-transparent rounded-full hover:bg-slate-100"
            >
              <Bell className="w-5 h-5" />
              {(activeSosCount > 0 || openTicketCount > 0) && (
                <span
                  className={`absolute top-1 right-1 w-2.5 h-2.5 rounded-full border-2 border-white ${
                    activeSosCount > 0 ? "bg-red-600 animate-ping" : "bg-amber-500"
                  }`}
                />
              )}
            </button>
          </div>
        </header>

        {/* Read-Only Admin Capability Banner */}
        {isReadOnly && (
          <div className="bg-amber-50 border-b border-black px-6 py-2 flex items-center justify-between gap-3 text-xs text-black shrink-0">
            <div className="flex items-center gap-2 font-bold">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>Read-Only Support Access: You can inspect live rides, fleet telemetry, and revenue ledgers, while write &amp; delete actions are locked.</span>
            </div>
          </div>
        )}

        {/* Compact Toggles Bar – Under Top Header, only on Dashboard screen */}
        {activeScreen === "dashboard" && (
          <div className="bg-slate-50 border-b border-black flex flex-wrap items-center justify-between px-6 py-2 shrink-0 z-10 gap-3">
            <div className="flex items-center gap-1.5 text-[11px] font-black text-slate-500 uppercase tracking-widest">
              <span className="relative flex h-2 w-2 mr-1">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#00D26A]"></span>
              </span>
              Platform Core Controls
            </div>
            
            <div className="flex items-center gap-3">
              {/* Auto Dispatch Toggle */}
              <div className="flex items-center gap-2 bg-white border border-black px-2.5 py-1 rounded-[10px] shadow-sm hover:bg-slate-50 transition-all select-none">
                <div className="text-right">
                  <p className="text-[10px] font-black text-black uppercase tracking-wider leading-none">Auto Dispatch</p>
                  <p className="text-[8px] text-slate-500 font-bold uppercase mt-0.5">{globalAutoDispatch ? "Active" : "Disabled"}</p>
                </div>
                <button 
                  disabled={!canToggleRidesConfig}
                  title={!canToggleRidesConfig ? "Requires manage_rides permission" : undefined}
                  onClick={() => {
                    if (!canToggleRidesConfig) return;
                    setConfirmToggleType("dispatch");
                    setConfirmPendingValue(!globalAutoDispatch);
                  }}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-all duration-300 disabled:opacity-40 disabled:cursor-not-allowed ${
                    globalAutoDispatch ? "bg-[#00D26A]" : "bg-slate-200"
                  }`}
                >
                  <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    globalAutoDispatch ? "translate-x-[1.1rem]" : "translate-x-0.5"
                  }`} />
                </button>
              </div>

              {/* Auto Surge Toggle */}
              <div className="flex items-center gap-2 bg-white border border-black px-2.5 py-1 rounded-[10px] shadow-sm hover:bg-slate-50 transition-all select-none">
                <div className="text-right">
                  <p className="text-[10px] font-black text-black uppercase tracking-wider leading-none">Auto Surge</p>
                  <p className="text-[8px] text-slate-500 font-bold uppercase mt-0.5">{globalAutoSurge ? "Active" : "Disabled"}</p>
                </div>
                <button 
                  disabled={!canToggleRidesConfig}
                  title={!canToggleRidesConfig ? "Requires manage_rides permission" : undefined}
                  onClick={() => {
                    if (!canToggleRidesConfig) return;
                    setConfirmToggleType("surge");
                    setConfirmPendingValue(!globalAutoSurge);
                  }}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-all duration-300 disabled:opacity-40 disabled:cursor-not-allowed ${
                    globalAutoSurge ? "bg-[#00D26A]" : "bg-slate-200"
                  }`}
                >
                  <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    globalAutoSurge ? "translate-x-[1.1rem]" : "translate-x-0.5"
                  }`} />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Double Confirmation Modal Dialog Container */}
        <AnimatePresence>
          {confirmToggleType && (
            <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-[9999] p-4">
              <motion.div 
                initial={{ opacity: 0, scale: 0.95, y: 15 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 15 }}
                className="bg-white p-5 border border-black rounded-lg shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] max-w-sm w-full relative"
              >
                <h3 className="text-xs font-black text-black uppercase tracking-widest mb-2 border-b border-black pb-2">Double Confirmation</h3>
                <p className="text-xs text-black font-medium leading-relaxed mb-4">
                  Are you sure you want to turn {confirmPendingValue ? (
                    <span className="bg-green-100 text-green-950 px-1.5 py-0.5 rounded border border-green-500/30 font-black uppercase text-[10px] inline-block mr-1">ON</span>
                  ) : (
                    <span className="bg-red-100 text-red-950 px-1.5 py-0.5 rounded border border-red-500/30 font-black uppercase text-[10px] inline-block mr-1">OFF</span>
                  )}<strong>{confirmToggleType === "dispatch" ? "Automated Dispatch" : "Automated Surge"}</strong>?
                </p>
                <p className="text-[10px] text-slate-500 leading-relaxed mb-5 uppercase tracking-wide">
                  This is a critical operation and affects live passenger booking requests, pricing tiers, and real-time operations.
                </p>
                <div className="flex gap-2 justify-end">
                  <button 
                    onClick={() => {
                      setConfirmToggleType(null);
                      setConfirmPendingValue(null);
                    }}
                    className="px-3 py-1.5 border border-black rounded-[6px] text-xs font-bold text-black hover:bg-slate-100 transition-colors uppercase tracking-wider"
                  >
                    Cancel
                  </button>
                  <button 
                    onClick={async () => {
                      const type = confirmToggleType;
                      const val = confirmPendingValue;
                      setConfirmToggleType(null);
                      setConfirmPendingValue(null);
                      try {
                        if (type === "dispatch") {
                          await setDoc(doc(db, "platform_config", "rides"), {
                            autoDispatchEnabled: val
                          }, { merge: true });
                          toast.success(`Automated Dispatch turned ${val ? "ON" : "OFF"} successfully!`);
                        } else {
                          await setDoc(doc(db, "platform_config", "rides"), {
                            surgeEnabled: val,
                            updatedAt: new Date().toISOString(),
                          }, { merge: true });
                          const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : "";
                          if (idToken) {
                            fetch("/api/admin/rides/invalidate-demand-cache", {
                              method: "POST",
                              headers: { Authorization: `Bearer ${idToken}` },
                            }).catch(() => {});
                          }
                          toast.success(`Automated Surge turned ${val ? "ON" : "OFF"} successfully!`);
                        }
                      } catch (err) {
                        console.error("Error setting platform state:", err);
                        toast.error("Failed to update platform settings");
                      }
                    }}
                    className="px-3 py-1.5 bg-black text-white hover:bg-slate-900 border border-black rounded-[6px] text-xs font-bold transition-all uppercase tracking-wider shadow-sm"
                  >
                    Yes, Confirm
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Dynamic Screen Content (Strictly filtered by RBAC permissions) */}
        <div className="flex-1 overflow-y-auto p-6">
           {!canViewAnyRollerScreen(activeScreen) ? (
             <div className="max-w-lg mx-auto my-12 bg-white border border-black rounded-2xl p-8 text-center space-y-2 shadow-sm">
               <Lock className="w-8 h-8 text-amber-600 mx-auto" />
               <h3 className="text-base font-black text-black">Section Restricted</h3>
               <p className="text-xs text-black/70">
                 Your role does not include permission for this AnyRoller section.
               </p>
             </div>
           ) : activeScreen === "dashboard" ? (
             <AnyRollerDashboard onNavigateTab={setActiveScreen} />
           ) : activeScreen === "active_rides" ? (
             <RidesCommandCenter onNavigateTab={setActiveScreen} />
           ) : activeScreen === "payments" ? (
             <PaymentsRevenue />
           ) : activeScreen === "priority" ? (
             <PrioritySettings />
           ) : activeScreen === "tiers" ? (
             <div className="p-8 h-full overflow-y-auto">
               <div className="mb-6 space-y-1">
                 <h2 className="text-xl font-bold text-slate-900">Perks & Privileges Matrix</h2>
                 <p className="text-slate-500">Manage global limits, pricing, and capabilities for taxi drivers.</p>
               </div>
               <AdminTierManager modelsToShow={["on_demand_transport"]} />
             </div>
           ) : activeScreen === "pricing" ? (
             <PricingFares />
           ) : activeScreen === "vehicles" ? (
             <VehicleManagement />
           ) : activeScreen === "dispatch" ? (
             <DispatchEngine />
           ) : activeScreen === "zones" ? (
             <ZonesGeofences />
           ) : activeScreen === "drivers" ? (
             <DriversList />
           ) : activeScreen === "riders" ? (
             <RidersList />
           ) : activeScreen === "documents" ? (
             <DocumentCompliance />
           ) : activeScreen === "sos" ? (
             <SOSManager />
           ) : activeScreen === "tickets" ? (
             <SupportTickets />
           ) : activeScreen === "settings" ? (
             <GlobalSettings onNavigateTab={setActiveScreen} />
           ) : (
             <AnyRollerDashboard onNavigateTab={setActiveScreen} />
           )}
        </div>
      </div>
    </div>
  );
}
