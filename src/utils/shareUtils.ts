import { toast } from "sonner";
import { copyTextWithFallback } from "@/src/lib/publicProfileHelpers";

/**
 * TradeOS / AnyTrader Privacy Share Utility (Strategy 1)
 * Enables secure sharing of Jobs, Quotes, Invoices, Property Passports, and Trader Profiles
 * via WhatsApp, Email, or Web Link without exposing personal contact details.
 */

export type ShareType = 'job' | 'quote' | 'invoice' | 'passport' | 'profile';

export interface ShareOptions {
  type: ShareType;
  id: string;
  title: string;
  subtitle?: string;
  amount?: number;
  postcode?: string;
  token?: string;
  jobId?: string;
  invoiceNumber?: string;
}

/**
 * Masks personal UK mobile/landline phone numbers and email addresses in text to enforce in-app privacy.
 */
export function maskSensitiveInfo(text: string): string {
  if (!text) return "";
  // Mask UK mobile numbers (e.g. 07123456789 or +44 7123 456 789)
  let cleaned = text.replace(/(\+?44\s?7\d{3}|\b07\d{3})[\s-]?(\d{3})[\s-]?(\d{3})\b/g, "$1 *** ***");
  // Mask UK landline / non-geo numbers (e.g. 020 7946 0958, 0161 496 0000, +44 20 7946 0958)
  cleaned = cleaned.replace(/(\+?44\s?[1238]\d{1,3}|\b0[1238]\d{1,3})[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g, "$1 *** ****");
  // Mask emails (e.g. john.doe@gmail.com -> j***e@gmail.com)
  cleaned = cleaned.replace(/([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, (_match, p1, p2) => {
    if (p1.length <= 2) return `**@${p2}`;
    return `${p1[0]}***${p1[p1.length - 1]}@${p2}`;
  });
  return cleaned;
}

/**
 * Builds an in-app privacy URL for a given resource.
 * Adheres strictly to Strategy 1 (opens strictly inside our application domain).
 */
export function getPrivacyShareUrl(
  type: ShareType,
  id: string,
  token?: string,
  jobId?: string
): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://www.anytrader.co.uk";
  if (type === "profile") {
    return `${origin}/profile/${encodeURIComponent(id)}`;
  }
  const tokenQuery = token ? `&token=${encodeURIComponent(token)}` : "";
  const jobQuery = jobId ? `&jobId=${encodeURIComponent(jobId)}` : "";
  return `${origin}/?shareType=${encodeURIComponent(type)}&shareId=${encodeURIComponent(id)}${tokenQuery}${jobQuery}`;
}

/**
 * Prepares formatted WhatsApp share text and copies it safely without calling window.open.
 */
export function shareToWhatsApp(options: ShareOptions): void {
  const shareUrl = getPrivacyShareUrl(options.type, options.id, options.token, options.jobId);

  let message = "";
  switch (options.type) {
    case "job":
      message = `📋 *AnyTrader Job Details*\n*${options.title}*\nLocation: ${options.postcode || 'UK'}\n\nView details & quote securely in-app:\n${shareUrl}`;
      break;
    case "quote":
      message = `💰 *Trade Quote Estimate*\n*${options.title}*\n${options.amount ? `Estimated Total: £${options.amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}\n\nReview quote & respond securely in-app:\n${shareUrl}`;
      break;
    case "invoice":
      message = `🧾 *AnyTrader Invoice${options.invoiceNumber ? ` (${options.invoiceNumber})` : ''}*\n*${options.title}*\n${options.amount ? `Amount: £${options.amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}\n\nView itemized invoice securely in-app:\n${shareUrl}`;
      break;
    case "passport":
      message = `🏡 *TradeOS Property Passport*\n*${options.title}*\nLocation: ${options.postcode || 'UK'}\n\nView verified property maintenance history, EPC & certificates:\n${shareUrl}`;
      break;
    case "profile":
      message = `🛠️ *AnyTrader Specialist Profile*\n*${options.title}*\n${options.subtitle ? `${options.subtitle}\n` : ''}\nView credentials, rates, portfolio & request a quote securely in-app:\n${shareUrl}`;
      break;
  }

  copyTextWithFallback(message).then((copied) => {
    if (copied) {
      toast.success("WhatsApp share message copied to clipboard — paste in WhatsApp to send.");
    } else {
      toast.info("Use Copy Link to share this item securely.");
    }
  });
}

/**
 * Copies the privacy share URL to the system clipboard with iframe-safe fallback.
 */
export async function copyPrivacyShareLink(
  type: ShareType,
  id: string,
  token?: string,
  jobId?: string
): Promise<boolean> {
  const url = getPrivacyShareUrl(type, id, token, jobId);
  return copyTextWithFallback(url);
}
