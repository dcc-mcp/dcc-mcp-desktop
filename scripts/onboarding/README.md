# DCC Buddy · GuideKit Runtime 隔离预览

在已构建的 Windows 工作树中双击 [start.cmd](start.cmd)。请确认顶部显示 DCC Buddy 的版本号和「本机演练」，再进入「企微模拟演练」。若旧窗口没有版本号，请先退出旧预览，再从本工作树双击 `start.cmd`。模拟企微练习不依赖 Blender、真实账号、模型、语音或网络。请勿在练习中输入真实凭据。

同一 Windows 会话中，使用新版启动器的工作树共用一个隔离预览名额。默认预览、`--client`、`--live-preview`（含 `--start-guide`）、`--coach-fixture` 和 `--blender` 互斥。若提示 “already running”，请退出当前预览并等待启动器清理完 WebView2 配置后再试。重复启动不会重放导航请求。`--live` 仍走普通客户端的单实例流程。

启动器在创建子进程前加入专用 Windows 作业对象。如果系统拒绝绑定，启动器会报错并停止。关闭终端导致启动器退出或强制结束启动器时，Windows 会结束该作业中的预览及其子进程，但可能留下临时文件。启动器不会扫描或删除其他运行留下的目录。正常结束请在预览中选择退出客户端。

每次启动都创建新目录，隔离 DCC Buddy 数据、Core 注册表、WebView2 配置、CueMesh 数据、Blender 用户目录和单实例运行目录。预览进程接收 `DCC_BUDDY_GUIDE_PREVIEW=1` 与 `DCC_MCP_DESKTOP_ISOLATED=1`。前者由客户端负责跳过普通工作台和后台服务，后者由桌面生命周期管理器负责绕开旧实例接管。启动器不关闭、唤醒或复用其他客户端。

## 两条体验路径

- 点「打开模拟企微」后，同一窗口会显示「模拟企微已打开」，不会启动其他应用。点「进入模拟企微」后在面板中点「选择工作台」。看到「工作台已打开」后点「选择智能机器人」，离开人工步骤后再确认模拟配置。回到 DCC Buddy 后点击「模拟一次失败」，再点「重试」和「验证模拟订阅」。没有新回执就不会显示成功。点「暂停」后可关闭并在同一客户端内重开继续，暂停不会延长五分钟的跨应用有效期。明确取消、重练、重载页面或退出后不沿用旧回执。
- 运行 `start.cmd --blender` 后选择「连接创作软件」，核对进程号和端口并点「验证连接」。预览只访问私有注册表。Windows 会检查连接的 TCP 对端进程和用户、MCP 初始化请求 ID、服务名称和应答结构，之后再次核对注册信息。不会读取或更改场景。
- 在普通客户端中使用标题栏「新手引导」、首次向导的「验证连接」或「设置 → 企微与消息通道 → 企微模拟演练」。手动开始演练会收起微导览并保留其未完成状态。若设置向导、更新或版本说明仍在显示，关闭它们后演练会自动打开，也可点「取消等待」。模拟入口不会打开真实绑定表单，也不创建机器人或发消息。

预览顶部可在简体中文、English、日本語之间切换。提示正文和动作使用 `src/locales/*.json` 中的 `desktopGuide` 与 `desktopGuide.practice` 键。隔离预览仅加载演练页和受限命令，普通工作台的 Agent、麦克风、更新和后台调度均不启动。语言选择仅对临时配置生效。

## 先准备，再离线运行

需要 VX、项目 `vx.toml` 指定的 Python 3.12、Windows WebView2。首次构建还需要 Rust MSVC 工具链、Visual Studio C++ 生成工具和项目依赖。首次准备可能联网。在仓库根目录执行构建，或双击 [build.cmd](build.cmd)。不要与其他构建同时运行。

```powershell
.\scripts\onboarding\build.cmd
.\scripts\onboarding\start.cmd --check
.\scripts\onboarding\start.cmd
```

构建入口在缺少配套程序时调用 `vx just fetch-sidecars-windows`，再执行 `vx just build-frontend` 和带默认 custom-protocol 的 `vx cargo build --locked --manifest-path src-tauri/Cargo.toml --target-dir src-tauri/target --bin dcc-mcp-desktop`。构建不会打开客户端。首次已由其他入口构建时，运行一次 `vx python --version` 准备启动器所需的解释器即可。

默认只选择本工作树的 `src-tauri\target\debug\dcc-mcp-desktop.exe`。预检检查 Windows 可执行文件头、两个预览隔离标识，并拒绝会转交给便携启动器的目录。缺少标识时请重新构建。标识用于区分构建类型，不能证明提交号或文件签名。前端或 Rust 源码更新后应重新构建。启动器不会回退到安装版、旧 SDK 目录或系统 PATH 中的桌面客户端。要改用同一工作树的另一套调试构建，可在本次终端设置 `DCC_BUDDY_PREVIEW_DIR` 指向可信的绝对 debug 目录。构建入口也会使用该目录。旧的 [start-sdk.cmd](start-sdk.cmd) 和 `--client` 仍可用，默认使用相同的隔离预览。

启动器从 PATH 或当前用户的 .local、.vx、.cargo 和 WinGet 标准目录查找 VX。普通启动和脚本自测使用 VX 离线缓存，无需全局 Python 或 uv。终端显示本次客户端 PID。启动失败时请先检查 WebView2 和构建标识。

## 可选的真实 Blender 验证

仅以下模式需要安装 Blender 及其内置 Python 可导入的 `dcc-mcp-blender`、`dcc-mcp-core`。默认使用标准安装位置的 Blender 5.1。可在当前终端把 `DCC_BUDDY_BLENDER` 设为其他兼容安装的完整可执行文件路径。脚本使用构建目录配套的 dccmcp.exe，若尚未复制则使用本仓库 src-tauri/binaries 中的 Windows CLI。

```powershell
.\scripts\onboarding\start.cmd --fixture-check
.\scripts\onboarding\start.cmd --blender
.\scripts\onboarding\start.cmd --verify
```

- `--fixture-check` 只启动独立后台 Blender，检查私有注册表、实例 ID、PID、应用类型、回环地址、端口、MCP URL 和健康端点，随后验证退出与注销。不启动桌面客户端。
- `--blender` 在同样的隔离环境打开新版客户端。只有一个实例时默认选中，核对其进程号和端口后点击验证。健康检查只证明夹具已就绪，连接完成仍由客户端的真实只读握手判定。
- `--verify` 先用 Cargo 构建并定位本次测试程序，再设置 `DCC_BUDDY_TEST_INSTANCE`，只运行 `onboarding::tests::live_registered_instance_completes_only_after_handshake`。测试进程工作目录为本次临时目录。测试可写入相对路径 `stop` 请求夹具退出。零个匹配测试按失败处理。

Blender 使用出厂场景与禁用自动脚本的后台进程。服务启动前核验 127.0.0.1、临时注册目录、关闭跨机端口及网关故障转移。夹具在启动器退出、收到 stop 或运行满 30 分钟后停止。Blender 到期不会关掉预览窗口，退出预览后启动器再清理本次临时目录。正常退出时先等待自行注销，超时仅终止本次创建的进程。WebView2 的延后清理可能需要数秒。

## 固定来源与桥接测试

Rust 与浏览器适配器固定至 [GuideKit cae8b5ad](https://github.com/dcc-mcp/guidekit/tree/cae8b5ad2b50699fdbf9489e71a949359953cd1b)。SDK 的 MIT 许可和逐文件摘要见 [source.json](../../src/vendor/guidekit/source.json) 所在目录。模拟课程复用该提交的 `examples/wecom/course.json`，以 LF 规范化的 SHA-256 为 `31b5f146eefafbce9b119084e744f818684a603dbf0b68d0a4eec58b1287f746`。预览不启动 Node 服务，也不需要下载 WASM。

在工作树根目录运行以下检查。测试桥只替代 WebView 传输，保留真实 React 组件、SDK 分派、Tauri MockRuntime 命令和 Rust 状态机。未设置测试程序路径时仅跳过这项跨语言联测。

```powershell
vx node scripts/vendor-guidekit.mjs --check
vx node scripts/check-locales.mjs
$env:CARGO_PROFILE_TEST_DEBUG = '0'
$artifacts = vx cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --target-dir src-tauri/target --bin dcc-mcp-desktop --no-run --message-format=json
$env:DCC_BUDDY_GUIDE_TEST_BIN = ($artifacts | ConvertFrom-Json | Where-Object { $_.target.name -eq 'dcc-mcp-desktop' -and $_.executable -and $_.profile.test }).executable
if (-not $env:DCC_BUDDY_GUIDE_TEST_BIN) { throw 'Missing desktop test binary' }
vx node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 src/components/teaching/
```

## 无界面自测与旧参数

```powershell
.\scripts\onboarding\start.cmd --self-test
vx python -B scripts/onboarding/test_launch.py
```

两条命令运行同一组标准库测试，不构建应用、不启动桌面或 DCC。覆盖旧二进制拒绝、路径空格、环境隔离、错误实例、注册超时、退出清理以及专项测试精确匹配。Windows 自测使用独立互斥锁和无窗口 Python 进程模拟客户端与 WebView2 清理进程，验证重复启动、延后清理、强制终止和重新启动。

旧的 `--previous-version 0.1.10` 只在本次临时配置中创建迁移记录，不更改安装版本。是否展示版本说明由客户端决定。

## Windows 原生小 C

在本工作树里先运行 [build-live.cmd](build-live.cmd)，再双击 [show-coach.cmd](show-coach.cmd)。
气泡直接由 DCC Buddy 的 Windows 程序绘制，显示前不创建 WebView2、启动网关或连接模型。
命令行可传入 `en-US` 或 `ja-JP`，默认中文。引导入口与独立测试窗口只使用随包的小 C 头像。

1. 企业微信未运行且能确认程序安装位置时，选择「打开企业微信」。登录和扫码由本人完成。
   只有检测不到现有进程且官方安装路径通过检查才会提供打开按钮。安装未确认、托盘、登录等待或多个主窗都会显示原因。请自行恢复普通主窗，只保留一个目标主窗可见，再选择「重新检测」。
   每次引导最多主动拉起一次程序。「重新检测」只检查窗口，不会替你启动或重放导航。
2. 核对气泡中的 `provider`、运行时、PID 和 HWND。选择「开始自动导航」或「仅指引」。
   每次点击都需要新的、唯一的控件引用。若只收到几何提示，箭头只用于指路。
   无唯一目标时可以重新定位或手动确认。权限被拒或结果不确定时不会自动重试。
3. 准备创建或授权前选择「收起并交接」。程序先停止观察并释放控制，随后才能由本人处理敏感操作。
4. 完成后选择「返回验证」。同一进程会将当前 GuideKit 会话带到正常客户端。
   已有客户端接管时只发出打开验证页的请求，不转移控制授权或秘密。
   在正式设置里自行绑定，选定已有通道，主动请求本次心跳验证。

小 C 只从 Windows 的 Program Files 或 Program Files (x86) 已知目录查找
`WXWork\WXWork.exe`，不接收外部指定的企业微信路径。发起启动前会再次核对窗口、进程与安装位置。
打开后先显示新窗口的运行时、PID 和 HWND，须重新选择导航方式。带旧绑定的直达请求不会启动其他实例。
DCC-CUA 的固定摘要用于校验引导组件，企业微信自身通过安装位置和进程身份核验。

正常客户端的企微引导也默认使用这个原生气泡。旧 WebView 气泡仅在启动正式客户端前显式设置进程环境变量
`DCC_BUDDY_GUIDE_WEB_COACH=1` 时使用。隔离导航入口不提供真实通道验证。

### 从第一步重新引导

已登录的企微主窗如果采用左侧图标、右侧文字的固定导航栏，可以按目的选择入口。

| 入口 | 本次允许的范围 |
| --- | --- |
| [只打开工作台](open-workbench.cmd) | 只在本机识别左栏的「工作台」，显示箭头，最多打开一次并结束。不查看应用列表。 |
| [已在工作台，打开智能机器人](open-active-bot.cmd) | 只核对左栏选中状态，不点击左栏。在同一主窗的应用列表内识别唯一入口。 |
| [从左栏开始完整引导](guide-from-sidebar.cmd) | 先执行左栏步骤并释放权限，再独立核对工作台应用区与「智能机器人」。 |
| [常规引导](start-wecom-guide.cmd) | 保留原有控件定位和应用区流程，不启用左栏图像识别。 |

左栏识别只支持已核对的中文横排布局。图标列、相邻导航项、完整标题和二次识别结果必须一致。
超出范围、遮挡、输入事件变化或没有唯一按钮时均停止。不会读取头像、会话或输入框内容，也不存图。
「只打开工作台」不会发起机器人识别。左栏入口已经高亮时不会再次点击。
从左栏进入应用列表的流程需要独立核对主窗、左栏高亮、同一进程唯一的应用子窗和文字与图标布局。
任何一项无法核实都会停止，不会自动退到其他识别范围。常规引导仍保留原有的手动确认路径。
两个左栏入口也可以从命令行用 `start-wecom-guide.cmd --rail-only en-US` 和 `start-wecom-guide.cmd --with-rail ja-JP` 启动。

已登录并打开企微普通主窗时，双击 [start-wecom-guide.cmd](start-wecom-guide.cmd) 即可从第一步自动开始。
小 C 会先显示本次窗口绑定，提供「取消」。它只使用当前目录配套的客户端和定位组件，
不会沿用旧进度、旧坐标或旧授权。该入口要求唯一的普通主窗，不会另开企微实例。

双击 [show-coach.cmd](show-coach.cmd)，核实本次企微主窗绑定，选择「开始自动导航」。
如未运行，先选择「打开企业微信」并自行登录。本次会话独立于已有的引导、授权和验证回执。
受信任的提供方先检查工作台结构。若已显示工作台，则直接检查智能机器人入口。
尚未进入工作台时，只有取得经验证的唯一导航目标才允许显示气泡并投递一次打开工作台的请求。
如果无法核实工作台，第一步只提供「已在工作台」。请自行显示应用列表后再选择它，
本次选择只允许进一步核对，不等于完成工作台、机器人配置或连接验证。

若企微仍显示输入光标，小 C 会暂停，提示退出输入并打开工作台。此时不会读取图像或点击。
看到应用列表后点「已在工作台」才会重新核对。若输入仍在进行，本次识别会停止。
企微的标题栏和窗口阴影会单独校验，不能充当应用入口。高分屏上的高亮范围在显示前确定，确认后不会扩大。
等待第一步时，提示会跟随同一主窗移动。最小化或切到其他应用时会隐藏，回到同一主窗后重新显示。
切换期间的操作会丢弃。实际识别和点击阶段仍要求窗口位置、缩放和前台状态不变。
原生提示沿用 GuideKit 本次跨应用会话的到期时间。移动、恢复或停在人工配置页都不会延期。
到期后会收起提示并释放本次权限。请重新开始，已完成的本地操作不会自动重放。

第一步结束时释放其权限，随后使用单独的应用区任务定位智能机器人。
自动路径不要求用户拖框。仅当提供方给出可供确认的固定应用范围时，请自行核实并点击一次确认按钮。
若未匹配或存在多个入口，可在检查当前页面后自行点「重新识别」。中断、拒绝和不确定投递不会自动重试。

### 已在企业微信工作台时

仅在已登录并停留在普通工作台的应用列表时，双击 [open-smart-bot.cmd](open-smart-bot.cmd)。
这是本次自动打开「智能机器人」的明确请求。无需 Agent、模型、浏览器或 WebView 启动。
小 C 先显示当前提供方、版本和窗口绑定，再由 DCC-CUA 恢复同一个企微窗口。
若无法确认唯一主窗、工作台或应用区域，程序会停止。不会启动第二个企微实例或回到第一步点击「工作台」。

DCC-CUA 仅在本机核对应用区和「智能机器人」入口，不保存或上传图像。只有唯一匹配才可能触发一次打开。
如工作台未提供足够的控件结构，受信任的运行时可先给出固定的应用区轮廓，无需拖框。
仅当框内全是工作台的应用图标和文字时，才可本人点一次「我确认高亮区仅为工作台应用列表，识别并打开」（窄窗显示「识别并打开」）。
按钮出现后请稍候片刻，点击后保持鼠标静止，直到核对完成。若未能唯一识别，请自行选择「重新识别」，程序不会自动重试。
如框内有聊天、扫码、凭据或其他内容，请按 Esc 退出。超时、切换窗口或拒绝时不继续。
这一步仅在提供方要求确认时出现，授权只适用于本次框内范围。
小 C 在入口旁绘制带箭头的气泡，保留至少 620 毫秒。DCC-CUA 在此期间核实提示窗。
此时可按 Esc、点「取消」或 × 退出。气泡收起后，只有同一窗口仍在前台、位置和授权仍有效时才会发送一次打开请求。
失焦、最小化、遮挡、无法显示准确箭头、拒绝、超时或结果不确定时不会自动重试。
发送打开请求后立即释放权限。请自行核对页面并处理创建、扫码、授权和凭据，完成后点「返回验证」。
返回本身不会验证连接。请在正式客户端选择本机已绑定的机器人，主动点「验证已有连接」。
只有相同通道当前订阅的本轮新心跳回执才能验证成功，不会建立第二条订阅或发送测试消息。

需要先核对目标、选择操作方式时可双击 [continue-bot.cmd](continue-bot.cmd)。
「自动打开机器人」与上面的自动入口使用同一个受限任务。「仅定位」只提供指引。
正式客户端入口为「连接企业微信机器人」→「已在工作台」→「自动打开智能机器人」或「只显示指引」。
未声明 `workbench_auto_v1` 的旧版提供方只能用于第二步的只读提示。
自动入口不会把手动标记、框选提示或旧点击引用转换为授权。只有用户主动点「框选入口」才会进入可选的框选流程。

在已报告窗口的受控联调中，可使用 `show-coach.cmd --hint-bot RUNTIME PID HWND` 或
`show-coach.cmd --start-bot RUNTIME PID HWND`。两者都要求本次绑定再次核对，均不触发第一步。
`open-smart-bot.cmd` 不接收任意程序路径、目标 PID、窗口句柄或预存授权。

### Automatic Workbench navigation

The native shortcut and the normal desktop share the GuideKit session and a fresh
`wecom_workbench_robot_auto` grant on one local DCC-CUA connection. Only the
`workbench_auto_open` navigation action is allowed. The lease first hides the coach
and requests `workbench_auto_observe`. When the provider declares
`workbench_auto_consent_v1`, the same grant may also include
`workbench_auto_confirm`. Only a provider-issued proposal may show the
fixed outline and separate non-activating button. Its payload contains
the proposal reference and the button HWND. No caller-supplied approval
flag, coordinates or image can be sent. The provider checks the user's
physical gesture within 20 seconds, revalidates the window and processes
only that approved area. The original three-method grant rejects proposals.
A unique physical rectangle with an explicit
click grant and expiring reference may be rendered. A successful native paint,
the exact cue HWND, and an independent `workbench_auto_presented` acknowledgement
are all required. A separate state-only lease checks the same foreground frame
during the exit interval. After the coach is hidden, `workbench_auto_open` accepts
only the two short-lived provider references. Neither reference enters the course,
renderer, logs, or a later task. A delivered request proves neither configuration
nor connectivity. The desktop requires a separate live heartbeat challenge.

Use `open-smart-bot.cmd --diagnostics` only to start a new authorized attempt.
Its opt-in console reports a fixed stage and elapsed time. `CuePainted` means
the local renderer has painted the arrow. `CueProven` also requires independent
presentation proof and the visible interval. `CueWithdrawn` precedes the one
open request. `Dispatched` requires both a positive reply and confirmed cleanup.
If no app host or application grid can be verified, no click is sent. Check that
the ordinary Workbench application list is fully visible. Do not retry on an
authorization denial, on a private page, or after an uncertain dispatch.

### 可选的手动框选

仅当已选择「已在工作台」、语义定位没有确认机器人入口、且受信任的运行时声明 `workbench_region_v1` 时，
小 C 才提供「框选入口」。它默认不获取图像。主动选择后，请只框智能机器人图标和文字，避免聊天、扫码及凭据区域。
松手后仍需点击「确认识别」。按「取消」或在选区内单击右键即可退出。有效期至多 60 秒，
移出前台、调整窗口或失去目标会取消选择。过期后需重新主动框选。

范围上限不能用作默认选区。确认后先收起遮挡层，客户端仅向本地 DCC-CUA 提交一次性范围与短期引用，
不接收或存储图像。若匹配到多个入口，可自行缩小选区重新确认。本机识别不可用或无法确认选区安全时，指引会停止并说明原因。
结果只用于气泡指向，不自动点击，更不会把框选当作机器人创建或连接验证。失去前台或窗口几何变化会清除选区提示，不会重新取图。

### 手动标记与本地状态

只有小 C 明确提示「未找到唯一入口」时，才能按住气泡顶部的「标记位置」拖到目标并松手。该位置仅用于显示箭头，
不触发点击、授权或完成。窗口可平移，标记会相对跟随。切换步骤、转入后台、窗口缩放或尺寸改变都会清除标记。
权限被拒、正在导航、已经投递或正在交接时不能标记。原生气泡在同一有效前台窗口上保留提示，不会在 2.4 秒后自动抹掉箭头。
状态过期则隐藏，窗口恢复后重新检查可用位置。位置提示与单次操作授权的期限相互独立。

从本地终端运行 `scripts\onboarding\show-coach.cmd --diagnostics`，可在本次控制台查看固定状态与单调耗时。
可在末尾附加 `en-US` 或 `ja-JP`。默认关闭，不创建日志文件，不上传。不要将输出重定向到共享位置。
`Missing` 表示未找到唯一目标，`HintOnly` 和 `Marked` 是只读提示与用户标记，`Dispatched` 只说明请求已投递。
`WaitingHuman` 等待本人配置，`AwaitingVerification` 表示尚未验证。只有使用本次新心跳回执才会出现 `Verified`。
如果原本已经打开的客户端接管，后续验证结果显示在该客户端，控制台不跨进程传递状态。

### 原生气泡交接回归

在调试构建目录运行 `show-coach.cmd --fixture-flow`。该开关只创建本进程空白测试窗和小 C，
不发现或连接企业微信，不接受外部目标、点击请求或真实验证事件。
它先输出两个测试窗口的绑定，保持后台。按项目要求报告提供方、版本、PID 和两个 HWND，
获得授权后仅激活本次自建宿主。合成定位会主动收起气泡 1.25 秒，
随后用生产渲染器指向测试入口，显示约 3.3 秒以便核实，再收起并停留在独立课程的人工步骤。
移动、失焦、最小化或绘制失败都会中止本轮检查。测试不会向任何控件投递操作。

`Stale` 只表示已显示的指引连续 900 毫秒未收到窗口状态。
`ClearedForLookup` 表示主动隐藏指引，定位期间不依赖持续刷新的提示窗。
`AutoStarting`、`AutoBound`、`AutoObserving`、`AutoConfirmed`、
`AutoPresenting`、`AutoOpening` 和 `AutoReleased` 区分授权、定位、呈现和释放。
只保留固定枚举与单调耗时，不记录用户界面、窗口标识、坐标或实际提供方错误文本。

### 独立原生测试宿主

运行 `scripts\onboarding\show-coach.cmd --fixture`。仅调试构建支持这个独立的本地窗口。
测试不启动企业微信，两个模拟目标用固定布局绘制，使用与正式气泡相同的绘制、定位、DPI 和所有者逻辑。
运行日志首先给出 PID、宿主和气泡 HWND。通过项目 DCC-CUA 核对并报告绑定后再进行交互。
测试宿主在前台显示气泡，最小化或切后台时收起，恢复后重新定位。关闭宿主或气泡即可结束，
也会在 15 分钟后自动结束。本测试不验证企微控件可访问性、自动点击或机器人连接。

## 在真实企业微信中使用小 C

首次构建请运行 [build-live.cmd](build-live.cmd)。仅在经过校验的运行时提供相应能力时，客户端才会显示自动导航入口。

双击 [start-live.cmd](start-live.cmd) 打开正常客户端的「设置 → 企微与消息通道 → 连接企业微信机器人」。如果已经运行旧版客户端，请先自行退出旧版，避免单实例机制只唤起旧窗。启动脚本不会强制退出任何客户端。

如果只想体验独立浮窗和真实导航，双击 [start-navigation.cmd](start-navigation.cmd)。此模式不启动通道服务，不会把导航当成验证成功。首次使用时请先自行登录，停在企业微信的普通主窗。核对版本、PID、HWND 后选择「尝试自动导航」。未能唯一定位时请按小 C 的提示操作。如果意外关闭了小 C，请回到客户端选择「重新开始引导」。

在创建、扫码、授权或填写凭据之前收起小 C。返回正常客户端后，在已有的通道设置中自行绑定，选择对应机器人，主动验证。验证检查此连接的新心跳回执，不另建订阅。

### Native adapter and reproducible checks

To launch straight into a guide for an approved foreground main window, use
`start-live.cmd --start-guide RUNTIME PID HWND` with the exact previously reported
version, numeric process ID and window handle. Select the built client directory using
`DCC_BUDDY_PREVIEW_DIR`. Use `start-navigation.cmd --start-guide RUNTIME PID HWND` for an account-free
navigation run. Direct launch only applies to a fresh client process. Reloading, changing
language or switching to another window cannot replay the authorization.

The native presenter only points at geometry provided by the scoped adapter. The optional
WebView presenter also supports a manual marker, scoped to one step and frame size.
A manual mark is discarded on foreground loss and never authorizes a click.
The fixed two-step navigation profile requires a fresh single-use reference for each click.

Double-click `scripts\onboarding\start-live.cmd` in the built worktree to open **DCC Buddy**.
You can also choose **设置 → 企微与消息通道 → 连接企业微信机器人** in the same build.
If an older DCC Buddy already owns the desktop session, exit it yourself before starting
the new build. The launcher does not stop another instance or replace a running bot.

1. Check the provider, runtime, PID and HWND displayed for the selected main window.
   Sign in yourself first. The application only accepts the official Program Files installation.
2. Choose the navigation button. 小 C accompanies that window, hides when it leaves the
   foreground and returns with it. If the provider cannot resolve one unique target,
   follow the manual hints. Never enter credentials into the guide.
3. Dismiss guidance before creating or configuring a bot. Use WeCom for these private steps.
   Return to DCC Buddy and, if needed, bind the bot in the existing channel settings.
4. Select the intended local channel and explicitly verify it. Only a new heartbeat receipt
   for this request and the same subscribed connection completes the course. An unavailable
   service, a reported online flag, or a different bot leaves it unverified. No extra
   subscription or chat message is sent.

The launcher uses `src-tauri\target\live-guide\debug` by default. For a different build
set `DCC_BUDDY_PREVIEW_DIR` to its directory for that invocation. Use `start.cmd --live-preview`
with the same directory to try navigation in a temporary profile without a channel service.
This preview can never attest an actual connection. The separate practice course is simulated.

The native adapter checks executable SHA-256 pins in `src-tauri/src/onboarding/native_surface.rs`
and reads the local manifest. Place the reviewed binary under `guide-provider\dcc-cua.exe`
beside the client. Build from the reviewed source and verify the exact resulting digest
before adding any new pin. Version 1.31.0 alone does not imply support for
[`guide_target_v1`](https://github.com/dcc-mcp/dcc-cua/blob/af0b5941258da2e4b320989bc71b3c01c7e064c4/docs/guide-target.md).
That read-only grant cannot dispatch input. Only an additional `scoped_navigation_v1`
capability permits the two ordinary entries under a separate, bounded navigation grant.
For the original reference-based navigation build the reviewed source is `2ebef88a44af09e1b95b4c0c42458ba3d703d799`
and the executable SHA-256 is `5f40af0c60a28ccf81ee60748ebd2d612d020ee521e2074e58ab14f0f01e3881`.
See the [reviewed Windows navigation contract](https://github.com/dcc-mcp/dcc-cua/blob/bae1382020425cbda7977ddd9631b10197e47dbe/docs/scoped-navigation.md).
No credentials are sent through this protocol.
The [hint-enabled provider](https://github.com/dcc-mcp/dcc-cua/blob/6c4c6f9786f786cceda5af887fee193000a0a6a8/docs/scoped-navigation.md)
additionally requires `scoped_navigation_hints_v1` and pins SHA-256
`4f51f1e80647c6096c354cfff92ab4350cf0a9a50825824bc0b9219b47d6da3f`.
The provider may return geometry without an input reference. Show the arrow only in that case.

If an explicitly named host is already in front, direct launch rechecks the exact process,
generation, window class, visibility and local window geometry. It can show the companion
without requesting a focus change. The metadata confers no authority to inspect controls
or send actions. If the user switches away during that check, navigation stops.

The isolated direct launcher reports allowlisted monotonic startup phases. Compare
`main webview created`, `frontend requested main window reveal`, `guide binding ready`
and `guide companion mounted` to distinguish WebView startup, registration and handoff.
A `navigation_refused` or `guide_refused` reply stops that request. This provider deliberately
omits the underlying reason. It does not imply the target identity was wrong. No provider
message, account content or task reference is copied into the guide log.

### Isolated companion fixture

For a Windows debug build only, set `DCC_BUDDY_PREVIEW_DIR` to its directory and run
`scripts\onboarding\start.cmd --coach-fixture`. This window displays two synthetic layout
targets and deliberately connects to no accounts. The fixed layout positions check
the product's native attachment, arrow, movement and lifetime. They do not test WeCom UIA.

Use the reviewed provider's `list --pid PID --via local` to identify the main Tauri
window of this process. Confirm and report provider, version, PID and HWND first.
The fixture waits up to 20 minutes for a one-use text file named
`fixture-PID-HWND.ready` beside this build, containing `provider=dcc-cua runtime=VERSION` with the exact version returned by the pinned manifest.
The file synchronizes the operator and the fixture. It does not grant DCC-CUA access.
Only the fixture's own main handle is eligible, and the provider must still approve
its bounded window-state lease. Inspect or exercise the exact reported window using
the project route only. Close the fixture with its own close button when finished.

### Provider used by the native guide

For automatic opening use [the reviewed DCC-CUA 1.31.1 build](https://github.com/dcc-mcp/dcc-cua/blob/1b685b61ea5c8a856793e70ccbe122b6d58ba9d8/docs/workbench-auto.md)
with SHA-256 `318dbe56a5399ee128c5dce38da92563a157b9b39c674be23cb102ad69f2f8aa` under
`guide-provider/dcc-cua.exe` beside the desktop executable. Verify the digest
and the live manifest before starting. If this file is present and unreadable or
unrecognized, the guide stops. The version alone cannot distinguish the earlier
1.31.1 builds from this one with independent sidebar and app-area grants.
Require `workbench_rail_v1` for the horizontal sidebar. Only the explicit sidebar
shortcuts may request that scope. The Workbench-only route exits after dispatch
and never starts Smart Bot recognition. The combined guide and the active-panel
shortcut also require `workbench_panel_v1`. These entries verify the selected
sidebar locally before checking the independently bound application list.

The earlier [DCC-CUA 1.31.0 region build](https://github.com/dcc-mcp/dcc-cua/tree/858688524f50e8219a7e716f71d7b929b04da66a) has SHA-256
bbd812bbae57ef7ce9f7cd347c409538b6c6aac0f9e4812c76a554d4abe95b97. Place it under
`guide-provider/dcc-cua.exe` beside the application. Check the local manifest for both
`scoped_navigation_bot_v1` and `workbench_region_v1`. A version string alone is insufficient.

The earlier [DCC-CUA diagnostic build](https://github.com/dcc-mcp/dcc-cua/tree/ca9e15506479afa3fcc4b243a7fe0ab458f105e6)
is accepted for restricted compatibility. Its SHA-256 digest is
`4583055ef957463d4c7eab0dee14c75854bed9031e5dd489c58e498dc90a6c79`. Capabilities
are checked independently of the version string. A refusal may provide a closed stage
code. Older providers can omit it and remain unsupported for automatic retry.
The native palette and portrait provenance are pinned in
`src-tauri/src/onboarding/native_coach/artwork.lock`.
