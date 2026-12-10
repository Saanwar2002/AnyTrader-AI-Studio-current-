import React from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Building2 } from "lucide-react";

export default function CorporatePortal() {
  const navigate = useNavigate();

  return (
    <div className="max-w-3xl mx-auto p-6 sm:p-10">
      <div className="bg-white border border-black rounded-2xl p-8 space-y-5">
        <div className="w-12 h-12 rounded-xl bg-slate-100 border border-black flex items-center justify-center">
          <Building2 className="w-6 h-6 text-black" />
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-black text-black tracking-tight">
            AnyRoller Corporate Fleet Accounts
          </h1>
          <p className="text-sm text-black leading-relaxed">
            Corporate department billing, cost-center vouchers, and managed B2B dispatch are not yet enabled for self-service booking on this environment. Please book rides directly from the standard passenger booking flow or contact support for fleet onboarding.
          </p>
        </div>
        <div className="pt-1">
          <button
            type="button"
            onClick={() => navigate("/book-ride")}
            className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-black text-white text-xs font-black uppercase tracking-wider border border-black hover:bg-slate-900 active:scale-[0.98] transition-all"
          >
            Return to Book a Ride
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
