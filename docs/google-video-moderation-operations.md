# Google 视频输出审核排查

本次修复只发布到测试站。主站继续运行旧版本时，原有重复提交和资源消耗仍可能持续；不得把测试部署 READY 当作主站问题已解除。

## 查询日志

在 Vercel 对应项目的 Runtime Logs 中，先限定部署 ID 与最近 30 分钟，再检索 `[output-moderation]`。

- `stage`：`token`、`download`、`gcs_upload`、`submit`、`poll`、`gcs_cleanup`。
- `requestId`：一次内部提交或轮询的关联 ID；Vercel 外层请求 ID 仍在平台日志元数据中。
- `taskId`：内部 `video_generation.id`，可区分同一 cron 中的不同审核任务。
- `httpStatus`、`googleStatus`、`googleCode`、`providerRequestId`：存在时记录，传输失败可能没有 HTTP 状态。
- `reason`：固定脱敏原因；Google 自由文本、URL、邮箱、Token、私钥和原始响应不会写入日志。
- `videoBytes`、`submissionMode`、`elapsedMs`：诊断重复下载、inline/GCS 大小及阶段耗时。
- `retryCount`：首次尝试为 0，重试为 1/2/3。`retry_decision` 中的 `retryAllowed`、`nextRetryAt` 是持久化后的实际决策；阶段日志 `retryable` 只表示错误类型是否可重试。

优先处理原因：

| 原因/状态 | 检查方向 |
| --- | --- |
| `SERVICE_DISABLED` | 服务账号所属/消费项目的 Video Intelligence API |
| `BILLING_NOT_ACTIVE` / `BILLING_DISABLED` | 实际消费项目与结算绑定 |
| `IAM_PERMISSION_DENIED` / `PERMISSION_DENIED` | API 调用身份、GCS 对象读取/写入/删除权限 |
| `ACCESS_TOKEN_SCOPE_INSUFFICIENT` / `INVALID_CREDENTIALS` | 服务账号 JSON、签名密钥与 OAuth scope |
| 429 / `QUOTA_EXCEEDED` | 配额与速率限制，观察退避 |
| `PAYLOAD_LIMIT` / `VIDEO_FORMAT_REJECTED` | 文件大小、视频编码、提交方式 |
| `PROVIDER_MESSAGE_REDACTED` | 根据阶段、HTTP/Google 状态和请求 ID 在 Google Cloud 查对应服务日志 |

同一请求出现 `token` 不等于重新兑换 Token，进程内有效缓存会直接返回。已有 operation 只轮询；GCS 对象只在明确可重试的提交失败后复用。inline 视频每次合法重试仍需下载，最多首次加 3 次；不把用户视频缓存在实例内存中。

## 只读核验数据库状态

必须先确认连接的是目标环境，查询只返回任务状态和固定诊断字段：

```sql
SELECT id, status,
       raw_response->'outputReview'->>'state' AS review_state,
       raw_response->'outputReview'->>'retryCount' AS retry_count,
       raw_response->'outputReview'->>'retryAfter' AS retry_after,
       raw_response->'outputReview'->'lastFailure'->>'stage' AS failed_stage,
       raw_response->'outputReview'->'lastFailure'->>'reason' AS reason
FROM video_generation
WHERE raw_response ? 'outputReview'
ORDER BY updated_at DESC LIMIT 30;

SELECT id, state, result->>'code' AS code, result->>'queryAfter' AS query_after
FROM commercial_tasks
WHERE kind = 'generation'
ORDER BY updated_at DESC LIMIT 30;
```

`review` / `blocked` 不允许自动重交。商业输出审核终态应为 `state=review`、`code=OUTPUT_REVIEW_REQUIRED`，cron 只扫描到期的 running 任务。确认永久配置错误前，不应直接清空审核状态批量重跑；人工恢复需单独确认目标任务和错误修复证据。

## 验收证据

1. 白名单账号在测试环境按正常权益完成视频生成，采集 Google 提交和 operation 轮询记录，验证通过前没有公开视频 URL。
2. 永久失败直接转人工；临时失败最多 1、5、15 分钟三次重试，之后至少观察两轮 cron，确认该任务不再提交。不要为制造错误修改共享凭据或关闭产品功能。
3. 对比同一负载下的审核请求次数、下载次数和 Vercel Active CPU；无活动任务时的空日志不足以证明 CPU 已改善。
4. 如使用 GCS，验证上传、Google 读取和清理，另核验该前缀的生命周期清理兜底。环境变量存在不足以证明权限和生命周期配置有效。
5. 测试站 Git SHA、部署来源、域名与正式站部署 ID 都需核对。未完成真实 Google 链路、GCS 清理或 CPU 对比时，保留对应验收项待验证。
