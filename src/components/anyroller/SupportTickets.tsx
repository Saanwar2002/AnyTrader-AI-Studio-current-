import React, { useState, useEffect, useMemo } from "react";
import { collection, onSnapshot, query, orderBy, limit, doc, updateDoc, serverTimestamp } from "firebase/firestore";
import { db } from "../../firebase";
import {
  Ticket,
  Search,
  Clock,
  CheckCircle2,
  AlertCircle,
  Activity,
  User,
  Car,
} from "lucide-react";
import { toast } from "sonner";
import { useAdminCapabilities } from "../../lib/adminCapabilities";

type TicketFilter = "all" | "open" | "investigating" | "resolved";

function formatTicketTime(val: any): string {
  if (!val) return "Just now";
  try {
    const d =
      typeof val?.toDate === "function"
        ? val.toDate()
        : typeof val?._seconds === "number"
          ? new Date(val._seconds * 1000)
          : new Date(val);
    if (Number.isNaN(d.getTime())) return "Just now";
    return d.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "Just now";
  }
}

export default function SupportTickets() {
  const { canMutate, isReadOnly } = useAdminCapabilities();
  const [tickets, setTickets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<TicketFilter>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  useEffect(() => {
    const q = query(collection(db, "support_tickets"), orderBy("createdAt", "desc"), limit(50));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        setTickets(list);
        setLoading(false);
      },
      (err) => {
        console.error("[SupportTickets] listener error:", err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const filteredTickets = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return tickets.filter((t) => {
      const status = String(t.status || "open").toLowerCase();
      if (filter !== "all" && status !== filter) return false;
      if (!q) return true;
      return (
        String(t.subject || "").toLowerCase().includes(q) ||
        String(t.description || t.message || "").toLowerCase().includes(q) ||
        String(t.userName || t.reporterName || t.email || "").toLowerCase().includes(q) ||
        String(t.rideId || "").toLowerCase().includes(q) ||
        String(t.id || "").toLowerCase().includes(q)
      );
    });
  }, [tickets, filter, searchTerm]);

  const handleUpdateTicket = async (ticketId: string, nextStatus: "open" | "investigating" | "resolved") => {
    if (!canMutate) {
      toast.error("Read-only admin cannot modify support tickets.");
      return;
    }
    setUpdatingId(ticketId);
    try {
      const patch: Record<string, any> = {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      };
      if (notesDraft[ticketId] !== undefined) {
        patch.adminNotes = notesDraft[ticketId].trim().slice(0, 1000);
      }
      if (nextStatus === "resolved") {
        patch.resolvedAt = serverTimestamp();
      }
      await updateDoc(doc(db, "support_tickets", ticketId), patch);
      toast.success(`Ticket updated to ${nextStatus}.`);
    } catch (err: any) {
      console.error("[SupportTickets] update error:", err);
      toast.error(err?.message || "Failed to update support ticket.");
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6 pb-32">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl lg:text-3xl font-black text-black tracking-tight flex items-center gap-3">
            <Ticket className="w-8 h-8 text-black" />
            Support Tickets & Safety Reports
          </h1>
          <p className="text-slate-600 text-sm mt-1">
            Live rider safety reports, lost-item requests, and driver support tickets.
          </p>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search tickets, rides, users..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10 pr-4 py-2 bg-white border border-black rounded-xl text-sm text-black focus:outline-none w-full sm:w-64 shadow-sm"
          />
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 flex-wrap">
        {(["all", "open", "investigating", "resolved"] as TicketFilter[]).map((tab) => {
          const count =
            tab === "all"
              ? tickets.length
              : tickets.filter((t) => String(t.status || "open").toLowerCase() === tab).length;
          return (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase border border-black transition-colors ${
                filter === tab ? "bg-black text-white" : "bg-white text-black hover:bg-slate-100"
              }`}
            >
              {tab} ({count})
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="p-12 flex justify-center">
          <Activity className="w-8 h-8 text-black animate-spin" />
        </div>
      ) : filteredTickets.length === 0 ? (
        <div className="bg-white border border-black rounded-xl p-12 text-center space-y-2">
          <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
          <p className="text-base font-bold text-black">No support tickets found</p>
          <p className="text-xs text-slate-600">
            New safety reports and support submissions from Passenger & Driver terminals will appear here live.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredTickets.map((ticket) => {
            const status = String(ticket.status || "open").toLowerCase();
            const priority = String(ticket.priority || "normal").toLowerCase();
            const noteVal =
              notesDraft[ticket.id] !== undefined ? notesDraft[ticket.id] : ticket.adminNotes || "";

            return (
              <div
                key={ticket.id}
                className="bg-white border border-black rounded-xl p-5 shadow-sm space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-200 pb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2 py-0.5 text-[10px] font-black uppercase rounded border border-black ${
                          status === "open"
                            ? "bg-amber-200 text-black"
                            : status === "investigating"
                              ? "bg-blue-100 text-black"
                              : "bg-emerald-100 text-black"
                        }`}
                      >
                        {status}
                      </span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-black uppercase rounded border border-black inline-flex items-center gap-1 ${
                          priority === "high" || priority === "urgent"
                            ? "bg-red-600 text-white"
                            : "bg-slate-100 text-black"
                        }`}
                      >
                        {(priority === "high" || priority === "urgent") && (
                          <AlertCircle className="w-3 h-3" />
                        )}
                        {priority} priority
                      </span>
                      {ticket.category && (
                        <span className="px-2 py-0.5 text-[10px] font-bold uppercase rounded border border-black bg-white text-black">
                          {ticket.category}
                        </span>
                      )}
                    </div>
                    <h3 className="text-base font-black text-black">
                      {ticket.subject || "Safety / Support Report"}
                    </h3>
                    <div className="flex items-center gap-3 text-[11px] text-slate-600 flex-wrap">
                      <span className="inline-flex items-center gap-1">
                        {ticket.userRole === "driver" ? <Car className="w-3 h-3" /> : <User className="w-3 h-3" />}
                        {ticket.userName || ticket.reporterName || ticket.userId || "User"}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatTicketTime(ticket.createdAt)}
                      </span>
                      {ticket.rideId && (
                        <span className="font-mono text-black font-semibold">
                          Ride: {String(ticket.rideId).slice(0, 10)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-black leading-relaxed whitespace-pre-wrap">
                  {ticket.description || ticket.message || "No additional details provided."}
                </p>

                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <textarea
                    rows={2}
                    disabled={!canMutate}
                    value={noteVal}
                    onChange={(e) =>
                      setNotesDraft((prev) => ({ ...prev, [ticket.id]: e.target.value }))
                    }
                    placeholder={isReadOnly ? "Read-only admin: notes locked" : "Add internal resolution note..."}
                    className="w-full px-3 py-2 text-xs text-black bg-white border border-black rounded-lg focus:outline-none disabled:bg-slate-100"
                  />
                  <div className="flex items-center justify-end gap-2 flex-wrap">
                    {status !== "investigating" && status !== "resolved" && (
                      <button
                        onClick={() => handleUpdateTicket(ticket.id, "investigating")}
                        disabled={!canMutate || updatingId === ticket.id}
                        className="px-3 py-1.5 bg-blue-100 text-black border border-black rounded-lg text-xs font-bold hover:bg-blue-200 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {updatingId === ticket.id ? "Saving..." : "Mark Investigating"}
                      </button>
                    )}
                    {status !== "resolved" ? (
                      <button
                        onClick={() => handleUpdateTicket(ticket.id, "resolved")}
                        disabled={!canMutate || updatingId === ticket.id}
                        className="px-3 py-1.5 bg-black text-white border border-black rounded-lg text-xs font-bold hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {updatingId === ticket.id ? "Saving..." : "Mark Resolved"}
                      </button>
                    ) : (
                      <button
                        onClick={() => handleUpdateTicket(ticket.id, "open")}
                        disabled={!canMutate || updatingId === ticket.id}
                        className="px-3 py-1.5 bg-white text-black border border-black rounded-lg text-xs font-bold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Reopen Ticket
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
