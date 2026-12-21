# DCC Buddy 实机演示门禁

这份门禁把核心交互与媒体工作流验收清单转化为可回归的产品能力。每一项都要求真实输入、真实执行、真实回执和可复查的原始记录。

## 共同证据要求

- 记录 Desktop、CueMesh、DCC-CUA 和目标 DCC 的版本。
- 记录 `session_id`、`run_id`、`task_id`、DCC `instance_id`、PID 和 HWND。
- 录制必须覆盖触发、过程和结果。旧视频、单软件片段、模拟同步和跨 session 摘要不能组成闭环。
- 失败保留错误阶段、工具或路由、目标窗口、原始回执、是否可重试和下一步。
- UI 操作使用项目自己的 DCC-CUA。DCC 宿主内部优先使用 DCC-MCP `ui-control`。
- 桌面交付统一使用 `x86_64-pc-windows-msvc`。GNU 工具链结果不作为 Windows 桌面端验收依据。

## 门禁矩阵

| 能力 | 输入 | 必须看到的过程 | 必须回读的结果 | 失败门禁 |
| --- | --- | --- | --- | --- |
| 语音派任务 | Desktop 语音输入 | CueMesh run、侧栏任务卡、目标 DCC | 同一 session/run/task 与侧栏回执 | 不允许把语音字幕当成任务完成 |
| 任务恢复 | 任务失败后点击重试 | 失败留存、重试 run、进度变化 | 新 run 完成或再次失败的原始原因 | 不允许覆盖原失败记录 |
| CUA 建模 | 侧栏绑定目标 DCC 和参考图 | DCC-CUA observe/act/verify | 同一 instance 的可见模型结果 | 不允许跨窗口或换实例冒充成功 |
| 挂断总结 | 结束实时语音 | 结束前 transcript、错误和时长 | 总结卡包含轮次、最后请求、最后回复和结果 | 不允许挂断后清空所有上下文 |
| 资源空间 | 点击图片、视频、HTML、PPTX | 右侧预览载入状态 | 媒体能播放，PPTX 能缩略图导航、演示、编辑和导出 | 不允许把 `/api/media` 当工作区路径 |
| 跨端会话 | 选择 Agent 来源并搜索 | 记录按来源、标题、项目或分支过滤 | 点击回到同一 session，引用和文件链接可恢复 | 不允许只显示标题而丢失 session 归属 |
| 新手引导 | 第一次进入每个空间 | 只触发一次的空间微引导 | 引导完成后该空间标记已访问 | 不允许每次切换都弹窗 |
| Bot roster | 新用户进入 Bot 模式 | 空状态和新建入口 | 创建 Specialist 后出现在 Bot roster | 不允许把 WorkBuddy 等默认 runtime 当成已创建 Bot |
| 布局一致性 | Muse/Personal 与 Bots/Projects 互切 | 侧栏、消息、右栏、输入区都保持可用 | 两种布局各自通过关键操作和窗口缩放 | 不允许只验收默认布局 |
| 模型选择 | 打开模型选择器 | Agent 图标、模型名、多栏分组、思考强度 | 选择值写入当前 session/run | 不允许只改显示而没有后端确认 |

## 录制顺序

1. Desktop 语音 → CueMesh → DCC 侧栏任务卡。
2. 失败留存 → 重试 → 回执。
3. 侧栏 → DCC-CUA 参考图建模 → 结果复查。
4. 挂断 → 通话总结 → 同一 session 历史回看。
5. Muse/Personal 与 Bots/Projects 各录一段关键操作。
6. 资料空间图片、视频和 PPTX 预览，以及 PPTX 编辑后导出。

## 当前已实现的代码门禁

- PPTX 被识别为 `presentation` 资源，右侧支持缩略图、演示、文本编辑和导出编辑后的 PPTX。
- 直接媒体 URL 不再进入工作区文件读取接口。
- 语音挂断生成本地总结卡。
- DCC-CUA 租约、队列和目标窗口错误进入可重试分类。
- 空间首次进入记录 `visitedSpaceIds` 并触发一次微引导。
- Bot roster 只展示主 Agent 和用户创建的 Specialist。
- 颜色使用共享令牌并受硬编码颜色门禁保护。
