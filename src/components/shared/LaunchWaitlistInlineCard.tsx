import React, { useState } from "react";
import { Mail, CheckCircle2, Loader2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/src/firebase";

interface LaunchWaitlistInlineCardProps {
  postcode: string;
  role: "homeowner" | "tradesperson" | "business" | "driver" | "passenger";
  portal: "anytrader" | "anyroller";
  defaultEmail?: string;
  defaultName?: string;
  customMessage?: string;
  className?: string;
}

export const LaunchWaitlistInlineCard: React.FC<LaunchWaitlistInlineCardProps> = ({
  postcode,
  role,
  portal,
  defaultEmail = "",
  defaultName = "",
  customMessage,
  className = "",
}) => {
  const [email, setEmail] = useState(defaultEmail);
  const [name, setName] = useState(defaultName);
  const [submitting, setSubmitting] = useState(false);
  const [joined, setJoined] = useState(false);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      toast.error("Please enter a valid email address so we can notify you.");
      return;
    }
    if (!postcode.trim()) {
      toast.error("Please enter your UK postcode first.");
      return;
    }

    setSubmitting(true);
    try {
      const token = await auth.currentUser?.getIdToken().catch(() => null);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch("/api/launch/waitlist", {
        method: "POST",
        headers,
        body: JSON.stringify({
          email: trimmedEmail,
          name: name.trim() || undefined,
          postcode: postcode.trim().toUpperCase(),
          role,
          portal,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Could not join the launch waitlist.");
      }
      setJoined(true);
      toast.success(`You're on the waitlist! We'll email ${trimmedEmail} as soon as ${postcode.toUpperCase()} opens.`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to join the waitlist.");
    } finally {
      setSubmitting(false);
    }
  };

  if (joined) {
    return (
      <div className={`p-4 rounded-xl border border-black bg-emerald-50 text-black space-y-1.5 ${className}`}>
        <div className="flex items-center gap-2 text-xs font-black uppercase">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          You're on the Launch Waitlist
        </div>
        <p className="text-xs text-black/80 leading-relaxed">
          We've saved <span className="font-bold">{email}</span> for postcode{" "}
          <span className="font-mono font-black">{postcode.toUpperCase()}</span>. You'll receive an email the day{" "}
          {portal === "anyroller" ? "AnyRoller" : "AnyTrader"} opens in your area.
        </p>
      </div>
    );
  }

  return (
    <div className={`p-4 rounded-xl border border-black bg-amber-50 text-black space-y-3 ${className}`}>
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs font-black uppercase text-black">
          <MapPin className="w-4 h-4 text-amber-700 shrink-0" />
          Not Open in {postcode ? postcode.toUpperCase() : "Your Area"} Yet — Get Notified First
        </div>
        <p className="text-xs text-black/80 leading-relaxed">
          {customMessage ||
            `We are launching ${portal === "anyroller" ? "AnyRoller" : "AnyTrader"} area by area. Leave your email below and we'll notify you as soon as ${postcode ? postcode.toUpperCase() : "your postcode"} opens.`}
        </p>
      </div>

      <form onSubmit={handleJoin} className="space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Your email address"
            className="w-full px-3 py-2 rounded-lg border border-black bg-white text-xs text-black font-medium"
          />
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name (optional)"
            className="w-full px-3 py-2 rounded-lg border border-black bg-white text-xs text-black font-medium"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full sm:w-auto px-4 py-2 rounded-lg border border-black bg-black text-white text-xs font-black uppercase hover:bg-slate-800 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
        >
          {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
          Notify Me When My Area Opens
        </button>
      </form>
    </div>
  );
};

export default LaunchWaitlistInlineCard;
