import { canOpenTravel } from "@/lib/travel-access";
import { jsonError, requireUser } from "@/lib/api";
import { buildExportResponse, type ReportTable } from "@/lib/report-export";
import { EXPORT_ROW_LIMIT, buildBookingsExport, parseTravelFilters, filterSummary, readCreatorScope } from "@/lib/travel-reports";

// Filtered All Bookings export (XLSX). Includes the complete filtered result within the export
// limit, one row per traveler expense (grain labelled in the export). Over the limit, the caller is
// asked to narrow the filters. Identifiers remain text and user-supplied cells stay literal values.
export async function GET(request: Request) {
  const access = await requireUser();
  if ("response" in access) return access.response;
  if (!canOpenTravel(access.user.permissions)) return jsonError("You do not have permission to view travel bookings.", 403);
  const url = new URL(request.url);
  const parsed = parseTravelFilters(url);
  if ("error" in parsed) return jsonError(parsed.error, 400);

  const result = await buildBookingsExport(readCreatorScope(access.user.permissions, access.user.id), parsed.filters);
  if (result.overLimit) {
    return jsonError(`The export exceeds the ${EXPORT_ROW_LIMIT}-row limit. Narrow the filters (date range, project, status) and try again.`, 413);
  }
  const now = new Date();
  const table: ReportTable = {
    title: "PAYTRIVA Travel · All Bookings export",
    columns: result.columns,
    rows: result.rows,
    meta: { generatedAt: now.toISOString(), filters: [`Row grain: ${result.rowGrain}`, ...filterSummary(parsed.filters, "Booking Date", "USD")] },
  };
  return buildExportResponse("xlsx", `paytriva-travel-bookings-${now.toISOString().slice(0, 10)}`, table);
}
