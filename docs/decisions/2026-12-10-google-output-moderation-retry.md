# Google 视频输出审核诊断与有界重试

状态：已被用户于 2026-12-12 指定的移除决定取代，见 `2026-12-12-remove-video-output-review.md`。以下保留历史排查与发布证据。

## 背景
主站 cron 每约 72 秒出现两条 provider_error。原实现丢弃 HTTP 和 Google 错误，并每 30 秒无限重交，重复获取 Token、下载和编码视频。现有日志无法判断真实拒绝原因及对应任务。

## 决策
- 每个 Token、下载、GCS 上传、提交、轮询、清理阶段记录耗时、关联 ID、HTTP/Google 状态及固定脱敏原因。Google 自由文本和 metadata 不进入日志；ErrorInfo 原因采用白名单。
- 首次尝试后最多自动重试 3 次，间隔 1、5、15 分钟；永久错误立即人工复核。提交结果未知时直接人工复核，避免重复创建 Google operation。
- Token 按传输实例及账号密钥指纹缓存并合并并发刷新，提前 60 秒失效。不缓存视频字节；已上传 GCS 对象在明确临时提交失败时复用，终态清理。存储桶生命周期仍需作为进程中断/清理失败的兜底，不能视为已验证。
- 数据库 CAS 对审核快照和请求 ID 加租约，防止旧请求覆盖新状态。提交中断后不自动重交。轮询复用 operation，最长 30 分钟，然后人工复核。
- 商业任务 queryAfter 与审核重试时间同步，扫描只取到期 running 任务；终态审核转 commercial review，后台不得重新执行。
- 不改 Waffo 提示词审核、计费权益或登录，不因审核异常放行输出。

## 替代方案
关闭审核或日志会损害安全和可观测性，舍弃。持久化全部 inline 视频增加存储和隐私成本，当前不采用。内存视频缓存不能跨 Vercel 实例可靠复用，且占用内存，当前不采用。

## 后果
临时异常最多 4 次尝试；人工复核会保留未释放的业务权益，需运营处理。新日志能区分 IAM、API、结算、配额及传输问题，但历史错误仍无法还原。主站尚未发布，因此现有主站资源消耗尚未解除。

## 验证计划
自动化验证永久/临时错误、有界退避、并发 CAS、旧快照、正常通过、Token 缓存、GCS 复用及日志脱敏；执行 tsc、相关测试与构建。先提交，再 Git 推送 staging/v2；核对远端及 Git 部署 SHA、域名与主站部署 ID。真实 Google 提交/轮询及 CPU 改善需要线上证据后才能验收。

## 本地验证记录
- 相关回归：216 项通过、1 项已有跳过；审核专项最终 39 项通过。
- TypeScript 无错误；Next.js 构建通过，保留仓库既有 Edge/ESLint/本地 GitHub OAuth 缺少配置警告，不能据此声称线上 OAuth 已验收。
- 测试环境 Google 配置元数据存在；本地缺少 Google 审核凭据，测试站近 50 分钟没有审核日志，真实 Google 端到端仍待验证。

## 测试站部署记录（2026-12-10，Asia/Shanghai）
- 修复分支代码提交：`2c020a0`、`16da8e8`，均已推送 GitHub。
- 保留测试分支原有变更，cherry-pick 后测试部署提交为 `0080bc6173b728ba34d30c2b928354b2394d4fca`，已核对远端 `staging/v2` 一致。
- Git 来源部署：`dpl_DXSbYkncv87CE146uD5gSD9dyuWE`，READY；测试域名 `prompt-lens-v2-test.vercel.app` 已指向该部署。
- 正式域名 `prompt-lens.cc.cd` 部署在发布前后均为 `dpl_ChUk6WvF9MYdConsQFBbRdmBgNvZ`；远端主站分支仍为 `ec027984188a76167c4d32ca11fbec927bbe33f7`。
- 测试分支合并后再次验证：216 项测试通过、1 项跳过，tsc 与 build 通过。
- 线上冒烟：登录页 200 且 Google 入口存在；未登录业务接口 401，未带 cron 凭据的 cron 请求 401。近 10 分钟新部署无 error/fatal 日志。上述结果仅证明基础部署与门禁行为。
- 验收阻塞：连接器没有白名单登录会话，本地没有 Google 审核凭据。已请求用户在测试站登录。尚无新版本真实 Google 提交/轮询通过、GCS 清理或同负载 CPU 改善的线上证据，均保留待验收；不得发布主站或宣布主站风险解除。
- 排查说明见 `docs/google-video-moderation-operations.md`。文档后续提交只推修复分支，避免为说明文字重复触发测试站构建。

## 2026-12-12 真实测试与阶段展示修正

测试任务 `f2d338f5-cf24-4270-9d79-c76c1ba44e4e` 已在 KIE 生成，服务器也成功下载视频（1538518 字节、inline）。Google Token 获取成功；21:45:56（Asia/Shanghai）提交审核时返回 HTTP 403、Google 403/PERMISSION_DENIED。首次失败即进入人工复核，retryCount=0，之后未重交。8 积分保留 held，尚未结算。本次 Google 错误自由文本未保留，固定原因无法进一步识别，不能断言具体缺少哪个权限。

发现商业任务状态接口缺少 output stage，导致页面把 OUTPUT_REVIEW_REQUIRED 显示成“提交状态待核实”。决定由商业调度持久化 reviewing_output 阶段，接口兼容只有错误码的旧任务，并返回固定安全文案。前端保留阶段并显示审核等待/待复核；审核通过前继续不返回视频 URL。不增加状态查询，不重置已终止任务，不自动重交 Google，不重新调用 KIE。

替代方案：根据 task.state=review 一律推断模型提交未知会继续误导用户，舍弃；为显示结果直接放行审核会破坏安全约束，舍弃。

验证：新增状态接口测试覆盖审核等待、旧审核复核记录、真实提交未知的区分；相关 33 项测试通过，tsc 和 build 通过。发布仍仅通过 staging/v2 Git 集成；Google403、真实审核通过和主站 CPU 改善继续作为验收阻塞。


### 阶段展示修复测试部署
修复分支提交 `759bfc8`；测试分支远端与 Git 部署提交均为 `63187dcffc042b33691f8c28f7655420359b8c20`。测试部署 `dpl_4Wvn79SKS5qxCwR5nSJESW14YGCM` READY，测试域名已指向该部署。发布后正式站部署仍为 `dpl_ChUk6WvF9MYdConsQFBbRdmBgNvZ`。没有改动现有任务状态或权益，也没有重新提交 KIE/Google。真实 Google403 继续阻塞验收，等待 Cloud 错误详情；页面展示修复不代表审核服务已恢复。
