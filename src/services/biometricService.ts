import {
  readSafeLocalStorage,
  removeSafeLocalStorage,
  writeSafeLocalStorage,
} from "@/src/lib/profileUtilitiesHelpers";

export interface BiometricStatus {
  available: boolean;
  type: "face" | "fingerprint" | "none" | "biometric";
}

export interface BiometricCredentials {
  email: string;
  enrolledAt: number;
}

const ENABLE_KEY = "anytrader_biometrics_enabled";
const CRED_KEY = "anytrader_biometric_credentials";
const SKIP_KEY = "anytrader_biometric_prompt_skipped";

export const BiometricService = {
  /**
   * Checks if browser WebAuthn / biometric quick-fill support is available.
   */
  async checkAvailability(): Promise<BiometricStatus> {
    const hasWebAuthn = typeof window !== "undefined" && !!window.PublicKeyCredential;
    return {
      available: hasWebAuthn,
      type: hasWebAuthn ? "fingerprint" : "none",
    };
  },

  /**
   * Web biometric helper (returns true so components can display the web confirmation flow).
   */
  async authenticate(_reason: string = "Authenticate to access your AnyTrader account"): Promise<boolean> {
    return true;
  },

  isEnabled(): boolean {
    return readSafeLocalStorage(ENABLE_KEY) === "true";
  },

  isPromptSkipped(): boolean {
    return readSafeLocalStorage(SKIP_KEY) === "true";
  },

  setPromptSkipped(skipped: boolean): void {
    if (skipped) {
      writeSafeLocalStorage(SKIP_KEY, "true");
    } else {
      removeSafeLocalStorage(SKIP_KEY);
    }
  },

  async enroll(email: string): Promise<boolean> {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return false;
    }
    try {
      const enabledOk = writeSafeLocalStorage(ENABLE_KEY, "true");
      removeSafeLocalStorage(CRED_KEY);

      const payload: BiometricCredentials = {
        email: cleanEmail,
        enrolledAt: Date.now(),
      };
      const credOk = writeSafeLocalStorage(CRED_KEY, JSON.stringify(payload));
      return enabledOk && credOk;
    } catch (err) {
      console.error("[BiometricService] Enrollment failed:", err);
      return false;
    }
  },

  disable(): void {
    removeSafeLocalStorage(ENABLE_KEY);
    removeSafeLocalStorage(CRED_KEY);
  },

  getCredentials(): BiometricCredentials | null {
    if (!this.isEnabled()) return null;

    const stored = readSafeLocalStorage(CRED_KEY);
    if (!stored) return null;

    try {
      if (!stored.startsWith("{")) {
        removeSafeLocalStorage(CRED_KEY);
        return null;
      }
      const parsed = JSON.parse(stored) as Partial<BiometricCredentials>;
      if (typeof parsed?.email !== "string" || !parsed.email.includes("@")) {
        removeSafeLocalStorage(CRED_KEY);
        return null;
      }
      return {
        email: parsed.email,
        enrolledAt: typeof parsed.enrolledAt === "number" ? parsed.enrolledAt : Date.now(),
      };
    } catch (err) {
      console.error("[BiometricService] Read credentials failed:", err);
      return null;
    }
  },
};
