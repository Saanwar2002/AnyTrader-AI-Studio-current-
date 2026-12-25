import { useState, useRef, useEffect, useCallback } from "react";
import { transcribeVoiceAudio } from "@/src/services/gemini";

export const MAX_VOICE_AUDIO_FILE_BYTES = 6 * 1024 * 1024; // 6 MB client cap (base64 stays < 8.5 MB, safely under 10 MB API limit)

export interface ExtractedVoiceJob {
  title: string;
  description: string;
  category: string;
  subcategory?: string;
  urgency: "emergency" | "asap" | "flexible" | "specific_date";
  quoteScope?: "supply_and_fit" | "labour_only" | "materials_only";
  city?: string;
  postcode?: string;
  estimatedCompletionTime?: string;
  estimatedCompletionTimeUnit?: "hours" | "days" | "weeks";
  keyHighlights?: string[];
  transcript?: string;
  audioBlob?: Blob;
  audioUrl?: string;
}

export function stripAudioMimeCodec(mimeType?: string): string {
  if (!mimeType || typeof mimeType !== "string") return "audio/webm";
  const base = mimeType.split(";")[0].trim().toLowerCase();
  return base || "audio/webm";
}

export function extractUkPostcode(text?: string): string | undefined {
  if (!text || typeof text !== "string") return undefined;
  const match = text.match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i);
  if (!match) return undefined;
  return `${match[1].toUpperCase()} ${match[2].toUpperCase()}`;
}

export function combineLiveTranscript(
  accumulated: string,
  sessionFinal: string,
  interim: string
): string {
  const parts = [accumulated, sessionFinal, interim]
    .map((part) => (part || "").trim())
    .filter(Boolean);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function mergeDictatedText(existing: string, dictated: string): string {
  const cleanDictated = (dictated || "").trim();
  if (!cleanDictated) return existing || "";
  const rawExisting = existing || "";
  if (!rawExisting.trim()) return cleanDictated;
  if (/\n[ \t]*$/.test(rawExisting)) {
    return `${rawExisting.replace(/[ \t]+$/, "")}${cleanDictated}`;
  }
  const cleanExisting = rawExisting.replace(/[ \t]+$/, "");
  return `${cleanExisting} ${cleanDictated}`;
}

const ALLOWED_AUDIO_EXTENSIONS = /\.(webm|mp4|m4a|mp3|mpeg|wav|ogg|oga|flac|aac|aiff|3gp)$/i;

export function validateAudioUploadFile(file: {
  size: number;
  type?: string;
  name?: string;
}): { valid: boolean; error?: string } {
  if (!file || typeof file.size !== "number" || file.size <= 0) {
    return { valid: false, error: "Selected audio file is empty." };
  }
  if (file.size > MAX_VOICE_AUDIO_FILE_BYTES) {
    return {
      valid: false,
      error: "Audio file is too large (max 6 MB). Please record a shorter clip or speak directly.",
    };
  }
  const type = (file.type || "").toLowerCase();
  const name = file.name || "";
  const isAudioMime = type.startsWith("audio/") || type === "video/webm" || type === "video/mp4";
  const isAudioExt = ALLOWED_AUDIO_EXTENSIONS.test(name);
  if (type && !isAudioMime && !isAudioExt) {
    return {
      valid: false,
      error: "Unsupported file format. Please upload an audio recording (MP3, M4A, WAV, or WebM).",
    };
  }
  return { valid: true };
}

const VALID_URGENCIES = new Set(["emergency", "asap", "flexible", "specific_date"]);
const VALID_SCOPES = new Set(["supply_and_fit", "labour_only", "materials_only"]);
const VALID_TIME_UNITS = new Set(["hours", "days", "weeks"]);

export function normalizeExtractedVoiceJob(
  raw: any,
  categories: Array<{ name: string; subcategories?: string[] }>,
  options?: {
    fallbackText?: string;
    forceUrgency?: "emergency";
    audioBlob?: Blob;
    audioUrl?: string;
  }
): ExtractedVoiceJob {
  const fallbackCategory = categories[0]?.name || "General Building";
  const rawCategory = typeof raw?.category === "string" ? raw.category.trim() : "";

  let catObj = categories.find(
    (c) => c.name.toLowerCase() === rawCategory.toLowerCase()
  );
  if (!catObj && rawCategory) {
    const lowerRaw = rawCategory.toLowerCase();
    catObj = categories.find(
      (c) =>
        c.name.toLowerCase().includes(lowerRaw) ||
        lowerRaw.includes(c.name.toLowerCase())
    );
  }
  const resolvedCategory = catObj?.name || rawCategory || fallbackCategory;

  let matchedSub = typeof raw?.subcategory === "string" ? raw.subcategory.trim() : "";
  if (catObj && Array.isArray(catObj.subcategories) && catObj.subcategories.length > 0) {
    if (!matchedSub || !catObj.subcategories.includes(matchedSub)) {
      const lowerSub = matchedSub.toLowerCase();
      const found = lowerSub
        ? catObj.subcategories.find(
            (s) =>
              s.toLowerCase() === lowerSub ||
              s.toLowerCase().includes(lowerSub) ||
              lowerSub.includes(s.toLowerCase())
          )
        : undefined;
      matchedSub = found || catObj.subcategories[0];
    }
  }

  const rawUrgency = typeof raw?.urgency === "string" ? raw.urgency.trim().toLowerCase() : "";
  const urgency: ExtractedVoiceJob["urgency"] = options?.forceUrgency
    ? options.forceUrgency
    : VALID_URGENCIES.has(rawUrgency)
      ? (rawUrgency as ExtractedVoiceJob["urgency"])
      : "flexible";

  const rawScope = typeof raw?.quoteScope === "string" ? raw.quoteScope.trim().toLowerCase() : "";
  const quoteScope: ExtractedVoiceJob["quoteScope"] = VALID_SCOPES.has(rawScope)
    ? (rawScope as ExtractedVoiceJob["quoteScope"])
    : "supply_and_fit";

  const rawUnit =
    typeof raw?.estimatedCompletionTimeUnit === "string"
      ? raw.estimatedCompletionTimeUnit.trim().toLowerCase()
      : "";
  const estimatedCompletionTimeUnit: ExtractedVoiceJob["estimatedCompletionTimeUnit"] =
    VALID_TIME_UNITS.has(rawUnit)
      ? (rawUnit as ExtractedVoiceJob["estimatedCompletionTimeUnit"])
      : "hours";

  const description =
    (typeof raw?.description === "string" && raw.description.trim()) ||
    options?.fallbackText?.trim() ||
    "Voice recording dictated by homeowner";

  const transcript =
    (typeof raw?.transcript === "string" && raw.transcript.trim()) ||
    options?.fallbackText?.trim() ||
    undefined;

  const postcode =
    extractUkPostcode(raw?.postcode) ||
    extractUkPostcode(transcript) ||
    extractUkPostcode(description);

  const city =
    typeof raw?.city === "string" && raw.city.trim() ? raw.city.trim() : undefined;

  const keyHighlights = Array.isArray(raw?.keyHighlights)
    ? raw.keyHighlights
        .filter((h: unknown): h is string => typeof h === "string" && h.trim().length > 0)
        .map((h: string) => h.trim())
        .slice(0, 6)
    : [];

  return {
    title:
      (typeof raw?.title === "string" && raw.title.trim()) ||
      (urgency === "emergency" ? `Emergency ${resolvedCategory} Job` : "Home Repair & Trade Service"),
    description,
    category: resolvedCategory,
    subcategory: matchedSub || undefined,
    urgency,
    quoteScope,
    city,
    postcode,
    estimatedCompletionTime:
      typeof raw?.estimatedCompletionTime === "string" && raw.estimatedCompletionTime.trim()
        ? raw.estimatedCompletionTime.trim()
        : "1-2",
    estimatedCompletionTimeUnit,
    keyHighlights,
    transcript,
    audioBlob: options?.audioBlob,
    audioUrl: options?.audioUrl,
  };
}

export function selectSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return "";
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      if (base64) resolve(base64);
      else reject(new Error("Failed to encode audio recording"));
    };
    reader.onerror = () => reject(reader.error || new Error("Failed to read audio recording"));
    reader.readAsDataURL(blob);
  });
}

interface UseVoiceDictationOptions {
  onTranscript: (text: string) => void;
  maxDurationSeconds?: number;
  onPermissionDenied?: () => void;
}

export function useVoiceDictation({
  onTranscript,
  maxDurationSeconds = 60,
  onPermissionDenied,
}: UseVoiceDictationOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [duration, setDuration] = useState(0);
  const [livePreview, setLivePreview] = useState("");
  const [error, setError] = useState<string | null>(null);

  const isRecordingRef = useRef(false);
  const intentionalStopRef = useRef(false);
  const accumulatedRef = useRef("");
  const sessionFinalRef = useRef("");
  const interimRef = useRef("");
  const restartCountRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRecognitionRef = useRef<any>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  const onPermissionDeniedRef = useRef(onPermissionDenied);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    onPermissionDeniedRef.current = onPermissionDenied;
  }, [onPermissionDenied]);

  const cleanupTracksAndTimers = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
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
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const finalizeMediaRecorder = useCallback(async (): Promise<Blob | null> => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") {
      if (chunksRef.current.length > 0) {
        return new Blob(chunksRef.current, {
          type: stripAudioMimeCodec(recorder?.mimeType || "audio/webm"),
        });
      }
      return null;
    }

    return new Promise<Blob | null>((resolve) => {
      let settled = false;
      const finish = (blob: Blob | null) => {
        if (settled) return;
        settled = true;
        resolve(blob);
      };

      const safetyTimeout = setTimeout(() => {
        if (chunksRef.current.length > 0) {
          finish(
            new Blob(chunksRef.current, {
              type: stripAudioMimeCodec(recorder.mimeType || "audio/webm"),
            })
          );
        } else {
          finish(null);
        }
      }, 1500);

      recorder.onstop = () => {
        clearTimeout(safetyTimeout);
        if (chunksRef.current.length > 0) {
          finish(
            new Blob(chunksRef.current, {
              type: stripAudioMimeCodec(recorder.mimeType || "audio/webm"),
            })
          );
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

  const cancelDictation = useCallback(() => {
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
    chunksRef.current = [];
    cleanupTracksAndTimers();
    setIsRecording(false);
    setLivePreview("");
    setDuration(0);
  }, [cleanupTracksAndTimers]);

  const stopDictation = useCallback(async () => {
    if (!isRecordingRef.current) return;
    intentionalStopRef.current = true;
    isRecordingRef.current = false;
    setIsRecording(false);

    const capturedLiveText = combineLiveTranscript(
      accumulatedRef.current,
      sessionFinalRef.current,
      interimRef.current
    );

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onend = null;
        speechRecognitionRef.current.stop();
      } catch {}
      speechRecognitionRef.current = null;
    }

    // Wait for MediaRecorder to flush final chunks BEFORE stopping audio tracks
    const audioBlob = await finalizeMediaRecorder();
    mediaRecorderRef.current = null;
    cleanupTracksAndTimers();
    setLivePreview("");

    if (capturedLiveText) {
      onTranscriptRef.current(capturedLiveText);
      return;
    }

    if (audioBlob && audioBlob.size > 0) {
      setIsTranscribing(true);
      setError(null);
      try {
        const base64Audio = await blobToBase64(audioBlob);
        const transcribed = await transcribeVoiceAudio(
          base64Audio,
          stripAudioMimeCodec(audioBlob.type)
        );
        const cleanText = (transcribed || "").trim();
        if (cleanText) {
          onTranscriptRef.current(cleanText);
        } else {
          setError("No speech was detected. Please speak clearly and try again.");
        }
      } catch (err: any) {
        console.error("Dictation fallback transcription failed:", err);
        setError(
          err?.message || "Could not transcribe audio right now. Please type your details."
        );
      } finally {
        setIsTranscribing(false);
      }
    } else {
      setError("No speech was detected. Please try speaking again.");
    }
  }, [cleanupTracksAndTimers, finalizeMediaRecorder]);

  const stopDictationRef = useRef(stopDictation);
  useEffect(() => {
    stopDictationRef.current = stopDictation;
  }, [stopDictation]);

  const startDictation = useCallback(async () => {
    if (isRecordingRef.current || isTranscribing) return;
    setError(null);
    setLivePreview("");
    setDuration(0);
    accumulatedRef.current = "";
    sessionFinalRef.current = "";
    interimRef.current = "";
    restartCountRef.current = 0;
    chunksRef.current = [];
    intentionalStopRef.current = false;

    if (!navigator?.mediaDevices?.getUserMedia) {
      setError("Microphone recording is not supported in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      if (typeof MediaRecorder !== "undefined") {
        const preferredMime = selectSupportedAudioMimeType();
        const recorder = new MediaRecorder(
          stream,
          preferredMime ? { mimeType: preferredMime } : undefined
        );
        mediaRecorderRef.current = recorder;
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            chunksRef.current.push(event.data);
          }
        };
        recorder.start(250);
      }

      isRecordingRef.current = true;
      setIsRecording(true);

      timerRef.current = setInterval(() => {
        setDuration((prev) => {
          const next = prev + 1;
          if (next >= maxDurationSeconds) {
            void stopDictationRef.current();
            return maxDurationSeconds;
          }
          return next;
        });
      }, 1000);

      const SpeechRecognitionCtor =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (SpeechRecognitionCtor) {
        const launchRecognition = () => {
          if (!isRecordingRef.current || intentionalStopRef.current) return;
          try {
            const recognition = new SpeechRecognitionCtor();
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
              sessionFinalRef.current = finalStr.trim();
              interimRef.current = interimStr.trim();
              setLivePreview(
                combineLiveTranscript(
                  accumulatedRef.current,
                  sessionFinalRef.current,
                  interimRef.current
                )
              );
            };

            recognition.onerror = (err: any) => {
              const code = err?.error;
              if (code === "not-allowed" || code === "service-not-allowed") {
                onPermissionDeniedRef.current?.();
              } else if (code !== "no-speech" && code !== "aborted") {
                console.warn("Web Speech dictation notice:", code);
              }
            };

            recognition.onend = () => {
              // Commit finalized/interim text from this session before restarting on mobile browsers
              const committed = combineLiveTranscript(
                accumulatedRef.current,
                sessionFinalRef.current,
                interimRef.current
              );
              accumulatedRef.current = committed;
              sessionFinalRef.current = "";
              interimRef.current = "";

              if (
                isRecordingRef.current &&
                !intentionalStopRef.current &&
                restartCountRef.current < 8
              ) {
                restartCountRef.current += 1;
                setTimeout(() => {
                  launchRecognition();
                }, 150);
              }
            };

            recognition.start();
          } catch (e) {
            console.warn("Web Speech dictation start notice:", e);
          }
        };

        launchRecognition();
      }
    } catch (err: any) {
      console.error("Dictation microphone access failed:", err);
      cancelDictation();
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        onPermissionDeniedRef.current?.();
        setError("Microphone permission was denied. Please allow microphone access in your browser settings.");
      } else {
        setError("Could not access microphone. Please check your device settings or type below.");
      }
    }
  }, [cancelDictation, isTranscribing, maxDurationSeconds]);

  useEffect(() => {
    return () => {
      cancelDictation();
    };
  }, [cancelDictation]);

  return {
    isRecording,
    isTranscribing,
    duration,
    livePreview,
    error,
    startDictation,
    stopDictation,
    cancelDictation,
    clearError: () => setError(null),
  };
}

export const MAX_QUICK_JOB_PILLS = 6;
export const MAX_QUICK_PILL_LABEL_LENGTH = 15;

export interface QuickJobCategoryLike {
  name: string;
  icon?: string;
  subcategories?: string[];
}

export interface QuickJobPrompt {
  id: string;
  icon: string;
  label: string;
  category: string;
  subcategory: string;
  title: string;
  description: string;
  urgency: ExtractedVoiceJob["urgency"];
  quoteScope: NonNullable<ExtractedVoiceJob["quoteScope"]>;
  estimatedCompletionTime: string;
  estimatedCompletionTimeUnit: NonNullable<ExtractedVoiceJob["estimatedCompletionTimeUnit"]>;
  keyHighlights: string[];
  promptText: string;
}

export const NORMAL_QUICK_JOB_PROMPTS: QuickJobPrompt[] = [
  {
    id: "boiler-repair",
    icon: "🔥",
    label: "Boiler repair",
    category: "Plumbing",
    subcategory: "Boiler Servicing & Repair",
    title: "Boiler Breakdown & Heating Repair",
    description:
      "My boiler has stopped heating properly or lost hot water and needs a qualified heating engineer to diagnose the fault and carry out the repair.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Boiler fault diagnosis", "Heating & hot water check", "Gas Safe / qualified engineer"],
    promptText:
      "My boiler has stopped heating properly or lost hot water. Need a qualified boiler engineer to inspect, diagnose the fault, and repair it as soon as possible.",
  },
  {
    id: "fuse-box-trip",
    icon: "⚡",
    label: "Fuse box trip",
    category: "Electrical",
    subcategory: "Consumer Unit (Fuse Box) Replacement",
    title: "Fuse Box / RCD Tripping Inspection",
    description:
      "The RCD or circuit breaker on our consumer unit keeps tripping. Need a certified electrician to test the circuit, locate the electrical fault, and fix it safely.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["RCD / fuse box fault finding", "Circuit safety testing", "Certified UK electrician"],
    promptText:
      "The RCD trip switch in our consumer unit keeps tripping. Need a certified electrician to inspect the fuse box, trace the faulty circuit, and repair it.",
  },
  {
    id: "leaking-pipe",
    icon: "💧",
    label: "Leaking pipe",
    category: "Plumbing",
    subcategory: "Leak Detection & Repair",
    title: "Leaking Pipe Detection & Repair",
    description:
      "There is an active water leak from a pipe, joint, or valve inside the property. Need a qualified plumber to locate the source, stop the leak, and repair or replace the damaged section.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Active water leak", "Pipe & valve inspection", "Supply & fit replacement parts"],
    promptText:
      "There is an active water leak coming from a pipe or valve in the property. Need a qualified plumber to locate and repair the leak promptly.",
  },
  {
    id: "roof-leak",
    icon: "🏠",
    label: "Roof leak",
    category: "Roofing",
    subcategory: "Roof Repair (slate, tile, flat)",
    title: "Roof Leak Inspection & Repair",
    description:
      "Water is getting in through the roof or damaged tiles/flashing. Need an experienced roofer to inspect the roof, identify the entry point, and carry out a weatherproof repair.",
    urgency: "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "2-4",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Roof water ingress check", "Tile, slate or flashing repair", "Weatherproof finish"],
    promptText:
      "Our roof is leaking and needs an experienced roofer to inspect for slipped tiles, flashing, or felt damage and make it watertight.",
  },
  {
    id: "tarmac-driveway",
    icon: "🛣️",
    label: "Tarmac drive",
    category: "Ready-Mix Concrete & Tarmacadam Surfacing",
    subcategory: "Tarmac Driveway Surfacing, Resurfacing & Red Tarmac",
    title: "Tarmac Driveway Surfacing / Resurfacing",
    description:
      "Looking to surface or resurface our driveway with tarmacadam, including proper base preparation, edging, and drainage check. Please quote for full supply and installation.",
    urgency: "flexible",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "2-3",
    estimatedCompletionTimeUnit: "days",
    keyHighlights: ["Driveway surfacing / resurfacing", "Sub-base & edging prep", "Full supply & lay quote"],
    promptText:
      "Looking to surface or resurface our driveway with new tarmacadam including sub-base preparation, edging, and drainage check.",
  },
  {
    id: "ready-mix-concrete",
    icon: "🧱",
    label: "Ready-mix",
    category: "Ready-Mix Concrete & Tarmacadam Surfacing",
    subcategory: "Ready-Mix Concrete Drum Mixer Delivery (C20, C25, C30, C35)",
    title: "Ready-Mix Concrete Supply & Delivery",
    description:
      "Require ready-mix concrete delivered to site for foundation footings, slab, or base work. Please confirm mix grade options, delivery access, and pump availability if required.",
    urgency: "flexible",
    quoteScope: "materials_only",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Ready-mix concrete delivery", "Footings / slab pour", "Confirm grade & pump access"],
    promptText:
      "Need ready-mix concrete delivered for foundation footings or base slab work, with option for concrete pump or barrowing if needed.",
  },
];

export const EMERGENCY_QUICK_JOB_PROMPTS: QuickJobPrompt[] = [
  {
    id: "emergency-burst-pipe",
    icon: "💧",
    label: "Burst pipe",
    category: "Plumbing",
    subcategory: "Emergency Plumbing (24/7)",
    title: "Emergency Burst Pipe Repair",
    description:
      "A water pipe has burst and is actively leaking inside the property. Need an emergency plumber immediately to isolate the water supply and carry out an urgent repair.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Active burst pipe", "Urgent water isolation", "24/7 emergency plumber"],
    promptText:
      "A pipe has burst and water is leaking fast inside the property. Need an emergency plumber right away to isolate and repair the burst pipe.",
  },
  {
    id: "emergency-gas-boiler",
    icon: "🔥",
    label: "Boiler fault",
    category: "Gas Engineering",
    subcategory: "Gas Leak Detection & Repair",
    title: "Emergency Gas / Boiler Fault",
    description:
      "Urgent gas or boiler safety fault with loss of heating/hot water or suspected gas issue. Need a Gas Safe registered engineer urgently to make safe and repair.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Gas Safe engineer required", "Urgent safety check", "Emergency repair"],
    promptText:
      "Urgent gas or boiler fault at the property with no heating or hot water. Need an emergency Gas Safe registered engineer immediately.",
  },
  {
    id: "emergency-power-trip",
    icon: "⚡",
    label: "Power trip",
    category: "Electrical",
    subcategory: "Emergency Electrician (24/7)",
    title: "Emergency Power Outage / Tripping",
    description:
      "The main RCD or fuse box keeps tripping and power cannot be safely restored. Need an emergency certified electrician immediately to make the installation safe and restore power.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Main fuse box tripping", "Loss of power", "Emergency certified electrician"],
    promptText:
      "Our main fuse box RCD keeps tripping and we have lost power. Need an emergency electrician immediately to diagnose the fault and restore power safely.",
  },
  {
    id: "emergency-locked-out",
    icon: "🔒",
    label: "Locked out",
    category: "Locksmith",
    subcategory: "Emergency Lockout (24/7)",
    title: "Emergency Lockout / Broken Lock",
    description:
      "Unable to gain entry or secure the external door due to a jammed, snapped, or broken lock mechanism. Need an emergency locksmith urgently for non-destructive entry and lock replacement.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Door cannot lock or open", "Urgent property security", "24/7 emergency locksmith"],
    promptText:
      "Our external door lock has broken or jammed and we are locked out or cannot secure the property. Need an emergency locksmith right away.",
  },
  {
    id: "emergency-roof-leak",
    icon: "🏠",
    label: "Roof leak",
    category: "Roofing",
    subcategory: "Emergency Roof Repair",
    title: "Emergency Storm Roof Leak",
    description:
      "Active water is coming through the roof/ceiling following wind or rain damage. Need an emergency roofer to attend urgently, weatherproof the breach, and prevent further water damage.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Active roof water ingress", "Urgent weatherproofing", "Emergency roofer"],
    promptText:
      "Water is actively leaking through the roof after storm or tile damage. Need an emergency roofer urgently to make it watertight.",
  },
  {
    id: "emergency-blocked-drain",
    icon: "🪠",
    label: "Blocked drain",
    category: "Guttering & Drainage",
    subcategory: "Drain Unblocking & CCTV Survey",
    title: "Emergency Blocked Drain / Overflow",
    description:
      "A main drain or toilet/waste pipe is severely blocked and backing up or overflowing. Need an emergency drainage specialist immediately to clear the blockage.",
    urgency: "emergency",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-2",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: ["Drain backing up / overflowing", "Urgent unblocking", "Emergency drainage engineer"],
    promptText:
      "Our main drain or waste pipe is severely blocked and backing up. Need an emergency drainage engineer right away to clear the blockage.",
  },
];

export function compactQuickPillLabel(text: string): string {
  const cleaned = text
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= MAX_QUICK_PILL_LABEL_LENGTH) return cleaned;

  const firstSegment = cleaned.split(/[\/,&]/)[0].trim();
  if (firstSegment.length >= 4 && firstSegment.length <= MAX_QUICK_PILL_LABEL_LENGTH) {
    return firstSegment;
  }

  const twoWords = firstSegment.split(/\s+/).slice(0, 2).join(" ");
  if (twoWords.length <= MAX_QUICK_PILL_LABEL_LENGTH) {
    return twoWords;
  }

  return `${twoWords.slice(0, MAX_QUICK_PILL_LABEL_LENGTH - 1).trim()}…`;
}

export interface QuickFillPillsPayload {
  mode: "auto" | "manual";
  normal: QuickJobPrompt[];
  emergency: QuickJobPrompt[];
  updatedAt?: string;
  lastAutoRefreshedAt?: string;
  sourceWindowDays?: number;
  analyzedSearches?: number;
  analyzedJobs?: number;
}

function buildDynamicPromptForCategory(
  category: QuickJobCategoryLike,
  subcategory: string | undefined,
  mode: "normal" | "emergency",
  index: number
): QuickJobPrompt {
  const sub = subcategory?.trim() || category.subcategories?.[0] || "";
  const label = compactQuickPillLabel(sub || category.name);
  const isEmergency = mode === "emergency";
  const safeIcon =
    typeof category.icon === "string" && category.icon.trim() && !/^[a-zA-Z]+$/.test(category.icon.trim())
      ? category.icon.trim()
      : isEmergency
        ? "🚨"
        : "🔧";

  const title = sub
    ? isEmergency
      ? `Emergency ${sub}`
      : sub
    : isEmergency
      ? `Emergency ${category.name} Callout`
      : `${category.name} Service Request`;

  const description = isEmergency
    ? `Urgent ${sub || category.name} issue requiring an emergency specialist as soon as possible. Please confirm earliest arrival time and callout details.`
    : `Looking for an experienced ${category.name} specialist to help with ${sub || category.name}. Please provide a clear quote and earliest availability.`;

  return {
    id: `dynamic-${category.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${index}`,
    icon: safeIcon,
    label,
    category: category.name,
    subcategory: sub,
    title,
    description,
    urgency: isEmergency ? "emergency" : "asap",
    quoteScope: "supply_and_fit",
    estimatedCompletionTime: "1-3",
    estimatedCompletionTimeUnit: "hours",
    keyHighlights: [category.name, sub || "Qualified specialist", isEmergency ? "Urgent response" : "Flexible quote"],
    promptText: description,
  };
}

export function resolveQuickJobPrompts(
  categories: QuickJobCategoryLike[],
  mode: "normal" | "emergency" = "normal",
  dynamicOverrides?: QuickJobPrompt[] | null
): QuickJobPrompt[] {
  const defaultBase = mode === "emergency" ? EMERGENCY_QUICK_JOB_PROMPTS : NORMAL_QUICK_JOB_PROMPTS;
  const sanitizedOverrides = Array.isArray(dynamicOverrides)
    ? dynamicOverrides
        .filter((p) => p && typeof p.label === "string" && p.label.trim() && typeof p.category === "string" && p.category.trim())
        .map((p) => ({
          ...p,
          label: compactQuickPillLabel(p.label),
          urgency: mode === "emergency" ? ("emergency" as const) : p.urgency || "asap",
        }))
    : [];

  const basePrompts: QuickJobPrompt[] = [];
  const seenBaseIds = new Set<string>();
  const seenBaseLabels = new Set<string>();
  for (const item of [...sanitizedOverrides, ...defaultBase]) {
    const idKey = String(item.id || "").toLowerCase();
    const labelKey = item.label.toLowerCase();
    if (seenBaseLabels.has(labelKey) || (idKey && seenBaseIds.has(idKey))) continue;
    if (idKey) seenBaseIds.add(idKey);
    seenBaseLabels.add(labelKey);
    basePrompts.push(item);
  }

  if (!Array.isArray(categories) || categories.length === 0) {
    return basePrompts.slice(0, MAX_QUICK_JOB_PILLS);
  }

  const categoryByLower = new Map<string, QuickJobCategoryLike>();
  for (const cat of categories) {
    if (cat?.name) {
      categoryByLower.set(cat.name.toLowerCase(), cat);
    }
  }

  const matchedBase: QuickJobPrompt[] = [];
  for (const prompt of basePrompts) {
    const matchedCat = categoryByLower.get(prompt.category.toLowerCase());
    if (matchedCat) {
      matchedBase.push({
        ...prompt,
        category: matchedCat.name,
      });
    }
    if (matchedBase.length >= MAX_QUICK_JOB_PILLS) break;
  }

  if (matchedBase.length >= MAX_QUICK_JOB_PILLS) {
    return matchedBase.slice(0, MAX_QUICK_JOB_PILLS);
  }

  const results = [...matchedBase];
  const usedLabels = new Set(results.map((r) => r.label.toLowerCase()));
  let dynamicIdx = 0;

  for (const cat of categories) {
    if (results.length >= MAX_QUICK_JOB_PILLS) break;
    const subs =
      Array.isArray(cat.subcategories) && cat.subcategories.length > 0
        ? cat.subcategories
        : [undefined];

    for (const sub of subs) {
      if (results.length >= MAX_QUICK_JOB_PILLS) break;
      const candidate = buildDynamicPromptForCategory(cat, sub, mode, dynamicIdx++);
      if (!usedLabels.has(candidate.label.toLowerCase())) {
        usedLabels.add(candidate.label.toLowerCase());
        results.push(candidate);
      }
      if (categories.length >= 3) break;
    }
  }

  return results.slice(0, MAX_QUICK_JOB_PILLS);
}

export function buildQuickJobFallback(
  prompt: QuickJobPrompt,
  categories: QuickJobCategoryLike[],
  mode: "normal" | "emergency" = "normal"
): ExtractedVoiceJob {
  const normalized = normalizeExtractedVoiceJob(
    {
      title: prompt.title,
      description: prompt.description,
      category: prompt.category,
      subcategory: prompt.subcategory,
      urgency: mode === "emergency" ? "emergency" : prompt.urgency,
      quoteScope: prompt.quoteScope,
      estimatedCompletionTime: prompt.estimatedCompletionTime,
      estimatedCompletionTimeUnit: prompt.estimatedCompletionTimeUnit,
      keyHighlights: prompt.keyHighlights,
      transcript: prompt.promptText,
    },
    categories,
    {
      fallbackText: prompt.description,
      forceUrgency: mode === "emergency" ? "emergency" : undefined,
    }
  );

  return {
    ...normalized,
    postcode: undefined,
    city: undefined,
  };
}

export function mergeAiQuickJobResult(
  aiRaw: any,
  prompt: QuickJobPrompt,
  categories: QuickJobCategoryLike[],
  mode: "normal" | "emergency" = "normal"
): ExtractedVoiceJob {
  const fallback = buildQuickJobFallback(prompt, categories, mode);

  const aiCategoryRaw = typeof aiRaw?.category === "string" ? aiRaw.category.trim() : "";
  const aiCategoryExists =
    aiCategoryRaw.length > 0 &&
    categories.some((c) => c.name.toLowerCase() === aiCategoryRaw.toLowerCase());

  const mergedRaw = {
    ...aiRaw,
    title: typeof aiRaw?.title === "string" && aiRaw.title.trim() ? aiRaw.title.trim() : fallback.title,
    description:
      typeof aiRaw?.description === "string" && aiRaw.description.trim()
        ? aiRaw.description.trim()
        : fallback.description,
    category: aiCategoryExists ? aiCategoryRaw : fallback.category,
    subcategory:
      aiCategoryExists && typeof aiRaw?.subcategory === "string" && aiRaw.subcategory.trim()
        ? aiRaw.subcategory.trim()
        : fallback.subcategory,
    urgency: mode === "emergency" ? "emergency" : aiRaw?.urgency || fallback.urgency,
    quoteScope: aiRaw?.quoteScope || fallback.quoteScope,
    estimatedCompletionTime: aiRaw?.estimatedCompletionTime || fallback.estimatedCompletionTime,
    estimatedCompletionTimeUnit:
      aiRaw?.estimatedCompletionTimeUnit || fallback.estimatedCompletionTimeUnit,
    keyHighlights:
      Array.isArray(aiRaw?.keyHighlights) && aiRaw.keyHighlights.length > 0
        ? aiRaw.keyHighlights
        : fallback.keyHighlights,
    postcode: "",
    city: "",
  };

  const normalized = normalizeExtractedVoiceJob(mergedRaw, categories, {
    fallbackText: fallback.description,
    forceUrgency: mode === "emergency" ? "emergency" : undefined,
  });

  return {
    ...normalized,
    postcode: undefined,
    city: undefined,
  };
}

export function mapVoiceQuoteScopeToWizard(
  rawScope?: ExtractedVoiceJob["quoteScope"] | string
): "complete_package" | "labour_only" | "materials_only" {
  const token = String(rawScope || "").trim().toLowerCase();
  if (token === "labour_only" || token === "labor_only") return "labour_only";
  if (token === "materials_only" || token === "supply_only") return "materials_only";
  return "complete_package";
}

