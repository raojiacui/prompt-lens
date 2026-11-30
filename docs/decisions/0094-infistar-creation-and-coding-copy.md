# ADR 0094：Infistar 视频创作与编程用途介绍

- 日期：2026-11-30
- 状态：本地实现与预览。

## 背景与决策

用户要求介绍体现视频创作、Claude Code 等编程工具接入及优惠，并提供教程。API Key 设置卡片与 README 合作伙伴介绍同步更新，强调同一 Infistar 账户额度可用于创作与编程，并提供官方 Claude Code 和 Codex 配置教程。设置页教程在新标签页打开。

按用户后续明确要求，中文介绍逐行采用邮件提供的原稿，包括品牌名、模型系列、折扣、用途和赠送额度，保留表情符号与措辞。英文按原稿含义翻译。专属注册沿用现有链接及合作方确认的 ¥5 体验额度。

## 备选与后果

用户选择采用合作方提供的宣传文案。官方教程负责外部工具配置，应用继续使用现有 Key 保存与路由逻辑。

## 验证

已核对 https://doc.infistar.cc/client-integrations/claude-code 和 https://doc.infistar.cc/client-integrations/codex 的配置说明，以及 https://infistar.cc/ 的公开定价宣传。通过本地中英文、桌面与手机浏览器回归核对卡片展示与原有操作，截图使用隔离测试数据。
