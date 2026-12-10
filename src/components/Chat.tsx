import React, { useEffect, useState, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { db, collection, query, orderBy, onSnapshot, addDoc, serverTimestamp, handleFirestoreError, OperationType, updateDoc, doc, getDoc, sendNotification, uploadStorageFile, arrayUnion } from "@/src/firebase";
import { increment } from "firebase/firestore";
import { useAuth } from "./AuthProvider";
import { motion, AnimatePresence } from "motion/react";
import { Send, ChevronLeft, Loader2, User as UserIcon, Briefcase, Image as ImageIcon, X, Mic, Square, Play, Pause, MousePointer2, Trash2, FileText, Download, Maximize2, Paperclip, ShieldAlert, Ban } from "lucide-react";
import { cn } from "@/src/lib/utils";
import { playSound } from "@/src/lib/sound";
import { toast } from "sonner";
import { useDialogA11y } from "@/src/lib/useDialogA11y";
import { sendChatPresenceHeartbeat } from "@/src/lib/pushNotifications";
import { OfflineAlertsCard } from "./shared/OfflineAlertsCard";

export default function Chat() {
  const { conversationId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [messages, setMessages] = useState<any[]>([]);
  const [newMessage, setNewMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [conversation, setConversation] = useState<any>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [showHint, setShowHint] = useState(true);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [activeLightboxImage, setActiveLightboxImage] = useState<string | null>(null);
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>([]);
  const [blockedByUserIds, setBlockedByUserIds] = useState<string[]>([]);
  const [peerProfile, setPeerProfile] = useState<{ name?: string; photoURL?: string } | null>(null);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [safetyAction, setSafetyAction] = useState<"report" | "block" | "report_and_block">("report_and_block");
  const [safetyReason, setSafetyReason] = useState("harassment_or_abuse");
  const [safetyDetails, setSafetyDetails] = useState("");
  const [isSubmittingSafety, setIsSubmittingSafety] = useState(false);
  const safetyDialogRef = useDialogA11y<HTMLDivElement>(showSafetyModal, () => setShowSafetyModal(false));
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isInitialListener = useRef(true);

  // Get metadata from location state (e.g., job title, recipient name)
  const { jobTitle, recipientName } = location.state || {};

  useEffect(() => {
    if (!conversationId) return;

    // Fetch conversation metadata
    const fetchConversation = async () => {
      try {
        const convDoc = await getDoc(doc(db, "conversations", conversationId));
        if (convDoc.exists()) {
          setConversation(convDoc.data());
        }
      } catch (err) {
        console.error("Error fetching conversation:", err);
      }
    };
    fetchConversation();

    const q = query(
      collection(db, "conversations", conversationId, "messages"),
      orderBy("createdAt", "asc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      if (!isInitialListener.current) {
        snapshot.docChanges().forEach(change => {
          if (change.type === 'added') {
            const data = change.doc.data();
            if (data.senderId !== user?.uid) {
              playSound('notification');
            }
          }
        });
      } else {
        isInitialListener.current = false;
      }
      setMessages(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      setLoading(false);
      if (user?.uid && conversationId) {
        updateDoc(doc(db, "conversations", conversationId), {
          [`unreadCounts.${user.uid}`]: 0,
          [`lastReadAt.${user.uid}`]: serverTimestamp(),
        }).catch(() => {});
      }
      // Scroll to bottom
      setTimeout(() => {
        scrollRef.current?.scrollIntoView({ behavior: "smooth" });
      }, 100);
    }, (err) => {
      console.error(err);
      try {
        handleFirestoreError(err, OperationType.LIST, `conversations/${conversationId}/messages`);
      } catch (e: any) {
        setError(e.message);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, [conversationId, user?.uid]);

  useEffect(() => {
    const timer = setTimeout(() => setShowHint(false), 8000);
    return () => clearTimeout(timer);
  }, []);

  // Hybrid Messaging: Active chat presence heartbeat so delayed WhatsApp fallback cancels while user is actively viewing this chat
  useEffect(() => {
    if (!user || !conversationId) return;

    const ping = (active: boolean) => {
      const isVisible =
        typeof document === "undefined" || document.visibilityState === "visible";
      void sendChatPresenceHeartbeat(
        active && isVisible ? conversationId : null,
        active && isVisible
      );
    };

    ping(true);
    const intervalId = setInterval(() => ping(true), 45_000);
    const handleVisibilityChange = () => {
      ping(document.visibilityState === "visible");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      void sendChatPresenceHeartbeat(null, false);
    };
  }, [user, conversationId]);

  // AT-CJ-CHAT-03 & Slice 3: Load bidirectional chat block state from server
  useEffect(() => {
    if (!user) {
      setBlockedUserIds([]);
      setBlockedByUserIds([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/chat/blocks", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok && !cancelled) {
          const data = await res.json();
          if (Array.isArray(data.blockedUserIds)) {
            setBlockedUserIds(data.blockedUserIds);
          }
          if (Array.isArray(data.blockedByUserIds)) {
            setBlockedByUserIds(data.blockedByUserIds);
          }
        }
      } catch (err) {
        console.error("Failed to fetch chat blocks:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const otherParticipantId: string | null =
    Array.isArray(conversation?.participants) && user?.uid
      ? conversation.participants.find((pid: string) => pid !== user.uid) || null
      : null;

  // Slice 3: Resolve counterparty display name & avatar when chat is opened directly (push, notification, reload)
  useEffect(() => {
    if (!otherParticipantId) {
      setPeerProfile(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const pubSnap = await getDoc(doc(db, "public_profiles", otherParticipantId));
        if (!cancelled && pubSnap.exists()) {
          const pData = pubSnap.data() || {};
          setPeerProfile({
            name: pData.businessName || pData.companyName || pData.name || pData.displayName || undefined,
            photoURL: pData.photoURL || pData.logoUrl || pData.avatarUrl || undefined,
          });
        }
      } catch {
        // Fallback to conversation participantNames or route state
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [otherParticipantId]);

  const resolvedRecipientName =
    recipientName ||
    peerProfile?.name ||
    (otherParticipantId && conversation?.participantNames?.[otherParticipantId]) ||
    conversation?.recipientName ||
    "Chat";

  const isOtherParticipantBlocked = Boolean(
    otherParticipantId && blockedUserIds.includes(otherParticipantId)
  );
  const isBlockedByOtherParticipant = Boolean(
    otherParticipantId && blockedByUserIds.includes(otherParticipantId)
  );
  const isChatBlocked = isOtherParticipantBlocked || isBlockedByOtherParticipant;

  const handleSubmitSafetyAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !conversationId || !otherParticipantId) return;
    setIsSubmittingSafety(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/chat/report-block", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          conversationId,
          targetUserId: otherParticipantId,
          action: safetyAction,
          reason: safetyReason,
          details: safetyDetails,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Unable to complete safety action.");
        return;
      }
      if (safetyAction === "block" || safetyAction === "report_and_block") {
        setBlockedUserIds((prev) =>
          prev.includes(otherParticipantId) ? prev : [...prev, otherParticipantId]
        );
      }
      toast.success(
        safetyAction === "report"
          ? "Participant reported to Trust & Safety."
          : safetyAction === "block"
          ? "Participant blocked. Their messages are now hidden."
          : "Participant reported and blocked."
      );
      setSafetyDetails("");
      setShowSafetyModal(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to submit safety request.");
    } finally {
      setIsSubmittingSafety(false);
    }
  };

  const handleUnblockParticipant = async () => {
    if (!user || !otherParticipantId) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/chat/blocks/${encodeURIComponent(otherParticipantId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        toast.error("Failed to unblock participant.");
        return;
      }
      setBlockedUserIds((prev) => prev.filter((uid) => uid !== otherParticipantId));
      toast.success("Participant unblocked.");
    } catch {
      toast.error("Failed to unblock participant.");
    }
  };

  const sendText = async (text: string) => {
    if (!text || !user || !conversationId) return;
    if (isOtherParticipantBlocked) {
      toast.error("Unblock this participant before sending messages.");
      return;
    }
    if (isBlockedByOtherParticipant) {
      toast.error("You cannot send messages in this conversation.");
      return;
    }

    try {
      await addDoc(collection(db, "conversations", conversationId, "messages"), {
        senderId: user.uid,
        text,
        createdAt: serverTimestamp(),
      });

      // Update conversation metadata & increment recipient unread counter
      const textRecipientId = conversation?.participants?.find((id: string) => id !== user.uid);
      const convUpdates: Record<string, any> = {
        lastMessage: text,
        lastSenderId: user.uid,
        lastMessageAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        deletedBy: [], // Re-show for everyone when a new message arrives
        [`unreadCounts.${user.uid}`]: 0,
        [`lastReadAt.${user.uid}`]: serverTimestamp(),
      };
      if (textRecipientId) {
        convUpdates[`unreadCounts.${textRecipientId}`] = increment(1);
      }
      await updateDoc(doc(db, "conversations", conversationId), convUpdates);

      // Notify recipient
      if (conversation) {
        const recipientId = conversation.participants.find((id: string) => id !== user.uid);
        if (recipientId) {
          await sendNotification(
            recipientId,
            "New Message",
            `You have a new message regarding "${conversation.jobTitle || "Chat"}"`,
            "message",
            `/chat/${conversationId}`,
            { conversationId, jobId: conversation.jobId || undefined }
          );
        }
      }
    } catch (err) {
      console.error("Error sending message:", err);
      try {
        handleFirestoreError(err, OperationType.WRITE, `conversations/${conversationId}/messages`);
      } catch (e: any) {
        setError(e.message);
      }
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMessage.trim()) return;
    
    const text = newMessage.trim();
    setNewMessage("");
    await sendText(text);
  };

  const handleSendQuickReply = async (reply: string) => {
    await sendText(reply);
  };

  const getQuickReplies = () => {
    if (messages.length === 0) {
      return [
        "Are you available?",
        "Can you provide a quote?",
        "When can you start?",
      ];
    }

    const lastMessage = messages[messages.length - 1];
    if (lastMessage.senderId !== user?.uid) {
      const text = lastMessage.text?.toLowerCase() || "";
      if (text.includes("available")) {
        return ["Yes, it is!", "Not right now, sorry.", "When do you need it?"];
      }
      if (text.includes("quote") || text.includes("price") || text.includes("cost") || text.includes("estimate")) {
        return ["Sure, what are the details?", "I'll send one shortly.", "What's your budget?"];
      }
      if (text.includes("when") || text.includes("time") || text.includes("start")) {
        return ["I can start tomorrow.", "Next week works for me.", "Let's schedule a time."];
      }
      if (text.includes("where") || text.includes("location") || text.includes("address")) {
        return ["Could you share the address?", "It's nearby.", "I will check the map."];
      }
      return ["Thanks!", "Sounds good.", "Let me know if you have questions."];
    }
    
    return [];
  };

  const quickReplies = getQuickReplies();

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !user || !conversationId) return;
    if (isOtherParticipantBlocked) {
      toast.error("Unblock this participant before sending attachments.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    if (isBlockedByOtherParticipant) {
      toast.error("You cannot send attachments in this conversation.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setIsUploading(true);
    setError(null);

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size > 25 * 1024 * 1024) {
          toast.error(`File "${file.name}" exceeds 25MB limit.`);
          continue;
        }

        const isImg = file.type.startsWith("image/") || Boolean(file.name.match(/\.(jpg|jpeg|png|webp|gif|heic|bmp|tiff)$/i));
        const safeName = file.name.replace(/[^a-zA-Z0-9.-]/g, "_");
        const storagePath = `chats/${conversationId}/${Date.now()}_${safeName}`;

        const url = await uploadStorageFile(file, storagePath, {
          contentType: file.type || (isImg ? "image/jpeg" : "application/octet-stream"),
          maxImageWidth: 1280,
          quality: 0.75
        });

        const messageData: Record<string, any> = {
          senderId: user.uid,
          fileName: file.name || "attachment",
          fileSize: file.size || 0,
          fileType: file.type || (isImg ? "image/jpeg" : "application/octet-stream"),
          createdAt: serverTimestamp(),
        };

        if (isImg) {
          messageData.imageUrl = url;
        } else {
          messageData.fileUrl = url;
        }

        await addDoc(collection(db, "conversations", conversationId, "messages"), messageData);

        const mediaRecipientId = conversation?.participants?.find((id: string) => id !== user.uid);
        const mediaConvUpdates: Record<string, any> = {
          lastMessage: isImg ? "📷 Photo" : `📎 ${file.name}`,
          lastSenderId: user.uid,
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          deletedBy: [],
          [`unreadCounts.${user.uid}`]: 0,
          [`lastReadAt.${user.uid}`]: serverTimestamp(),
        };
        if (mediaRecipientId) {
          mediaConvUpdates[`unreadCounts.${mediaRecipientId}`] = increment(1);
        }
        await updateDoc(doc(db, "conversations", conversationId), mediaConvUpdates);

        if (conversation) {
          const recipientId = conversation.participants?.find((id: string) => id !== user.uid);
          if (recipientId) {
            await sendNotification(
              recipientId,
              isImg ? "New Photo" : "New Attachment",
              `You received a ${isImg ? "photo" : "file"} regarding "${conversation.jobTitle || 'Chat'}"`,
              "message",
              `/chat/${conversationId}`,
              { conversationId, jobId: conversation.jobId || undefined }
            );
          }
        }
      }
      toast.success("Media uploaded successfully");
    } catch (err: any) {
      console.error("Error uploading image:", err);
      toast.error(err?.message || "Failed to upload image");
      try {
        handleFirestoreError(err, OperationType.WRITE, `conversations/${conversationId}/messages`);
      } catch (e: any) {
        setError(e.message);
      }
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const startRecording = async () => {
    if (isOtherParticipantBlocked) {
      toast.error("Unblock this participant before sending voice messages.");
      return;
    }
    if (isBlockedByOtherParticipant) {
      toast.error("You cannot send voice messages in this conversation.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        await uploadAudio(audioBlob);
        stream.getTracks().forEach(track => track.stop());
      };

      mediaRecorder.start();
      setIsRecording(true);
      setRecordingDuration(0);
      timerRef.current = setInterval(() => {
        setRecordingDuration(prev => prev + 1);
      }, 1000);
    } catch (err) {
      console.error("Error starting recording:", err);
      setError("Could not access microphone. Please check permissions.");
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      if (timerRef.current) clearInterval(timerRef.current);
    }
  };

  const uploadAudio = async (blob: Blob) => {
    if (!user || !conversationId) return;
    if (isChatBlocked) {
      toast.error("You cannot send voice messages in this conversation.");
      return;
    }

    setIsUploading(true);
    try {
      const url = await uploadStorageFile(blob, `chats/${conversationId}/${Date.now()}_voice.webm`, { contentType: blob.type || "audio/webm" });

      await addDoc(collection(db, "conversations", conversationId, "messages"), {
        senderId: user.uid,
        audioUrl: url,
        createdAt: serverTimestamp(),
      });

      const voiceRecipientId = conversation?.participants?.find((id: string) => id !== user.uid);
      const voiceConvUpdates: Record<string, any> = {
        lastMessage: "🎤 Voice message",
        lastSenderId: user.uid,
        lastMessageAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        deletedBy: [],
        [`unreadCounts.${user.uid}`]: 0,
        [`lastReadAt.${user.uid}`]: serverTimestamp(),
      };
      if (voiceRecipientId) {
        voiceConvUpdates[`unreadCounts.${voiceRecipientId}`] = increment(1);
      }
      await updateDoc(doc(db, "conversations", conversationId), voiceConvUpdates);

      if (conversation) {
        const recipientId = conversation.participants.find((id: string) => id !== user.uid);
        if (recipientId) {
          await sendNotification(
            recipientId,
            "New Voice Message",
            `You received a voice message regarding "${conversation.jobTitle || "Chat"}"`,
            "message",
            `/chat/${conversationId}`,
            { conversationId, jobId: conversation.jobId || undefined }
          );
        }
      }
    } catch (err) {
      console.error("Error uploading audio:", err);
      try {
        handleFirestoreError(err, OperationType.WRITE, `conversations/${conversationId}/messages`);
      } catch (e: any) {
        setError(e.message);
      }
    } finally {
      setIsUploading(false);
    }
  };

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const handleDeleteConversation = async () => {
    if (!user || !conversationId) return;

    if (!confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }

    try {
      await updateDoc(doc(db, "conversations", conversationId), {
        deletedBy: arrayUnion(user.uid)
      });
      navigate("/messages");
    } catch (err) {
      console.error("Error deleting conversation:", err);
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${conversationId}`);
    }
  };

  if (loading) return <div className="h-full flex items-center justify-center"><Loader2 className="animate-spin" /></div>;

  return (
    <div className="flex flex-col flex-1 h-full sm:h-[calc(100dvh-11rem)] bg-white rounded-none sm:rounded-2xl border-0 sm:border border-black shadow-sm overflow-hidden pb-[env(safe-area-inset-bottom,0px)]">
      {/* Header */}
      <div className="p-3 sm:p-4 border-b border-black flex items-center justify-between bg-slate-50/50 gap-2 shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button onClick={() => navigate(-1)} className="p-2 sm:p-2.5 bg-white border border-black rounded-xl shadow-sm hover:bg-slate-50 hover:shadow-md transition-all group shrink-0">
            <ChevronLeft className="w-5 h-5 text-slate-800 group-hover:-translate-x-0.5 transition-transform" />
          </button>
          {peerProfile?.photoURL ? (
            <img
              src={peerProfile.photoURL}
              alt={resolvedRecipientName}
              className="w-8 h-8 rounded-full object-cover border border-black shrink-0"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-slate-100 border border-black flex items-center justify-center shrink-0">
              <UserIcon className="w-4 h-4 text-slate-700" />
            </div>
          )}
          <div className="flex flex-col min-w-0">
            <h3 className="font-bold text-slate-900 text-sm truncate">{resolvedRecipientName}</h3>
            {!conversation?.jobId && (
              <p className="text-xs text-slate-500 truncate">General Discussion</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {conversation?.jobId && (
            <div className="relative shrink min-w-0">
              <button
                onClick={() => {
                  setShowHint(false);
                  navigate(`/job/${conversation.jobId}`);
                }}
                className="bg-blue-600 text-white px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-xl text-xs font-bold hover:bg-blue-700 transition-all flex items-center gap-1.5 sm:gap-2 shadow-sm shadow-blue-100 active:scale-95 max-w-[130px] sm:max-w-none"
              >
                <Briefcase className="w-4 h-4 shrink-0" />
                <div className="flex flex-col items-start text-left min-w-0">
                  <span className="text-[9px] sm:text-[10px] opacity-80 font-medium leading-none mb-0.5 whitespace-nowrap">Regarding Job:</span>
                  <span className="truncate w-full leading-none text-[10px] sm:text-xs">
                    {jobTitle || conversation?.jobTitle || "View Details"}
                  </span>
                </div>
              </button>

              <AnimatePresence>
                {showHint && (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.5, y: 10 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.5, y: 10 }}
                    className="absolute -bottom-12 right-0 bg-slate-900 text-white px-3 py-1.5 rounded-lg text-[10px] font-bold whitespace-nowrap shadow-xl z-50 flex items-center gap-2"
                  >
                    <motion.div
                      animate={{ y: [0, -4, 0] }}
                      transition={{ repeat: Infinity, duration: 1.5 }}
                    >
                      <MousePointer2 className="w-3 h-3 text-blue-400 rotate-12" />
                    </motion.div>
                    Click here to view job details
                    <div className="absolute -top-1 right-6 w-2 h-2 bg-slate-900 rotate-45" />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {otherParticipantId && (
            <button
              type="button"
              onClick={() => setShowSafetyModal(true)}
              aria-label="Report or block participant"
              title="Report or Block Participant"
              className="p-1.5 sm:p-2 rounded-xl text-slate-500 hover:text-amber-700 hover:bg-amber-50 transition-all flex items-center gap-1 shrink-0"
            >
              <ShieldAlert className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
            </button>
          )}

          <button
            onClick={handleDeleteConversation}
            aria-label="Delete conversation"
            className={cn(
              "p-1.5 sm:p-2 rounded-xl transition-all flex items-center gap-1.5 shrink-0",
              confirmDelete ? "bg-red-600 text-white px-2.5 sm:px-3" : "text-slate-400 hover:text-red-600 hover:bg-red-50"
            )}
            title="Delete Conversation"
          >
            <Trash2 className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
            {confirmDelete && <span className="text-[9px] sm:text-[10px] font-bold uppercase whitespace-nowrap">Confirm?</span>}
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <OfflineAlertsCard
          variant="compact"
          contextLabel={jobTitle || conversation?.jobTitle || "this chat"}
        />
        {isOtherParticipantBlocked && (
          <div className="p-3 bg-amber-50 border border-black rounded-xl text-black text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Ban className="w-4 h-4 text-red-600 shrink-0" />
              <span className="font-semibold">
                You have blocked this participant. Incoming messages from them are hidden.
              </span>
            </div>
            <button
              type="button"
              onClick={handleUnblockParticipant}
              className="px-3 py-1 bg-white border border-black rounded-lg text-xs font-bold text-black hover:bg-slate-100 shrink-0"
            >
              Unblock
            </button>
          </div>
        )}
        {!isOtherParticipantBlocked && isBlockedByOtherParticipant && (
          <div className="p-3 bg-slate-100 border border-black rounded-xl text-black text-xs flex items-center gap-2">
            <Ban className="w-4 h-4 text-slate-700 shrink-0" />
            <span className="font-semibold">
              Messaging is disabled for this conversation.
            </span>
          </div>
        )}
        {error && (
          <div className="p-3 bg-red-50 border border-red-100 rounded-lg text-red-600 text-xs text-center">
            {error}
          </div>
        )}
        <AnimatePresence initial={false}>
          {messages
            .filter((msg) => !blockedUserIds.includes(msg.senderId))
            .map((msg) => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className={cn(
                "flex flex-col max-w-[85%] sm:max-w-[75%]",
                msg.senderId === user?.uid ? "ml-auto items-end" : "mr-auto items-start"
              )}
            >
              <div className={cn(
                "p-3 rounded-2xl text-sm shadow-xs",
                msg.senderId === user?.uid 
                  ? "bg-blue-600 text-white rounded-tr-none" 
                  : "bg-slate-100 text-slate-900 rounded-tl-none border border-black/5"
              )}>
                {msg.imageUrl && (
                  <div 
                    onClick={() => setActiveLightboxImage(msg.imageUrl)}
                    className="mb-2 rounded-xl overflow-hidden border border-black/10 cursor-pointer relative group bg-black/5 shadow-xs"
                    title="Click to expand"
                  >
                    <img 
                      src={msg.imageUrl} 
                      alt="Shared photo" 
                      className="max-w-full h-auto object-cover max-h-72 rounded-xl group-hover:scale-[1.01] transition-transform duration-300"
                      referrerPolicy="no-referrer"
                    />
                    <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <span className="bg-black/75 text-white text-[11px] font-bold px-3 py-1.5 rounded-full flex items-center gap-1.5 backdrop-blur-xs shadow-md">
                        <Maximize2 className="w-3.5 h-3.5" /> Tap to view
                      </span>
                    </div>
                  </div>
                )}

                {msg.fileUrl && (
                  <a
                    href={msg.fileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    download={msg.fileName || "attachment"}
                    className={cn(
                      "mb-2 flex items-center gap-2.5 p-2.5 rounded-xl border transition-all text-xs font-semibold",
                      msg.senderId === user?.uid 
                        ? "bg-blue-700/60 border-white/20 text-white hover:bg-blue-700" 
                        : "bg-white border-black/10 text-slate-900 hover:bg-slate-50"
                    )}
                  >
                    <FileText className="w-5 h-5 shrink-0 text-blue-400" />
                    <div className="flex-1 min-w-0 text-left">
                      <p className="truncate font-bold">{msg.fileName || "Attached Document"}</p>
                      {msg.fileSize && (
                        <p className="text-[10px] opacity-70">{(msg.fileSize / 1024).toFixed(0)} KB</p>
                      )}
                    </div>
                    <Download className="w-4 h-4 shrink-0 opacity-80" />
                  </a>
                )}

                {msg.audioUrl && (
                  <div className="mb-2 min-w-[200px]">
                    <audio controls className="w-full h-8">
                      <source src={msg.audioUrl} type="audio/webm" />
                      Your browser does not support the audio element.
                    </audio>
                  </div>
                )}

                {msg.text && <p className="leading-relaxed whitespace-pre-wrap break-words">{msg.text}</p>}
              </div>
              <span className="text-[10px] text-slate-400 mt-1 px-1">
                {msg.createdAt?.toDate ? msg.createdAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "Sending..."}
              </span>
            </motion.div>
          ))}
        </AnimatePresence>
        <div ref={scrollRef} />
      </div>

      {/* Fullscreen Image Lightbox */}
      <AnimatePresence>
        {activeLightboxImage && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[999] bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4 sm:p-6"
            onClick={() => setActiveLightboxImage(null)}
          >
            <div className="absolute top-4 right-4 flex items-center gap-3 z-10" onClick={(e) => e.stopPropagation()}>
              <a 
                href={activeLightboxImage} 
                download="shared-photo.jpg" 
                target="_blank"
                rel="noopener noreferrer"
                className="p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors backdrop-blur-md cursor-pointer"
                title="Download photo"
              >
                <Download className="w-5 h-5" />
              </a>
              <button 
                onClick={() => setActiveLightboxImage(null)}
                className="p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors backdrop-blur-md cursor-pointer"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="relative max-w-4xl max-h-[85vh] flex items-center justify-center p-2" onClick={(e) => e.stopPropagation()}>
              <img 
                src={activeLightboxImage} 
                alt="Shared full preview" 
                className="max-w-full max-h-[85vh] object-contain rounded-2xl shadow-2xl border border-white/10"
                referrerPolicy="no-referrer"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Quick Replies */}
      {quickReplies.length > 0 && !isOtherParticipantBlocked && (
        <div className="px-2 sm:px-4 pb-2 pt-2 bg-white flex gap-2 overflow-x-auto shrink-0 border-t border-black/5 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
          {quickReplies.map((reply) => (
            <button
              key={reply}
              type="button"
              onClick={() => handleSendQuickReply(reply)}
              className="whitespace-nowrap px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-medium rounded-xl border border-blue-200 transition-colors active:scale-95 flex-shrink-0"
            >
              {reply}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <form onSubmit={handleSendMessage} className="p-2 sm:p-4 border-t border-black flex gap-1 sm:gap-2 items-center bg-white shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <input
          type="file"
          accept="image/*,.heic,.pdf,.doc,.docx"
          multiple
          ref={fileInputRef}
          onChange={handleImageUpload}
          className="hidden"
        />
        
        {isRecording ? (
          <div className="flex-1 min-w-0 flex items-center gap-2 sm:gap-3 bg-red-50 p-2 rounded-xl border border-red-100">
            <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse flex-shrink-0" />
            <span className="text-xs font-bold text-red-600 tabular-nums flex-shrink-0">{formatDuration(recordingDuration)}</span>
            <div className="flex-1" />
            <button
              type="button"
              onClick={stopRecording}
              aria-label="Stop voice recording"
              className="p-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors flex-shrink-0"
            >
              <Square className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || isChatBlocked}
              aria-label="Share photo or document"
              className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all disabled:opacity-50 flex-shrink-0"
              title="Share photo or document"
            >
              {isUploading ? <Loader2 className="w-5 h-5 animate-spin text-blue-600" /> : <ImageIcon className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={startRecording}
              disabled={isUploading || isChatBlocked}
              aria-label="Record voice message"
              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all disabled:opacity-50 flex-shrink-0"
              title="Record voice message"
            >
              <Mic className="w-5 h-5" />
            </button>
            <input
              type="text"
              aria-label="Message input"
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              disabled={isChatBlocked}
              placeholder={
                isOtherParticipantBlocked
                  ? "Participant blocked — unblock to send messages"
                  : isBlockedByOtherParticipant
                  ? "Messaging is disabled for this conversation"
                  : "Type a message..."
              }
              className="flex-1 min-w-0 p-2 rounded-xl border border-black focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 text-sm disabled:bg-slate-100"
            />
            <button
              type="submit"
              disabled={!newMessage.trim() || isUploading || isOtherParticipantBlocked}
              aria-label="Send message"
              className="bg-blue-600 text-white p-2 rounded-xl hover:bg-blue-700 transition-colors disabled:opacity-50 flex-shrink-0"
            >
              <Send className="w-5 h-5" />
            </button>
          </>
        )}
      </form>

      {/* AT-CJ-CHAT-03: Report / Block Participant Modal */}
      <AnimatePresence>
        {showSafetyModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
            <motion.div
              ref={safetyDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="chat-safety-modal-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl border border-black shadow-2xl w-full max-w-md p-6 space-y-4 focus:outline-none"
            >
              <div className="flex items-center justify-between border-b border-black pb-3">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-red-600" />
                  <h3 id="chat-safety-modal-title" className="text-base font-black text-black">
                    Report or Block Participant
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSafetyModal(false)}
                  aria-label="Close report or block modal"
                  className="p-1.5 rounded-lg border border-black text-black hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSubmitSafetyAction} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="chat-safety-action" className="text-xs font-bold text-black uppercase tracking-wider block">
                    Action
                  </label>
                  <select
                    id="chat-safety-action"
                    value={safetyAction}
                    onChange={(e) => setSafetyAction(e.target.value as any)}
                    className="w-full p-2.5 rounded-xl border border-black bg-white text-sm text-black font-medium"
                  >
                    <option value="report_and_block">Report &amp; Block Participant</option>
                    <option value="block">Block Participant Only</option>
                    <option value="report">Report to Trust &amp; Safety Only</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="chat-safety-reason" className="text-xs font-bold text-black uppercase tracking-wider block">
                    Reason
                  </label>
                  <select
                    id="chat-safety-reason"
                    value={safetyReason}
                    onChange={(e) => setSafetyReason(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-black bg-white text-sm text-black font-medium"
                  >
                    <option value="harassment_or_abuse">Harassment or abusive language</option>
                    <option value="spam_or_solicitation">Spam or off-platform solicitation</option>
                    <option value="scam_or_fraud">Suspected scam or fraud</option>
                    <option value="safety_concern">Personal or property safety concern</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="chat-safety-details" className="text-xs font-bold text-black uppercase tracking-wider block">
                    Additional Details (Optional)
                  </label>
                  <textarea
                    id="chat-safety-details"
                    rows={3}
                    value={safetyDetails}
                    onChange={(e) => setSafetyDetails(e.target.value)}
                    placeholder="Provide context for Trust & Safety review..."
                    className="w-full p-2.5 rounded-xl border border-black bg-white text-sm text-black resize-none"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowSafetyModal(false)}
                    className="px-4 py-2 rounded-xl border border-black bg-white text-black text-xs font-bold hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingSafety}
                    className="px-4 py-2 rounded-xl border border-black bg-red-600 text-white text-xs font-bold hover:bg-red-700 disabled:opacity-50"
                  >
                    {isSubmittingSafety ? "Submitting..." : "Confirm"}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
