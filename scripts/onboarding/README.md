# DCC Buddy · 首次连接

在 Windows 上双击 [start.cmd](start.cmd)，启动独立的 DCC Buddy 与真实后台 Blender。首次打开工作台时，标题栏「新手引导」旁会出现气泡。点击「开始引导」或随时从标题栏重新打开，选择 Blender，点「验证连接」。点击「知道了」只收起提示并在当前用户配置中记住偏好。演示每次使用临时配置，首访提示会随新配置再次出现。已绑定的目标直接进入验证。重新打开面板时需要再次验证。原有工作台导览可从面板左下角进入。

演示需要 VX、Blender 5.1 及其内置 Python 中可导入的 `dcc-mcp-blender` 和 `dcc-mcp-core`。已测试的版本分别为 0.1.43 和 0.22.5。默认使用标准安装位置，可设置 `DCC_BUDDY_BLENDER` 指向 blender.exe。演示在临时目录运行，使用独立注册表、回环端口和出厂场景，关闭自动脚本和网关故障转移。演示不提供个人配置或常驻助理服务。请从应用中选择退出，后台 Blender 随后关闭，最长运行 30 分钟。

仅启动客户端并使用本机已有服务时运行 `scripts\onboarding\start.cmd --client`。该入口使用独立 WebView2 配置和现有本机注册表。若未连接，在面板中打开「连接设置」，按所选软件检查适配器。引导不会自动安装组件。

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

如果 Windows 的超长 PATH 导致 npm 找不到 Node 或 tsc，可在已安装依赖后用 `vx node node_modules/esbuild/install.js`、`vx node node_modules/typescript/bin/tsc -b` 和 `vx node node_modules/vite/bin/vite.js build` 依次生成前端，再执行上述 Rust 构建。

## 无界面验证

```powershell
vx node node_modules/vitest/vitest.mjs run src/components/teaching/DccOnboarding.test.ts
vx cargo test --locked --manifest-path src-tauri/Cargo.toml --bin dcc-mcp-desktop onboarding::
.\scripts\onboarding\start.cmd --verify
```

组件测试使用模拟状态，普通 Rust 测试验证本地注册表限制和实际 GuideKit 求值。最后一条使用 Tauri MockRuntime，通过生产 IPC 命令发现真实 Blender、尝试只读握手、重新进入、拒绝错误 PID，并在宿主退出后验证断连。它不操作桌面窗口。握手仅证明目标可达，不代表任意场景工具都已加载。

课程来自 [GuideKit 的 DCC Buddy 示例](https://github.com/dcc-mcp/guidekit/tree/main/examples/dcc-buddy)，嵌入副本为 [config/dcc-buddy-guide.json](../../config/dcc-buddy-guide.json)。UTF-8、LF 的 SHA-256 为 `bb5525bab958d0f6b29fbeab721398c4dabb80e7d1e3ba61194293eb1432de1f`。Rust 库由 Cargo 清单及锁文件固定，运行时无需外部 GuideKit CLI。
