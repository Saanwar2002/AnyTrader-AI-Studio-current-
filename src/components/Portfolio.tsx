import React, { useState, useEffect } from "react";
import { useAuth } from "./AuthProvider";
import { db, handleFirestoreError, OperationType, collection, query, where, onSnapshot, doc, deleteDoc, updateDoc, serverTimestamp } from "@/src/firebase";
import { Plus, Building2, Wrench, Home, Briefcase, MapPin, Search, Edit, Trash2, Clock, Camera, ArrowLeft, CheckCircle2, Store, Users, FileText, Zap, ShieldAlert, ShieldCheck, KeyRound, QrCode, Calculator } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { cn, generateJobNumber, getOutwardPostcode, formatJobLocation } from "@/src/lib/utils";
import { lookupPostcode } from "@/src/services/postcodeService";
import { motion, AnimatePresence } from "motion/react";
import { PropertyPassportModal } from "./PropertyPassportModal";
import { ClaimPropertyPassportModal } from "./property/ClaimPropertyPassportModal";
import { EstateAgentQRGeneratorModal } from "./property/EstateAgentQRGeneratorModal";
import { createJobViaCommand } from "../services/jobCommandService";
import { toast } from "sonner";
import { createPropertyViaCommand, deletePropertyViaCommand, syncPublicPropertyPassport } from "../services/propertyCommandService";
import { compressPropertyImageFile } from "../utils/propertyPhotoUtils";
import { evaluateBookkeepingAccess } from "@/src/lib/bookkeepingCore";

export default function Portfolio() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [properties, setProperties] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [step, setStep] = useState(1);
  const [showAllProperties, setShowAllProperties] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editingPropertyId, setEditingPropertyId] = useState<string | null>(null);
  const [passportPropertyModal, setPassportPropertyModal] = useState<any | null>(null);
  const [passportInitialTab, setPassportInitialTab] = useState<"passport" | "certs" | "history" | "predictive" | "tenant">("passport");
  const [showClaimPassportModal, setShowClaimPassportModal] = useState(false);
  const [qrGeneratorProperty, setQrGeneratorProperty] = useState<any | null>(null);
  const [bulkDispatching, setBulkDispatching] = useState(false);
  const [portfolioTenantIssues, setPortfolioTenantIssues] = useState<any[]>([]);
  const [resolvingTenantIssueId, setResolvingTenantIssueId] = useState<string | null>(null);
  
  const [selectedProperty, setSelectedProperty] = useState<any | null>(null);
  const [propertyJobs, setPropertyJobs] = useState<any[]>([]);
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [landlordProPrice, setLandlordProPrice] = useState<number>(19);

  useEffect(() => {
    const unsubTiers = onSnapshot(doc(db, "platform_config", "global_tiers"), (snap) => {
      if (snap.exists()) {
        const p = Number(snap.data()?.providerModels?.homeowners?.tiers?.landlord?.price);
        if (Number.isFinite(p) && p > 0) setLandlordProPrice(p);
      }
    }, () => {});
    return () => unsubTiers();
  }, []);

  const homeownerSubStatus = String(profile?.homeownerSubscriptionStatus || "").toLowerCase();
  const isLandlordProActive = Boolean(
    (profile?.isLandlord || profile?.homeownerTierId === "landlord" || profile?.tier === "landlord") &&
    !["canceled", "cancelled", "unpaid", "incomplete_expired", "free"].includes(homeownerSubStatus)
  );
  const landlordCancelAtPeriodEnd = Boolean(
    profile?.homeownerCancelAtPeriodEnd ?? (profile?.subscriptionType === "landlord" && profile?.cancelAtPeriodEnd)
  );
  const landlordCurrentPeriodEnd = profile?.homeownerCurrentPeriodEnd || (profile?.subscriptionType === "landlord" ? profile?.currentPeriodEnd : undefined);
  const landlordBookkeepingAccess = evaluateBookkeepingAccess(profile);

  // Form State
  const [propertyName, setPropertyName] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [postcode, setPostcode] = useState("");
  const [city, setCity] = useState("");
  const [propertyType, setPropertyType] = useState("residential");
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [accessInstructions, setAccessInstructions] = useState("");
  const [totalAreaSqFt, setTotalAreaSqFt] = useState("");
  const [unitCount, setUnitCount] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [locatingAddress, setLocatingAddress] = useState(false);
  const [savingProperty, setSavingProperty] = useState(false);

  const today = new Date().toISOString().split("T")[0];
  const expiringCp12Count = properties.filter(p => !p.gasSafetyExpiry || p.gasSafetyExpiry <= today).length;
  const expiringEicrCount = properties.filter(p => !p.eicrExpiry || p.eicrExpiry <= today).length;

  const handleBulkComplianceDispatch = async () => {
    if (!user || properties.length === 0) return;
    setBulkDispatching(true);
    let count = 0;

    try {
      const extractPostcode = (str: string) => {
        if (!str) return "";
        const match = str.match(/\b([A-Z]{1,2}[0-9][A-Z0-9]?\s*[0-9][A-Z]{2})\b/i);
        if (match) return match[1].toUpperCase();
        const outMatch = str.match(/\b([A-Z]{1,2}[0-9][A-Z0-9]?)\b/i);
        return outMatch ? outMatch[1].toUpperCase() : "";
      };

      for (const prop of properties) {
        const needGas = !prop.gasSafetyExpiry || prop.gasSafetyExpiry <= today;
        const needEicr = !prop.eicrExpiry || prop.eicrExpiry <= today;
        const resolvedAddressLine = prop.address?.line1 || (typeof prop.address === "string" ? prop.address : prop.name || "UK Address");
        let resolvedPostcode = (
          prop.address?.postcode ||
          prop.postcode ||
          prop.zip ||
          prop.zipCode ||
          extractPostcode(resolvedAddressLine) ||
          profile?.postcode ||
          profile?.address?.postcode ||
          localStorage.getItem("anytrader_user_postcode") ||
          ""
        ).trim().toUpperCase();

        let resolvedCity = (
          prop.address?.city ||
          prop.address?.town ||
          prop.city ||
          prop.town ||
          profile?.city ||
          profile?.address?.city ||
          ""
        ).trim();

        if (resolvedPostcode) {
          try {
            const lookup = await lookupPostcode(resolvedPostcode);
            if (lookup) {
              resolvedPostcode = lookup.postcode;
              if (!resolvedCity) resolvedCity = lookup.city;
            }
          } catch (e) {
            console.warn("Bulk dispatch postcode lookup fallback:", e);
          }
        }

        const resolvedOutcode = getOutwardPostcode(resolvedPostcode);
        const displayLocation = resolvedOutcode !== "Area Hidden"
          ? (resolvedCity && resolvedCity.toUpperCase() !== resolvedOutcode ? `${resolvedOutcode} • ${resolvedCity.toUpperCase()}` : resolvedOutcode)
          : (resolvedCity ? resolvedCity.toUpperCase() : "Area on Request");

        const fullAddr = `${resolvedAddressLine}${prop.address?.line2 ? ', ' + prop.address.line2 : ''}${resolvedCity ? ', ' + resolvedCity : ''}${resolvedPostcode ? ' ' + resolvedPostcode : ''}`;

        if (needGas) {
          await createJobViaCommand({
            user,
            payload: {
              title: `CP12 Gas Safety Inspection (${prop.name || resolvedAddressLine})`,
              category: "Heating & Gas",
              subCategory: "Gas Safety Certificate (CP12)",
              description: `Bulk compliance dispatch: Annual Gas Safety CP12 Inspection required.\nLocation Area: ${displayLocation !== "Area on Request" ? displayLocation : "Provided on Booking"}\nBoiler Spec: ${prop.boilerInfo?.brand || 'Standard Boiler'} ${prop.boilerInfo?.model || ''}\n\n(Exact address details will be released upon quote acceptance)`,
              budget: "110",
              urgency: "urgent",
              postcode: resolvedPostcode,
              city: resolvedCity || undefined,
              area: displayLocation,
              propertyId: prop.id,
              propertyPassportId: prop.id,
              address: fullAddr,
              metadata: {
                propertyName: prop.name || resolvedAddressLine,
                passportSpecsAttached: true,
                agreedAmount: "110",
              },
            },
          });
          count++;
        }

        if (needEicr) {
          await createJobViaCommand({
            user,
            payload: {
              title: `EICR Electrical Inspection (${prop.name || resolvedAddressLine})`,
              category: "Electrical",
              subCategory: "EICR Electrical Safety Certificate",
              description: `Bulk compliance dispatch: 5-Year EICR Electrical Safety Certificate Inspection required.\nLocation Area: ${displayLocation !== "Area on Request" ? displayLocation : "Provided on Booking"}\n\n(Exact address details will be released upon quote acceptance)`,
              budget: "180",
              urgency: "urgent",
              postcode: resolvedPostcode,
              city: resolvedCity || undefined,
              area: displayLocation,
              propertyId: prop.id,
              propertyPassportId: prop.id,
              address: fullAddr,
              metadata: {
                propertyName: prop.name || resolvedAddressLine,
                passportSpecsAttached: true,
                agreedAmount: "180",
              },
            },
          });
          count++;
        }
      }

      if (count > 0) {
        toast.success(`⚡ Bulk Dispatch Success! Dispatched ${count} compliance trade jobs to verified local engineers.`);
      } else {
        toast.info("All properties in your portfolio are fully compliant!");
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, "jobs");
      toast.error("Failed bulk compliance dispatch.");
    } finally {
      setBulkDispatching(false);
    }
  };

  const handleNext = () => {
    if (selectedPropertyIds.length === 0) return;
    const selectedPropertiesObjects = properties.filter(p => selectedPropertyIds.includes(p.id))
      .map(p => ({
        id: p.id,
        name: p.name || p.address?.line1 || 'Property / Site'
      }));
    navigate("/post-job", { 
      state: { 
        linkedProperties: selectedPropertiesObjects,
        isB2B: true
      } 
    });
  };

  const toggleProperty = (propertyId: string) => {
    setSelectedPropertyIds(prev => 
      prev.includes(propertyId) 
        ? prev.filter(id => id !== propertyId)
        : [...prev, propertyId]
    );
  };

  useEffect(() => {
    if (!user) return;
    
    const q = query(collection(db, "properties"), where("ownerId", "==", user.uid));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const p = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setProperties(p);
      setLoading(false);
    }, (error) => {
      console.error(error);
      handleFirestoreError(error, OperationType.LIST, "properties");
      setLoading(false);
    });
    
    return unsubscribe;
  }, [user]);

  // Subscribe to landlord's tenant repair reports so /portfolio notification links land on a real inbox
  useEffect(() => {
    if (!user?.uid) return;
    const q = query(collection(db, "tenant_issues"), where("landlordOwnerId", "==", user.uid));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const issues = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      setPortfolioTenantIssues(issues);
    }, (error) => {
      console.warn("Could not load portfolio tenant issues:", error);
      setPortfolioTenantIssues([]);
    });
    return unsubscribe;
  }, [user?.uid]);

  useEffect(() => {
    if (!selectedProperty || !user?.uid) return;
    // Owner-scoped query satisfies Firestore rules without requiring a custom composite index
    const q = query(collection(db, "jobs"), where("homeownerId", "==", user.uid));
    const unsub = onSnapshot(q, (snapshot) => {
      const matched = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((j: any) =>
          j.propertyId === selectedProperty.id ||
          j.propertyPassportId === selectedProperty.id ||
          j.linkedPropertyId === selectedProperty.id
        );
      setPropertyJobs(matched);
    }, (error) => {
      console.warn("Failed to fetch property jobs:", error);
      setPropertyJobs([]);
    });
    return unsub;
  }, [selectedProperty, user?.uid]);

  const handleMarkPortfolioIssueResolved = async (issueId: string) => {
    if (!user || !issueId) return;
    setResolvingTenantIssueId(issueId);
    try {
      const nowIso = new Date().toISOString();
      await updateDoc(doc(db, "tenant_issues", issueId), {
        status: "resolved",
        resolvedAt: nowIso,
        updatedAt: nowIso,
      });
      toast.success("Tenant repair report marked as resolved.");
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tenant_issues/${issueId}`);
      toast.error("Could not mark tenant issue resolved.");
    } finally {
      setResolvingTenantIssueId(null);
    }
  };

  const handlePhotoFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    const remainingSlots = Math.max(0, 8 - photos.length);
    if (remainingSlots === 0) {
      toast.error("Maximum of 8 property photos allowed.");
      e.target.value = "";
      return;
    }
    for (const file of files.slice(0, remainingSlots)) {
      if (!file.type.startsWith("image/")) {
        toast.error(`${file.name} is not a supported image file.`);
        continue;
      }
      if (file.size > 5 * 1024 * 1024) {
        toast.error(`${file.name} exceeds the 5 MB photo limit.`);
        continue;
      }
      try {
        const compressed = await compressPropertyImageFile(file);
        setPhotos((prev) => (prev.length < 8 ? [...prev, compressed] : prev));
      } catch (err: any) {
        toast.error(err?.message || `Could not process ${file.name}.`);
      }
    }
    e.target.value = "";
  };

  const handleLocateAddress = async () => {
    const candidate =
      postcode.trim() ||
      (addressLine1.match(/\b([A-Z]{1,2}[0-9][A-Z0-9]?\s*[0-9][A-Z]{2})\b/i)?.[1] || "");
    if (!candidate) {
      toast.info("Enter a UK postcode (or include it in Full Address) to look up location details.");
      return;
    }
    setLocatingAddress(true);
    try {
      const lookup = await lookupPostcode(candidate);
      if (lookup) {
        setPostcode(lookup.postcode);
        if (lookup.city) setCity(lookup.city);
        toast.success(`Location verified: ${lookup.postcode}${lookup.city ? ` • ${lookup.city}` : ""}`);
      } else {
        toast.error("Could not verify that postcode. Please check and try again.");
      }
    } catch {
      toast.error("Postcode lookup is temporarily unavailable.");
    } finally {
      setLocatingAddress(false);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step < 3) {
      setStep(step + 1);
    } else {
      if (!user) return;
      try {
        let finalPostcode = postcode.trim().toUpperCase() || profile?.postcode || "";
        let finalCity = city.trim() || profile?.city || "";

        if (!finalPostcode) {
          toast.error("Please enter a valid UK postcode so local trade services can be routed to your property.");
          return;
        }

        if (finalPostcode && !finalCity) {
          try {
            const lookup = await lookupPostcode(finalPostcode);
            if (lookup) {
              finalPostcode = lookup.postcode;
              finalCity = lookup.city;
            }
          } catch (e) {
            console.warn("Postcode lookup fallback:", e);
          }
        }

        const parsedArea = totalAreaSqFt.trim() ? Number(totalAreaSqFt) : undefined;
        const parsedUnits = unitCount.trim() ? Number(unitCount) : undefined;
        if (parsedArea !== undefined && (!Number.isFinite(parsedArea) || parsedArea <= 0)) {
          toast.error("Total area must be a positive number.");
          return;
        }
        if (parsedUnits !== undefined && (!Number.isInteger(parsedUnits) || parsedUnits <= 0)) {
          toast.error("Number of units must be a positive whole number.");
          return;
        }

        setSavingProperty(true);
        if (editingPropertyId) {
          const existingProp = properties.find((p) => p.id === editingPropertyId);
          await updateDoc(doc(db, "properties", editingPropertyId), {
            name: propertyName,
            "address.line1": addressLine1,
            "address.postcode": finalPostcode,
            "address.city": finalCity,
            postcode: finalPostcode,
            city: finalCity,
            propertyType: propertyType,
            contactName,
            contactPhone,
            accessInstructions,
            totalAreaSqFt: parsedArea ?? null,
            unitCount: parsedUnits ?? null,
            photos,
            updatedAt: new Date().toISOString()
          });
          if (existingProp?.isPublicPassport === true && existingProp?.publicConsent === true) {
            syncPublicPropertyPassport(user, editingPropertyId).catch((err) =>
              console.warn("Non-fatal public passport sync after edit:", err)
            );
          }
          toast.success("Property updated successfully.");
        } else {
          await createPropertyViaCommand(user, {
            name: propertyName,
            address: { line1: addressLine1, city: finalCity, postcode: finalPostcode, country: "UK" },
            postcode: finalPostcode,
            city: finalCity,
            propertyType,
            contactName,
            contactPhone,
            accessInstructions,
            ...(parsedArea !== undefined ? { totalAreaSqFt: parsedArea } : {}),
            ...(parsedUnits !== undefined ? { unitCount: parsedUnits } : {}),
            ...(photos.length > 0 ? { photos } : {})
          });
          toast.success("Property added to your portfolio.");
        }
        setIsAdding(false);
        setEditingPropertyId(null);
        setStep(1);
        setPropertyName("");
        setAddressLine1("");
        setPostcode("");
        setCity("");
        setPropertyType("residential");
        setContactName("");
        setContactPhone("");
        setAccessInstructions("");
        setTotalAreaSqFt("");
        setUnitCount("");
        setPhotos([]);
      } catch (error) {
        handleFirestoreError(error, editingPropertyId ? OperationType.UPDATE : OperationType.CREATE, "properties");
      } finally {
        setSavingProperty(false);
      }
    }
  };

  const handleAddNewClick = () => {
    setEditingPropertyId(null);
    setPropertyName("");
    setAddressLine1("");
    setPostcode(profile?.postcode || "");
    setCity(profile?.city || "");
    setPropertyType("residential");
    setContactName("");
    setContactPhone("");
    setAccessInstructions("");
    setTotalAreaSqFt("");
    setUnitCount("");
    setPhotos([]);
    setStep(1);
    setIsAdding(true);
  };

  const handleEditClick = (property: any) => {
    setPropertyName(property.name || "");
    setAddressLine1(property.address?.line1 || "");
    setPostcode(property.address?.postcode || property.postcode || "");
    setCity(property.address?.city || property.city || "");
    setPropertyType(property.propertyType || "residential");
    setContactName(property.contactName || "");
    setContactPhone(property.contactPhone || "");
    setAccessInstructions(property.accessInstructions || "");
    setTotalAreaSqFt(property.totalAreaSqFt ? String(property.totalAreaSqFt) : "");
    setUnitCount(property.unitCount ? String(property.unitCount) : "");
    setPhotos(Array.isArray(property.photos) ? property.photos : []);
    setEditingPropertyId(property.id);
    setIsAdding(true);
    setStep(1);
  };

  const handleDeleteProperty = async (propertyId: string) => {
    try {
      if (!user) throw new Error("You must be signed in to delete a property.");
      await deletePropertyViaCommand(user, propertyId);
      setDeletingId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `properties/${propertyId}`);
    }
  };

  if (loading) return <div className="p-6 text-center text-slate-500">Loading properties...</div>;

  return (
    <div className="space-y-6">
      <AnimatePresence>
        {selectedProperty && (
          <motion.div 
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            className="fixed inset-0 z-[120] bg-slate-50 flex flex-col"
          >
            <div className="bg-white flex-1 flex flex-col h-full overflow-hidden w-full max-w-4xl mx-auto shadow-xl">
              <div className="px-4 py-4 flex flex-col md:flex-row md:items-center justify-between border-b border-black bg-white shrink-0 gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <button onClick={() => setSelectedProperty(null)} className="p-2 -ml-2 text-slate-900 hover:bg-slate-100 rounded-full transition shrink-0 mt-[-4px]">
                    <ArrowLeft className="w-6 h-6" />
                  </button>
                  <div className="min-w-0">
                    <h2 className="text-xl font-bold text-slate-900 truncate">{selectedProperty.name || "Property Details"}</h2>
                    <p className="text-sm font-medium text-black truncate">{selectedProperty.address?.line1}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3 self-stretch md:self-auto overflow-x-auto pb-1 md:pb-0 hide-scrollbar shrink-0">
                  <select 
                    value={selectedProperty.occupancy || 'occupied'} 
                    onChange={async (e) => {
                      const v = e.target.value;
                      try {
                        await updateDoc(doc(db, "properties", selectedProperty.id), {
                          occupancy: v,
                          updatedAt: new Date().toISOString(),
                        });
                        setSelectedProperty({ ...selectedProperty, occupancy: v });
                        toast.success(`Occupancy updated to ${v === "vacant" ? "Vacant" : "Occupied"}.`);
                      } catch (err) {
                        handleFirestoreError(err, OperationType.UPDATE, `properties/${selectedProperty.id}`);
                        toast.error("Could not update occupancy status.");
                      }
                    }}
                    className="text-sm font-medium rounded-xl border border-black bg-white px-3 py-2 shadow-sm shrink-0"
                  >
                    <option value="occupied">Occupied</option>
                    <option value="vacant">Vacant</option>
                  </select>
                  {(landlordBookkeepingAccess.roleGroup === "landlord" ||
                    landlordBookkeepingAccess.roleGroup === "agency_property") &&
                    landlordBookkeepingAccess.phaseLive && (
                      <Link
                        to={`/bookkeeping?propertyId=${encodeURIComponent(selectedProperty.id)}&propertyLabel=${encodeURIComponent(selectedProperty.name || selectedProperty.address?.line1 || "Property")}`}
                        className="px-3.5 py-2 bg-white text-black font-black text-sm rounded-xl hover:bg-slate-100 transition flex shadow-sm border border-black items-center gap-1.5 shrink-0 whitespace-nowrap"
                      >
                        <Calculator className="w-4 h-4" />{" "}
                        {landlordBookkeepingAccess.roleGroup === "agency_property"
                          ? "Agency Ledger"
                          : "SA105 Ledger"}
                      </Link>
                    )}
                  <button 
                    onClick={() => navigate("/post-job", { state: { linkedPropertyId: selectedProperty.id } })}
                    className="px-4 py-2 bg-blue-600 text-white font-bold text-sm rounded-xl hover:bg-blue-700 transition flex shadow-sm border border-black items-center gap-2 shrink-0 whitespace-nowrap"
                  >
                    <Wrench className="w-4 h-4" /> Dispatch Maintenance
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-6 bg-slate-50">
                <div className="bg-white rounded-xl border border-black shadow-sm p-6 mb-6">
                  <h3 className="text-lg font-bold text-slate-900 mb-4 flex items-center gap-2"><FileText className="w-5 h-5 text-slate-400" /> Active Maintenance Tasks</h3>
                  {propertyJobs.length === 0 ? (
                    <div className="text-center py-10 bg-slate-50 rounded-xl border border-dashed border-black">
                      <p className="text-slate-500 font-medium">No active tasks for this property.</p>
                      <p className="text-sm text-slate-400 mt-1">Click "Dispatch Maintenance" to create a new job.</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {propertyJobs.map(job => (
                        <div key={job.id} className="flex items-center justify-between p-4 border border-black rounded-xl hover:shadow-sm transition bg-white">
                          <div className="flex flex-col">
                            <span className="font-bold text-slate-900">{job.title || job.category}</span>
                            <span className="text-sm font-medium text-slate-500 mt-0.5">Status: <span className="text-slate-700 uppercase tracking-widest text-[10px] bg-slate-100 px-1.5 py-0.5 rounded ml-1">{job.status}</span></span>
                          </div>
                          <Link to={`/job/${job.id}`} className="p-2 hover:bg-slate-100 rounded-lg transition text-slate-400 hover:text-slate-900">
                            <ArrowLeft className="w-5 h-5 rotate-180" />
                          </Link>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                
                {selectedProperty.contactName && (
                  <div className="bg-white rounded-xl border border-black shadow-sm p-6">
                     <h3 className="text-lg font-bold text-slate-900 mb-4 flex items-center gap-2"><Users className="w-5 h-5 text-slate-400" /> Management Contacts</h3>
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Point of Contact</p>
                         <p className="font-semibold text-slate-900">{selectedProperty.contactName}</p>
                       </div>
                       <div>
                         <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Phone Number</p>
                         <p className="font-semibold text-slate-900">{selectedProperty.contactPhone}</p>
                       </div>
                     </div>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {!isAdding ? (
        <>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <button
                onClick={() => navigate("/dashboard")}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-900 font-extrabold text-xs border border-black shadow-sm transition"
              >
                <ArrowLeft className="w-4 h-4 text-blue-600" />
                Back to Dashboard
              </button>
            </div>

            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-3xl font-black text-slate-900 tracking-tight">
                  Landlord Portfolio Automation
                </h2>
                <p className="text-xs text-slate-500 font-semibold mt-1">
                  Manage property passports, compliance certs, tenant issues, and 1-tap trade dispatches across your entire portfolio.
                </p>
              </div>
              {properties.length > 0 && (
                <button
                  onClick={handleBulkComplianceDispatch}
                  disabled={bulkDispatching}
                  className="px-4 py-3 bg-gradient-to-r from-blue-700 to-indigo-900 hover:from-blue-800 hover:to-indigo-950 text-white font-black text-xs rounded-2xl border border-black shadow-lg flex items-center gap-2 transition shrink-0"
                >
                  <Zap className="w-4 h-4 text-amber-300 animate-bounce" />
                  {bulkDispatching ? "Auto-Dispatching..." : "⚡ Bulk Auto-Dispatch Compliance Jobs"}
                </button>
              )}
            </div>
          </div>

          {/* Landlord / Agency Property Bookkeeping Quick-Launch Card */}
          {(landlordBookkeepingAccess.roleGroup === "landlord" ||
            landlordBookkeepingAccess.roleGroup === "agency_property") &&
            landlordBookkeepingAccess.phaseLive && (
              <div className="p-4 sm:p-5 bg-white rounded-2xl border border-black flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-900 text-white border border-black flex items-center justify-center shrink-0">
                    <Calculator className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-black text-sm text-black">
                        {landlordBookkeepingAccess.roleGroup === "agency_property"
                          ? "Agency & Property Management Bookkeeping"
                          : "Landlord Bookkeeping & HMRC SA105 Tax Pack"}
                      </h3>
                      <span className="text-[11px] font-black text-black bg-slate-100 border border-black px-2 py-0.5 rounded-lg">
                        {landlordBookkeepingAccess.isTopTierUnlimited
                          ? "Included Free Forever"
                          : landlordBookkeepingAccess.hasPaidAddonSubscription
                          ? "Add-On Active"
                          : landlordBookkeepingAccess.isTrial
                          ? `${landlordBookkeepingAccess.trialDaysRemaining}d Trial Active`
                          : landlordBookkeepingAccess.canStartTrial
                          ? "1-Month Free Trial Available"
                          : `£${landlordBookkeepingAccess.monthlyAddonPriceGbp.toFixed(2)}/mo Add-On`}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-black leading-relaxed">
                      {landlordBookkeepingAccess.roleGroup === "agency_property"
                        ? "Log management fees per estate, separate Agency Operating Costs from Recharged Landlord Disbursements (Section C), and export VAT-ready Accountant Packs."
                        : "Log rental income per property, confirm completed AnyTrader contractor repairs in 1 tap, track Section 24 mortgage interest separately, and export Quarterly MTD or UK Tax Year SA105 packs."}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Link
                    to="/bookkeeping?tab=add_income"
                    className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-black font-black text-xs border border-black flex items-center gap-1.5 transition"
                  >
                    <Plus className="w-4 h-4" />{" "}
                    {landlordBookkeepingAccess.roleGroup === "agency_property"
                      ? "Record Fee"
                      : "Record Rent"}
                  </Link>
                  <Link
                    to="/bookkeeping?tab=add_expense"
                    className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 text-black font-black text-xs border border-black flex items-center gap-1.5 transition"
                  >
                    <Plus className="w-4 h-4" /> Log Expense
                  </Link>
                  <Link
                    to="/bookkeeping"
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-xs border border-black flex items-center gap-1.5 transition"
                  >
                    <Calculator className="w-4 h-4" /> Open Bookkeeping
                  </Link>
                </div>
              </div>
            )}

          {/* Landlord Pro Subscription Banner */}
          <div className="p-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl border border-black shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-400/10 border border-amber-400/20 flex items-center justify-center shrink-0 mt-0.5">
                <Zap className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-extrabold text-sm tracking-wide text-white">Landlord Pro Membership</h3>
                  {isLandlordProActive ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] font-black uppercase tracking-wider">
                      Active
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300 border border-amber-400/30 text-[10px] font-black uppercase tracking-wider">
                      £{landlordProPrice.toFixed(2)} / mo
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  {isLandlordProActive
                    ? landlordCancelAtPeriodEnd
                      ? `Your subscription will cancel on ${landlordCurrentPeriodEnd ? new Date(landlordCurrentPeriodEnd).toLocaleDateString('en-GB') : 'end of cycle'}. You retain full Pro access.`
                      : `Auto-renews on ${landlordCurrentPeriodEnd ? new Date(landlordCurrentPeriodEnd).toLocaleDateString('en-GB') : 'next cycle'}. Multi-property digital twins, CP12 & EICR alerts & bulk trade dispatch enabled.`
                    : "Automate CP12 Gas & EICR alerts, receive tenant repair reports directly on WhatsApp, and bulk dispatch 1-tap trades."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isLandlordProActive ? (
                <button
                  onClick={() => navigate("/billing")}
                  className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white font-extrabold text-xs rounded-xl border border-white/20 transition flex items-center gap-1.5"
                >
                  Manage Membership
                </button>
              ) : (
                <button
                  onClick={async () => {
                    if (!user) return;
                    try {
                      const token = await user.getIdToken();
                      if (!token) throw new Error("Your sign-in session has expired. Please sign in again.");
                      const response = await fetch("/api/create-checkout-session", {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          Authorization: `Bearer ${token}`,
                          "Idempotency-Key": crypto.randomUUID()
                        },
                        body: JSON.stringify({
                          userId: user.uid,
                          priceId: "price_landlord",
                          tierName: "Premium Landlord",
                          price_data: {
                            currency: 'gbp',
                            unit_amount: Math.round(landlordProPrice * 100),
                            product_data: {
                              name: 'Landlord Pro Portfolio Membership',
                              description: 'Multi-property passport digital twins, automated CP12/EICR compliance alerts & bulk trade dispatch'
                            },
                            recurring: { interval: 'month' }
                          },
                          mode: 'subscription',
                          metadata: {
                            tier: 'landlord',
                            tierName: 'Premium Landlord',
                            subscriptionType: 'landlord'
                          },
                          successUrl: `${window.location.origin}/portfolio?subscription_success=true`,
                          cancelUrl: `${window.location.origin}/portfolio`
                        })
                      });
                      const data = await response.json();
                      if (data.url) {
                        window.location.href = data.url;
                      } else {
                        toast.error(data.error || "Failed to start checkout session");
                      }
                    } catch (e: any) {
                      console.error(e);
                      toast.error("Failed to initiate Landlord Pro upgrade");
                    }
                  }}
                  className="px-4 py-2.5 bg-amber-400 hover:bg-amber-300 text-slate-900 font-black text-xs uppercase tracking-wider rounded-xl shadow-md transition flex items-center gap-1.5"
                >
                  Upgrade to Landlord Pro (£{landlordProPrice.toFixed(2)}/mo)
                </button>
              )}
            </div>
          </div>

          {/* Portfolio Compliance Summary Banner */}
          {properties.length > 0 && (
            <div className="p-4 bg-slate-900 text-white rounded-2xl border border-black shadow-md grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="flex items-center gap-3 p-3 bg-white/5 rounded-xl border border-white/10">
                <Building2 className="w-6 h-6 text-blue-400 shrink-0" />
                <div>
                  <p className="text-[10px] font-extrabold uppercase text-slate-400">Total Portfolio Properties</p>
                  <p className="text-lg font-black text-white">{properties.length} Properties</p>
                </div>
              </div>

              <div className="flex items-center gap-3 p-3 bg-white/5 rounded-xl border border-white/10">
                {expiringCp12Count > 0 ? (
                  <ShieldAlert className="w-6 h-6 text-amber-400 shrink-0" />
                ) : (
                  <ShieldCheck className="w-6 h-6 text-emerald-400 shrink-0" />
                )}
                <div>
                  <p className="text-[10px] font-extrabold uppercase text-slate-400">CP12 Gas Compliance</p>
                  <p className="text-lg font-black text-white">
                    {expiringCp12Count > 0 ? `${expiringCp12Count} Due / Expired` : "100% Compliant"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 p-3 bg-white/5 rounded-xl border border-white/10">
                {expiringEicrCount > 0 ? (
                  <ShieldAlert className="w-6 h-6 text-amber-400 shrink-0" />
                ) : (
                  <ShieldCheck className="w-6 h-6 text-purple-400 shrink-0" />
                )}
                <div>
                  <p className="text-[10px] font-extrabold uppercase text-slate-400">EICR Electrical</p>
                  <p className="text-lg font-black text-white">
                    {expiringEicrCount > 0 ? `${expiringEicrCount} Due / Expired` : "100% Compliant"}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Open Tenant Repair Reports Inbox (destination for /portfolio tenant issue notifications) */}
          {portfolioTenantIssues.filter((i) => String(i.status || "open").toLowerCase() !== "resolved").length > 0 && (
            <div className="bg-white rounded-2xl border border-black p-4 sm:p-5 shadow-sm space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="p-2 rounded-xl bg-red-50 border border-black text-red-700">
                    <Users className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-black">Open Tenant Repair Reports</h3>
                    <p className="text-xs text-slate-600">
                      Incoming issues submitted via your Tenant Repair Portal links.
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-red-600 text-white text-xs font-black">
                  {portfolioTenantIssues.filter((i) => String(i.status || "open").toLowerCase() !== "resolved").length} Active
                </span>
              </div>
              <div className="space-y-2">
                {portfolioTenantIssues
                  .filter((i) => String(i.status || "open").toLowerCase() !== "resolved")
                  .slice(0, 6)
                  .map((issue) => {
                    const matchedProp = properties.find((p) => p.id === issue.propertyId);
                    const status = String(issue.status || "open").toLowerCase();
                    return (
                      <div key={issue.id} className="p-3 bg-slate-50 rounded-xl border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-slate-900 text-white">
                              {issue.urgency || "urgent"}
                            </span>
                            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded border border-black bg-white text-black">
                              {status}
                            </span>
                            <span className="text-xs font-bold text-slate-600 truncate">
                              {issue.propertyName || matchedProp?.name || "Managed Property"}
                            </span>
                          </div>
                          <p className="text-sm font-black text-black truncate">{issue.title}</p>
                          <p className="text-xs text-slate-700 line-clamp-1">
                            Reported by {issue.tenantName}{issue.flatUnit ? ` (${issue.flatUnit})` : ""} — {issue.description}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {matchedProp && (
                            <button
                              type="button"
                              onClick={() => {
                                setPassportInitialTab("tenant");
                                setPassportPropertyModal(matchedProp);
                              }}
                              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-black rounded-xl border border-black transition"
                            >
                              Open in Passport
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={resolvingTenantIssueId === issue.id}
                            onClick={() => handleMarkPortfolioIssueResolved(issue.id)}
                            className="px-3 py-1.5 bg-white hover:bg-slate-100 text-black text-xs font-extrabold rounded-xl border border-black transition"
                          >
                            {resolvingTenantIssueId === issue.id ? "Saving..." : "Mark Resolved"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          <div className="relative flex gap-2 sm:gap-3 items-center">
            <div className="relative flex-1">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
              <input 
                type="text" 
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, address or postcode" 
                className="w-full pl-12 pr-4 py-3.5 rounded-xl border border-black bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm shadow-sm"
              />
            </div>
            <button
              onClick={() => setShowClaimPassportModal(true)}
              className="px-3.5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-extrabold text-xs flex items-center gap-1.5 shadow-md active:scale-95 transition shrink-0"
              title="Claim Property Passport from previous owner"
            >
              <KeyRound className="w-4 h-4" />
              <span className="hidden sm:inline">Claim Passport</span>
            </button>
            <button 
              onClick={handleAddNewClick}
              className="w-12 h-12 shrink-0 bg-blue-600 text-white rounded-full flex items-center justify-center shadow-lg hover:bg-blue-700 active:scale-95 transition"
              title="Add New Property"
            >
              <Plus className="w-6 h-6 stroke-2" />
            </button>
          </div>

          <div className="pt-2 pb-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
              {(() => {
                const q = searchQuery.trim().toLowerCase();
                const filteredProperties = q
                  ? properties.filter((p) =>
                      [p.name, p.address?.line1, p.address?.postcode, p.postcode, p.city, p.propertyType]
                        .filter(Boolean)
                        .some((v) => String(v).toLowerCase().includes(q))
                    )
                  : properties;

                if (properties.length === 0) {
                  return (
                    <div className="col-span-full text-center py-8 text-slate-500 text-sm bg-white rounded-xl shadow-sm border border-black">
                      No properties / sites added yet. Click + to add your first property / site.
                    </div>
                  );
                }
                if (filteredProperties.length === 0) {
                  return (
                    <div className="col-span-full text-center py-8 text-slate-500 text-sm bg-white rounded-xl shadow-sm border border-black">
                      No properties match &ldquo;{searchQuery}&rdquo;.
                    </div>
                  );
                }
                return filteredProperties.map(property => {
                const isSelected = selectedPropertyIds.includes(property.id);
                return (
                <div key={property.id} className={cn("flex relative flex-col justify-start p-3 rounded-xl border transition cursor-pointer group shadow-sm bg-white", isSelected ? "border-black ring-1 ring-black bg-white" : "border-black hover:bg-slate-50")} onClick={() => toggleProperty(property.id)}>
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-lg bg-blue-50 flex items-center justify-center shrink-0 border border-blue-100">
                      {property.propertyType === "commercial" ? (
                        <Briefcase className="w-5 h-5 text-blue-600" strokeWidth={1.5} />
                      ) : property.propertyType === "apartment" ? (
                        <Building2 className="w-5 h-5 text-blue-600" strokeWidth={1.5} />
                      ) : property.propertyType === "retail" ? (
                        <Store className="w-5 h-5 text-blue-600" strokeWidth={1.5} />
                      ) : (
                        <Home className="w-5 h-5 text-blue-600" strokeWidth={1.5} />
                      )}
                    </div>
                    <div className="flex flex-col flex-1 min-w-0 pt-0.5">
                      <div className="flex items-center flex-wrap gap-2 mb-1 pr-6">
                        <h3 onClick={(e) => { e.stopPropagation(); setSelectedProperty(property); }} className="font-bold hover:underline text-slate-900 text-base leading-tight truncate">{property.name || "Unnamed Property"}</h3>
                        <span onClick={(e) => { e.stopPropagation(); setSelectedProperty(property); }} className={cn("text-[9px] hover:underline font-black uppercase tracking-wider px-1.5 py-0.5 rounded leading-none border shrink-0", property.occupancy === "vacant" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-green-50 text-green-700 border-green-200")}>
                          {property.occupancy === 'vacant' ? 'Vacant' : 'Occupied'}
                        </span>
                        {property.transferStatus === "pending" && (
                          <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded leading-none border bg-purple-50 text-purple-700 border-purple-300 flex items-center gap-1 shrink-0">
                            <KeyRound className="w-2.5 h-2.5" /> Transfer Active
                          </span>
                        )}
                      </div>
                      {property.address?.line1 && (
                        <div onClick={(e) => { e.stopPropagation(); setSelectedProperty(property); }} className="text-[12px] hover:underline text-black font-medium break-words whitespace-normal leading-snug line-clamp-2 pr-6">
                          {property.address.line1}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="absolute top-2 right-2 flex flex-col items-center justify-start gap-1">
                    <div className={cn("w-5 h-5 rounded-full border flex items-center justify-center transition-colors shrink-0 mx-auto mt-0.5", isSelected ? "border-white/20 bg-black shadow-sm" : "border-black/30 bg-white")}>
                      {isSelected && <div className="w-2 h-2 rounded-full bg-white shadow-[0_0_0_1px_black]" />}
                    </div>
                  </div>
                  <div className="flex items-center justify-between mt-2 pt-2 border-t border-black/10 gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setPassportInitialTab("passport");
                          setPassportPropertyModal(property);
                        }}
                        className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg text-[11px] font-black uppercase tracking-wider border border-blue-200 flex items-center gap-1 transition"
                      >
                        <FileText className="w-3.5 h-3.5" /> Passport
                      </button>

                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setQrGeneratorProperty(property);
                        }}
                        className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg text-[11px] font-black uppercase tracking-wider border border-amber-200 flex items-center gap-1 transition"
                        title="Generate Estate Agent Handover QR Tag & Move-In Pack"
                      >
                        <KeyRound className="w-3.5 h-3.5" /> Move-In QR
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="relative">
                        {deletingId === property.id && (
                          <div className="absolute top-full mt-2 right-0 w-32 bg-slate-900 text-white text-[12px] p-2 rounded-xl text-center shadow-lg border border-white/20 z-10" onClick={e => e.stopPropagation()}>
                            <p className="mb-2">Delete property?</p>
                            <div className="flex gap-2">
                              <button 
                                onClick={(e) => { e.stopPropagation(); setDeletingId(null); }}
                                className="flex-1 py-1 bg-slate-700 hover:bg-slate-600 rounded-lg transition"
                              >
                                No
                              </button>
                              <button 
                                onClick={(e) => { e.stopPropagation(); handleDeleteProperty(property.id); }}
                                className="flex-1 py-1 bg-red-500 hover:bg-red-600 rounded-lg transition"
                              >
                                Yes
                              </button>
                            </div>
                            <div className="absolute -top-1 right-2 w-2 h-2 bg-slate-900 rotate-45 border-t border-l border-white/20"></div>
                          </div>
                        )}
                        <button 
                          onClick={(e) => { e.stopPropagation(); setDeletingId(property.id); }}
                          className="text-red-500 hover:bg-red-50 rounded p-1.5 transition flex items-center gap-1 text-[11px] font-bold uppercase"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <button 
                        onClick={(e) => { e.stopPropagation(); handleEditClick(property); }}
                        className="text-slate-500 hover:bg-slate-50 hover:text-blue-600 rounded p-1.5 transition flex items-center gap-1 text-[11px] font-bold uppercase"
                      >
                        <Edit className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
                );
              });
              })()}
            </div>

            <div className="mt-8 flex justify-end sticky bottom-6 z-20">
              <button
                 onClick={handleNext}
                 disabled={selectedPropertyIds.length === 0}
                 className={cn(
                   "px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition shadow-xl",
                   selectedPropertyIds.length > 0
                     ? "bg-black text-white hover:bg-slate-800 border border-white/20" 
                     : "bg-slate-200 text-slate-400 cursor-not-allowed"
                 )}
              >
                 Post Job Request <Briefcase className="w-4 h-4 ml-1" />
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="fixed inset-0 z-[120] bg-slate-50 flex flex-col sm:p-4">
          <div className="bg-white flex-1 sm:rounded-3xl sm:max-w-md sm:mx-auto w-full sm:shadow-xl flex flex-col h-full overflow-hidden relative">
            
            {/* Header */}
            <div className="px-4 py-4 flex items-center justify-between border-b border-black bg-white shrink-0">
              <button 
                onClick={() => {
                  if (step > 1) {
                    setStep(step - 1);
                  } else {
                    setIsAdding(false);
                    setEditingPropertyId(null);
                  }
                }} 
                className="p-2 -ml-2 text-slate-900 hover:bg-slate-100 rounded-full transition"
              >
                <ArrowLeft className="w-6 h-6" />
              </button>
              <h2 className="text-lg font-semibold text-slate-900">{editingPropertyId ? 'Edit Property / Site' : 'Add Property / Site'}</h2>
              <div className="w-10" /> {/* Spacer for centering */}
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col">
              {/* Progress Bar */}
              <div className="px-6 pt-6 pb-2 shrink-0">
                <div className="flex gap-2">
                  {[1, 2, 3].map((s) => (
                    <div key={s} className={cn("h-1 flex-1 rounded-full", s <= step ? "bg-slate-600" : "bg-slate-200")} />
                  ))}
                </div>
                <div className="text-center text-sm font-medium text-slate-500 mt-2">
                  Step {step} of 3
                </div>
              </div>

              {/* Form Content */}
              <form id="add-property-form" onSubmit={handleFormSubmit} className="p-6 space-y-6 flex-1">
                
                {step === 1 && (
                  <>
                    <div className="space-y-1.5">
                      <label className="block text-[15px] font-medium text-slate-900">Property / Site Name</label>
                      <input 
                        type="text" 
                        value={propertyName}
                        onChange={e => setPropertyName(e.target.value)}
                        required
                        placeholder="e.g., Sunrise Apartments or Acme Corp Site"
                        className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px]"
                      />
                    </div>
                    
                    <div className="space-y-1.5">
                      <div className="flex justify-between items-center">
                        <label className="block text-[15px] font-medium text-slate-900">Full Address</label>
                        <button
                          type="button"
                          onClick={handleLocateAddress}
                          disabled={locatingAddress}
                          className="text-[13px] font-medium text-blue-600 flex items-center gap-1 hover:text-blue-800 transition"
                        >
                          <MapPin className="w-3.5 h-3.5" /> {locatingAddress ? "Verifying..." : "Verify Postcode"}
                        </button>
                      </div>
                      <input 
                        type="text" 
                        value={addressLine1}
                        onChange={e => {
                          const val = e.target.value;
                          setAddressLine1(val);
                          // Auto extract postcode if user pasted a full address containing a postcode
                          const match = val.match(/\b([A-Z]{1,2}[0-9][A-Z0-9]?\s*[0-9][A-Z]{2})\b/i);
                          if (match && !postcode) {
                            setPostcode(match[1].toUpperCase());
                            lookupPostcode(match[1]).then(data => {
                              if (data && data.city) setCity(data.city);
                            });
                          }
                        }}
                        required
                        placeholder="e.g. 12 High Street"
                        className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px]"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="block text-[15px] font-medium text-slate-900">Postcode <span className="text-red-500">*</span></label>
                        <input 
                          type="text" 
                          value={postcode}
                          onChange={async (e) => {
                            const val = e.target.value.toUpperCase();
                            setPostcode(val);
                            if (val.length >= 3) {
                              const data = await lookupPostcode(val);
                              if (data && data.city) {
                                setCity(data.city);
                              }
                            }
                          }}
                          required
                          placeholder="e.g. HD5 9BW"
                          className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px] uppercase font-bold"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-[15px] font-medium text-slate-900">City / Town</label>
                        <input 
                          type="text" 
                          value={city}
                          onChange={e => setCity(e.target.value)}
                          placeholder="e.g. Huddersfield"
                          className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px]"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[15px] font-medium text-slate-900">Property / Site Type</label>
                      <div className="flex p-1 bg-white border border-black rounded-xl text-[14px]">
                        {["Commercial", "Residential", "Industrial", "Retail", "Other"].map(type => {
                          const value = type.toLowerCase();
                          const isActive = propertyType === value;
                          return (
                            <button
                              key={value}
                              type="button"
                              onClick={() => setPropertyType(value)}
                              className={cn(
                                "flex-1 py-1.5 px-2 rounded-lg font-medium transition duration-200",
                                isActive ? "bg-black text-white shadow-sm" : "text-slate-600 hover:bg-slate-50"
                              )}
                            >
                              {type}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-3 pt-2">
                       <h3 className="text-[16px] font-bold text-slate-900">Details (Optional)</h3>
                       <input 
                         type="number" 
                         min="1"
                         value={totalAreaSqFt}
                         onChange={(e) => setTotalAreaSqFt(e.target.value)}
                         placeholder="Total Area (sq ft)" 
                         className="w-full px-4 py-3 rounded-xl border border-black bg-white shadow-sm placeholder:text-slate-400 text-[15px]" 
                       />
                       <input 
                         type="number" 
                         min="1"
                         step="1"
                         value={unitCount}
                         onChange={(e) => setUnitCount(e.target.value)}
                         placeholder="Number of Units" 
                         className="w-full px-4 py-3 rounded-xl border border-black bg-white shadow-sm placeholder:text-slate-400 text-[15px]" 
                       />
                    </div>
                    
                    <div className="space-y-3">
                      <label className="w-full mt-2 border border-black rounded-xl py-6 px-4 flex flex-col items-center justify-center text-slate-700 hover:bg-slate-50 transition bg-white shadow-sm cursor-pointer">
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={handlePhotoFilesChange}
                          className="sr-only"
                        />
                        <Camera className="w-8 h-8 text-slate-500 mb-2" strokeWidth={1.5} />
                        <span className="font-semibold text-black">Upload Photos</span>
                        <p className="text-xs text-slate-600 mt-0.5">Up to 8 photos (auto-compressed)</p>
                      </label>

                      {photos.length > 0 && (
                        <div className="grid grid-cols-4 gap-2">
                          {photos.map((photoUrl, idx) => (
                            <div key={idx} className="relative rounded-xl overflow-hidden border border-black aspect-square bg-slate-100">
                              <img src={photoUrl} alt={`Property preview ${idx + 1}`} className="w-full h-full object-cover" />
                              <button
                                type="button"
                                onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                                aria-label={`Remove photo ${idx + 1}`}
                                className="absolute top-1 right-1 bg-black/80 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-md hover:bg-red-600"
                              >
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {step === 2 && (
                  <div className="space-y-5">
                    <h3 className="text-[18px] font-bold text-slate-900">Contact & Management</h3>
                    <p className="text-[15px] text-slate-600 mb-4">Who should tradespeople contact regarding this property?</p>
                    
                    <div className="space-y-1.5">
                      <label className="block text-[15px] font-medium text-slate-900">Contact Name</label>
                      <input 
                        type="text" 
                        value={contactName}
                        onChange={e => setContactName(e.target.value)}
                        required
                        placeholder="e.g., Jane Doe"
                        className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px]"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[15px] font-medium text-slate-900">Contact Phone</label>
                      <input 
                        type="text" 
                        value={contactPhone}
                        onChange={e => setContactPhone(e.target.value)}
                        required
                        placeholder="e.g., 07123 456789"
                        className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px]"
                      />
                    </div>
                  </div>
                )}

                {step === 3 && (
                  <div className="space-y-5">
                    <h3 className="text-[18px] font-bold text-slate-900">Access & Instructions</h3>
                    <p className="text-[15px] text-slate-600 mb-4">Provide any instructions for access or parking.</p>
                    
                    <div className="space-y-1.5">
                      <label className="block text-[15px] font-medium text-slate-900">Access Instructions (Optional)</label>
                      <textarea 
                        value={accessInstructions}
                        onChange={e => setAccessInstructions(e.target.value)}
                        rows={4}
                        placeholder="e.g., Lockbox code is 1234, or pick up keys from front desk..."
                        className="w-full px-4 py-3 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-sm placeholder:text-slate-400 text-[15px]"
                      />
                    </div>
                  </div>
                )}

              </form>
            </div>

            {/* Static Footer */}
            <div className="p-4 bg-white border-t border-black flex gap-3 shrink-0 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
              <button 
                type="button" 
                onClick={() => setIsAdding(false)} 
                className="flex-[0.4] py-3.5 font-semibold text-slate-500 hover:bg-slate-50 rounded-full transition"
              >
                Cancel
              </button>
              <button 
                type="submit" 
                form="add-property-form"
                disabled={savingProperty}
                className="flex-1 py-3.5 font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 active:bg-blue-800 rounded-full shadow-sm transition flex justify-center items-center gap-2"
              >
                {step < 3 ? "Next Step" : savingProperty ? "Saving..." : (editingPropertyId ? "Save Changes" : "Add Property / Site")}
              </button>
            </div>

          </div>
        </div>
      )}

      {passportPropertyModal && (
        <PropertyPassportModal
          property={passportPropertyModal}
          initialTab={passportInitialTab}
          onClose={() => setPassportPropertyModal(null)}
        />
      )}

      {showClaimPassportModal && (
        <ClaimPropertyPassportModal
          onClose={() => setShowClaimPassportModal(false)}
          onSuccess={(propertyId) => {
            setShowClaimPassportModal(false);
          }}
        />
      )}

      {qrGeneratorProperty && (
        <EstateAgentQRGeneratorModal
          initialProperty={qrGeneratorProperty}
          onClose={() => setQrGeneratorProperty(null)}
        />
      )}
    </div>
  );
}
