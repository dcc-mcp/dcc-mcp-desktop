---
name: thm-usage
description: 在 Lightbox 环境中发现、执行或排查 THM 命令、动态插件与 tox 开发入口。
license: Internal
allowed-tools: ""
metadata:
  author: lightbox-dev@group.woa.com
  version: "2.0.0"
  data-classification: internal
  audit-level: low
  category: 工具链
  tags: [thm, tox, cli]
---

# THM CLI

先分清命令属于哪一层，再执行：

1. **THM 内建命令**：由 `thm/src/thm/main.py` 定义。
2. **THM 插件命令**：由当前 context 能发现的 `.thm` 配置动态生成，例如 `dev`。
3. **环境内工具**：`tox`、`pdt`、DCC 可执行程序等；THM 只负责解析环境并调用它们。

不要仅凭 skill 中出现过某个名字就假设命令存在。当前安装、当前 context 与仓库 CI
配置才是运行时契约。

## 已由源码确认的内建入口

```powershell
thm -a <area> +p <package> run <command> [args...]
thm -a <area> +p <package> shell
thm -a <area> packages [pattern...]
thm -a <area> config --app <app> [key[:nested_key] ...]
thm -a <area> env
```

- `-a/--area` 选择 context。
- `+p` 可重复，用来增加或排除 Rez package。
- `run` 转发任意命令及参数；复杂命令需要保留 `--` 时不要自行重排。
- `packages` 查看当前 context 可用包；它不是安装命令。
- `config` 的查询 key 是位置参数，不存在 `config show/get` 子命令。
- `env` 打印已解析环境，不存在 `env list/resolve` 子命令。

## 动态插件先发现再调用

```powershell
thm --help
thm <plugin> --print-plugin-details
```

`dev` 通常由 cfg 的 `dev.thm` 提供，不是写死在 THM CLI 里的内建命令。需要在
Rez 开发环境里执行 tox 时，所有本地命令都走同一入口，禁止裸跑 `tox`：

```powershell
thm dev --ignore-standard-cmd tox -a
thm dev --ignore-standard-cmd tox -e <existing-env> [args...]
```

非标准或非 Rez 仓库先查看实际 tox 环境，再选择 `<env>`，不要假设具体环境名；
对标准 Lightbox Rez 包，缺少 `build-test` 本身就是提交门禁配置阻塞，不得跳过。

### `--ignore-standard-cmd` 的真实语义

`.thm` 插件声明 `command`、`standard_args`、packages 与可选 pre/post commands。
`--ignore-standard-cmd` 会：

1. 忽略插件声明的 `command`，并自动忽略 `standard_args`。
2. 把该选项后的第一个位置参数当替代命令，其余参数原样传给它。
3. 保留当前 `-a/--area` context、插件 packages、额外 `+p`、pre/post commands 和
   Rez options。

因此当前 `dev.thm` 仍负责提供开发依赖与解析环境，但实际执行的是 tox：

```powershell
thm dev --print-plugin-details
thm dev --ignore-standard-cmd tox -e build-test <version>
```

同一机制可借用任意当前 context 可发现的插件环境，例如在项目 Maya 环境运行 mayapy：

```powershell
thm -a <area> maya --print-plugin-details
thm -a <area> maya --ignore-standard-cmd mayapy [args...]
```

插件选项必须放在插件名之后、替代命令之前。若插件不存在、没有提供所需 packages，或
未给替代命令，应停止并修正 context；不能退回裸命令掩盖解析差异。

## 提交前本地门禁

标准 Lightbox Rez 包在提交前必须通过：

```powershell
thm dev --ignore-standard-cmd tox -e build-test <version>
```

`<version>` 取目标仓库本次实际构建版本。失败时不得提交；先修复构建或测试。唯一常见
例外是 DCC 测试明确被本机未安装目标宿主阻断：记录缺失宿主、被阻断的原命令和已通过
的非宿主检查，并在具备该 DCC 的环境或 CI 补齐。不能把“未执行”报告成“已通过”。

## 构建与发布

不要使用未经源码支持的 `thm install`、`thm build`、`thm release`。

外部包的版本、源产物、checksum 与 patch 更新归 `lightbox-package`；合并后的
release/tag、包注册上传和可解析验证归 `lightbox-ci`。THM 只负责发现并运行目标仓库
当前可用的命令，不拥有这两类契约。

仓库通常通过 CI 模板调用 `deploy_tool`/`pdt` 完成 build、test、upload、
bump-version。处理具体仓库时：

1. 读取 `.orange-ci.yml` 与 `.ci/*.yml`。
2. 继续读取它们 include/extends 的模板。
3. 复用模板中的真实命令；不要从项目类型推导命令。

本地开发若仓库已有 tox action，优先复用：

```powershell
thm dev --ignore-standard-cmd tox -a
thm dev --ignore-standard-cmd tox -e <existing-env>
```

## 常用诊断

- 命令不存在：先判断它是内建命令、动态插件还是环境内工具。
- 插件在别人机器可见、本机不可见：比较 area、cfg、package resolve 与
  `--print-plugin-details`。
- 本地包未进入解析：显式使用 `--user-packages`，再检查 `thm env` 或
  `REZ_USED_RESOLVE`。
- CI 与本地命令不同：CI 模板优先，不能用记忆中的旧命令替代。

稳定源码与测试入口见 [references/toolchain.md](references/toolchain.md)。
