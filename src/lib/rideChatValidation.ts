/**
 * Client-side MIME type and file size validation for AnyRoller Ride Chat image uploads.
 * Kept strictly in sync with `storage.rules` (`isSafeImageMimeType` + `isValidImage`).
 */

export const MAX_RIDE_CHAT_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_RIDE_CHAT_IMAGE_MIME_TYPES = new Set<string>([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/avif",
]);

export interface RideChatImageValidationResult {
  ok: boolean;
  contentType?: string;
  error?: string;
}

export function validateRideChatImageFile(file: {
  type?: string;
  size?: number;
  name?: string;
}): RideChatImageValidationResult {
  if (!file) {
    return { ok: false, error: "No image file selected." };
  }

  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: "Selected image file is empty." };
  }

  if (size > MAX_RIDE_CHAT_IMAGE_BYTES) {
    return { ok: false, error: "Photo must be 10MB or smaller." };
  }

  const rawType = String(file.type || "").trim().toLowerCase();
  if (rawType === "image/svg+xml") {
    return { ok: false, error: "SVG files are not supported. Please upload a JPEG, PNG, or WebP photo." };
  }

  if (rawType) {
    if (!ALLOWED_RIDE_CHAT_IMAGE_MIME_TYPES.has(rawType)) {
      return {
        ok: false,
        error: "Unsupported file type. Please choose a JPEG, PNG, WebP, GIF, or HEIC photo.",
      };
    }
    return { ok: true, contentType: rawType };
  }

  // Fallback for mobile pickers that omit file.type on valid image extensions
  const lowerName = String(file.name || "").trim().toLowerCase();
  if (/\.(jpe?g)$/.test(lowerName)) return { ok: true, contentType: "image/jpeg" };
  if (/\.png$/.test(lowerName)) return { ok: true, contentType: "image/png" };
  if (/\.webp$/.test(lowerName)) return { ok: true, contentType: "image/webp" };
  if (/\.gif$/.test(lowerName)) return { ok: true, contentType: "image/gif" };
  if (/\.heic$/.test(lowerName)) return { ok: true, contentType: "image/heic" };
  if (/\.heif$/.test(lowerName)) return { ok: true, contentType: "image/heif" };
  if (/\.avif$/.test(lowerName)) return { ok: true, contentType: "image/avif" };

  return {
    ok: false,
    error: "Unsupported file type. Please choose a JPEG, PNG, WebP, GIF, or HEIC photo.",
  };
}
