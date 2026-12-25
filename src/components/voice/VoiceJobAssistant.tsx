import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Mic, StopCircle, Sparkles, RefreshCw, CheckCircle2,
  AlertCircle, AlertTriangle, Clock, Wrench, ShieldCheck,
  X, FileText, Edit3, Loader2, Play, Pause, ChevronRight, MapPin
} from "lucide-react";
import { cn } from "@/src/lib/utils";
import { toast } from "sonner";
import { processVoiceTranscript, processVoiceAudio } from "@/src/services/gemini";
import {
  type ExtractedVoiceJob,
  type QuickFillPillsPayload,
  type QuickJobPrompt,
  combineLiveTranscript,
  stripAudioMimeCodec,
  validateAudioUploadFile,
  normalizeExtractedVoiceJob,
  blobToBase64,
  selectSupportedAudioMimeType,
  resolveQuickJobPrompts,
  buildQuickJobFallback,
  mergeAiQuickJobResult,
} from "@/src/lib/voiceDictation";

export type { ExtractedVoiceJob };

const QUICK_PILLS_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedQuickPillsPayload: QuickFillPillsPayload | null = null;
let cachedQuickPillsFetchedAt = 0;

async function fetchLiveQuickFillPills(): Promise<QuickFillPillsPayload | null> {
  const now = Date.now();
  if (cachedQuickPillsPayload && now - cachedQuickPillsFetchedAt < QUICK_PILLS_CACHE_TTL_MS) {
    return cachedQuickPillsPayload;
  }
  try {
    const res = await fetch("/api/quick-fill-pills");
    if (!res.ok) return cachedQuickPillsPayload;
    const data = await res.json();
    if (Array.isArray(data?.normal) || Array.isArray(data?.emergency)) {
      cachedQuickPillsPayload = {
        mode: data.mode === "manual" ? "manual" : "auto",
        normal: Array.isArray(data.normal) ? data.normal : [],
        emergency: Array.isArray(data.emergency) ? data.emergency : [],
        updatedAt: data.updatedAt,
        lastAutoRefreshedAt: data.lastAutoRefreshedAt,
      };
      cachedQuickPillsFetchedAt = now;
      return cachedQuickPillsPayload;
    }
  } catch {
    // Graceful fallback to built-in quick prompts
  }
  return cachedQuickPillsPayload;
}

interface VoiceJobAssistantProps {
  categories: any[];
  onApplyVoiceJob: (data: ExtractedVoiceJob) => void;
  onSwitchToEmergency?: (data: ExtractedVoiceJob) => void;
  mode?: "normal" | "emergency";
  targetTradespersonName?: string;
  className?: string;
}

const MAX_RECORDING_SECONDS = 60;

export default function VoiceJobAssistant({
  categories,
  onApplyVoiceJob,
  onSwitchToEmergency,
  mode = "normal",
  targetTradespersonName,
  className
}: VoiceJobAssistantProps) {
  const isEmergencyMode = mode === "emergency";
  const [livePillsPayload, setLivePillsPayload] = useState<QuickFillPillsPayload | null>(
    () => cachedQuickPillsPayload
  );

  useEffect(() => {
    if (targetTradespersonName) return;
    let active = true;
    void fetchLiveQuickFillPills().then((payload) => {
      if (active && payload) setLivePillsPayload(payload);
    });
    return () => {
      active = false;
    };
  }, [targetTradespersonName]);

  const quickPrompts = useMemo(() => {
    const dynamicOverrides = targetTradespersonName
      ? null
      : mode === "emergency"
        ? livePillsPayload?.emergency
        : livePillsPayload?.normal;
    return resolveQuickJobPrompts(categories, mode, dynamicOverrides);
  }, [categories, mode, targetTradespersonName, livePillsPayload]);

  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [transcript, setTranscript] = useState("");
  const [interimTranscript, setInterimTranscript] = useState("");
  const [audioLevel, setAudioLevel] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeQuickPromptId, setActiveQuickPromptId] = useState<string | null>(null);
  const [extractedJob, setExtractedJob] = useState<ExtractedVoiceJob | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [appendText, setAppendText] = useState("");
  const [newHighlightText, setNewHighlightText] = useState("");

  const isRecordingRef = useRef(false);
  const intentionalStopRef = useRef(false);
  const accumulatedTranscriptRef = useRef("");
  const sessionFinalTranscriptRef = useRef("");
  const interimTranscriptRef = useRef("");
  const speechRestartCountRef = useRef(0);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const speechRecognitionRef = useRef<any>(null);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const recordedAudioUrlRef = useRef<string | null>(null);
  const recordedBlobRef = useRef<Blob | null>(null);

  const resetAudioPlayer = useCallback(() => {
    if (audioPlayerRef.current) {
      try {
        audioPlayerRef.current.pause();
        audioPlayerRef.current.currentTime = 0;
        audioPlayerRef.current.src = "";
      } catch {}
      audioPlayerRef.current = null;
    }
    setIsPlayingAudio(false);
  }, []);

  const clearRecordedAudio = useCallback(() => {
    resetAudioPlayer();
    recordedBlobRef.current = null;
    if (recordedAudioUrlRef.current) {
      URL.revokeObjectURL(recordedAudioUrlRef.current);
      recordedAudioUrlRef.current = null;
    }
  }, [resetAudioPlayer]);

  const cleanupCaptureResources = useCallback(() => {
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onend = null;
        speechRecognitionRef.current.onerror = null;
        speechRecognitionRef.current.onresult = null;
        speechRecognitionRef.current.stop();
      } catch {}
      speechRecognitionRef.current = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      try {
        audioContextRef.current.close();
      } catch {}
      audioContextRef.current = null;
      analyserRef.current = null;
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((track) => track.stop());
      audioStreamRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const finalizeMediaRecorderBlob = useCallback(async (): Promise<Blob | null> => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") {
      if (audioChunksRef.current.length > 0) {
        const blob = new Blob(audioChunksRef.current, {
          type: stripAudioMimeCodec(recorder?.mimeType || "audio/webm"),
        });
        return blob;
      }
      return recordedBlobRef.current;
    }

    return new Promise<Blob | null>((resolve) => {
      let settled = false;
      const finish = (blob: Blob | null) => {
        if (settled) return;
        settled = true;
        resolve(blob);
      };

      const safetyTimeout = setTimeout(() => {
        if (audioChunksRef.current.length > 0) {
          finish(
            new Blob(audioChunksRef.current, {
              type: stripAudioMimeCodec(recorder.mimeType || "audio/webm"),
            })
          );
        } else {
          finish(null);
        }
      }, 1500);

      recorder.onstop = () => {
        clearTimeout(safetyTimeout);
        if (audioChunksRef.current.length > 0) {
          const blob = new Blob(audioChunksRef.current, {
            type: stripAudioMimeCodec(recorder.mimeType || "audio/webm"),
          });
          finish(blob);
        } else {
          finish(null);
        }
      };

      try {
        recorder.stop();
      } catch {
        clearTimeout(safetyTimeout);
        finish(null);
      }
    });
  }, []);

  const cancelRecordingSession = useCallback(() => {
    intentionalStopRef.current = true;
    isRecordingRef.current = false;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      try {
        recorder.stop();
      } catch {}
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    cleanupCaptureResources();
    setIsRecording(false);
  }, [cleanupCaptureResources]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cancelRecordingSession();
      clearRecordedAudio();
    };
  }, [cancelRecordingSession, clearRecordedAudio]);

  const processTranscriptWithAI = useCallback(async (text: string, audioBlob?: Blob, audioUrl?: string) => {
    const cleanText = text.trim();
    if (!cleanText) return;
    setIsProcessing(true);
    setVoiceError(null);

    try {
      const categoryNames = categories.map((c) => c.name);
      const result = await processVoiceTranscript(cleanText, categoryNames);
      const normalized = normalizeExtractedVoiceJob(result, categories, {
        fallbackText: cleanText,
        forceUrgency: isEmergencyMode ? "emergency" : undefined,
        audioBlob: audioBlob || recordedBlobRef.current || undefined,
        audioUrl: audioUrl || recordedAudioUrlRef.current || undefined,
      });
      setExtractedJob(normalized);
    } catch (err: any) {
      console.error("Voice parsing error:", err);
      toast.error("Could not structure job automatically. You can review and edit below.");
      setExtractedJob(
        normalizeExtractedVoiceJob(
          {
            title: isEmergencyMode ? "Emergency Trade Request" : "Trade Service Request",
            description: cleanText,
            category: categories[0]?.name || "General Building",
            urgency: isEmergencyMode ? "emergency" : "flexible",
          },
          categories,
          {
            fallbackText: cleanText,
            forceUrgency: isEmergencyMode ? "emergency" : undefined,
            audioBlob: audioBlob || recordedBlobRef.current || undefined,
            audioUrl: audioUrl || recordedAudioUrlRef.current || undefined,
          }
        )
      );
    } finally {
      setIsProcessing(false);
    }
  }, [categories, isEmergencyMode]);

  const processAudioBlobWithAI = useCallback(async (blob: Blob, audioUrl?: string) => {
    setIsProcessing(true);
    setVoiceError(null);
    try {
      const base64Audio = await blobToBase64(blob);
      const categoryNames = categories.map((c) => c.name);
      const result = await processVoiceAudio(
        base64Audio,
        stripAudioMimeCodec(blob.type),
        categoryNames
      );

      const spokenTranscript = (result.transcript || result.description || "").trim();
      if (spokenTranscript) {
        setTranscript(spokenTranscript);
      }

      const normalized = normalizeExtractedVoiceJob(result, categories, {
        fallbackText: spokenTranscript,
        forceUrgency: isEmergencyMode ? "emergency" : undefined,
        audioBlob: blob,
        audioUrl: audioUrl || recordedAudioUrlRef.current || undefined,
      });
      setExtractedJob(normalized);
    } catch (err: any) {
      console.error("Audio transcription failed:", err);
      setVoiceError(
        err?.message ||
          "Could not transcribe the audio recording. Please try speaking clearly or enter text manually."
      );
    } finally {
      setIsProcessing(false);
    }
  }, [categories, isEmergencyMode]);

  const stopVoiceRecording = useCallback(async () => {
    if (!isRecordingRef.current) return;
    intentionalStopRef.current = true;
    isRecordingRef.current = false;
    setIsRecording(false);

    // Combine ALL accumulated, finalized, and trailing interim speech so nothing is dropped
    const capturedTranscript = combineLiveTranscript(
      accumulatedTranscriptRef.current,
      sessionFinalTranscriptRef.current,
      interimTranscriptRef.current
    );

    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onend = null;
        speechRecognitionRef.current.stop();
      } catch {}
      speechRecognitionRef.current = null;
    }

    // Wait for MediaRecorder to flush final audio chunks BEFORE stopping microphone tracks
    const finalizedBlob = await finalizeMediaRecorderBlob();
    mediaRecorderRef.current = null;
    cleanupCaptureResources();

    let audioUrl: string | undefined;
    if (finalizedBlob && finalizedBlob.size > 0) {
      resetAudioPlayer();
      recordedBlobRef.current = finalizedBlob;
      if (recordedAudioUrlRef.current) {
        URL.revokeObjectURL(recordedAudioUrlRef.current);
      }
      audioUrl = URL.createObjectURL(finalizedBlob);
      recordedAudioUrlRef.current = audioUrl;
    }

    if (capturedTranscript) {
      setTranscript(capturedTranscript);
      setInterimTranscript("");
      await processTranscriptWithAI(capturedTranscript, finalizedBlob || undefined, audioUrl);
    } else if (finalizedBlob && finalizedBlob.size > 0) {
      // Fallback: Transcribe & structure audio blob via Gemini 3.5 Transcribe + Gemini 4 Hydrogen
      await processAudioBlobWithAI(finalizedBlob, audioUrl);
    } else {
      setVoiceError("No speech was detected. Please try speaking again or tap one of the examples below.");
    }
  }, [
    cleanupCaptureResources,
    finalizeMediaRecorderBlob,
    processAudioBlobWithAI,
    processTranscriptWithAI,
    resetAudioPlayer,
  ]);

  const stopVoiceRecordingRef = useRef(stopVoiceRecording);
  useEffect(() => {
    stopVoiceRecordingRef.current = stopVoiceRecording;
  }, [stopVoiceRecording]);

  const startVoiceRecording = async () => {
    if (isRecordingRef.current || isProcessing) return;
    clearRecordedAudio();
    setVoiceError(null);
    setExtractedJob(null);
    setTranscript("");
    setInterimTranscript("");
    setRecordingDuration(0);
    accumulatedTranscriptRef.current = "";
    sessionFinalTranscriptRef.current = "";
    interimTranscriptRef.current = "";
    speechRestartCountRef.current = 0;
    audioChunksRef.current = [];
    intentionalStopRef.current = false;

    if (!navigator?.mediaDevices?.getUserMedia) {
      setVoiceError("Microphone recording is not supported in this browser. You can upload an audio file or tap an example below.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      audioStreamRef.current = stream;

      // Setup Web Audio Analyser for live visualizer
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const audioCtx = new AudioCtx();
          audioContextRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          analyserRef.current = analyser;

          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          const updateLevel = () => {
            if (!analyserRef.current || !isRecordingRef.current) return;
            analyserRef.current.getByteFrequencyData(dataArray);
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              sum += dataArray[i];
            }
            const avg = sum / dataArray.length;
            const normalized = Math.min(100, Math.round((avg / 128) * 100));
            setAudioLevel(normalized);
            animationFrameRef.current = requestAnimationFrame(updateLevel);
          };
          isRecordingRef.current = true;
          updateLevel();
        }
      } catch (e) {
        console.warn("AudioContext visualizer error:", e);
      }

      // Initialize MediaRecorder for fallback transcription & voice memo playback
      if (typeof MediaRecorder !== "undefined") {
        const mimeType = selectSupportedAudioMimeType();
        const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        mediaRecorderRef.current = mediaRecorder;

        mediaRecorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            audioChunksRef.current.push(event.data);
          }
        };

        mediaRecorder.start(250);
      }

      isRecordingRef.current = true;
      setIsRecording(true);

      // Start recording timer (invokes latest stopVoiceRecordingRef — no stale closure)
      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration((prev) => {
          const next = prev + 1;
          if (next >= MAX_RECORDING_SECONDS) {
            void stopVoiceRecordingRef.current();
            return MAX_RECORDING_SECONDS;
          }
          return next;
        });
      }, 1000);

      // Setup Web Speech API for real-time live typing (with mobile pause auto-restart)
      const SpeechRecognitionConstructor =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (SpeechRecognitionConstructor) {
        const launchRecognition = () => {
          if (!isRecordingRef.current || intentionalStopRef.current) return;
          try {
            const recognition = new SpeechRecognitionConstructor();
            speechRecognitionRef.current = recognition;
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.lang = "en-GB";

            recognition.onresult = (event: any) => {
              let finalStr = "";
              let interimStr = "";
              for (let i = 0; i < event.results.length; i++) {
                const res = event.results[i];
                if (res.isFinal) {
                  finalStr += res[0].transcript + " ";
                } else {
                  interimStr += res[0].transcript;
                }
              }
              sessionFinalTranscriptRef.current = finalStr.trim();
              interimTranscriptRef.current = interimStr.trim();
              setTranscript(
                combineLiveTranscript(accumulatedTranscriptRef.current, sessionFinalTranscriptRef.current, "")
              );
              setInterimTranscript(interimTranscriptRef.current);
            };

            recognition.onerror = (err: any) => {
              const code = err?.error;
              if (code === "not-allowed" || code === "service-not-allowed") {
                setVoiceError(
                  "Live speech recognition permission was blocked; your voice is still being recorded for AI transcription."
                );
              } else if (code !== "no-speech" && code !== "aborted") {
                console.warn("Web Speech API notice:", code);
              }
            };

            recognition.onend = () => {
              const committed = combineLiveTranscript(
                accumulatedTranscriptRef.current,
                sessionFinalTranscriptRef.current,
                interimTranscriptRef.current
              );
              accumulatedTranscriptRef.current = committed;
              sessionFinalTranscriptRef.current = "";
              interimTranscriptRef.current = "";
              setTranscript(committed);
              setInterimTranscript("");

              if (
                isRecordingRef.current &&
                !intentionalStopRef.current &&
                speechRestartCountRef.current < 8
              ) {
                speechRestartCountRef.current += 1;
                setTimeout(() => {
                  launchRecognition();
                }, 150);
              }
            };

            recognition.start();
          } catch (e) {
            console.warn("Could not start Web Speech Recognition:", e);
          }
        };

        launchRecognition();
      }
    } catch (err: any) {
      console.error("Microphone access failed:", err);
      cancelRecordingSession();
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        setVoiceError(
          "Microphone permission was denied. Please allow microphone access in your browser or phone settings to speak your job."
        );
      } else {
        setVoiceError("Could not access microphone. You can type details or upload an audio file below.");
      }
    }
  };

  const handleQuickPromptClick = async (prompt: QuickJobPrompt) => {
    if (isProcessing || activeQuickPromptId) return;
    clearRecordedAudio();
    setVoiceError(null);
    setTranscript(prompt.promptText);
    setInterimTranscript("");
    setActiveQuickPromptId(prompt.id);

    try {
      const categoryNames = categories.map((c) => c.name);
      const aiResult = await processVoiceTranscript(prompt.promptText, categoryNames);
      const resolvedJob = mergeAiQuickJobResult(aiResult, prompt, categories, mode);
      onApplyVoiceJob(resolvedJob);
    } catch (err) {
      console.warn("Live quick-fill AI structuring unavailable, applying canonical quick-fill:", err);
      const fallbackJob = buildQuickJobFallback(prompt, categories, mode);
      onApplyVoiceJob(fallbackJob);
    } finally {
      setActiveQuickPromptId(null);
    }
  };

  const handleAudioFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so re-uploading the same file triggers onChange
    e.target.value = "";
    if (!file) return;

    const validation = validateAudioUploadFile(file);
    if (!validation.valid) {
      setVoiceError(validation.error || "Invalid audio file.");
      return;
    }

    clearRecordedAudio();
    recordedBlobRef.current = file;
    const objectUrl = URL.createObjectURL(file);
    recordedAudioUrlRef.current = objectUrl;
    await processAudioBlobWithAI(file, objectUrl);
  };

  const handleAppendNote = (noteText?: string) => {
    const textToAdd = (noteText || appendText).trim();
    if (!textToAdd || !extractedJob) return;

    const formattedNote =
      textToAdd.startsWith("Note:") ||
      textToAdd.startsWith("Access:") ||
      textToAdd.startsWith("Additional:")
        ? textToAdd
        : `Additional Note: ${textToAdd}`;

    const updatedDescription = extractedJob.description.trim()
      ? `${extractedJob.description.trim()}\n\n• ${formattedNote}`
      : formattedNote;

    setExtractedJob({
      ...extractedJob,
      description: updatedDescription
    });
    setAppendText("");
    toast.success("Appended note to job description!");
  };

  const handleRemoveHighlight = (indexToRemove: number) => {
    if (!extractedJob || !extractedJob.keyHighlights) return;
    setExtractedJob({
      ...extractedJob,
      keyHighlights: extractedJob.keyHighlights.filter((_, i) => i !== indexToRemove)
    });
  };

  const handleAddHighlight = () => {
    if (!newHighlightText.trim() || !extractedJob) return;
    const currentHighlights = extractedJob.keyHighlights || [];
    if (!currentHighlights.includes(newHighlightText.trim())) {
      setExtractedJob({
        ...extractedJob,
        keyHighlights: [...currentHighlights, newHighlightText.trim()]
      });
    }
    setNewHighlightText("");
  };

  const selectedCategoryObj = categories.find(
    (c) => c.name.toLowerCase() === (extractedJob?.category || "").toLowerCase()
  );
  const availableSubcategories: string[] = selectedCategoryObj?.subcategories || [];

  const handleToggleAudioPlayback = () => {
    const currentUrl = extractedJob?.audioUrl || recordedAudioUrlRef.current;
    if (!currentUrl) return;

    if (!audioPlayerRef.current || audioPlayerRef.current.src !== currentUrl) {
      resetAudioPlayer();
      const audio = new Audio(currentUrl);
      audioPlayerRef.current = audio;
      audio.onended = () => setIsPlayingAudio(false);
    }

    if (audioPlayerRef.current) {
      if (isPlayingAudio) {
        audioPlayerRef.current.pause();
        setIsPlayingAudio(false);
      } else {
        audioPlayerRef.current.play().then(() => setIsPlayingAudio(true)).catch(() => {});
      }
    }
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  return (
    <div
      className={cn(
        "w-full max-w-full min-w-0 bg-white rounded-2xl p-3 sm:p-4 border border-black shadow-sm space-y-3 box-border overflow-hidden",
        className
      )}
    >
      {/* Error Banner */}
      {voiceError && (
        <div className="p-3 sm:p-3.5 bg-amber-50 rounded-xl border border-black text-black text-xs font-semibold leading-relaxed space-y-1.5 relative">
          <button
            type="button"
            onClick={() => setVoiceError(null)}
            className="absolute top-2 right-2 text-black/70 hover:text-black p-1 cursor-pointer"
            title="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
          <div className="pr-6">
            <p className="font-black text-red-700 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4" /> Microphone Notice
            </p>
            <p className="mt-1 text-black leading-normal">{voiceError}</p>
          </div>
        </div>
      )}

      {/* Main Interactive Mic State */}
      {!extractedJob && !isProcessing && (
        <div className="space-y-2.5 min-w-0">
          {!isRecording ? (
            <div className="space-y-2.5 min-w-0">
              {/* Primary Interactive Speak Button */}
              <button
                type="button"
                onClick={startVoiceRecording}
                disabled={Boolean(activeQuickPromptId)}
                className={cn(
                  "w-full p-3 sm:p-4 rounded-xl border border-black text-black font-black active:scale-[0.99] transition-all flex items-center gap-3 cursor-pointer shadow-sm group min-w-0 disabled:opacity-60",
                  isEmergencyMode
                    ? "bg-gradient-to-r from-red-50 via-orange-50/70 to-red-50 hover:bg-red-100/70"
                    : "bg-gradient-to-r from-blue-50 via-indigo-50/50 to-blue-50 hover:bg-blue-100/70"
                )}
              >
                <div
                  className={cn(
                    "w-9 h-9 sm:w-10 sm:h-10 rounded-full text-white flex items-center justify-center shadow-md group-hover:scale-110 transition-transform shrink-0",
                    isEmergencyMode ? "bg-red-600" : "bg-blue-600"
                  )}
                >
                  <Mic className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="text-left flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm sm:text-base font-black text-black leading-tight">
                      {isEmergencyMode
                        ? "Tap to speak your emergency"
                        : "Tap to speak with microphone"}
                    </span>
                    <span
                      className={cn(
                        "text-white text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider shadow-2xs",
                        isEmergencyMode
                          ? "bg-red-600"
                          : "bg-gradient-to-r from-orange-500 to-amber-500"
                      )}
                    >
                      {isEmergencyMode ? "Fast Voice Fill" : "AI Powered"}
                    </span>
                  </div>
                  <span className="block text-[11px] sm:text-xs font-semibold text-black mt-0.5 leading-snug">
                    {isEmergencyMode
                      ? "Say what happened and your postcode — AI auto-fills your emergency"
                      : targetTradespersonName
                        ? `Describe the work needed for ${targetTradespersonName} — including postcode or fault`
                        : "Describe fault, boiler model, postcode, or required work"}
                  </span>
                </div>
              </button>

              {/* Compact Quick-Fill Job Pills (strictly 2 columns × max 3 rows = 6 max) */}
              {quickPrompts.length > 0 && (
                <div className="pt-0.5 space-y-1.5 min-w-0">
                  <p className="text-[10px] font-black text-black uppercase tracking-wide flex items-center gap-1">
                    <Sparkles className="w-3 h-3 text-amber-600 shrink-0" />
                    <span>
                      {isEmergencyMode
                        ? "Quick-fill an emergency:"
                        : "Quick-fill a common job:"}
                    </span>
                  </p>
                  <div className="grid grid-cols-2 gap-1.5 min-w-0">
                    {quickPrompts.slice(0, 6).map((prompt) => {
                      const isThisLoading = activeQuickPromptId === prompt.id;
                      return (
                        <button
                          key={prompt.id}
                          type="button"
                          disabled={Boolean(activeQuickPromptId)}
                          onClick={() => handleQuickPromptClick(prompt)}
                          title={`${prompt.label} (${prompt.category})`}
                          className={cn(
                            "w-full min-w-0 max-w-full h-8 min-h-0 max-h-8 overflow-hidden justify-start text-left bg-white border border-black rounded-lg px-2 py-1 text-[10px] sm:text-[11px] font-extrabold text-black leading-none transition-all flex items-center gap-1 active:scale-[0.98] cursor-pointer disabled:cursor-wait",
                            isEmergencyMode ? "hover:bg-red-50" : "hover:bg-orange-50",
                            isThisLoading && (isEmergencyMode ? "bg-red-50 ring-1 ring-red-600" : "bg-orange-50 ring-1 ring-orange-500"),
                            activeQuickPromptId && !isThisLoading && "opacity-55"
                          )}
                        >
                          {isThisLoading ? (
                            <Loader2 className="w-3 h-3 text-black animate-spin shrink-0" />
                          ) : (
                            <span className="text-[11px] leading-none shrink-0" aria-hidden="true">
                              {prompt.icon}
                            </span>
                          )}
                          <span className="truncate whitespace-nowrap text-black font-extrabold tracking-tight">
                            {isThisLoading ? "Filling..." : prompt.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Hidden file input for phone voice memo bypass */}
              <input
                type="file"
                ref={fileInputRef}
                accept="audio/*"
                className="hidden"
                onChange={handleAudioFileUpload}
              />
              <button
                type="button"
                disabled={Boolean(activeQuickPromptId)}
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-0 py-1 text-center text-[10.5px] font-bold text-black hover:opacity-80 underline decoration-black/60 hover:decoration-black transition-colors cursor-pointer disabled:opacity-50"
              >
                Or upload an audio note file / phone memo (max 6 MB)
              </button>
            </div>
          ) : (
            /* Active Live Recording State */
            <div className="bg-gradient-to-b from-slate-900 to-slate-950 text-white rounded-2xl p-4 sm:p-6 border border-white/20 space-y-4 shadow-lg min-w-0">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-red-500 animate-ping inline-block" />
                  <span className="text-xs font-black text-red-400 uppercase tracking-widest">
                    Recording Live
                  </span>
                </div>
                <div className="bg-white/10 px-3 py-1 rounded-full text-xs font-mono font-bold text-slate-200">
                  {formatTimer(recordingDuration)} / 01:00
                </div>
              </div>

              {/* Audio Equalizer Waveform */}
              <div className="flex items-center justify-center gap-1.5 h-12 py-2">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((bar) => {
                  const dynamicHeight = Math.max(
                    8,
                    Math.min(44, audioLevel * (0.4 + (bar % 3) * 0.3))
                  );
                  return (
                    <div
                      key={bar}
                      className="w-1.5 bg-gradient-to-t from-blue-400 to-cyan-300 rounded-full transition-all duration-75"
                      style={{ height: `${dynamicHeight}px` }}
                    />
                  );
                })}
              </div>

              {/* Live Streaming Speech Preview */}
              <div className="bg-white/10 rounded-xl p-3.5 min-h-[64px] border border-white/20 text-sm leading-relaxed min-w-0 break-words">
                {transcript || interimTranscript ? (
                  <p className="text-slate-100 font-medium break-words">
                    {transcript}{" "}
                    <span className="text-blue-300 italic">{interimTranscript}</span>
                  </p>
                ) : (
                  <p className="text-slate-300 italic text-center animate-pulse">
                    Listening to your voice... start speaking now
                  </p>
                )}
              </div>

              {/* Stop / Finish Speaking Button */}
              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={stopVoiceRecording}
                  className="flex-1 p-3.5 rounded-xl bg-gradient-to-r from-red-600 to-orange-600 text-white font-black flex items-center justify-center gap-2 shadow-md hover:brightness-110 active:scale-98 transition-all cursor-pointer text-sm sm:text-base min-w-0"
                >
                  <StopCircle className="w-5 h-5 fill-white shrink-0" />
                  <span className="truncate">
                    {isEmergencyMode
                      ? "Done Speaking — Fill Emergency"
                      : "Done Speaking — Extract Job"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={cancelRecordingSession}
                  className="px-4 py-3.5 rounded-xl bg-white/10 text-white font-bold hover:bg-white/20 transition-colors cursor-pointer shrink-0"
                  title="Cancel"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* AI Processing Spinner */}
      {isProcessing && (
        <div className="bg-gradient-to-br from-blue-50 to-indigo-50/60 p-6 sm:p-8 rounded-2xl border border-black text-center space-y-3 min-w-0">
          <div className="w-14 h-14 bg-white rounded-2xl border border-black shadow-md mx-auto flex items-center justify-center">
            <Loader2 className="w-7 h-7 text-blue-600 animate-spin" />
          </div>
          <div>
            <h4 className="font-display font-black text-black text-base sm:text-lg">
              {isEmergencyMode
                ? "Structuring your emergency request..."
                : "Structuring your voice job..."}
            </h4>
            <p className="text-xs font-bold text-black/75 mt-1">
              Matching trade category, urgency, postcode, and key details
            </p>
          </div>
        </div>
      )}

      {/* Extracted Structured Job Confirmation Summary Screen */}
      {extractedJob && !isProcessing && (
        <div className="w-full max-w-full min-w-0 bg-slate-50 rounded-xl sm:rounded-2xl border border-black p-3.5 sm:p-5 space-y-4 sm:space-y-5 shadow-sm animate-in fade-in zoom-in-95 duration-200 box-border overflow-hidden">
          {/* Card Header & Status */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-black/10 pb-3.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={cn(
                  "w-8 h-8 rounded-xl text-white flex items-center justify-center shadow-xs shrink-0 mt-0.5",
                  isEmergencyMode ? "bg-red-600" : "bg-emerald-600"
                )}
              >
                {isEmergencyMode ? (
                  <AlertTriangle className="w-5 h-5 stroke-[2.5]" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 stroke-[2.5]" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={cn(
                      "text-[11px] font-black uppercase tracking-widest block",
                      isEmergencyMode ? "text-red-700" : "text-emerald-800"
                    )}
                  >
                    {isEmergencyMode ? "Emergency Voice Summary" : "AI Voice Spec Confirmation"}
                  </span>
                  <span className="bg-emerald-100 text-black text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                    Ready to Review
                  </span>
                </div>
                <span className="text-xs font-semibold text-black/75 block mt-0.5 leading-snug">
                  Review or edit your voice details before continuing
                </span>
              </div>
            </div>

            {/* Audio Memo Playback button if recorded */}
            {extractedJob.audioUrl && (
              <button
                type="button"
                onClick={handleToggleAudioPlayback}
                className="px-3 py-1.5 rounded-xl bg-white border border-black text-xs font-black text-black hover:bg-slate-100 flex items-center gap-2 cursor-pointer shadow-2xs self-start sm:self-auto shrink-0 transition-colors"
              >
                {isPlayingAudio ? (
                  <Pause className="w-3.5 h-3.5 text-red-600 fill-current" />
                ) : (
                  <Play className="w-3.5 h-3.5 text-blue-600 fill-current" />
                )}
                <span>{isPlayingAudio ? "Pause Audio Memo" : "Listen to Voice Recording"}</span>
              </button>
            )}
          </div>

          {/* Emergency Fast-Track Banner when Normal Wizard detects Emergency */}
          {!isEmergencyMode && extractedJob.urgency === "emergency" && onSwitchToEmergency && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-black text-black">Emergency urgency detected</p>
                  <p className="text-xs font-semibold text-black/75 mt-0.5">
                    Need rapid 1-hour emergency dispatch instead of the standard 5-step wizard?
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSwitchToEmergency(extractedJob)}
                className="px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
              >
                <span>Switch to Emergency Dispatch</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Form Fields */}
          <div className="space-y-3.5 sm:space-y-4 min-w-0">
            {/* Job Title Field (normal mode) */}
            {!isEmergencyMode && (
              <div className="min-w-0">
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5 flex items-center justify-between">
                  <span>Job Title</span>
                  <span className="text-[10px] font-normal text-black/60 lowercase">editable</span>
                </label>
                <input
                  type="text"
                  value={extractedJob.title}
                  onChange={(e) => setExtractedJob({ ...extractedJob, title: e.target.value })}
                  placeholder="e.g. Combi Boiler Repair & Diagnostics"
                  className="w-full min-w-0 max-w-full px-3.5 py-2.5 bg-white rounded-xl border border-black text-xs sm:text-sm font-bold text-black focus:ring-2 focus:ring-black focus:outline-hidden box-border"
                />
              </div>
            )}

            {/* Trade Category & Subcategory Selectors */}
            <div className={cn("grid grid-cols-1 gap-3 min-w-0", !isEmergencyMode && "sm:grid-cols-2")}>
              <div className="min-w-0">
                <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5 flex items-center gap-1">
                  <Wrench className="w-3.5 h-3.5 text-black shrink-0" />
                  <span>{isEmergencyMode ? "Emergency Trade Category" : "Category"}</span>
                </label>
                <select
                  value={extractedJob.category}
                  onChange={(e) => {
                    const newCat = e.target.value;
                    const catObj = categories.find(
                      (c) => c.name.toLowerCase() === newCat.toLowerCase()
                    );
                    const defaultSub = catObj?.subcategories?.[0] || "";
                    setExtractedJob({
                      ...extractedJob,
                      category: newCat,
                      subcategory: defaultSub
                    });
                  }}
                  className="w-full min-w-0 max-w-full px-3 py-2.5 bg-white rounded-xl border border-black text-xs font-bold text-black focus:ring-2 focus:ring-black focus:outline-hidden cursor-pointer box-border truncate"
                >
                  {categories.map((cat) => (
                    <option key={cat.name} value={cat.name}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              {!isEmergencyMode && (
                <div className="min-w-0">
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5 flex items-center gap-1">
                    <span>Subcategory / Speciality</span>
                  </label>
                  {availableSubcategories.length > 0 ? (
                    <select
                      value={extractedJob.subcategory || availableSubcategories[0]}
                      onChange={(e) =>
                        setExtractedJob({ ...extractedJob, subcategory: e.target.value })
                      }
                      className="w-full min-w-0 max-w-full px-3 py-2.5 bg-white rounded-xl border border-black text-xs font-bold text-black focus:ring-2 focus:ring-black focus:outline-hidden cursor-pointer box-border truncate"
                    >
                      {availableSubcategories.map((sub: string) => (
                        <option key={sub} value={sub}>
                          {sub}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={extractedJob.subcategory || ""}
                      onChange={(e) =>
                        setExtractedJob({ ...extractedJob, subcategory: e.target.value })
                      }
                      placeholder="e.g. General repair"
                      className="w-full min-w-0 max-w-full px-3 py-2.5 bg-white rounded-xl border border-black text-xs font-bold text-black focus:ring-2 focus:ring-black focus:outline-hidden box-border"
                    />
                  )}
                </div>
              )}
            </div>

            {/* Spoken Location / Postcode Preview (Editable) */}
            {(extractedJob.postcode || extractedJob.city) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                <div className="min-w-0">
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-black shrink-0" />
                    <span>Detected Postcode</span>
                  </label>
                  <input
                    type="text"
                    value={extractedJob.postcode || ""}
                    onChange={(e) =>
                      setExtractedJob({ ...extractedJob, postcode: e.target.value.toUpperCase() })
                    }
                    placeholder="e.g. M1 4BT"
                    className="w-full min-w-0 max-w-full px-3 py-2 bg-white rounded-xl border border-black text-xs font-bold text-black focus:ring-2 focus:ring-black focus:outline-hidden box-border"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5">
                    Detected Town / City
                  </label>
                  <input
                    type="text"
                    value={extractedJob.city || ""}
                    onChange={(e) => setExtractedJob({ ...extractedJob, city: e.target.value })}
                    placeholder="e.g. Manchester"
                    className="w-full min-w-0 max-w-full px-3 py-2 bg-white rounded-xl border border-black text-xs font-bold text-black focus:ring-2 focus:ring-black focus:outline-hidden box-border"
                  />
                </div>
              </div>
            )}

            {/* Urgency & Quote Scope Row (normal mode only) */}
            {!isEmergencyMode && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 min-w-0">
                <div className="min-w-0">
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-black shrink-0" />
                    <span>Urgency Level</span>
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { id: "emergency", label: "🚨 Emergency", color: "bg-red-600 text-white" },
                      { id: "asap", label: "⚡ ASAP", color: "bg-orange-500 text-white" },
                      { id: "flexible", label: "📅 Flexible", color: "bg-emerald-600 text-white" },
                      { id: "specific_date", label: "🗓️ Pick Date", color: "bg-blue-600 text-white" }
                    ].map((urg) => (
                      <button
                        key={urg.id}
                        type="button"
                        onClick={() => setExtractedJob({ ...extractedJob, urgency: urg.id as any })}
                        className={cn(
                          "px-2 py-2 rounded-lg text-[11px] font-bold transition-all border cursor-pointer text-center truncate",
                          extractedJob.urgency === urg.id
                            ? cn(urg.color, "border-black font-black shadow-xs")
                            : "bg-white text-black border-black/30 hover:border-black"
                        )}
                      >
                        {urg.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-black text-black uppercase tracking-wider mb-1.5 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-black shrink-0" />
                    <span>Quote Scope</span>
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { id: "supply_and_fit", label: "Supply & Fit" },
                      { id: "labour_only", label: "Labour Only" },
                      { id: "materials_only", label: "Materials" }
                    ].map((scope) => (
                      <button
                        key={scope.id}
                        type="button"
                        onClick={() =>
                          setExtractedJob({ ...extractedJob, quoteScope: scope.id as any })
                        }
                        className={cn(
                          "w-full px-1 py-2 rounded-lg text-[10px] sm:text-[11px] font-bold transition-all border cursor-pointer text-center leading-tight truncate",
                          extractedJob.quoteScope === scope.id
                            ? "bg-black text-white border-black font-black shadow-xs"
                            : "bg-white text-black border-black/30 hover:border-black"
                        )}
                        title={scope.label}
                      >
                        {scope.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Editable Description with Live Word Count */}
            <div className="min-w-0">
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-black text-black uppercase tracking-wider flex items-center gap-1">
                  <FileText className="w-3.5 h-3.5 text-black shrink-0" />
                  <span>
                    {isEmergencyMode
                      ? "Emergency Description (Editable)"
                      : "AI-Generated Description (Editable)"}
                  </span>
                </label>
                <span className="text-[10px] font-semibold text-black/65 shrink-0">
                  {extractedJob.description.trim().split(/\s+/).filter(Boolean).length} words
                </span>
              </div>
              <textarea
                rows={4}
                value={extractedJob.description}
                onChange={(e) => setExtractedJob({ ...extractedJob, description: e.target.value })}
                placeholder="Detailed description of the job..."
                className="w-full min-w-0 max-w-full p-3 bg-white rounded-xl border border-black text-xs sm:text-sm font-medium text-black leading-relaxed focus:ring-2 focus:ring-black focus:outline-hidden box-border"
              />
            </div>

            {/* Quick Append Tool & Key Specifications (normal mode) */}
            {!isEmergencyMode && (
              <>
                <div className="bg-white rounded-xl p-3 sm:p-3.5 border border-black space-y-2.5 min-w-0 max-w-full box-border">
                  <div className="flex items-center justify-between flex-wrap gap-1">
                    <label className="text-xs font-black text-black flex items-center gap-1.5">
                      <Edit3 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span>Quick Append to Description</span>
                    </label>
                    <span className="text-[10px] font-bold text-black/55">1-Tap Preset Additions</span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 min-w-0">
                    {[
                      "Access via side gate / key safe",
                      "Parking available on driveway",
                      "Need work completed on weekends only",
                      "Boiler error code noted on unit",
                      "Materials already on site"
                    ].map((preset, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleAppendNote(preset)}
                        className="max-w-full text-left px-2.5 py-1 bg-slate-50 hover:bg-blue-50 border border-black/30 hover:border-black rounded-lg text-[11px] font-semibold text-black transition-colors cursor-pointer active:scale-95 break-words"
                      >
                        + {preset}
                      </button>
                    ))}
                  </div>

                  <div className="flex gap-1.5 sm:gap-2 pt-1 min-w-0">
                    <input
                      type="text"
                      value={appendText}
                      onChange={(e) => setAppendText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAppendNote();
                        }
                      }}
                      placeholder="Type extra note to append..."
                      className="flex-1 min-w-0 w-full px-3 py-2 bg-slate-50 rounded-lg border border-black/40 text-xs font-medium text-black focus:bg-white focus:border-black focus:outline-hidden box-border"
                    />
                    <button
                      type="button"
                      onClick={() => handleAppendNote()}
                      disabled={!appendText.trim()}
                      className="px-2.5 sm:px-3.5 py-2 rounded-lg bg-black hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-bold transition-all cursor-pointer shrink-0"
                    >
                      <span className="hidden xs:inline">Append Note</span>
                      <span className="xs:hidden">Append</span>
                    </button>
                  </div>
                </div>

                {/* Detected Specifications / Highlights */}
                <div className="bg-white rounded-xl p-3 sm:p-3.5 border border-black space-y-2 min-w-0 max-w-full box-border">
                  <div className="flex items-center justify-between flex-wrap gap-1">
                    <span className="text-[11px] font-black text-black uppercase tracking-wider">
                      Key Specifications Detected ({extractedJob.keyHighlights?.length || 0})
                    </span>
                    <span className="text-[10px] text-black/55">Click ✕ to remove</span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 min-w-0">
                    {extractedJob.keyHighlights && extractedJob.keyHighlights.length > 0 ? (
                      extractedJob.keyHighlights.map((spec, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 border border-black/30 text-black text-xs font-bold rounded-lg max-w-full break-words"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-600 shrink-0" />
                          <span className="break-words min-w-0 leading-tight">{spec}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveHighlight(i)}
                            className="text-black/60 hover:text-red-600 hover:bg-blue-100 p-0.5 rounded-xs cursor-pointer ml-0.5 shrink-0"
                            title="Remove specification"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-black/55 italic">
                        No specific highlight tags detected.
                      </span>
                    )}
                  </div>

                  <div className="flex gap-1.5 sm:gap-2 pt-1 min-w-0">
                    <input
                      type="text"
                      value={newHighlightText}
                      onChange={(e) => setNewHighlightText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddHighlight();
                        }
                      }}
                      placeholder="Add custom spec tag (e.g. Worcester 30kW)..."
                      className="flex-1 min-w-0 w-full px-3 py-1.5 bg-slate-50 rounded-lg border border-black/40 text-xs font-medium text-black focus:bg-white focus:border-black focus:outline-hidden box-border"
                    />
                    <button
                      type="button"
                      onClick={handleAddHighlight}
                      disabled={!newHighlightText.trim()}
                      className="px-2.5 sm:px-3.5 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 disabled:opacity-40 text-black text-xs font-bold transition-all cursor-pointer shrink-0"
                    >
                      <span className="hidden xs:inline">+ Add Spec</span>
                      <span className="xs:hidden">+ Add</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Action CTAs */}
          <div className="flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-black/10">
            <button
              type="button"
              onClick={() => onApplyVoiceJob(extractedJob)}
              className={cn(
                "w-full sm:flex-1 p-3.5 rounded-xl text-white font-black flex items-center justify-center gap-2 shadow-md active:scale-98 transition-all cursor-pointer text-sm",
                isEmergencyMode
                  ? "bg-red-600 hover:bg-red-700"
                  : "bg-orange-500 hover:bg-orange-600"
              )}
            >
              <span>
                {isEmergencyMode ? "Use Voice Details & Continue" : "Confirm & Continue to Post"}
              </span>
              <ChevronRight className="w-4 h-4 stroke-[3]" />
            </button>
            <div className="grid grid-cols-2 sm:flex gap-2">
              <button
                type="button"
                onClick={() => {
                  clearRecordedAudio();
                  setExtractedJob(null);
                  setTranscript("");
                  setInterimTranscript("");
                  void startVoiceRecording();
                }}
                className="px-3.5 py-3 rounded-xl bg-white border border-black text-black font-bold hover:bg-slate-100 transition-colors flex items-center justify-center gap-1.5 text-xs cursor-pointer shadow-xs"
              >
                <RefreshCw className="w-3.5 h-3.5 text-black shrink-0" />
                <span>Speak Again</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  clearRecordedAudio();
                  setExtractedJob(null);
                  setTranscript("");
                  setInterimTranscript("");
                }}
                className="px-3.5 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-black/30 text-black font-bold transition-colors flex items-center justify-center gap-1 text-xs cursor-pointer"
              >
                <span>Discard</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
