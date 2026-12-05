/**
 * Client-Side Bookkeeping Receipt & Remittance Media Helper
 *
 * Strips EXIF GPS metadata from images via canvas re-encoding before upload,
 * validates file size/MIME type (max 10MB, JPEG/PNG/WebP/PDF), uploads to
 * private owner-scoped Firebase Storage `/bookkeeping/{ownerUid}/{entryId}/`,
 * and prepares base64 payloads for server-side Gemini receipt extraction.
 */

import { storage, ref, uploadBytes } from "@/src/firebase";
import { stripExifAndCompressImage } from "./siteVisitMedia";

const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
const ALLOWED_RECEIPT_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

export interface PreparedReceiptFile {
  blob: Blob;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  fileName: string;
  base64Data: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || "");
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Failed to read receipt file."));
    reader.readAsDataURL(blob);
  });
}

export async function prepareReceiptForUploadAndScan(
  file: File
): Promise<PreparedReceiptFile> {
  if (!file) {
    throw new Error("Please select a receipt photo or PDF.");
  }
  if (file.size > MAX_RECEIPT_BYTES) {
    throw new Error("Receipt file exceeds the 10MB maximum limit.");
  }

  const rawType = String(file.type || "").toLowerCase();
  if (!ALLOWED_RECEIPT_MIME.has(rawType)) {
    throw new Error("Unsupported file type. Upload a JPEG, PNG, WebP image or PDF receipt.");
  }

  if (rawType === "application/pdf") {
    const base64Data = await blobToBase64(file);
    return {
      blob: file,
      mimeType: "application/pdf",
      fileName: file.name || `receipt_${Date.now()}.pdf`,
      base64Data,
    };
  }

  // Re-encode via canvas to strip embedded phone EXIF GPS coordinates and compress cleanly
  const stripped = await stripExifAndCompressImage(file, 1600, 0.84);
  const base64Data = await blobToBase64(stripped.blob);
  const safeBaseName = (file.name || "receipt")
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 50);

  return {
    blob: stripped.blob,
    mimeType: "image/jpeg",
    fileName: `${safeBaseName}_${Date.now()}.jpg`,
    base64Data,
  };
}

export async function uploadBookkeepingReceiptToStorage(params: {
  ownerUid: string;
  draftKey: string;
  prepared: PreparedReceiptFile;
}): Promise<{
  storagePath: string;
  mimeType: string;
  originalName: string;
}> {
  const safeDraftKey = params.draftKey.replace(/[^a-zA-Z0-9_-]/g, "");
  const safeFileName = params.prepared.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `bookkeeping/${params.ownerUid}/${safeDraftKey}/${safeFileName}`;
  const storageRef = ref(storage, storagePath);

  await uploadBytes(storageRef, params.prepared.blob, {
    contentType: params.prepared.mimeType,
  });

  return {
    storagePath,
    mimeType: params.prepared.mimeType,
    originalName: params.prepared.fileName,
  };
}
