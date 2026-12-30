import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { Prisma, PaymentStatus, DocumentKind } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { jsonError, requirePermission, requireUser } from "@/lib/api";
import {
  activeMasterExists,
  dateFromInput,
  errorResponse,
  newTransactionId,
  paymentStatusLabel,
} from "@/lib/payment-requests";
import { duplicateInvoiceKey, duplicateInvoiceKeys, calculatePaymentValues } from "@/lib/payment-calculations";
import { paymentDraftSchema, validateDraftFields, validateSubmission } from "@/lib/payment-validation";
import { auditContext, recordAudit } from "@/lib/audit";
import { ensureFrankfurterRate, findUsdRate } from "@/lib/exchange-rates";
import { paymentRequestFilters } from "@/lib/payment-request-filters";
import { compareDocumentFields, isDocumentAnalysis } from "@/lib/document-comparison";

const pageSizeLimit = 50;

export async function GET(request: Request) {
  const authenticated = await requireUser();
  if ("response" in authenticated) return authenticated.response;
  const readAll = authenticated.user.permissions.includes("payments:read_all") || authenticated.user.permissions.includes("platform:admin");
  const canApprove = authenticated.user.permissions.includes("approvals:access");
  if (!readAll && !canApprove && !authenticated.user.permissions.includes("payments:read_own")) {
    return jsonError("You do not have permission to view payment requests.", 403);
  }
  const url = new URL(request.url);
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const pageSize = Math.min(pageSizeLimit, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") ?? "20", 10) || 20));
  const filtered = paymentRequestFilters(url, { id: authenticated.user.id, readAll, canApprove });
  if ("error" in filtered) return jsonError(filtered.error, 400);
  const { where } = filtered;
  const [total, requests, groupedStatuses] = await Promise.all([
    db.paymentRequest.count({ where }),
    db.paymentRequest.findMany({
      where,
      orderBy: filtered.orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        approvalAssignments: { where: { approverId: authenticated.user.id, resolvedAt: null }, select: { id: true } },
        currency: { select: { code: true, symbol: true, decimalPlaces: true } },
        project: { select: { id: true, name: true } },
        costCenter: { select: { name: true, code: true } },
        requestor: { select: { id: true, fullName: true, email: true } },
        paymentConfirmation: { select: { proofDocumentId: true } },
      },
    }),
    db.paymentRequest.groupBy({
      by: ["status"],
      where,
      _count: { _all: true },
    }),
  ]);
  return NextResponse.json({
    items: requests.map(({ approvalAssignments, paymentConfirmation, ...item }) => ({
      ...item,
      canApprove: canApprove && item.status === PaymentStatus.PENDING_APPROVAL && item.requestorId !== authenticated.user.id && approvalAssignments.length > 0,
      canRejectAsAp: authenticated.user.permissions.includes("ap:access") && [PaymentStatus.PENDING_REVIEW, PaymentStatus.UNDER_REVIEW, PaymentStatus.PENDING_APPROVAL, PaymentStatus.RETURNED].some((status) => status === item.status),
      statusLabel: paymentStatusLabel(item.status),
      remittancePending: authenticated.user.permissions.includes("ap:access") && item.status === PaymentStatus.PAID && Boolean(paymentConfirmation && !paymentConfirmation.proofDocumentId),
      invoiceDate: item.invoiceDate?.toISOString().slice(0, 10) ?? null,
      dueDate: item.dueDate?.toISOString().slice(0, 10) ?? null,
    })),
    total,
    statusCounts: Object.fromEntries(groupedStatuses.map((item) => [item.status, item._count._all])),
    page,
    pageSize,
    pages: Math.ceil(total / pageSize),
  });
}

export async function POST(request: Request) {
  const access = await requirePermission("payments:create");
  if ("response" in access) return access.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }
  const parsed = paymentDraftSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;
  try {
    const [entityOk, centerOk, projectOk, currency] = await Promise.all([
      input.billToEntityId ? activeMasterExists("entity", input.billToEntityId) : true,
      input.costCenterId ? activeMasterExists("costCenter", input.costCenterId) : true,
      input.projectId ? activeMasterExists("project", input.projectId) : true,
      input.currencyCode
        ? db.paymentCurrency.findFirst({ where: { code: input.currencyCode, isActive: true } })
        : Promise.resolve(null),
    ]);
    if (!entityOk || !centerOk || !projectOk || (input.currencyCode && !currency)) {
      return jsonError("A selected dropdown value is no longer active. Refresh the form and try again.", 400);
    }
    const draftErrors = validateDraftFields(input, currency?.decimalPlaces ?? 6);
    if (Object.keys(draftErrors).length) return NextResponse.json({ error: "Please correct the highlighted fields.", fields: draftErrors }, { status: 400 });

    if (currency && input.invoiceDate) await ensureFrankfurterRate(currency.code, dateFromInput(input.invoiceDate)!);
    const { ip, userAgent } = auditContext(request);
    return await db.$transaction(async (tx) => {
      const allDocumentIds = [...new Set([input.invoiceDocumentId, ...input.attachmentIds].filter(Boolean) as string[])];
      const documents = allDocumentIds.length
        ? await tx.paymentDocument.findMany({
            where: { id: { in: allDocumentIds }, ownerId: access.user.id, requestId: null },
          })
        : [];
      const invoiceExists = documents.some((document) => document.id === input.invoiceDocumentId && document.kind === DocumentKind.INVOICE);
      let rate = null;
      if (currency && input.invoiceDate) rate = await findUsdRate(tx, currency.code, dateFromInput(input.invoiceDate)!);

      const errors = input.action === "submit"
        ? validateSubmission(input, {
            currencyDecimals: currency?.decimalPlaces ?? 2,
            now: new Date(),
            hasInvoiceDocument: invoiceExists,
            hasExchangeRate: Boolean(rate),
          })
        : {};
      if (Object.keys(errors).length) {
        return NextResponse.json({ error: "Please correct the highlighted fields.", fields: errors }, { status: 400 });
      }
      if (allDocumentIds.length !== documents.length) return jsonError("One or more documents are unavailable.", 400);
      if (input.invoiceDocumentId && !invoiceExists) return jsonError("The invoice file is missing or is not marked as an invoice.", 400);
      if (input.action === "submit" && input.attachmentIds.some((id) => !documents.some((doc) => doc.id === id && doc.kind === DocumentKind.ATTACHMENT))) {
        return jsonError("One or more attachments are unavailable.", 400);
      }

      const duplicateKey = input.action === "submit"
        ? duplicateInvoiceKey(input.vendorName!, input.invoiceNumber!, input.invoiceAmount!)
        : null;
      if (duplicateKey) {
        const duplicate = await tx.paymentRequest.findFirst({
          where: { duplicateKey: { in: duplicateInvoiceKeys(input.vendorName!, input.invoiceNumber!, input.invoiceAmount!) } },
          select: { id: true, transactionId: true, requestorId: true, status: true },
        });
        if (duplicate) {
          const canReference = duplicate.requestorId === access.user.id || access.user.permissions.includes("payments:read_all");
          return NextResponse.json({
            error: "This vendor, invoice number, and invoice amount match an existing payment request.",
            duplicate: canReference ? { transactionId: duplicate.transactionId, href: `/payment-requests/${duplicate.id}` } : undefined,
          }, { status: 409 });
        }
      }

      const values = input.invoiceAmount && rate
        ? calculatePaymentValues(input.invoiceAmount, input.taxAmount, rate.usdPerUnit.toString())
        : null;
      const selectedBillTo = input.billToEntityId ? await tx.paymentEntity.findUnique({ where: { id: input.billToEntityId }, select: { name: true } }) : null;
      const reviewValues = { ...input, billTo: selectedBillTo?.name ?? null, totalPayable: values?.totalPayable.toString() ?? null };
      const documentReview = input.action === "submit" ? {
        reviewedAt: new Date().toISOString(), acknowledgedDifferences: false,
        documents: [...documents].sort((left, right) => left.id.localeCompare(right.id)).map((document) => ({
          id: document.id, filename: document.filename, kind: document.kind,
          status: isDocumentAnalysis(document.analysis) ? document.analysis.status : "not_analyzed",
          note: isDocumentAnalysis(document.analysis) ? document.analysis.note : "This document was not analyzed. Review it manually.",
          comparisons: isDocumentAnalysis(document.analysis) ? compareDocumentFields(document.analysis, reviewValues) : [],
        })),
      } : null;
      const differences = documentReview?.documents.flatMap((document) => document.comparisons.filter((comparison) => !comparison.matches).map((comparison) => ({ ...comparison, filename: document.filename }))) ?? [];
      if (differences.length && documentReview) {
        const reviewToken = createHash("sha256").update(JSON.stringify({ requestId: `new:${access.user.id}`, documents: documentReview.documents })).digest("hex");
        if (input.documentReviewToken !== reviewToken) return NextResponse.json({ error: "Review the differences between the documents and entered values before submitting.", code: "DOCUMENT_REVIEW_REQUIRED", differences, reviewToken }, { status: 409 });
        documentReview.acknowledgedDifferences = true;
      }
      const status = input.action === "submit" ? PaymentStatus.PENDING_REVIEW : PaymentStatus.DRAFT;
      const saved = await tx.paymentRequest.create({
        data: {
          ...(documentReview ? { documentReview: documentReview as unknown as Prisma.InputJsonValue } : {}),
          transactionId: newTransactionId(),
          requestorId: access.user.id,
          status,
          vendorName: input.vendorName ?? null,
          description: input.description ?? null,
          billToEntityId: input.billToEntityId || null,
          billFrom: input.billFrom ?? null,
          invoiceNumber: input.invoiceNumber ?? null,
          invoiceDate: dateFromInput(input.invoiceDate),
          serviceStartDate: dateFromInput(input.serviceStartDate),
          serviceEndDate: dateFromInput(input.serviceEndDate),
          currencyCode: currency?.code ?? null,
          invoiceAmount: values?.invoiceAmount ?? (input.invoiceAmount ? new Prisma.Decimal(input.invoiceAmount) : null),
          invoiceAmountUsd: values?.invoiceAmountUsd ?? null,
          taxAmount: values?.taxAmount ?? (input.taxAmount ? new Prisma.Decimal(input.taxAmount) : null),
          totalPayable: values?.totalPayable ?? null,
          finalValueUsd: values?.finalValueUsd ?? null,
          exchangeRate: values?.exchangeRate ?? null,
          exchangeRateSource: rate?.source ?? null,
          conversionDate: rate?.effectiveAt ?? null,
          dueDate: dateFromInput(input.dueDate),
          costCenterId: input.costCenterId || null,
          projectId: input.projectId || null,
          duplicateKey,
          submittedAt: input.action === "submit" ? new Date() : null,
          documents: allDocumentIds.length ? { connect: allDocumentIds.map((id) => ({ id })) } : undefined,
          history: {
            create: {
              actorId: access.user.id,
              action: input.action === "submit" ? "SUBMITTED" : "DRAFT_CREATED",
              toStatus: status,
              description: input.action === "submit" ? "Payment request submitted for review." : "Draft payment request created.",
            },
          },
        },
        select: { id: true, transactionId: true, status: true },
      });
      await recordAudit(tx, {
        actorId: access.user.id,
        actorName: access.user.fullName,
        action: input.action === "submit" ? "PAYMENT_REQUEST_SUBMITTED" : "PAYMENT_REQUEST_CREATED",
        entityType: "PAYMENT_REQUEST",
        entityId: saved.id,
        newValue: {
          transactionId: saved.transactionId,
          status: saved.status,
          vendorName: input.vendorName ?? null,
          invoiceNumber: input.invoiceNumber ?? null,
          currencyCode: currency?.code ?? null,
          invoiceAmount: input.invoiceAmount ?? null,
          dueDate: input.dueDate ?? null,
          ...(documentReview ? { documentReview: documentReview as unknown as Prisma.InputJsonValue } : {}),
        },
        ip,
        userAgent,
      });
      return NextResponse.json(saved, { status: 201 });
    });
  } catch (error) {
    return errorResponse(error);
  }
}
