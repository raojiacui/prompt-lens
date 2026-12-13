import { logServerFailure } from "@/lib/server-logging";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { commercialConsumptionEnabled } from "@/lib/billing/commercial-analysis";
import { quoteCommercialGeneration } from "@/lib/billing/commercial-generation";
import { generationSubmissionResponse } from "@/lib/reference-video/generation-submission-response";
export const maxDuration = 300;
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  if (!commercialConsumptionEnabled()) return NextResponse.json({ code: "COMMERCIAL_NOT_ENABLED" }, { status: 503 });
  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ code: "INVALID_REQUEST" }, { status: 400 });
  return generationSubmissionResponse(request, async (report) => {
  try { return NextResponse.json(await quoteCommercialGeneration(session.user.id, body, report)); }
  catch (e) {
    logServerFailure("app/api/commercial/generation/route.catch_16", e);

    const raw = e instanceof Error ? e.message : "GENERATION_QUOTE_UNAVAILABLE";
    const code = /^[A-Z_]+$/.test(raw) ? raw : "GENERATION_QUOTE_UNAVAILABLE";
    const status = code === "PROMPT_SCAN_RATE_LIMITED" ? 429
      : code === "PROMPT_SCAN_UNAVAILABLE" ? 503
        : ["PROMPT_BLOCKED", "PROMPT_REVIEW_REQUIRED"].includes(code) ? 422 : 400;
    return NextResponse.json({ code }, { status });
  }
  });
}
