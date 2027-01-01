import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  AUDIO_TRANSCRIPTION_MODEL,
  MAX_VOICE_AUDIO_BYTES,
  normalizeAudioMimeType,
  normalizeVoiceAudioBase64,
  extractUkPostcodeFromText,
} from "../../src/services/geminiServer";
import {
  MAX_VOICE_AUDIO_FILE_BYTES,
  MAX_QUICK_JOB_PILLS,
  NORMAL_QUICK_JOB_PROMPTS,
  EMERGENCY_QUICK_JOB_PROMPTS,
  combineLiveTranscript,
  mergeDictatedText,
  stripAudioMimeCodec,
  validateAudioUploadFile,
  normalizeExtractedVoiceJob,
  resolveQuickJobPrompts,
  buildQuickJobFallback,
  mergeAiQuickJobResult,
  mapVoiceQuoteScopeToWizard,
} from "../../src/lib/voiceDictation";
import { TRADE_CATEGORIES } from "../../src/constants";

describe("Speak-to-Text Hardening (Normal & Emergency Job Wizards)", () => {
  describe("Server-side Gemini audio transcription helpers", () => {
    it("uses gemini-3.5-transcribe as the canonical audio transcription model", () => {
      expect(AUDIO_TRANSCRIPTION_MODEL).toBe("gemini-3.5-transcribe");
    });

    it("strips codec parameters and normalizes audio MIME aliases", () => {
      expect(normalizeAudioMimeType("audio/webm;codecs=opus")).toBe("audio/webm");
      expect(normalizeAudioMimeType("audio/mp4; codecs=mp4a.40.2")).toBe("audio/mp4");
      expect(normalizeAudioMimeType("audio/x-m4a")).toBe("audio/mp4");
      expect(normalizeAudioMimeType("audio/x-wav")).toBe("audio/wav");
      expect(normalizeAudioMimeType("audio/mpeg")).toBe("audio/mpeg");
      expect(normalizeAudioMimeType("")).toBe("audio/webm");
      expect(normalizeAudioMimeType("application/octet-stream")).toBe("audio/webm");
    });

    it("normalizes base64 payloads, strips data URL headers, and enforces size limits", () => {
      const sampleBase64 = Buffer.from("hello-audio-bytes").toString("base64");
      expect(normalizeVoiceAudioBase64(`data:audio/webm;base64,${sampleBase64}`)).toBe(sampleBase64);
      expect(normalizeVoiceAudioBase64(`  ${sampleBase64}\n `)).toBe(sampleBase64);

      expect(() => normalizeVoiceAudioBase64("")).toThrow(/Invalid audio recording format/i);
      expect(() => normalizeVoiceAudioBase64("not-valid-base64!!!")).toThrow(/Invalid audio recording format/i);

      const oversizedBase64 = "A".repeat(Math.ceil(((MAX_VOICE_AUDIO_BYTES + 1024) * 4) / 3));
      expect(() => normalizeVoiceAudioBase64(oversizedBase64)).toThrow(/too large/i);
    });

    it("extracts and normalizes UK postcodes from spoken text", () => {
      expect(extractUkPostcodeFromText("Boiler broken in Manchester m14bt")).toBe("M1 4BT");
      expect(extractUkPostcodeFromText("Pipe burst at sw1a 1aa kitchen")).toBe("SW1A 1AA");
      expect(extractUkPostcodeFromText("Need plumber in Leeds LS1 4DY")).toBe("LS1 4DY");
      expect(extractUkPostcodeFromText("No postcode mentioned here")).toBeNull();
    });
  });

  describe("Client voice dictation & extraction normalization helpers", () => {
    it("combines accumulated, finalized, and trailing interim speech without dropping the last clause", () => {
      expect(
        combineLiveTranscript("Kitchen pipe burst", "water is pouring out", "please send plumber today")
      ).toBe("Kitchen pipe burst water is pouring out please send plumber today");

      expect(combineLiveTranscript("", "", "only interim clause")).toBe("only interim clause");
      expect(combineLiveTranscript("First part", "", "second part")).toBe("First part second part");
    });

    it("merges newly dictated speech onto existing textarea content cleanly", () => {
      expect(mergeDictatedText("", "Pipe is leaking under sink.")).toBe("Pipe is leaking under sink.");
      expect(mergeDictatedText("Pipe is leaking.", "Stopcock is stuck.")).toBe(
        "Pipe is leaking. Stopcock is stuck."
      );
      expect(mergeDictatedText("Existing text   ", "more details")).toBe("Existing text more details");
      expect(mergeDictatedText("Line 1\n", "Line 2")).toBe("Line 1\nLine 2");
    });

    it("validates audio upload file size and format before base64 encoding", () => {
      expect(validateAudioUploadFile({ size: 0, type: "audio/webm", name: "clip.webm" }).valid).toBe(false);
      expect(
        validateAudioUploadFile({
          size: MAX_VOICE_AUDIO_FILE_BYTES + 1,
          type: "audio/mp4",
          name: "huge.m4a",
        }).valid
      ).toBe(false);
      expect(
        validateAudioUploadFile({ size: 1024, type: "application/pdf", name: "invoice.pdf" }).valid
      ).toBe(false);
      expect(
        validateAudioUploadFile({ size: 1024 * 250, type: "audio/webm;codecs=opus", name: "memo.webm" })
          .valid
      ).toBe(true);
      expect(
        validateAudioUploadFile({ size: 1024 * 500, type: "audio/x-m4a", name: "voice.m4a" }).valid
      ).toBe(true);
    });

    it("strips codec parameters on client MIME helper", () => {
      expect(stripAudioMimeCodec("audio/webm;codecs=opus")).toBe("audio/webm");
      expect(stripAudioMimeCodec(undefined)).toBe("audio/webm");
    });

    it("normalizes category casing, subcategory matching, postcode fallback, and emergency override", () => {
      const categories = [
        { name: "Plumbing", subcategories: ["Emergency Pipe Leak", "Tap & Valve Repair"] },
        { name: "Gas & Heating", subcategories: ["Boiler Repair & Servicing", "Radiator Repair"] },
      ];

      const normalized = normalizeExtractedVoiceJob(
        {
          title: "Boiler Breakdown",
          description: "Combi boiler lost pressure in Manchester M1 4BT",
          category: "gas & heating",
          subcategory: "boiler repair",
          urgency: "asap",
          quoteScope: "labour_only",
          city: "Manchester",
        },
        categories,
        { fallbackText: "Boiler broken M1 4BT" }
      );

      expect(normalized.category).toBe("Gas & Heating");
      expect(normalized.subcategory).toBe("Boiler Repair & Servicing");
      expect(normalized.postcode).toBe("M1 4BT");
      expect(normalized.city).toBe("Manchester");
      expect(normalized.urgency).toBe("asap");
      expect(normalized.quoteScope).toBe("labour_only");

      const emergencyForced = normalizeExtractedVoiceJob(
        {
          title: "",
          description: "Water pouring from ceiling in ls1 4dy",
          category: "plumbing",
          urgency: "flexible",
        },
        categories,
        { forceUrgency: "emergency" }
      );

      expect(emergencyForced.category).toBe("Plumbing");
      expect(emergencyForced.subcategory).toBe("Emergency Pipe Leak");
      expect(emergencyForced.urgency).toBe("emergency");
      expect(emergencyForced.postcode).toBe("LS1 4DY");
      expect(emergencyForced.title).toBe("Emergency Plumbing Job");
    });
  });

  describe("Wizard & backend integration invariants", () => {
    const geminiServerSrc = fs.readFileSync(
      path.resolve("src/services/geminiServer.ts"),
      "utf-8"
    );
    const voiceAssistantSrc = fs.readFileSync(
      path.resolve("src/components/voice/VoiceJobAssistant.tsx"),
      "utf-8"
    );
    const postJobWizardSrc = fs.readFileSync(
      path.resolve("src/components/PostJobWizard.tsx"),
      "utf-8"
    );
    const emergencyJobWizardSrc = fs.readFileSync(
      path.resolve("src/components/EmergencyJobWizard.tsx"),
      "utf-8"
    );

    it("removes broken gemini-2.5-flash-live-preview chat-history audio calls in geminiServer.ts", () => {
      expect(geminiServerSrc).not.toContain("gemini-2.5-flash-live-preview");
      expect(geminiServerSrc).toContain("model: AUDIO_TRANSCRIPTION_MODEL");
      expect(geminiServerSrc).toContain("normalizeAudioMimeType");
    });

    it("fixes VoiceJobAssistant stale-closure timer, interim drop, MediaRecorder flush, and stale audio ref", () => {
      expect(voiceAssistantSrc).toContain("stopVoiceRecordingRef.current()");
      expect(voiceAssistantSrc).toContain("combineLiveTranscript");
      expect(voiceAssistantSrc).toContain("finalizeMediaRecorderBlob");
      expect(voiceAssistantSrc).toContain("resetAudioPlayer");
      expect(voiceAssistantSrc).toContain("validateAudioUploadFile");
      expect(voiceAssistantSrc).toContain("onSwitchToEmergency");
    });

    it("hardens PostJobWizard voice handling, Storage upload, Step 3 dictation, and dead code removal", () => {
      expect(postJobWizardSrc).toContain("jobs/${user.uid}/audionotes/${Date.now()}_VoiceJobNote");
      expect(postJobWizardSrc).not.toContain("name: 'Voice Job Note', url: dataUrl");
      expect(postJobWizardSrc).toContain("onSwitchToEmergency={handleSwitchVoiceToEmergency}");
      expect(postJobWizardSrc).toContain("descriptionDictation");
      expect(postJobWizardSrc).toContain("Speak to Text");
      expect(postJobWizardSrc).not.toContain("handleToggleListening");
      expect(postJobWizardSrc).not.toContain("handleFallbackAudio");
      expect(postJobWizardSrc).not.toContain("handleProcessVoice");
    });

    it("adds VoiceJobAssistant (Step 1) and Speak to Text dictation (Step 2) to EmergencyJobWizard", () => {
      expect(emergencyJobWizardSrc).toContain('mode="emergency"');
      expect(emergencyJobWizardSrc).toContain("handleApplyEmergencyVoiceJob");
      expect(emergencyJobWizardSrc).toContain("emergencyDictation");
      expect(emergencyJobWizardSrc).toContain("Speak to Text");
      expect(emergencyJobWizardSrc).toContain("rawParamPostcode");
    });

    it("renders compact 2-column max-6 quick-fill pills with dark readable text and no test-AI placeholder copy", () => {
      expect(voiceAssistantSrc).toContain("grid grid-cols-2");
      expect(voiceAssistantSrc).toContain("quickPrompts.slice(0, 6)");
      expect(voiceAssistantSrc).toContain("min-h-0");
      expect(voiceAssistantSrc).toContain("max-h-8");
      expect(voiceAssistantSrc).toContain("font-extrabold");
      expect(voiceAssistantSrc).toContain("text-black");
      expect(voiceAssistantSrc).not.toContain("Or tap an example to test AI:");
      expect(voiceAssistantSrc).not.toContain("VOICE_SAMPLE_PROMPTS");
      expect(voiceAssistantSrc).not.toContain("EMERGENCY_SAMPLE_PROMPTS");
      expect(voiceAssistantSrc).not.toContain("LS1 4DY");
    });
  });

  describe("Quick-fill job pills (2x3 max-6 & real-time prefill)", () => {
    it("strictly caps normal and emergency quick-fill pills at 6 and maps to real TRADE_CATEGORIES", () => {
      expect(MAX_QUICK_JOB_PILLS).toBe(6);

      const normalPills = resolveQuickJobPrompts(TRADE_CATEGORIES, "normal");
      const emergencyPills = resolveQuickJobPrompts(TRADE_CATEGORIES, "emergency");

      expect(normalPills).toHaveLength(6);
      expect(emergencyPills).toHaveLength(6);

      for (const pill of [...normalPills, ...emergencyPills]) {
        const matchedCategory = TRADE_CATEGORIES.find((c) => c.name === pill.category);
        expect(matchedCategory).toBeDefined();
        expect(matchedCategory?.subcategories).toContain(pill.subcategory);
        expect(pill.label.length).toBeLessThanOrEqual(15);
        expect(pill.promptText).not.toMatch(/M1\s*4BT|LS1\s*4DY|Manchester|Leeds/i);
      }
    });

    it("dynamically scopes quick-fill pills to a targeted tradesperson's categories and still caps at 6", () => {
      const painterOnly = TRADE_CATEGORIES.filter((c) => c.name === "Painting & Decorating");
      const pills = resolveQuickJobPrompts(painterOnly, "normal");

      expect(pills.length).toBeGreaterThan(0);
      expect(pills.length).toBeLessThanOrEqual(6);
      for (const pill of pills) {
        expect(pill.category).toBe("Painting & Decorating");
      }
    });

    it("merges live AI extraction with canonical category safeguards and strips fabricated postcodes/cities", () => {
      const prompt = NORMAL_QUICK_JOB_PROMPTS[0];
      const merged = mergeAiQuickJobResult(
        {
          title: "Combi Boiler No Heating Diagnosis",
          description: "Boiler is running but radiators are cold and hot water is intermittent.",
          category: "Nonexistent Hallucinated Category",
          urgency: "asap",
          quoteScope: "supply_and_fit",
          postcode: "M1 4BT",
          city: "Manchester",
        },
        prompt,
        TRADE_CATEGORIES,
        "normal"
      );

      expect(merged.title).toBe("Combi Boiler No Heating Diagnosis");
      expect(merged.category).toBe(prompt.category);
      expect(merged.subcategory).toBe(prompt.subcategory);
      expect(merged.postcode).toBeUndefined();
      expect(merged.city).toBeUndefined();

      const emergencyFallback = buildQuickJobFallback(
        EMERGENCY_QUICK_JOB_PROMPTS[0],
        TRADE_CATEGORIES,
        "emergency"
      );
      expect(emergencyFallback.urgency).toBe("emergency");
      expect(emergencyFallback.category).toBe("Plumbing");
      expect(emergencyFallback.postcode).toBeUndefined();
    });

    it("maps AI quoteScope values to PostJobWizard Step 3 dropdown options", () => {
      expect(mapVoiceQuoteScopeToWizard("supply_and_fit")).toBe("complete_package");
      expect(mapVoiceQuoteScopeToWizard("labour_only")).toBe("labour_only");
      expect(mapVoiceQuoteScopeToWizard("materials_only")).toBe("materials_only");
      expect(mapVoiceQuoteScopeToWizard(undefined)).toBe("complete_package");
    });

    it("applies quick-fill pills immediately without blocking on remote AI round-trips or stuck spinners", () => {
      const voiceAssistantSrc = fs.readFileSync(
        path.resolve("src/components/voice/VoiceJobAssistant.tsx"),
        "utf-8"
      );
      const geminiClientSrc = fs.readFileSync(
        path.resolve("src/services/gemini.ts"),
        "utf-8"
      );

      const quickHandlerMatch = voiceAssistantSrc.match(
        /const handleQuickPromptClick =[\s\S]*?^\s*};/m
      );
      expect(quickHandlerMatch).toBeTruthy();
      expect(quickHandlerMatch?.[0]).toContain("buildQuickJobFallback");
      expect(quickHandlerMatch?.[0]).toContain("onApplyVoiceJob");
      expect(quickHandlerMatch?.[0]).not.toContain("processVoiceTranscript");
      expect(voiceAssistantSrc).not.toContain("Filling...");

      expect(geminiClientSrc).toContain("AbortController");
      expect(geminiClientSrc).toContain("signal: controller.signal");
    });
  });
});
