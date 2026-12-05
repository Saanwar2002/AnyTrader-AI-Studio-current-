/**
 * Client-side Site Visit Media Utilities
 * - Strips EXIF/GPS metadata and compresses camera photos via offscreen canvas
 * - Computes SHA-256 evidence hashes via Web Crypto API
 * - Uploads sanitized photos & PNG customer signatures into tenant-scoped Firebase Storage paths
 *   (`/site_visits/{businessId}/{visitId}/...`) matching `storage.rules`
 */

import { storage } from "@/src/firebase";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";

export interface UploadedSiteVisitPhoto {
  clientId: string;
  storagePath: string;
  downloadUrl: string;
  kind: "before" | "during" | "after" | "part" | "other";
  caption: string;
  sha256: string;
  capturedAt: string;
}

export interface UploadedSiteVisitSignature {
  signerName: string;
  storagePath: string;
  downloadUrl: string;
  dataUrl?: string;
  sha256: string;
  signedAt: string;
}

async function computeSha256Hex(blob: Blob): Promise<string> {
  try {
    const buffer = await blob.arrayBuffer();
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Non-fatal fallback in environments without SubtleCrypto
  }
  return "";
}

/**
 * Redraws any image File/Blob through a clean HTML5 canvas to strip EXIF/GPS tags
 * and resize longest edge to `maxDimension` px as JPEG.
 */
export async function stripExifAndCompressImage(
  file: File | Blob,
  maxDimension: number = 1600,
  quality: number = 0.82
): Promise<{ blob: Blob; sha256: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image file."));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
    const targetWidth = Math.max(1, Math.round(img.width * scale));
    const targetHeight = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Image compression failed."))),
        "image/jpeg",
        quality
      );
    });

    const sha256 = await computeSha256Hex(blob);
    return { blob, sha256 };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadSiteVisitPhoto(options: {
  businessId: string;
  visitId: string;
  file: File;
  kind?: UploadedSiteVisitPhoto["kind"];
  caption?: string;
}): Promise<UploadedSiteVisitPhoto> {
  const { businessId, visitId, file, kind = "after", caption = "" } = options;
  if (!file.type.startsWith("image/")) {
    throw new Error("Only image files (JPG, PNG, WebP, HEIC) can be uploaded as site visit evidence.");
  }

  const { blob, sha256 } = await stripExifAndCompressImage(file);
  if (blob.size > 10 * 1024 * 1024) {
    throw new Error("Compressed photo exceeds the 10MB upload limit.");
  }

  const clientId = `ph_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const storagePath = `site_visits/${businessId}/${visitId}/photos/${clientId}.jpg`;
  const storageRef = ref(storage, storagePath);

  await uploadBytes(storageRef, blob, {
    contentType: "image/jpeg",
    customMetadata: {
      businessId,
      visitId,
      kind,
      sha256,
    },
  });

  const downloadUrl = await getDownloadURL(storageRef);
  return {
    clientId,
    storagePath,
    downloadUrl,
    kind,
    caption: caption.trim().slice(0, 240),
    sha256,
    capturedAt: new Date().toISOString(),
  };
}

export async function uploadSiteVisitSignature(options: {
  businessId: string;
  visitId: string;
  signerName: string;
  pngBlob: Blob;
  fallbackDataUrl?: string;
}): Promise<UploadedSiteVisitSignature> {
  const { businessId, visitId, signerName, pngBlob, fallbackDataUrl } = options;
  const cleanSigner = signerName.trim();
  if (!cleanSigner) {
    throw new Error("Customer name is required for sign-off.");
  }

  const sha256 = await computeSha256Hex(pngBlob);
  const signedAt = new Date().toISOString();
  const storagePath = `site_visits/${businessId}/${visitId}/signature_${Date.now()}.png`;

  try {
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, pngBlob, {
      contentType: "image/png",
      customMetadata: {
        businessId,
        visitId,
        signerName: cleanSigner,
        sha256,
      },
    });
    const downloadUrl = await getDownloadURL(storageRef);
    return {
      signerName: cleanSigner,
      storagePath,
      downloadUrl,
      sha256,
      signedAt,
    };
  } catch {
    if (fallbackDataUrl && fallbackDataUrl.startsWith("data:image/png;base64,")) {
      return {
        signerName: cleanSigner,
        storagePath: "",
        downloadUrl: "",
        dataUrl: fallbackDataUrl,
        sha256,
        signedAt,
      };
    }
    throw new Error("Failed to upload customer signature. Please check your connection and try again.");
  }
}
