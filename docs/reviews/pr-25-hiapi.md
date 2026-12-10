# PR #25：HIAPI 后端审查与前端集成

- 审查基线：387952f4a1d8803e6050a1d0698031e9f7674433，目标 staging/v2。
- 本地集成分支：codex/hiapi-integration。
- 结论：适配分层、上游错误脱敏、R2 素材归属、结果域名和重定向限制可复用；原 PR 需要先修正下列问题并补全维护者迁移和前端，不能按已有 29 项单元测试直接认定上线验收通过。

## P1：图片状态 GET 绕过强制输出审核

原 app/api/image-generate/route.ts 的 POST 检查 isModerationProject()，GET 未检查。强审站点即使拒绝创建，也能传入已存在的上游图片 taskId 查询、下载并返回图片链接。已补同等 GET 门控，并以模拟成功上游结果的回归测试证明旧实现返回成功、修复后拒绝；不通过关闭站点审核开放图片生成。

## P1：图片查询缺少本站用户归属

原 GET 仅使用当前用户的 HiAPI Key 查询任意 taskId，没有本站所有权记录。HiAPI 官方文档规定任务属于 API key 的供应商账户，无法保证同一供应商账户下不同 Key 对应的本站用户互相隔离。已增加提交后签名 receipt，绑定本站用户、原始 Key 摘要和 taskId；查询前校验，伪造、跨用户、更换 Key、过期及缺失凭据均拒绝，不发上游请求。

此接口尚未发布，因此直接更新新契约，POST 返回 receipt，GET 额外接收 receipt。采用七天有效期与本地结果保留期匹配，没有声称已实现图片持久历史；调用者须保存 taskId 和 receipt。

## P1：未知提交状态在 HTTP 边界丢失

客户端异常已经带有 outcome=unknown，但 hiapiErrorResponse 未返回该值，生成前端会把供应商超时当成确定失败。已保留 outcome，并接入已有 GenerationSubmissionInterrupted 核对状态与提示，刷新不自动重发。没有添加付费调用的自动重试。

## 维护者接入项：数据库迁移与模型呈现

原 PR 按合作 Issue 范围只修改 schema 枚举，维护者仍须提供真实迁移。已补 0029_hiapi_byok.sql 和 journal，隔离 PostgreSQL 全迁移验证通过。线上迁移尚未执行。

原 HIAPI 分析入口把 Gemini 3.6 映射为 3.8。已按真实模型显示 Gemini 3.8 Flash，同时保留原分析请求 ID 兼容现有任务。分析/生成候选只从当前供应商和 Key 的可用模型列表选择，列表为空或加载失败时禁止直接提交并提供重试，不回退到其他供应商。HIAPI 模型显式标记 BYOK-only。

## 前端范围

新增第三家 Key 卡片，支持保存验证、失败保留、显式设为首选，保留 Infistar 推荐展示与 KIE 现有流程。使用负责人提供的 https://hiapi.ai/invite/0hcypnmy。官方图标取自 https://hiapi.ai/favicon.svg；首页三家合作伙伴改为每日弹窗，按浏览器本地自然日记忆关闭；已有文案保留，交互见 ADR 0110。

新增介绍草稿：使用自己的 HiAPI Key 进行多模态分析、提示词改写和视频生成。可用模型以 Key 权限为准，调用费用由 HiAPI 账户承担。不宣传赠送额度、折扣、稳定性或本站尚未开放的图片生成。

## 验证与未完成的线上验收

- 原 PR 的 HIAPI 与私有 Key 路由基线 33 项通过。新增缺陷测试在旧实现共 10 项失败，修复后的相关后端/数据库/Key 边界 67 项通过，TypeScript 通过。
- 新增模型权限、真实模型名、Key 保存和 BYOK-only 相关 50 项通过（与前述数量存在重叠，不能相加当独立总数）。
- 完整自动化 1405 项通过、5 项跳过；Node 14 项通过。最终生产构建、TypeScript、ESLint、离线冻结锁文件检查通过。
- 42 个不同浏览器场景最终通过，含 HiAPI 14 项、既有合作伙伴 8 项、平台/BYOK 生成 12 项和分析模式 8 项；模型排序及提交阶段的过期断言已按实际产品行为修正，并用可控确认闸门取代时间猜测。中英文手机/桌面截图已视觉核验。
- esbuild 已作为直接开发依赖声明并使用现有锁定版本 0.28.2，避免依赖本机偶然存在的传递依赖；未执行安装脚本。
- 未合并 PR、未推送分支、未部署 Web/Worker、未操作线上数据库或设置真实 Key。合作方 PR 声明的真实调用结果属于其报告，本轮不把模拟或本地构建作为独立真实调用证明。
- 图片输出审核、图片持久历史、未适配的视频编辑/转写和未实测的模型能力仍按 PR 限制处理，不凭模型名字将其开放。实际 Key 的目录、付费出片、输出审核、落库和账单需在隔离测试环境继续验收。

参考：[合作 Issue #24](https://github.com/raojiacui/prompt-lens/issues/24)、[官方任务账户归属说明](https://hiapi.ai/en/docs/api-references/media-generation/get-task)、[官方接口总览](https://hiapi.ai/en/docs)。
