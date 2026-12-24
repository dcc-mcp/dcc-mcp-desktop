# DCC Buddy · Windows x64 集成预览

DCC Buddy 可在 DCC 软件里独立使用，也能连接已启动的 DCC Buddy Desktop。两种部署方式共用同一个前端 ZIP 和同一套宿主 SDK。独立版额外提供本机服务。两者都需要匹配的 DCC-MCP 适配器、Gateway、AuroraView 运行时和已配置的 Claude Code。安装器不会启动另一份 DCC。

## 安装

参考 [DCC Buddy 宿主安装说明](https://github.com/dcc-mcp/dcc-assistant-host/blob/main/docs/quickstart.md)。使用受信的发行记录核对 ZIP、安装器、清单的 SHA-256，再执行以下命令。将 `$kit` 指向解压后的 DCC-Buddy 目录，`$pin` 使用发行记录中的 manifest_sha256。

```powershell
$prefix = Join-Path $env:LOCALAPPDATA "DCC-Buddy"
python -I -S "$kit\installer.py" install --source "$kit" --manifest-sha256 $pin --prefix "$prefix"
if ($LASTEXITCODE) { throw "Installation failed" }
python -I -S "$kit\installer.py" doctor --prefix "$prefix" --manifest-sha256 $pin
```

- **独立版**在启动 DCC 前运行 `& "$prefix\current\launch\environment.ps1" -HostName maya -Mode Standalone`。面板第一次读取时按需启动经校验的 `python/dcc_assistant_host/_native/dcc-buddy-service.exe`。服务连续 120 秒没有成功请求后会退出。
- **Desktop 配套版**给支持此功能的 Desktop 设置 `DCC_BUDDY_EMBEDDED_ASSISTANT=1`，宿主使用 `-Mode Desktop`。服务按配置目录互斥发布。切换服务进程后需要重新建立会话。

不要给本机服务开启公网防火墙权限。使用相同用户的 `CUEMESH_HOME` 和 `DCC_MCP_GATEWAY_PORT`，默认 Gateway 端口为 9765。授权前核对本机 TCP 对端、宿主类型、编辑器进程和完整实例 UUID。切换前台窗口不会改变已绑定的实例。

## 宿主入口

在对应宿主的主线程运行已安装的 `current/launch/open_<host>.py`。常规 Python 控制台可用 `runpy.run_path` 传入完整脚本路径。先启动对应适配器并等待注册。

| 宿主 | 参数 | 依赖和入口 |
| --- | --- | --- |
| Maya | maya | AuroraView Maya 的 create_frontend 与 DCC-MCP Maya 的 get_current_instance_id。加载插件后选择 DCC Buddy for Maya |
| Houdini | houdini | AuroraView Houdini 的 create_frontend 与 get_houdini_main_window。支持 Python Panel 和独立浮窗 |
| 3ds Max | 3dsmax | AuroraView 3ds Max 和匹配版本的 Qt、支持 UI 消息泵的 DCC-MCP 3ds Max。可加载包中的 DccMcpAssistant.mcr |
| Blender | blender | AuroraView BlenderSession 和 DCC-MCP Blender。菜单位于 Window → DCC Buddy |
| Unreal 5.5 | unreal | PythonScriptPlugin、AuroraView 原生停靠面板、带 get_server 的 DCC-MCP Unreal 嵌入适配器。菜单位于 Tools → DCC Buddy |
| Unreal 4.18 | 单独部署 | [Win64 原生插件](https://github.com/dcc-mcp/unreal-assistant/tree/main/legacy/ue418)、支持身份交接的 DCC-MCP Unreal、带工具发现的启动器和 WebView2 |

## 构建与验收

选用 [SDK 构建工具](https://github.com/dcc-mcp/dcc-assistant-host/blob/main/docs/build.md) 对应版本。将各项目的 wheel 放入临时 wheelhouse，每个包选一个版本。兼容宿主的 AuroraView Python 适配器可一并提供。原生依赖按宿主的 Python ABI 独立配置。

```powershell
$inputs = @("--host-sdk", $sdk, "--archive", $archive, "--output", $output)
Get-ChildItem "$wheelhouse\*.whl" -File | ForEach-Object { $inputs += @("--wheel", $_.FullName) }
# Only for a standalone build with a reviewed service executable.
# $inputs += @("--service", $service, "--service-sha256", $serviceSha)
python scripts/packaging/build_buddy_preview.py @inputs
```

构建工具会校验 Desktop 和宿主 SDK 的前端摘要是否一致。使用只读场景操作核对回执，再测试切换焦点、断开、重连和退出。安装诊断只验证文件，不能代替实机操作。每轮最多选一项 Skill、八条会话引用和一张参考图，文本附件提供有限的 UTF-8 摘录。

升级前关闭面板。保留安装器以便执行 `rollback --prefix` 或 `uninstall --prefix`。遇到未知文件或用户改动时安装器会拒绝覆盖。卸载不会删除用户场景、共享 Gateway 或其他插件。

## 本地动效评审

新增的动效包使用 Desktop 模式。五宿主离线候选不含独立服务，选
`-Mode Desktop`，让宿主连接已配置的 DCC Buddy。完整发行包中带服务的
Standalone 选项不适用于这份候选。请分别核对 [前端锁](../src-tauri/src/embedded_assistant/preview-motion.json)
和配套 SDK 的 `motion-candidate.lock.json`。两个锁应指向相同的前端 ZIP 摘要。

独立预览窗口只在显式配置时启动。在已注册的测试实例上，把
`DCC_BUDDY_ASSISTANT_PREVIEW_ZIP` 指向核验过的 Web ZIP，并按实际注册信息
设置 `DCC_BUDDY_ASSISTANT_PREVIEW_DCC_TYPE`、`DCC_BUDDY_ASSISTANT_PREVIEW_INSTANCE_ID`
和 `DCC_BUDDY_ASSISTANT_PREVIEW_PID`。窗口按真实宿主选择回退主题。
若需要核对 Qt 调色板或原生按钮焦点，请从相应宿主进入。单独的预览窗口
无法证明原生面板的实际显示和输入行为。

验证时先看等待和搜索是否保留人物。正式开始 MCP 或 CUA 调用才显示工作桌宠。
两个调用并行时，结束其中一个不应打断另一个。进入审批或取消时停止忙碌提示。
切换会话、断开和重试后核对旧调用是否已清除。
