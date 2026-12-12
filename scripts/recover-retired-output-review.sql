-- Run only after the deployment removing output moderation is READY.
-- Verify the target database first. Idempotent; never submits a generation or settles credits.
BEGIN;

UPDATE commercial_tasks
SET state = 'running',
    result = result - 'code' - 'failureCode' - 'stage' - 'queryAfter',
    updated_at = now()
WHERE kind = 'generation'
  AND ((state = 'review' AND result->>'code' = 'OUTPUT_REVIEW_REQUIRED')
    OR (state = 'running' AND result->>'stage' = 'reviewing_output'))
  AND provider_task_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM video_generation v
    WHERE v.task_id = commercial_tasks.provider_task_id
      AND v.user_id = commercial_tasks.user_id
  );

UPDATE video_generation
SET status = CASE WHEN status = 'review' THEN 'processing' ELSE status END,
    error = CASE WHEN status IN ('review', 'processing') THEN NULL ELSE error END,
    raw_response = raw_response - 'outputReview',
    updated_at = now()
WHERE raw_response ? 'outputReview';

COMMIT;
