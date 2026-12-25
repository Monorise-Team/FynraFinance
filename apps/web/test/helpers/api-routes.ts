/** Trasy `/api/v1` dla testów zgodności z kontraktem produktu i trybu wsparcia. */
import { NextRequest } from "next/server";
import * as budgetById from "@/app/api/v1/budgets/[id]/route";
import * as budgets from "@/app/api/v1/budgets/route";
import * as exportsAccounting from "@/app/api/v1/exports/accounting/route";
import * as expenseCategoryById from "@/app/api/v1/expense-categories/[id]/route";
import * as expenseCategories from "@/app/api/v1/expense-categories/route";
import * as expenseApprove from "@/app/api/v1/expenses/[id]/approve/route";
import * as expenseBudgetImpact from "@/app/api/v1/expenses/[id]/budget-impact/route";
import * as expenseDocumentById from "@/app/api/v1/expenses/[id]/documents/[documentId]/route";
import * as expenseDocuments from "@/app/api/v1/expenses/[id]/documents/route";
import * as expenseExchangeRate from "@/app/api/v1/expenses/[id]/exchange-rate/route";
import * as expenseProject from "@/app/api/v1/expenses/[id]/project/route";
import * as expenseReject from "@/app/api/v1/expenses/[id]/reject/route";
import * as expenseById from "@/app/api/v1/expenses/[id]/route";
import * as expenseSettle from "@/app/api/v1/expenses/[id]/settle/route";
import * as expenseSubmit from "@/app/api/v1/expenses/[id]/submit/route";
import * as expenseWithdraw from "@/app/api/v1/expenses/[id]/withdraw/route";
import * as expenses from "@/app/api/v1/expenses/route";
import * as health from "@/app/api/v1/health/route";
import * as inboxItemById from "@/app/api/v1/inbox/[id]/route";
import * as inboxReadAll from "@/app/api/v1/inbox/read-all/route";
import * as inbox from "@/app/api/v1/inbox/route";
import * as inboxSummary from "@/app/api/v1/inbox/summary/route";
import * as incomeCategoryById from "@/app/api/v1/income-categories/[id]/route";
import * as incomeCategories from "@/app/api/v1/income-categories/route";
import * as incomeDocumentById from "@/app/api/v1/incomes/[id]/documents/[documentId]/route";
import * as incomeDocuments from "@/app/api/v1/incomes/[id]/documents/route";
import * as incomeExchangeRate from "@/app/api/v1/incomes/[id]/exchange-rate/route";
import * as incomeById from "@/app/api/v1/incomes/[id]/route";
import * as incomes from "@/app/api/v1/incomes/route";
import * as me from "@/app/api/v1/me/route";
import * as projects from "@/app/api/v1/projects/route";
import * as reportLaborCosts from "@/app/api/v1/reports/labor-costs/route";
import * as reportSummaryCsv from "@/app/api/v1/reports/summary.csv/route";
import * as reportSummary from "@/app/api/v1/reports/summary/route";
import * as settings from "@/app/api/v1/settings/route";
import * as units from "@/app/api/v1/units/route";

export type NextRouteHandler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

interface RoutePatternEntry {
  method: string;
  template: string;
  handler: NextRouteHandler;
  regex: RegExp;
  paramNames: string[];
}

function compileTemplate(template: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const escaped = template.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    paramNames.push(name);
    return "([^/]+)";
  });
  return { regex: new RegExp(`^${escaped}$`), paramNames };
}

function adapt<P>(fn: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>): NextRouteHandler {
  return (request, context) => fn(request, context as unknown as { params: Promise<P> });
}

/** Każda trasa z `/api/v1` pod kluczem „METODA /ścieżka/{parametr}”. */
export const ROUTE_HANDLERS: Readonly<Record<string, NextRouteHandler>> = {
  "GET /api/v1/health": adapt(health.GET),
  "GET /api/v1/me": adapt(me.GET),
  "GET /api/v1/units": adapt(units.GET),
  "GET /api/v1/projects": adapt(projects.GET),
  "GET /api/v1/expense-categories": adapt(expenseCategories.GET),
  "POST /api/v1/expense-categories": adapt(expenseCategories.POST),
  "PATCH /api/v1/expense-categories/{id}": adapt(expenseCategoryById.PATCH),
  "DELETE /api/v1/expense-categories/{id}": adapt(expenseCategoryById.DELETE),
  "GET /api/v1/expenses": adapt(expenses.GET),
  "POST /api/v1/expenses": adapt(expenses.POST),
  "GET /api/v1/expenses/{id}": adapt(expenseById.GET),
  "PATCH /api/v1/expenses/{id}": adapt(expenseById.PATCH),
  "DELETE /api/v1/expenses/{id}": adapt(expenseById.DELETE),
  "POST /api/v1/expenses/{id}/submit": adapt(expenseSubmit.POST),
  "POST /api/v1/expenses/{id}/withdraw": adapt(expenseWithdraw.POST),
  "POST /api/v1/expenses/{id}/approve": adapt(expenseApprove.POST),
  "POST /api/v1/expenses/{id}/reject": adapt(expenseReject.POST),
  "POST /api/v1/expenses/{id}/settle": adapt(expenseSettle.POST),
  "PUT /api/v1/expenses/{id}/exchange-rate": adapt(expenseExchangeRate.PUT),
  "PUT /api/v1/expenses/{id}/project": adapt(expenseProject.PUT),
  "POST /api/v1/expenses/{id}/documents": adapt(expenseDocuments.POST),
  "GET /api/v1/expenses/{id}/documents/{documentId}": adapt(expenseDocumentById.GET),
  "DELETE /api/v1/expenses/{id}/documents/{documentId}": adapt(expenseDocumentById.DELETE),
  "GET /api/v1/expenses/{id}/budget-impact": adapt(expenseBudgetImpact.GET),
  "GET /api/v1/income-categories": adapt(incomeCategories.GET),
  "POST /api/v1/income-categories": adapt(incomeCategories.POST),
  "PATCH /api/v1/income-categories/{id}": adapt(incomeCategoryById.PATCH),
  "DELETE /api/v1/income-categories/{id}": adapt(incomeCategoryById.DELETE),
  "GET /api/v1/incomes": adapt(incomes.GET),
  "POST /api/v1/incomes": adapt(incomes.POST),
  "GET /api/v1/incomes/{id}": adapt(incomeById.GET),
  "PATCH /api/v1/incomes/{id}": adapt(incomeById.PATCH),
  "DELETE /api/v1/incomes/{id}": adapt(incomeById.DELETE),
  "PUT /api/v1/incomes/{id}/exchange-rate": adapt(incomeExchangeRate.PUT),
  "POST /api/v1/incomes/{id}/documents": adapt(incomeDocuments.POST),
  "GET /api/v1/incomes/{id}/documents/{documentId}": adapt(incomeDocumentById.GET),
  "DELETE /api/v1/incomes/{id}/documents/{documentId}": adapt(incomeDocumentById.DELETE),
  "GET /api/v1/budgets": adapt(budgets.GET),
  "POST /api/v1/budgets": adapt(budgets.POST),
  "GET /api/v1/budgets/{id}": adapt(budgetById.GET),
  "PATCH /api/v1/budgets/{id}": adapt(budgetById.PATCH),
  "DELETE /api/v1/budgets/{id}": adapt(budgetById.DELETE),
  "GET /api/v1/inbox": adapt(inbox.GET),
  "GET /api/v1/inbox/summary": adapt(inboxSummary.GET),
  "PATCH /api/v1/inbox/{id}": adapt(inboxItemById.PATCH),
  "POST /api/v1/inbox/read-all": adapt(inboxReadAll.POST),
  "GET /api/v1/reports/summary": adapt(reportSummary.GET),
  "GET /api/v1/reports/summary.csv": adapt(reportSummaryCsv.GET),
  "GET /api/v1/reports/labor-costs": adapt(reportLaborCosts.GET),
  "GET /api/v1/exports/accounting": adapt(exportsAccounting.GET),
  "GET /api/v1/settings": adapt(settings.GET),
  "PATCH /api/v1/settings": adapt(settings.PATCH),
};

const COMPILED_ROUTES: RoutePatternEntry[] = Object.entries(ROUTE_HANDLERS)
  .sort(([a], [b]) => (a.includes("{") ? 1 : 0) - (b.includes("{") ? 1 : 0))
  .map(([key, handler]) => {
    const [method, template] = key.split(" ") as [string, string];
    const { regex, paramNames } = compileTemplate(template);
    return { method, template, handler, regex, paramNames };
  });

/** Trasa API jak w Next.js: szuka handlera po metodzie i ścieżce i podaje mu parametry z adresu. */
export async function dispatchNextRoute(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  for (const entry of COMPILED_ROUTES) {
    if (entry.method !== method) continue;
    const match = entry.regex.exec(url.pathname);
    if (!match) continue;
    const params: Record<string, string> = {};
    for (let i = 0; i < entry.paramNames.length; i++) {
      params[entry.paramNames[i]!] = decodeURIComponent(match[i + 1]!);
    }
    const body = method === "GET" || method === "HEAD" ? undefined : await request.text();
    const nextRequest = new NextRequest(request.url, {
      method,
      headers: request.headers,
      ...(body !== undefined && body.length > 0 ? { body } : {}),
    });
    return entry.handler(nextRequest, { params: Promise.resolve(params) });
  }

  return new Response(
    JSON.stringify({
      data: null,
      meta: { requestId: "req_dispatch_404" },
      error: { code: "NOT_FOUND", message: `Nieznana trasa API: ${method} ${url.pathname}`, details: [] },
    }),
    { status: 404, headers: { "content-type": "application/json" } },
  );
}
