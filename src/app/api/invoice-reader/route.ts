import { NextResponse } from "next/server";
import { jsonError, requirePermission } from "@/lib/api";
import { auditContext, recordAuditSafe } from "@/lib/audit";
import { analyzeDocument } from "@/lib/document-extraction";
import { validateFileType } from "@/lib/payment-file-validation";
import { isDocumentLanguage } from "@/lib/document-languages";

export async function GET() {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  return NextResponse.json({ enabled: true, processing: "local" });
}

export async function POST(request: Request) {
  const auth = await requirePermission("payments:create");
  if ("response" in auth) return auth.response;
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size < 1 || file.size > 10 * 1024 * 1024) return jsonError("Choose a PDF or JPEG up to 10 MB.", 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = validateFileType(file.name, file.type || "application/octet-stream", bytes);
  if (!mimeType) return jsonError("Unsupported or invalid file.", 400);
  const language = form?.get("language") ?? "eng";
  if (!isDocumentLanguage(language)) return jsonError("Unsupported document language.", 400);
  const analysis = await analyzeDocument(bytes, mimeType, language);
  await recordAuditSafe({ actorId: auth.user.id, actorName: auth.user.fullName, action: "DOCUMENT_ANALYZED_LOCALLY", entityType: "PAYMENT_REQUEST", entityId: "document-preview", newValue: { fileName: file.name.slice(0, 180), status: analysis.status, fieldsFound: Object.keys(analysis.fields).length }, ...auditContext(request) });
  return NextResponse.json({ analysis });
}
