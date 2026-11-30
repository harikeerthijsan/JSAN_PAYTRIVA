import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jsonError, requireUser } from "@/lib/api";
import { readPrivateDocument, safeDownloadName } from "@/lib/payment-storage";
import { TRAVEL_READ, TRAVEL_DRAFT, TRAVEL_READ_ALL } from "@/lib/travel";

type RouteContext = { params: Promise<{ id: string }> };

// Authorized evidence download. Creator-scoped: the parent booking's creator may download. The
// expense/project link is carried on the record so a future project-scoped reader can be enforced
// without changing the storage layer. Storage keys and paths are never exposed.
export async function GET(request: Request, context: RouteContext) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!auth.user.permissions.includes(TRAVEL_READ) && !auth.user.permissions.includes(TRAVEL_DRAFT)) {
    return jsonError("Document not found.", 404);
  }
  const { id } = await context.params;
  const document = await db.travelDocument.findUnique({
    where: { id },
    include: { booking: { select: { createdById: true } } },
  });
  // A booking the caller may not read is reported as not found — this also prevents inferring the
  // existence of restricted evidence on someone else's booking. Org-wide readers (travel:read_all)
  // may download any booking's evidence.
  const canReadAll = auth.user.permissions.includes(TRAVEL_READ_ALL);
  if (!document || (document.booking.createdById !== auth.user.id && !canReadAll)) return jsonError("Document not found.", 404);

  try {
    const bytes = await readPrivateDocument(document.storageKey);
    const preview = new URL(request.url).searchParams.get("preview") === "1" &&
      (document.mimeType === "application/pdf" || document.mimeType === "image/jpeg" || document.mimeType === "image/png");
    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    return new NextResponse(body, {
      headers: {
        "Content-Type": document.mimeType,
        "Content-Length": String(document.sizeBytes),
        "Content-Disposition": `${preview ? "inline" : "attachment"}; filename="${safeDownloadName(document.filename)}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("Unable to read a travel document from private storage.", error);
    return jsonError("The requested document is unavailable.", 500);
  }
}
