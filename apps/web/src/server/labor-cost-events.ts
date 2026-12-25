import "server-only";
import {
  EventValidationError,
  hirahrLaborCostMonthResourceId,
  joinHirahrLaborCostMonth,
  type EventEnvelope,
  type HirahrLaborCostMonth,
  type HirahrLaborCostMonthPart,
} from "@monorise-team/events";
import type { Tx } from "@fynrafinance/db";

/**
 * Odbiór danych do raportu kosztów pracy (K-19, ADR-0128): nazw projektów z KivoTasks i sum miesiąca z HiraHR.
 * Warunek na wersję zasobu jest częścią jednego polecenia SQL albo chroni go blokada miesiąca, więc spóźnione starsze
 * zdarzenie nigdy nie nadpisze nowszego stanu, także przy dwóch procesach.
 */

/** Podzbiór klienta transakcji potrzebny do zapisu. */
export type LaborCostEventTx = Pick<Tx, "$executeRaw" | "$queryRaw">;

type ProjectData = { projectId: string; name: string; status: string; archived: boolean };

/** Zdarzenie z niezgodnym zasobem pomijamy z ostrzeżeniem, żeby nie zatrzymało kanału zdarzeń innych firm. */
function skip(event: EventEnvelope, reason: string): void {
  console.warn(`[fynrafinance.labor-costs] Pominięto ${event.type}: ${reason}.`);
}

/** Kontekst firmy bez osoby: tylko taki może zapisywać dane z innych aplikacji. */
async function openSystemScope(tx: LaborCostEventTx, organizationId: string): Promise<void> {
  await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true),
                              set_config('app.account_id', '', true)`;
}

/** `kivotasks.project.changed`: nazwa i stan projektu do wyboru przy wydatku i przychodzie. */
export async function saveKivotasksProject(
  tx: LaborCostEventTx,
  event: EventEnvelope<string, ProjectData>,
): Promise<void> {
  const { projectId, name, status, archived } = event.data;
  if (
    !event.organizationId ||
    event.source !== "kivotasks" ||
    event.resourceType !== "project" ||
    event.resourceId !== projectId
  ) {
    return skip(event, "niezgodny zasób");
  }
  await openSystemScope(tx, event.organizationId);
  await tx.$executeRaw`
    INSERT INTO "public"."kivotasks_projects" AS stored (
      "organization_id", "project_id", "name", "status", "archived", "resource_version"
    ) VALUES (
      ${event.organizationId}::uuid, ${projectId}::uuid, ${name}, ${status}, ${archived}, ${event.resourceVersion}::integer
    )
    ON CONFLICT ("organization_id", "project_id") DO UPDATE SET
      "name" = EXCLUDED."name",
      "status" = EXCLUDED."status",
      "archived" = EXCLUDED."archived",
      "resource_version" = EXCLUDED."resource_version",
      "updated_at" = CURRENT_TIMESTAMP
    WHERE stored."resource_version" < EXCLUDED."resource_version"`;
}

/**
 * `hirahr.labor_cost.month_published`: część miesiąca kosztów pracy. Duża firma wysyła miesiąc w kilku częściach
 * i dopiero komplet jednej wersji zastępuje poprzednie sumy, więc raport nigdy nie pokazuje połowy miesiąca.
 */
export async function saveLaborCostMonthPart(
  tx: LaborCostEventTx,
  event: EventEnvelope<string, HirahrLaborCostMonthPart>,
): Promise<void> {
  const { month, revision, part } = event.data;
  const { organizationId } = event;
  if (
    !organizationId ||
    event.source !== "hirahr" ||
    event.resourceType !== "labor_cost_month" ||
    event.resourceId !== hirahrLaborCostMonthResourceId(month, part) ||
    event.resourceVersion !== revision
  ) {
    return skip(event, "niezgodny zasób");
  }
  await openSystemScope(tx, organizationId);
  // Dwie części jednego miesiąca zapisane naraz w dwóch procesach nie zobaczyłyby się nawzajem
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(${`fynrafinance:labor-costs:${organizationId}:${month}`}, 0))`;

  const [stored] = await tx.$queryRaw<{ revision: number }[]>`
    SELECT "revision" FROM "public"."labor_cost_months"
     WHERE "organization_id" = ${organizationId}::uuid AND "month" = ${month}`;
  if (stored && stored.revision >= revision) return;

  await tx.$executeRaw`
    INSERT INTO "public"."labor_cost_parts" ("organization_id", "month", "revision", "part", "data")
    VALUES (${organizationId}::uuid, ${month}, ${revision}::integer, ${part}::integer, ${JSON.stringify(event.data)}::jsonb)
    ON CONFLICT DO NOTHING`;
  const parts = await tx.$queryRaw<{ data: HirahrLaborCostMonthPart }[]>`
    SELECT "data" FROM "public"."labor_cost_parts"
     WHERE "organization_id" = ${organizationId}::uuid AND "month" = ${month} AND "revision" = ${revision}::integer`;

  let complete: HirahrLaborCostMonth | null;
  try {
    complete = joinHirahrLaborCostMonth(parts.map((row) => row.data));
  } catch (error) {
    if (!(error instanceof EventValidationError)) throw error;
    await tx.$executeRaw`
      DELETE FROM "public"."labor_cost_parts"
       WHERE "organization_id" = ${organizationId}::uuid AND "month" = ${month} AND "revision" = ${revision}::integer`;
    return skip(event, "części miesiąca do siebie nie pasują");
  }
  if (!complete) return;

  await tx.$executeRaw`
    INSERT INTO "public"."labor_cost_months" (
      "organization_id", "month", "revision", "currency", "amount", "employee_count", "missing_count", "units", "projects"
    ) VALUES (
      ${organizationId}::uuid, ${month}, ${revision}::integer, ${complete.currency}, ${complete.amountMinor}::bigint,
      ${complete.employeeCount}::integer, ${complete.missingCount}::integer,
      ${JSON.stringify(complete.units)}::jsonb, ${JSON.stringify(complete.projects)}::jsonb
    )
    ON CONFLICT ("organization_id", "month") DO UPDATE SET
      "revision" = EXCLUDED."revision",
      "currency" = EXCLUDED."currency",
      "amount" = EXCLUDED."amount",
      "employee_count" = EXCLUDED."employee_count",
      "missing_count" = EXCLUDED."missing_count",
      "units" = EXCLUDED."units",
      "projects" = EXCLUDED."projects",
      "received_at" = CURRENT_TIMESTAMP`;
  await tx.$executeRaw`
    DELETE FROM "public"."labor_cost_parts"
     WHERE "organization_id" = ${organizationId}::uuid AND "month" = ${month} AND "revision" <= ${revision}::integer`;
}
