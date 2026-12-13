import { taskErrorDetails } from "@/lib/billing/task-diagnostics";

// Per-instance suppression bounds polling noise; every new instance logs its first failure.
const failures = new Map<string, { at: number; suppressed: number }>();
export function logServerFailure(event: string, error: unknown, context: { taskId?: string; orderId?: string; sceneId?: string; phase?: string; synthetic?: boolean } = {}) {
  const diagnostic = taskErrorDetails(error);
  const key = `${event}:${context.taskId || context.orderId || ""}:${diagnostic.message}`;
  const now = Date.now();
  const prior = failures.get(key);
  if (prior && now - prior.at < 60_000) { prior.suppressed++; return; }
  const suppressed = prior?.suppressed || 0;
  failures.delete(key);
  if (failures.size >= 1000) failures.delete(failures.keys().next().value!);
  failures.set(key, { at: now, suppressed: 0 });
  console.error(event, { ...context, diagnostic, suppressed });
}
