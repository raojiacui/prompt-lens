import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { logServerFailure } from "@/lib/server-logging";

export const runtime = "nodejs";

// Operator-only logging probe. No provider, database, wallet or task code is imported.
export async function POST(request: NextRequest) {
  const provided = request.headers.get("authorization") || "";
  const matches = (secret: string | undefined) => {
    const expected = secret ? `Bearer ${secret}` : "";
    return Boolean(expected) && Buffer.byteLength(expected) === Buffer.byteLength(provided)
      && timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  };
  const expiry = Date.parse(process.env.LOGGING_CHECK_TOKEN_EXPIRES_AT || "");
  const temporaryAccess = Number.isFinite(expiry) && expiry > Date.now()
    && expiry <= Date.now() + 30 * 60_000 && matches(process.env.LOGGING_CHECK_TOKEN);
  if (!matches(process.env.CRON_SECRET) && !temporaryAccess) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const probeId = `logging-check-${randomUUID()}`;
  for (const phase of ["analysis", "generation", "result_query"]) {
    try {
      throw Object.assign(new Error(`SELF_TEST_${phase.toUpperCase()} api_key=synthetic-credential https://example.invalid/video?signature=synthetic-signature`), {
        status: 502, providerCode: "SYNTHETIC_ONLY",
      });
    } catch (error) {
      logServerFailure("observability.self_test", error, { taskId: probeId, phase, synthetic: true });
    }
  }
  return NextResponse.json({ probeId, synthetic: true, emitted: 3 }, { headers: { "Cache-Control": "no-store" } });
}
