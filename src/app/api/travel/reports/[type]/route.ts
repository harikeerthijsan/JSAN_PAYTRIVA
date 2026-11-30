import { canOpenTravel } from "@/lib/travel-access";
import { NextResponse } from "next/server";
import { jsonError, requireUser } from "@/lib/api";
import { buildExportResponse, type ReportTable } from "@/lib/report-export";
import {
  TRAVEL_FINANCE, TRAVEL_REPORT_TYPES, FINANCE_REPORT_TYPES, type TravelReportType,
  buildReport, parseTravelFilters, filterSummary, readCreatorScope,
} from "@/lib/travel-reports";

type RouteContext = { params: Promise<{ type: string }> };

// A Travel report as JSON or a filtered XLSX export. The SAME scoped filters, aggregation, and field
// projection feed both representations, so on-screen and exported results match exactly. Report
// types that expose restricted financial detail additionally require the travel:finance capability.
export async function GET(request: Request, context: RouteContext) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  if (!canOpenTravel(access.user.permissions)) return jsonError("You do not have permission to view travel bookings.", 403);
  const { type } = await context.params;
  if (!(TRAVEL_REPORT_TYPES as readonly string[]).includes(type)) return jsonError("Unknown report type.", 404);
  const reportType = type as TravelReportType;
  if (FINANCE_REPORT_TYPES.has(reportType) && !access.user.permissions.includes(TRAVEL_FINANCE)) {
    return jsonError("This report requires the Travel finance capability.", 403);
  }
  const url = new URL(request.url);
  const parsed = parseTravelFilters(url);
  if ("error" in parsed) return jsonError(parsed.error, 400);
  const format = url.searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "xlsx") return jsonError("Export format must be json or xlsx.", 400);

  const now = new Date();
  const report = await buildReport(reportType, readCreatorScope(access.user.permissions, access.user.id), parsed.filters);

  if (format === "xlsx") {
    const table: ReportTable = {
      title: `PAYTRIVA Travel · ${report.title}`,
      columns: report.columns,
      rows: report.rows,
      meta: { generatedAt: now.toISOString(), filters: filterSummary(parsed.filters, report.dateBasis, report.currency) },
    };
    return buildExportResponse("xlsx", `paytriva-travel-${reportType}-${now.toISOString().slice(0, 10)}`, table);
  }

  return NextResponse.json({
    generatedAt: now.toISOString(),
    type: reportType,
    title: report.title,
    dateBasis: report.dateBasis,
    currency: report.currency,
    columns: report.columns,
    rows: report.rows,
    totals: report.totals,
    coverage: report.coverage,
  });
}
