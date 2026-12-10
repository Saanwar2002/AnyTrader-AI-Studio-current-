export const ALLOWED_DRIVER_EXPENSE_CATEGORIES = [
  "Fuel",
  "Maintenance",
  "Insurance",
  "Tolls",
  "Other",
] as const;

export type DriverExpenseCategory = (typeof ALLOWED_DRIVER_EXPENSE_CATEGORIES)[number];

export const MAX_DRIVER_EXPENSE_AMOUNT_GBP = 50_000;
export const MAX_DRIVER_EXPENSE_NOTES_LENGTH = 500;
export const MAX_DRIVER_EXPENSE_RECEIPT_URL_LENGTH = 200_000;
export const MAX_DRIVER_EXPENSE_STORAGE_PATH_LENGTH = 512;
export const MAX_DRIVER_RECEIPT_FILE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_DRIVER_RECEIPT_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
] as const;

const ALLOWED_RECEIPT_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface DriverReceiptFileLike {
  size: number;
  type?: string;
  name?: string;
}

export interface DriverReceiptValidationResult {
  valid: boolean;
  error?: string;
}

export function validateDriverReceiptFile(
  file: DriverReceiptFileLike | null | undefined
): DriverReceiptValidationResult {
  if (!file) {
    return { valid: false, error: "No receipt file selected." };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { valid: false, error: "Selected receipt file is empty." };
  }
  if (file.size > MAX_DRIVER_RECEIPT_FILE_BYTES) {
    return { valid: false, error: "Receipt image too large. Max 5MB." };
  }

  const normalizedMime = String(file.type || "").trim().toLowerCase();
  const normalizedName = String(file.name || "").trim().toLowerCase();
  const extMatch = normalizedName.match(/\.[a-z0-9]+$/);
  const ext = extMatch ? extMatch[0] : "";

  if (normalizedMime === "image/svg+xml" || ext === ".svg") {
    return { valid: false, error: "SVG files are not allowed. Upload a JPG, PNG, WebP, or HEIC photo." };
  }

  const mimeAllowed =
    normalizedMime.length > 0 &&
    (ALLOWED_DRIVER_RECEIPT_MIME_TYPES as readonly string[]).includes(normalizedMime);
  const extAllowed = normalizedMime.length === 0 && ALLOWED_RECEIPT_EXTENSIONS.has(ext);

  if (!mimeAllowed && !extAllowed) {
    return { valid: false, error: "Unsupported file type. Upload a JPG, PNG, WebP, or HEIC receipt photo." };
  }

  return { valid: true };
}

export interface DriverExpenseValidationInput {
  amount: unknown;
  category: unknown;
  date: unknown;
  notes?: unknown;
  receiptUrl?: unknown;
  receiptStoragePath?: unknown;
}

export interface SanitizedDriverExpensePayload {
  amount: number;
  category: DriverExpenseCategory;
  date: string;
  notes: string;
  receiptUrl?: string;
  receiptStoragePath?: string;
}

export interface DriverExpenseValidationResult {
  valid: boolean;
  payload?: SanitizedDriverExpensePayload;
  error?: string;
}

/**
 * Validates and normalizes a `driver_expenses/{expenseId}` write payload
 * to mirror `firestore.rules:1005-1035` (`isValidDriverExpensePayload`) verbatim.
 */
export function validateDriverExpenseInput(
  input: DriverExpenseValidationInput
): DriverExpenseValidationResult {
  const numericAmount = typeof input.amount === "number" ? input.amount : Number(input.amount);
  if (
    !Number.isFinite(numericAmount) ||
    numericAmount <= 0 ||
    numericAmount > MAX_DRIVER_EXPENSE_AMOUNT_GBP
  ) {
    return {
      valid: false,
      error: `Please enter a valid amount between £0.01 and £${MAX_DRIVER_EXPENSE_AMOUNT_GBP.toLocaleString()}.`,
    };
  }
  const roundedAmount = Math.round(numericAmount * 100) / 100;
  if (roundedAmount <= 0 || roundedAmount > MAX_DRIVER_EXPENSE_AMOUNT_GBP) {
    return {
      valid: false,
      error: `Please enter a valid amount between £0.01 and £${MAX_DRIVER_EXPENSE_AMOUNT_GBP.toLocaleString()}.`,
    };
  }

  const categoryStr = String(input.category || "").trim();
  if (!(ALLOWED_DRIVER_EXPENSE_CATEGORIES as readonly string[]).includes(categoryStr)) {
    return {
      valid: false,
      error: "Please select a valid expense category (Fuel, Repairs, Insurance, Tolls, or Other).",
    };
  }

  const dateStr = String(input.date || "").trim();
  if (dateStr.length < 8 || dateStr.length > 32) {
    return { valid: false, error: "Please select a valid expense date." };
  }
  if (ISO_DATE_RE.test(dateStr)) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (
      probe.getUTCFullYear() !== y ||
      probe.getUTCMonth() !== m - 1 ||
      probe.getUTCDate() !== d
    ) {
      return { valid: false, error: "Please select a valid calendar date." };
    }
  } else if (Number.isNaN(Date.parse(dateStr))) {
    return { valid: false, error: "Please select a valid expense date." };
  }

  const normalizedNotes = String(input.notes ?? "").trim().slice(0, MAX_DRIVER_EXPENSE_NOTES_LENGTH);

  const payload: SanitizedDriverExpensePayload = {
    amount: roundedAmount,
    category: categoryStr as DriverExpenseCategory,
    date: dateStr,
    notes: normalizedNotes,
  };

  if (input.receiptUrl !== undefined && input.receiptUrl !== null && String(input.receiptUrl).trim() !== "") {
    const receiptUrlStr = String(input.receiptUrl).trim();
    if (receiptUrlStr.length > MAX_DRIVER_EXPENSE_RECEIPT_URL_LENGTH) {
      return {
        valid: false,
        error: "Receipt image is too large to store inline. Please try a smaller photo.",
      };
    }
    payload.receiptUrl = receiptUrlStr;
  }

  if (
    input.receiptStoragePath !== undefined &&
    input.receiptStoragePath !== null &&
    String(input.receiptStoragePath).trim() !== ""
  ) {
    const storagePathStr = String(input.receiptStoragePath).trim();
    if (storagePathStr.length > MAX_DRIVER_EXPENSE_STORAGE_PATH_LENGTH) {
      return { valid: false, error: "Receipt storage path exceeds allowed length." };
    }
    payload.receiptStoragePath = storagePathStr;
  }

  return { valid: true, payload };
}
