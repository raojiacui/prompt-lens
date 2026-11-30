# ADR 0094：Infistar 视频创作与编程用途介绍

- 日期：2026-11-30
- 状态：本地实现与预览。

## 背景与决策

用户要求介绍体现视频创作、Claude Code 等编程工具接入及优惠，并提供教程。API Key 设置卡片与 README 合作伙伴介绍同步更新，强调同一 Infistar 账户额度可用于创作与编程，并提供官方 Claude Code 和 Codex 配置教程。设置页教程在新标签页打开。

官方首页标示低至官方价 0.1 折，文案明确限定为部分模型，并让用户以平台实时价格和 Key 权限为准。专属注册沿用现有链接及合作方确认的 ¥5 体验额度。

## 备选与后果

把最低折扣写成所有模型通用会造成误解。文案将最低价格归于平台说明，搭配用途与教程，便于用户判断实际价值。官方教程负责外部工具配置，应用继续使用现有 Key 保存与路由逻辑。

## 验证

已核对 https://doc.infistar.cc/client-integrations/claude-code 和 https://doc.infistar.cc/client-integrations/codex 的配置说明，以及 https://infistar.cc/ 的公开定价宣传。通过本地中英文、桌面与手机浏览器回归核对卡片展示与原有操作，截图使用隔离测试数据。
