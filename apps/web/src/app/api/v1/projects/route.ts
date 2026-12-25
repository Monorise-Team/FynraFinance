import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listProjects } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => listProjects(await requireUser(request)));
