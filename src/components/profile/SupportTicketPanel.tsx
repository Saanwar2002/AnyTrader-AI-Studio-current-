import React, { useEffect, useState } from "react";
import {
  addDoc,
  collection,
  db,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
} from "@/src/firebase";
import { Loader2, Send, Ticket, CheckCircle2, Clock, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import {
  MAX_SUPPORT_MESSAGE_LENGTH,
  MAX_SUPPORT_SUBJECT_LENGTH,
  SUPPORT_TICKET_CATEGORIES,
  type SupportTicketCategory,
  validateAndBuildSupportTicketPayload,
} from "@/src/lib/profileUtilitiesHelpers";

interface SupportTicketPanelProps {
  user: any;
  profile: any;
}

function getTicketTimestampMs(raw: any): number {
  if (!raw) return 0;
  if (typeof raw?.toMillis === "function") return raw.toMillis();
  if (typeof raw?.seconds === "number") return raw.seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

export const SupportTicketPanel: React.FC<SupportTicketPanelProps> = ({ user, profile }) => {
  const [category, setCategory] = useState<SupportTicketCategory>("account_profile");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [jobId, setJobId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [tickets, setTickets] = useState<any[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.uid) {
      setTickets([]);
      setLoadingTickets(false);
      return;
    }

    setLoadingTickets(true);
    setTicketsError(null);
    const q = query(
      collection(db, "support_tickets"),
      where("userId", "==", user.uid),
      limit(20)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort(
            (a: any, b: any) =>
              getTicketTimestampMs(b.createdAt ?? b.createdAtIso) -
              getTicketTimestampMs(a.createdAt ?? a.createdAtIso)
          );
        setTickets(list);
        setLoadingTickets(false);
      },
      (err) => {
        console.error("Error loading support tickets:", err);
        setTicketsError("Could not load your previous support tickets.");
        setLoadingTickets(false);
      }
    );

    return () => unsubscribe();
  }, [user?.uid]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateAndBuildSupportTicketPayload(
      { category, subject, message, jobId },
      {
        uid: user?.uid || "",
        email: user?.email || profile?.email || null,
        name: profile?.businessName || profile?.name || user?.displayName || "AnyTrader User",
        role: profile?.role || "user",
      }
    );

    if (!validation.valid || !validation.payload) {
      const msg = validation.error || "Please check your support ticket details.";
      setFormError(msg);
      toast.error(msg);
      return;
    }

    setSubmitting(true);
    try {
      await addDoc(collection(db, "support_tickets"), {
        ...validation.payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setSubject("");
      setMessage("");
      setJobId("");
      setCategory("account_profile");
      toast.success("Support ticket submitted! Our UK team will respond shortly.");
    } catch (err: any) {
      console.error("Error submitting support ticket:", err);
      const msg = err?.message || "Unable to submit support ticket right now.";
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pt-3 border-t border-black/15 space-y-4">
      <div className="flex items-center gap-2">
        <Ticket className="w-4 h-4 text-blue-700 shrink-0" />
        <h5 className="text-xs font-black text-black uppercase tracking-wider">
          Submit a Support Ticket
        </h5>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="support-ticket-category"
              className="block text-[10px] font-black text-black uppercase mb-1"
            >
              Topic
            </label>
            <select
              id="support-ticket-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
              className="w-full px-3 py-2 bg-slate-50 border border-black rounded-xl text-xs font-bold text-black cursor-pointer"
            >
              {SUPPORT_TICKET_CATEGORIES.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="support-ticket-job-id"
              className="block text-[10px] font-black text-black uppercase mb-1"
            >
              Related Job ID (Optional)
            </label>
            <input
              id="support-ticket-job-id"
              type="text"
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              maxLength={80}
              placeholder="e.g. job_abc123"
              className="w-full px-3 py-2 bg-slate-50 border border-black rounded-xl text-xs font-medium text-black placeholder:text-black/45"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="support-ticket-subject"
            className="block text-[10px] font-black text-black uppercase mb-1"
          >
            Subject
          </label>
          <input
            id="support-ticket-subject"
            type="text"
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
              if (formError) setFormError(null);
            }}
            maxLength={MAX_SUPPORT_SUBJECT_LENGTH}
            placeholder="Brief summary of how we can help"
            required
            className="w-full px-3 py-2 bg-slate-50 border border-black rounded-xl text-xs font-medium text-black placeholder:text-black/45"
          />
        </div>

        <div>
          <label
            htmlFor="support-ticket-message"
            className="block text-[10px] font-black text-black uppercase mb-1"
          >
            Details ({message.length}/{MAX_SUPPORT_MESSAGE_LENGTH})
          </label>
          <textarea
            id="support-ticket-message"
            rows={3}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              if (formError) setFormError(null);
            }}
            maxLength={MAX_SUPPORT_MESSAGE_LENGTH}
            placeholder="Include dates, screenshots context, or steps to reproduce..."
            required
            className="w-full px-3 py-2 bg-slate-50 border border-black rounded-xl text-xs font-medium text-black placeholder:text-black/45 resize-y"
          />
        </div>

        {formError && (
          <div
            role="alert"
            className="p-2.5 bg-red-50 border border-black rounded-xl text-xs font-bold text-red-900 flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-red-700" />
            <span>{formError}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full sm:w-auto px-4 py-2.5 bg-black hover:bg-slate-800 text-white text-xs font-black rounded-xl border border-black inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
        >
          {submitting ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
          <span>{submitting ? "Submitting..." : "Submit Support Ticket"}</span>
        </button>
      </form>

      {/* Recent Tickets */}
      <div className="space-y-2 pt-2 border-t border-black/10">
        <p className="text-[10px] font-black text-black uppercase tracking-wider">
          Your Recent Tickets ({tickets.length})
        </p>

        {loadingTickets ? (
          <div className="flex items-center gap-2 text-xs text-black py-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading your support tickets...</span>
          </div>
        ) : ticketsError ? (
          <p className="text-xs font-bold text-red-800">{ticketsError}</p>
        ) : tickets.length === 0 ? (
          <p className="text-xs text-black font-medium">
            You have no open or past support tickets yet.
          </p>
        ) : (
          <div className="space-y-2">
            {tickets.slice(0, 5).map((ticket) => {
              const statusLower = String(ticket.status || "open").toLowerCase();
              const isResolved = statusLower === "resolved" || statusLower === "closed";
              const categoryLabel =
                SUPPORT_TICKET_CATEGORIES.find((c) => c.id === ticket.category)?.label ||
                ticket.category ||
                "General";
              return (
                <div
                  key={ticket.id}
                  className="p-3 bg-slate-50 rounded-xl border border-black space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-black text-black truncate">
                      {ticket.subject || "Support Request"}
                    </p>
                    <span
                      className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-lg border border-black shrink-0 inline-flex items-center gap-1 ${
                        isResolved ? "bg-emerald-100 text-black" : "bg-amber-100 text-black"
                      }`}
                    >
                      {isResolved ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                      ) : (
                        <Clock className="w-3 h-3 text-amber-800" />
                      )}
                      {statusLower.replace(/_/g, " ")}
                    </span>
                  </div>
                  <p className="text-[11px] text-black line-clamp-2">{ticket.message}</p>
                  <p className="text-[10px] font-bold text-black/75">
                    {categoryLabel}
                    {ticket.jobId ? ` • Job ${ticket.jobId}` : ""}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
