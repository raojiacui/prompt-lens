# ADR：GPT-6.3 Astra 视频分析接入与定价

- 日期：2026-12-13
- 状态：实现与验证中，仅计划发布测试站。

## 背景

用户要求视频分析下拉框新增 gpt-6.3-astra，接入 Infistar 和 KIE，并明确授权同时开放平台积分、按成本定价。

## 决策

新增共享分析选项 analysis-gpt-6.3-astra，保留默认及免费体验模型。自带 Key 按现有偏好走 Infistar 或 KIE，平台积分走 KIE。沿用三张关键帧与文字分析，不标注原生视频/音频能力。

KIE 使用 /codex/v1/responses、模型 gpt-6.3-astra、medium 推理与 8192 输出上限，复用现有 Responses 完整性、流式及错误解析。Infistar 使用 /v1/chat/completions、相同模型名，保留模型目录/Key 权限检查，max_tokens=8192、reasoning_effort=medium；截断不能当成成功结果。不进行跨供应商自动回退。

## 成本与报价

平台报价实现时补充具体预算与结算规则，保证服务端按实际模型派生价格，任务与重试读取不可变快照。用户确认前展示总价，旧任务保持原报价和模型。

## 备选方案与后果

只加下拉项会误走旧 Chat 路径或平台旧模型，无法满足接入要求。也不修改全局默认或免费试用。两家均受实际 Key 权限与余额约束，静态或模拟测试不能代表真实服务验收。

## 依据与验证计划

- https://docs.kie.ai/market/chat/gpt-6-3-astra
- https://kie.ai/gpt-6-3-astra
- https://infistar.cc/announcements
- https://doc.infistar.cc/api-reference/chat-completions

验证双供应商真实关键帧分析、请求协议与失败处理、平台模型/价格快照与失败结算、前端报价、类型检查和生产构建。使用合成素材隔离供应商调用，不写真实用户任务或余额。验证后本地提交，经 staging/v2 Git 发布并核对部署来源、域名 SHA 和正式站部署 ID。
