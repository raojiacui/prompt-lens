# ADR 0099：从现有测试基线独立发布完整脚本提示词改进

- 日期：2026-12-05
- 状态：已推送 staging/v2，Git 自动部署 READY，固定测试域名及匿名保护已核对；真实业务与模型效果待验收。
- 关联：ADR 0097、0098。

## 背景

用户明确授权推送测试分支。实读 GitHub 的 staging/v2 为 32f4e7d873cf644dc82770fb6f47ab10ec419129，原工作区 HEAD 为 04504e0ddc7132f9dd549c629b8c3dab3d1a8db2，两者相差 20 个提交。直接推送原工作区会同时带入其他计费、管理员策略、文案与历史保留修改，扩大此次发布范围。

## 决策

从远端 staging/v2 建立隔离工作树，仅移入本次设计 3ceaa25、风格约束 5529f83、完整脚本实现 04504e0 三个提交。移入无冲突，对应 6d1319d、df4dc5d、b450729；另外记录本次发布范围与验证证据，不夹带其余原工作区提交。

发布只推 GitHub staging/v2，由 prompt-lens-v2-test / prj_wGvOLlXsOzpVUGZiK3spsAIxXAjI 的 Git 集成构建。发布工作树的 .vercel/project.json 已核对为上述测试项目。既有构建保护仅允许测试项目的 staging/v2；正式项目仅允许 prompt-lens-V2 的 production 构建。不修改这些规则、环境变量、数据库或 Worker，不使用 CLI 上传或手动提升。

## 备选方案

直接推送原工作区全部 20 个提交会夹带其他修改；合并正式分支到测试分支也会引入无关变更。因此采用只移入本次提交并在实际测试基线上重新验证的方案。

## 后果

原工作区和已完成提交保留。发布版本与原工作区拥有不同的 Git SHA，后续修改需要继续基于实际远端来源核对，不能将源提交 SHA 当作部署 SHA。线上登录、精炼文案与真实模型出片仍需业务验收，本地模拟及部署 READY 不代表其已完成。

## 验证计划与已取得结果

- 隔离发布候选全量 Vitest 1309 项通过、2 项跳过，Node 原生回归 14 项通过，变更源码 ESLint 通过。
- 隔离生产构建及原始 tsconfig 类型检查通过，未使用原工作区排除 outputs 的临时配置。构建使用 --no-lint，源码 lint 已单独完成。
- Chromium 对实际候选的生产构建共 17 项通过：中英文、1440px/390px、复制导出、精炼候选与原稿保留、断网恢复与修订冲突、保存期间继续编辑、长视频预览、未知请求恢复及缺少 Key/超长时间轴拦截。界面与长视频请求使用隔离夹具，未调用真实供应商或写线上数据。
- 推送前正式域名为 dpl_BTtqUUUTPLLFax6WT1vg3j4s1UzK，来源 prompt-lens-V2 / 7d22e38460b41fff2ed3885304d3b18f400998c2；测试域名为 dpl_BjsLN8GiZpBaQS3BXbYLtcfNyT2X，来源 staging/v2 / 32f4e7d873cf644dc82770fb6f47ab10ec419129。
- 推送后须实读远端 SHA、Git 来源部署 SHA、测试固定域名指向、READY 状态及匿名保护，并确认正式域名部署 ID 和正式分支 SHA 未变。

## 测试发布结果

- GitHub staging/v2 实读为 695ee7703109f26cd703627617fee15d3051acc5，正常快进推送，无强制更新；正式分支仍为 7d22e38460b41fff2ed3885304d3b18f400998c2。
- 测试部署 dpl_HYqDD9QDxarNzTLTA9vkGEWQ6F2k 已 READY，source=git、ref=staging/v2、SHA 与远端完全一致，项目 ID/name 均为约定测试项目。固定域名 prompt-lens-v2-test.vercel.app 已指向新部署，无 aliasError。
- 通过项目既有本地代理只读检查：/login 返回 200，匿名 /dashboard?tab=analyze 返回 307 到登录并保留 next，匿名 /api/workflow/projects 返回 401。直接连接测试域名失败，不把该网络失败误记为应用错误或取消匿名保护。
- 发布后正式域名 prompt-lens.cc.cd 仍为 dpl_BTtqUUUTPLLFax6WT1vg3j4s1UzK，与推送前完全相同，正式 Git 来源也未变。
- 本轮没有修改 Vercel 配置、环境变量、数据库、Worker、存储 CORS 或回调，没有真实模型、支付和邮件请求。隔离本地生产预览已停止。
- 本段证据仅本地提交，不为同步上线记录再推送触发第二次构建。线上登录后的实际精炼、候选效果及供应商真实生成依旧未标记验收通过。
