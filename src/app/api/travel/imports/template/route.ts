import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/api";
import { TRAVEL_IMPORT, TEMPLATE_VERSION, buildTemplateWorkbook } from "@/lib/travel-import";

// Download the versioned XLSX import template (field definitions, accepted values, and a two-row
// example showing multiple travelers under one supplier reservation).
export async function GET() {
  const access = await requirePermission(TRAVEL_IMPORT);
  if ("response" in access) return access.response;
  const buffer = buildTemplateWorkbook();
  const body = new Uint8Array(buffer);
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="paytriva-travel-import-template-${TEMPLATE_VERSION}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
