import "server-only";
import { TravelDocumentKind } from "@/generated/prisma/client";
import { validateFileType } from "@/lib/payment-file-validation";
import { validatePaymentProof } from "@/lib/payment-proof-validation";
import { MAX_DOCUMENT_BYTES } from "@/lib/payment-storage";

export const MAX_TRAVEL_DOCUMENT_BYTES = MAX_DOCUMENT_BYTES;
export const MAX_TRAVEL_DOCUMENT_COUNT = 20;

const TRAVEL_DOCUMENT_KINDS: readonly string[] = [TravelDocumentKind.INVOICE, TravelDocumentKind.TICKET, TravelDocumentKind.VOUCHER];

export function isTravelDocumentKind(value: unknown): value is TravelDocumentKind {
  return typeof value === "string" && TRAVEL_DOCUMENT_KINDS.includes(value);
}

// Validate evidence by extension, declared content type, and file signature. Reuses the existing
// payment validators: PDF/XLS/XLSX/JPG via validateFileType, plus PNG via the proof validator.
export function validateTravelFile(filename: string, mimeType: string, bytes: Uint8Array): string | null {
  return validateFileType(filename, mimeType, bytes) ?? validatePaymentProof(filename, mimeType, bytes);
}
