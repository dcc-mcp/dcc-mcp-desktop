# DCC Buddy · GuideKit Runtime 隔离预览

在已构建的 Windows 工作树中双击 [start.cmd](start.cmd)。请确认顶部显示 DCC Buddy 的版本号和「本机演练」，再进入「企微模拟演练」。若已打开的旧窗口没有版本号，请从本工作树重新双击 `start.cmd`。模拟企微练习不依赖 Blender、真实账号、模型、语音或网络。请勿在练习中输入真实凭据。选择退出客户端结束本次练习。关闭或强制终止启动终端可能使临时文件来不及清理。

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

两条命令运行同一组标准库测试，不构建应用、不启动桌面或 DCC。覆盖旧二进制拒绝、路径空格、环境隔离、错误实例、注册超时、退出清理以及专项测试精确匹配。旧的 `--previous-version 0.1.10` 只在本次临时配置中创建迁移记录，不更改安装版本。是否展示版本说明由客户端决定。
