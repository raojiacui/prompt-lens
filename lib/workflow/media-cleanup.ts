import { logServerFailure } from "@/lib/server-logging";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { commercialTasks, db, mediaCleanupJobs, projectAssets, referenceVideos, sceneVersions, videoGeneration, videoScenes, workflowJobs } from "@/lib/db";
import { deleteFromR2, getR2PublicUrl } from "@/lib/cloudflare/r2";
import { hasPublicSampleMedia } from "@/lib/samples/public-workflow-samples";
import { adminRetainsMedia } from "./media-retention-policy";

async function hasLiveReference(key: string) {
  const url = getR2PublicUrl(key);
  // Public snapshots remain available after the original user's seven-day history expires.
  if (hasPublicSampleMedia(url)) return true;
  const [references, scenes, versions, assets, tasks, generations, jobs] = await Promise.all([
    db.select({ id: referenceVideos.id }).from(referenceVideos).where(or(
      eq(referenceVideos.storageKey, key), inArray(referenceVideos.sourceUrl, [url, key]),
      sql`${referenceVideos.metadata}->>'audioPreviewUrl' IN (${url}, ${key})`,
    )).limit(1),
    db.select({ id: videoScenes.id }).from(videoScenes).where(or(
      inArray(videoScenes.clipUrl, [url, key]), inArray(videoScenes.audioUrl, [url, key]),
      sql`${videoScenes.keyframeUrls} @> ${JSON.stringify([url])}::jsonb`,
      sql`${videoScenes.keyframeUrls} @> ${JSON.stringify([key])}::jsonb`,
    )).limit(1),
    db.select({ id: sceneVersions.id }).from(sceneVersions).where(inArray(sceneVersions.generatedVideoUrl, [url, key])).limit(1),
    db.select({ id: projectAssets.id }).from(projectAssets).where(or(eq(projectAssets.storageKey, key), inArray(projectAssets.url, [url, key]))).limit(1),
    db.select({ id: commercialTasks.id }).from(commercialTasks).where(and(
      sql`(${commercialTasks.state} in ('queued','running','review') or (${commercialTasks.state} = 'quoted' and ${commercialTasks.expiresAt} > now())
        or (${adminRetainsMedia(commercialTasks.userId)} and (${commercialTasks.input}->>'projectId' is null
          or exists (select 1 from projects retained_project where retained_project.id::text = ${commercialTasks.input}->>'projectId' and retained_project.user_id = ${commercialTasks.userId}))))`,
      sql`(strpos(${commercialTasks.input}::text, ${JSON.stringify(url)}) > 0 or strpos(${commercialTasks.input}::text, ${JSON.stringify(key)}) > 0
        or strpos(${commercialTasks.result}::text, ${JSON.stringify(url)}) > 0 or strpos(${commercialTasks.result}::text, ${JSON.stringify(key)}) > 0)`,
    )).limit(1),
    db.select({ id: videoGeneration.id }).from(videoGeneration).where(and(
      or(inArray(videoGeneration.status, ["pending", "queued", "processing", "running"]), adminRetainsMedia(videoGeneration.userId)),
      sql`(strpos(${videoGeneration.rawResponse}::text, ${JSON.stringify(url)}) > 0 or strpos(${videoGeneration.rawResponse}::text, ${JSON.stringify(key)}) > 0)`,
    )).limit(1),
    db.select({ id: workflowJobs.id }).from(workflowJobs).where(and(or(inArray(workflowJobs.status, ["queued", "processing"]), adminRetainsMedia(sql`(select job_project.user_id from projects job_project where job_project.id = ${workflowJobs.projectId})`)),
      sql`(strpos(${workflowJobs.input}::text, ${JSON.stringify(url)}) > 0 or strpos(${workflowJobs.input}::text, ${JSON.stringify(key)}) > 0)`,
    )).limit(1),
  ]);
  return Boolean(references.length || scenes.length || versions.length || assets.length || tasks.length || generations.length || jobs.length);
}

export async function processMediaCleanupJobs(limit = 10, onlyKeys?: string[]) {
  let deleted = 0;
  for (let index = 0; index < limit; index++) {
    const due = sql`((${mediaCleanupJobs.state} = 'pending' AND ${mediaCleanupJobs.nextAttemptAt} <= now()) OR (${mediaCleanupJobs.state} = 'working' AND ${mediaCleanupJobs.updatedAt} < now() - interval '6 minutes'))`;
    const [candidate] = await db.select({ id: mediaCleanupJobs.id }).from(mediaCleanupJobs).where(and(onlyKeys ? inArray(mediaCleanupJobs.storageKey, onlyKeys) : undefined, due)).orderBy(asc(mediaCleanupJobs.nextAttemptAt)).limit(1);
    if (!candidate) break;
    const [job] = await db.update(mediaCleanupJobs).set({ state: "working", updatedAt: new Date() }).where(and(
      eq(mediaCleanupJobs.id, candidate.id), due,
    )).returning();
    if (!job) continue;
    try {
      if (await hasLiveReference(job.storageKey)) {
        await db.update(mediaCleanupJobs).set({ state: "pending", nextAttemptAt: new Date(Date.now() + 3600_000), updatedAt: new Date() }).where(eq(mediaCleanupJobs.id, job.id));
        continue;
      }
      await deleteFromR2(job.storageKey);
      await db.update(mediaCleanupJobs).set({ state: "deleted", deletedAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(mediaCleanupJobs.id, job.id));
      deleted++;
    } catch (error) {
    logServerFailure("lib/workflow/media-cleanup.catch_59", error);

      const attempts = job.attempts + 1;
      await db.update(mediaCleanupJobs).set({ state: "pending", attempts, lastError: error instanceof Error ? error.message.slice(0, 500) : "Storage deletion failed", nextAttemptAt: new Date(Date.now() + Math.min(24 * 3600_000, 60_000 * 2 ** Math.min(attempts, 10))), updatedAt: new Date() }).where(eq(mediaCleanupJobs.id, job.id));
    }
  }
  return deleted;
}
