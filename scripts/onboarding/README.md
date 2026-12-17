# DCC Buddy · 首次连接

在 Windows 上双击 [start.cmd](start.cmd)，启动独立的 DCC Buddy 与真实后台 Blender。首次打开工作台时，标题栏「新手引导」旁会出现气泡。点击「开始引导」或随时从标题栏重新打开，选择 Blender，点「验证连接」。点击「知道了」只收起提示并在当前用户配置中记住偏好。演示每次使用临时配置，首访提示会随新配置再次出现。已绑定的目标直接进入验证。重新打开面板时需要再次验证。原有工作台导览可从面板左下角进入。

演示需要 VX、Blender 5.1 及其内置 Python 中可导入的 `dcc-mcp-blender` 和 `dcc-mcp-core`。已测试的版本分别为 0.1.43 和 0.22.5。默认使用标准安装位置，可设置 `DCC_BUDDY_BLENDER` 指向 blender.exe。演示在临时目录运行，使用独立注册表、回环端口和出厂场景，关闭自动脚本和网关故障转移。演示不提供个人配置或常驻助理服务。请从应用中选择退出，后台 Blender 随后关闭，最长运行 30 分钟。

仅启动客户端并使用本机已有服务时运行 `scripts\onboarding\start.cmd --client`。该入口使用独立 WebView2 配置和现有本机注册表。若未连接，在面板中打开「连接设置」，按所选软件检查适配器。引导不会自动安装组件。

## 独立新版入口

双击 [start-sdk.cmd](start-sdk.cmd) 启动独立构建，模拟 0.1.9 升级。这条入口不会切换到已被其他客户端占用的默认可执行文件。若尚未构建，在完成下方前端和配套程序准备后执行以下命令。

```powershell
$env:CARGO_BUILD_BUILD_DIR = Join-Path $PWD 'src-tauri\target'
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri\target\guidekit-sdk'
$env:CARGO_PROFILE_DEV_DEBUG = '0'
vx cargo build --locked --manifest-path src-tauri/Cargo.toml --bin dcc-mcp-desktop
foreach ($name in 'dccmcp','dcc-mcp-server','agent-buddy-daemon','dcc-cua') {
    Copy-Item -LiteralPath "src-tauri\binaries\$name-x86_64-pc-windows-msvc.exe" -Destination "$env:CARGO_TARGET_DIR\debug\$name.exe"
}
.\scripts\onboarding\start-sdk.cmd
```

## 升级提示与断连提醒

在工作树根目录运行以下命令。每次运行都使用新建的演示配置，只有临时目录的迁移记录会带上指定的历史版本。客户端仍运行本地构建，不下载或安装更新。

```powershell
.\scripts\onboarding\start.cmd --previous-version 0.1.9
.\scripts\onboarding\start.cmd --previous-version 0.1.8
.\scripts\onboarding\start.cmd --previous-version 0.1.10
```

对 0.1.10 构建，前两种情况会显示「跨端对话」更新，第三种情况静默。手动打开「新手引导」后可点「查看本版更新」。当前绑定实例从在线变为离线时，工作台会发出断连事件。引导已经打开时直接回退连接步骤，保留目标身份。关闭引导后发生的断连可触发单独提醒。只读握手通过后才能确认完成，已读提示不能代替验证。

## 复测三种语言

双击 [start-sdk.cmd](start-sdk.cmd)，在这个临时工作台内打开「设置 → 语言与回复 → 多语言界面」，选择简体中文、English 或日本語。回到主对话，点击标题栏的「新手引导」 / “Get started” / 「はじめに」，再点「查看本版更新」 / “What’s new in this version” / 「このバージョンの新機能」。检查更新内容、连接步骤、实例选择、按钮和辅助标签。演示使用独立的 WebView2 配置，退出后丢弃本次设置。不要修改其他正在运行的客户端。

三语复测使用下方的两组 Vitest 用例。它们分别检查 SDK 在同一条提示上切换语言并回退英文，以及连接成功后保持选中目标、验证状态和调用次数。

## 下次发版

1. 在 [config/guide-releases.json](../../config/guide-releases.json) 添加与安装版本完全一致的版本号、`title`、`body` 的翻译键和 `anchor`。仅填写已交付的功能。0.1.10 的依据是 [变更记录](../../CHANGELOG.md) 和工作台的跨端会话引用操作。
   在 `src/locales/en-US.json`、`zh-CN.json` 和 `ja-JP.json` 的 `desktopGuide.releases` 下添加同名条目。清单写相对键，如 `releases.crossAppChats.title` 和 `releases.crossAppChats.body`。各语言保留相同的插值参数。缺失翻译回退英文，英文内容缺失或为空则跳过整条提示。运行 `vx node scripts/check-locales.mjs` 检查键和插值。
2. `external-sessions` 指向可见的「跨端对话」按钮，其他入口回到标题栏。新控件在 `GuideEntry.tsx` 的白名单中绑定，内容不能指定 DOM 选择器。未配置、标题或正文为空时跳过提示。
3. 使用 `vx just check-versions` 核对 package.json、Cargo.toml、tauri.conf.json。当前版本来自安装包，优先读取 Tauri 启动迁移报告，必要时使用前端启动迁移报告。数据库结构、待安装版本和安装器交接文件都不作升级依据。SDK 只接受可比较的正式版本，首次启动、同版、回滚及未知历史不弹更新提示。
4. GuideKit 在每个本机 WebView 配置内按产品、引导和版本保存展示状态。首次提示兼容旧的已读标记。默认一次启动只自动展示一条提示，手动回看和明确的断连事件独立处理。

## SDK 来源

[GuideKit Web SDK](https://github.com/dcc-mcp/guidekit/tree/d1570bf577ff727dbff79ad3787354d07a8c91a1/sdk) 随客户端源码构建，无运行时网络依赖。更新前审阅目标提交，并使用其完整 SHA。同步命令读取 Git 对象，忽略未提交的本地修改。来源与逐文件 SHA-256 保存在 [source.json](../../src/vendor/guidekit/source.json)，许可保存在 [LICENSE](../../src/vendor/guidekit/LICENSE)。

```powershell
vx node scripts/vendor-guidekit.mjs ../guidekit d1570bf577ff727dbff79ad3787354d07a8c91a1
vx node scripts/vendor-guidekit.mjs --check
```

## 从源码构建

在项目根目录打开 PowerShell。安装 VX、Rust MSVC 工具链、Visual Studio C++ 生成工具和 WebView2 运行时。使用当前工作树内的目标目录。

```powershell
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri\target'
$env:CARGO_PROFILE_DEV_DEBUG = '0'
$env:CARGO_PROFILE_TEST_DEBUG = '0'
vx just fetch-sidecars-windows
vx just build-frontend
vx cargo build --locked --manifest-path src-tauri/Cargo.toml --bin dcc-mcp-desktop
.\scripts\onboarding\start.cmd
```

如果已有调试实例占用默认可执行文件，可在当前 PowerShell 会话把 `DCC_BUDDY_PREVIEW_DIR` 指向另一个已构建的目录，其中应包含客户端以及项目固定的四个配套程序。退出该 PowerShell 会话后恢复默认路径。

如果 Windows 的超长 PATH 导致 npm 找不到 Node 或 tsc，可在已安装依赖后用 `vx node node_modules/esbuild/install.js`、`vx node node_modules/typescript/bin/tsc -b` 和 `vx node node_modules/vite/bin/vite.js build` 依次生成前端，再执行上述 Rust 构建。

## 无界面验证

```powershell
vx node node_modules/vitest/vitest.mjs run src/components/teaching/GuideEntry.test.ts src/components/teaching/DccOnboarding.test.ts
vx python -B scripts/onboarding/test_launch.py
vx cargo test --locked --manifest-path src-tauri/Cargo.toml --bin dcc-mcp-desktop onboarding::
.\scripts\onboarding\start.cmd --verify
```

组件测试使用模拟状态，普通 Rust 测试验证本地注册表限制和实际 GuideKit 求值。最后一条使用 Tauri MockRuntime，通过生产 IPC 命令发现真实 Blender、尝试只读握手、重新进入、拒绝错误 PID，并在宿主退出后验证断连。它不操作桌面窗口。握手仅证明目标可达，不代表任意场景工具都已加载。

课程来自 [GuideKit 的 DCC Buddy 示例](https://github.com/dcc-mcp/guidekit/tree/main/examples/dcc-buddy)，嵌入副本为 [config/dcc-buddy-guide.json](../../config/dcc-buddy-guide.json)。UTF-8、LF 的 SHA-256 为 `bb5525bab958d0f6b29fbeab721398c4dabb80e7d1e3ba61194293eb1432de1f`。Rust 库由 Cargo 清单及锁文件固定，运行时无需外部 GuideKit CLI。
