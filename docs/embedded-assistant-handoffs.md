# DCC Buddy 用 @ 跨实例交接只读摘要

在 Maya 2022 里选择另一个实例并投递，接收方再决定是否引用。两端各用自己的会话。**投递成功只表示目标收件箱已收到引用。** 接收方不会因此启动模型、读取自己的场景或执行操作。

| 2026-12-12 的证据 | 可以确认的范围 |
| --- | --- |
| 服务端合约已通过 | Maya 2022 → Maya 2024、Maya 2022 → Unreal 两条路径都经过实际 broker 的两次 `send`。测试用模拟注册和工具回执、内存索引及本地运行请求记录器，检查了接收方绑定和拒绝路径。 |
| Maya 2022 → Maya 2024 已实测 | 两个原生面板都加载了 0.1.1。源端通过 @ 选择 Maya 2024，接收方主动引用后，模型返回了源场景、交接编号和目标场景。接收方的实时读取只调用了接收实例。 |
| Maya → Unreal | 已通过服务端合约测试。真实双宿主 GUI 仍需独立验证，详见[宿主记录](embedded-assistant-host-acceptance.md)。 |
| 文件和资产由操作者另行交换 | 若要交付网格、材质或文件，按项目流程另行导出、传输、校验版本和导入。交接消息可以说明核对事项，无法授权读取文件、同步场景或触发导入。 |

## 两端怎么用

先在两个已注册实例里各打开 DCC Buddy 并选择或新建会话，等待两端刷新。列表中的场景名来自注册信息，可能早于真正的投递快照。验证时只用自有测试场景和无敏感信息的说明。

1. 在 Maya 2022 的空闲会话移除附件、Skill 和会话引用，再输入 `@`，从「发给实例」选择目标。核对软件、版本和 PID，有重名时对照注册记录的完整 UUID。「引用会话」只查本授权下的其他对话。
2. 输入说明，例如「请核对角色比例。源文件按厘米制作。」选择「投递」。此时才读取 Maya 2022 的只读摘要。说明里的单位是发送者陈述，工具未返回的值不能当作测量结果。
3. 核对发送会话的最近交接回执。在目标会话输入 `@`，从「收到的交接」选中来源，写下本地问题，再发送。可以同时选择一项本地 Skill 和本地文本附件。只打开面板或选中条目不会发起这轮对话。
4. 下一轮普通发送不会自动附带该引用。需要再次核对时，在有效期内重新选择。源场景已改变时，请源端重新投递。

| 目标与示例问题 | 如何判断核对的是正确实例 |
| --- | --- |
| **Maya 2024** · 选择 Maya 场景 Skill，问「分别列出交接中的源文件名和本实例的场景名。缺少数量时请标明未知。」 | 来源是投递时 Maya 2022 的快照。`maya-scene` 不强制预读。只有本轮工具回执匹配 Maya 2024 的完整 UUID，才能确认读取了目标场景。 |
| **Unreal 5.5** · 选择 Unreal 关卡 Skill，问「列出来源场景名、当前关卡和 Actor 数，说明还需人工检查哪些比例信息。」 | `unreal-level` 在接收端预读 `unreal_level__get_level_info`。核对关卡及 Actor 数来自目标编辑器。Maya 对象数和 Unreal Actor 数口径不同，无法据此证明资产已导入。 |

## 在另一台工作站部署验证

使用 Windows x64、普通用户 PowerShell 和 CPython 3.7+。准备包含目标宿主的兼容套件、对应的 Core 适配器、Gateway、AuroraView 及已配置的 Claude Code。两个宿主在**同一台测试机、同一用户、同一 broker** 下验证，使用相同的 `CUEMESH_HOME` 与 `DCC_MCP_GATEWAY_PORT`（默认 9765）。此协议不跨工作站投递。

将套件命名为 `dcc-buddy.zip`。将独立可信渠道提供的[构建回执](../scripts/packaging/build_buddy_preview.py)保存为同目录下的 `release.json`。从该目录运行以下首次安装检查。若目录已存在，先核对已有部署，避免覆盖。

```powershell
$ErrorActionPreference = 'Stop'
$release = Get-Content -Raw -LiteralPath .\release.json | ConvertFrom-Json
$prefix = Join-Path $env:LOCALAPPDATA 'DCC-Buddy-Check'
if ((Test-Path .\buddy-check) -or (Test-Path -LiteralPath $prefix)) {
    throw 'Choose a fresh test location'
}
if ((Get-FileHash .\dcc-buddy.zip -Algorithm SHA256).Hash -ne $release.sha256) { throw 'ZIP mismatch' }
Expand-Archive -LiteralPath .\dcc-buddy.zip -DestinationPath .\buddy-check
$kit = (Resolve-Path -LiteralPath .\buddy-check\DCC-Buddy).Path
$installer = Join-Path $kit 'installer.py'
if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $release.installer_sha256) {
    throw 'Installer mismatch'
}
$pin = $release.manifest_sha256
python -I -S -B $installer install --source $kit --manifest-sha256 $pin --prefix $prefix
if ($LASTEXITCODE -ne 0) { throw 'Install failed' }
python -I -S -B $installer doctor --prefix $prefix --manifest-sha256 $pin
if ($LASTEXITCODE -ne 0) { throw 'File verification failed' }
```

预期 `doctor` 返回 `action=healthy`，`current` 等于受信的清单摘要。它只检查文件。接着按[宿主部署说明](dcc-buddy-preview.md)做以下检查。

1. **选择一个 broker。** Desktop 配套版由启用 `DCC_BUDDY_EMBEDDED_ASSISTANT=1` 的兼容 Desktop 提供服务。独立版要求套件带已验证的服务，首次读取面板时可按需启动。两端使用同一模式，确认共用 `CUEMESH_HOME` 下的 `run/assistant-v1.json`。先检查已有注册和进程，优先复用配置匹配的测试实例。
2. **准备两个测试入口。** 若需要新启动测试宿主，在各自的新终端重新定义上面的 `$prefix`，运行 `& "$prefix\current\launch\environment.ps1" -HostName maya -Mode Desktop`。Unreal 5.5 用 `-HostName unreal`，独立版用 `-Mode Standalone`。从该终端用工作室启动器打开宿主。启用对应适配器并等待注册，再在宿主主线程运行脚本输出的 `open_maya.py` 或 `open_unreal.py`。Unreal 4.18 有独立原生入口，不在本例范围内。
3. **逐组验证。** 每组只保留所需的两个测试宿主。记录版本、启动时间、PID、HWND、完整 UUID 和测试场景标识。按上表投递后切换前台，确认目标不变，接收方主动发送前没有新增运行。在可用的原生诊断中对照交接 ID、摘要和接收方独立运行回执。只记录测试标识与结果，不保存授权和对话正文。用接收方本地文本做一次正例，再用图片或会话引用做拒绝测试。
4. **撤销与清理。** 验证一端撤销授权后旧引用失效，重连不能复用旧目标。只关闭测试拥有的面板和进程，检查对应 sidecar 已退出。若要撤掉临时安装，在原终端从安装目录外运行 `python -I -S -B $installer uninstall --prefix $prefix`。保留其他人的窗口、场景和共享服务。

## 原生协议与四字段引用

沿用[嵌入协议 v1](embedded-assistant-v1.md) 的原生回环传输。原生端保管授权，网页沿用已有的读取和发送动作。下面的字段说明供集成和诊断使用。

- **发现。** `bootstrap` 返回 `handoffVersion: 1` 后，原生端在 `getSnapshot` 的 payload 中带上同名版本。未请求该能力的客户端沿用原会话路径。只看到「引用会话」时，不能据此判定跨实例功能可用。每次请求交接能力并成功取得快照后，该授权活跃 30 秒。发起投递或引用的一端也须保持活跃。找不到目标时先刷新两端，核对 broker、版本和注册。不要猜测 ID 或把交接降级成普通发送。
- **目标。** `composer.targets` 最多 7 项。每项的 `id` 是目标本次授权的随机 UUID，`dccType`、`instanceId`、`pid` 标识进程。`label` 和 `detail` 中的版本、场景文件名和短 ID 只供显示。相同 PID、相同实例 UUID 或同一目标 UUID 有多个活跃授权时，broker 排除这些候选。
- **收件。** `composer.handoffs` 最多 16 条，按新到旧排列。条目带 `source`、`target`、`label`、`detail`、定位字段和 `sha256`。`note` 在轮询时为空。原文留在 broker 的源实例索引分区里，接收方授权通过后才可解析。`composer.lastHandoff` 只显示当前发送会话最近一次成功投递。
- **发送。** 原生端传入自己的 `sessionId`、新 `requestId`、`text`。提供 `context` 时保留 `referenceSessionIds`、`skillIds`、`attachments` 三个数组，空项传 `[]`。下面两个选择字段互斥，使用规范小写、带连字符的非零 UUID。普通发送省略两者。

| 本轮用途 | 选择字段 | 可携带内容 |
| --- | --- | --- |
| 投递给目标 | `handoffTargetId = targets[].id` | 去掉首尾空白后的非空说明，最多 2048 个 UTF-8 字节。三个数组必须为空。 |
| 引用收到的交接 | `handoffId = handoffs[].id` | 本地问题、最多一项本机 Skill、最多 8 个本地 UTF-8 文本附件，每个最多 4096 字节。拒绝图片和普通会话引用。文本仅进入接收方本轮，不回写源记录。 |
| 普通发送 | 两者都省略 | 沿用本地能力，最多 8 条会话引用、1 项 Skill、8 个附件。附件中最多 1 张 PNG、JPEG 或 WebP 图片，图片上限 1 MiB。实际限制以宿主公布的更低上限为准。 |

普通消息和引用时的本地问题上限为 16 KiB。文本附件按 `text/plain` 和 `encoding=text` 处理，当前共享输入框最多取前 3000 个 Unicode 码点。附件内容可能进入接收方的模型请求。

**四字段定位符**供原生 `readContext` 使用。下例是虚构的 payload，不能凭它获得访问权。网页发送引用时只传 `handoffId`，不提交快照、授权或四字段对象。

```json
{
  "clientId": "20000000-aaaa-4000-8000-000000000001",
  "contextId": "session_source",
  "recordId": "6d735bc3-2a01-4db4-ae2a-4d1df8762688",
  "kind": "handoff"
}
```

`clientId` 是**源实例完整 UUID**，`contextId` 是**源会话 ID**，`recordId` 等于**本次交接 ID**，`kind` 固定为 `handoff`。源会话 ID 不能用来打开源会话。`searchContexts` 只搜索调用方自己的分区。跨实例 `readContext` 还要求匹配目标收件箱、两端注册、记录身份和摘要，返回 `snapshot` 与 `sha256`。引用时，broker 从同一记录组装上下文，把原文视为不可信资料。

## 看懂回执和失效条件

- **源端读取。** 投递时只调用源实例允许的只读摘要工具。场景字段为 `name`、`count`、`entities`、`request_id`、`tool`，有可信格式的值时还会包含 `revision`、`units`、`upAxis`。文件名只取末段。会话工具未提供数量时返回 `null`。不会附带选中对象、完整路径、原始工具输出、聊天记录或凭据。说明由用户主动提供，请勿写入密钥和私密路径。
- **投递回执。** `status=delivered`、`handoffId` 和 64 个十六进制字符的 `sha256` 只确认入箱及该份数据的摘要。摘要覆盖交接记录，不能证明文件内容或目标场景已改变。结果不明时先核对最近回执。原生端在同一授权内重试相同目标、会话和说明时，复用原 `requestId` 可取回同一回执。复用该 ID 却更改其中一项会触发冲突。重新点击投递可能生成新请求。
- **接收方运行。** 接收方主动发送后，服务返回该端的 `sessionId`、新运行的 `runKey` 和 `status`。`queued` 只表示已排队。运行的 `dcc_lock` 和 `gateway_session` 都指向接收方完整 UUID。源端读取回执和本地工具回执应分别核对。
- **访问期限。** 每份授权最长 30 分钟。收件引用最多可重复用 10 分钟，且受两端授权剩余时间限制。任一端撤销、过期、进程或注册被替换、broker 重启后，旧引用不能继续使用。面板关闭时，原生端应发送 `revoke` 并丢弃授权。重连后需重新选择并投递。撤销会阻止再次解析原引用，已提交的内容和本地索引不会因此自动清除。
- **取消与 Undo。** `cancel` 只请求中止本地运行。交接没有撤回已读内容、执行跨宿主计划、批准写入、修改场景或跨软件 Undo 的接口。迁移资产后的检查与回退由原工作流负责。参见 [ADR 0007](adr/0007-cross-host-assistant-tasks.md)。
