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
