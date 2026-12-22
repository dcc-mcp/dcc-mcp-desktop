# THM 源码索引

遇到命令语义争议时按下列顺序读取，不在 reference 内复制易过期命令清单。

## 内建 CLI

- 仓库：`lightbox/internal/thm`
- 路径：`thm/src/thm/main.py`
- 重点：
  - 顶层 `cli` 的 `-a`、`+p`、`--user-packages`
  - `config`
  - `env`
  - `shell`
  - `packages`
  - `run`
- 参数转发回归测试：`thm/src/thm/test_main.py`

## 动态插件

- 仓库：`lightbox/core/cfg`
- 开发环境入口：`etc/dev.thm`
- CI 工具入口：`etc/deploy_tool.thm`
- 动态命令实现：`thm/src/thm/main.py` 中的 `RUNNABLE_PLUGIN_TEMPLATE`

`.thm` 是运行时配置。使用前读取当前 checkout 和当前 context，不能把某个历史
插件当作所有环境都有的内建命令。

`RUNNABLE_PLUGIN_TEMPLATE` 是 `--ignore-standard-cmd` 的语义权威：替代命令会关闭
standard command/args，但继续使用 area、插件 packages、额外 packages、hooks 与 Rez
options。插件参数位置和 `--` 转发由同文件及 `test_main.py` 覆盖。

## tox 与 thm_actions

- 仓库：`lightbox/internal/tox_rez`
- 装配实现：`tox_rez/extend.py`
- 契约测试：`tox_rez/test/test_extend.py`

`thm_actions` 会生成 tox env；支持 `command`、`requires`、
`ignore_parent_requires`、`env`、`tox_options`、`thm_options`。字段语义以实现和
测试为准。

## 构建发布

- Stream 模板：`lightbox/core/stream_ci_template/.ci/templates/`
- Orange CI 模板：
  `lightbox/internal/workerbee_ci_template/orange-ci-templates/`
- 实际构建 CLI：`lightbox/internal/thm_deployer/thm_deployer/cli.py`

先从目标仓库的 include/extends 追到模板，再引用 `pdt` 子命令。
