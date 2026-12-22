---
name: rez-usage
description: "Explain or troubleshoot open-source Rez resolution, package syntax, environments, and repository layout."
license: Internal
compatibility: Lightbox 内部环境；面向需要理解 rez 基础概念的开发者。
allowed-tools: ""
metadata:
  author: lightbox-dev@group.woa.com
  version: "1.0.0"
  data-classification: internal
  audit-level: low
  category: 包管理
  tags: [rez, solver, 概念]
---

# Rez 包管理指南

Rez 是 Lightbox 的核心包管理系统，所有内部工具都以 Rez 包形式发布。

## 包类型

| 类型 | 特征 | Git group |
|------|------|-----------|
| **内部包** | 有源码 + package.py + rezbuild.py | `lightbox/core`, `lightbox/internal` |
| **外部包** | 仅打包配置 + rezbuild.yaml，无源码 | `lightbox/external` |
| **微服务** | 有源码 + Dockerfile + K8S | `lightbox/microservices` |

## package.py 规范

> **Lightbox 写包 / 改包请改用 [`lightbox-package`](../lightbox-package/SKILL.md)**。
> 本 skill 只覆盖 rez 的通用概念（解析、solver、env 切换）。

### 完整示例

```python
name = "my_package"
version = "0.1.0"                  # 注意：Lightbox 源码包不手写 version，由 CI 注入（见 lightbox-package）
description = "Package description"
authors = ["author@tencent.com"]

requires = [
    "python-3.9+",
    "lightbox_log",
    "fastapi-0.100+",
]

build_command = "python {root}/rezbuild.py {install}"   # 注意：Lightbox 不写 build_command

variants = [
    ["python-3.9"],
    ["python-3.10"],
]

tests = {
    "unit": {
        "command": "pytest tests/",
        "requires": ["pytest"],
    }
}

def commands():
    env.PYTHONPATH.prepend("{root}/python")
```

### requires 语法

```python
requires = [
    "python-3.9+",        # 最低版本
    "fastapi-0.100+",     # 版本范围
    "lightbox_log",       # 任意版本
    "!conflicting_pkg",   # 冲突声明
]
```

## rezbuild.yaml (External 包)

```yaml
name: "third-party-lib"
version: "0.1.0"
source:
  type: pypi
  package: "third-party-lib"
  version: "0.1.0"
```

版本大部分从 `rezbuild.yaml` 推断。不确定时需要与开发者确认。

生成 changelog:
```bash
thm dev --ignore-standard-cmd tox -e ch 0.2.0
```

## 依赖解析流程

```
build_dependencies.py
 ├─ 读取 package.py::requires
 ├─ 区分内部包 vs PyPI 包
 ├─ 对内部包: POST srv-rezresolved.woa.com 获取 repo URL
 │   → git clone → uv pip install --no-deps
 └─ PyPI 包: uv pip install (requirements.txt)
```

需要环境变量: `CI_USER=thm_ci`, `CI_TOKEN=<git.woa.com PAT>`

## 典型用例

用例 1：理解一个现有包的依赖为什么被解析成某版本
- 触发：「为什么装出来是 rez 的旧版本」「solver 怎么决定版本的」
- 步骤：看该包 `package.py` 的 `requires` 版本语法 → 用 rez 解析命令查看解析结果 → 如需改写法改用 `lightbox-package` skill。
- 结果：理解依赖解析与版本选择逻辑。

用例 2：把开源 rez 语法教给 agent
- 触发：「rez 的 package.py 字段是什么意思」「env 是怎么切换的」
- 步骤：直接讲解 rez 通用概念（本 skill）；涉及 Lightbox 自有封装（version 自动生成、rezbuild.py 等）转 `lightbox-package`。
- 结果：agent 掌握 rez 社区版通用语义。

## 用 rez gui 排查包冲突

包之间版本冲突 / 解析失败时，用可视化依赖图定位冲突点：

```bash
thm +p portable_rez +p graphviz run rez gui
# File → New Context → 左侧填依赖包名 → 右侧蓝箭头解析
# resolve details → View Resolve Graph 看依赖图与冲突
```

检查某次解析实际选了哪些版本：进 `thm +p <pkg> shell` 后 `echo %REZ_USED_RESOLVE%`（或 `set`）。
本地构建包如何让客户端优先加载、以及完整调试流程见 `lightbox-local-debug`。

## 错误处理

- **解析出来的版本非预期**：区分 `==` 锁定与 `-0` 浮动语义；Lightbox 实际写法以 `lightbox-package` 为准。
- **混淆开源 rez 与 Lightbox 封装**：本 skill 只讲社区版通用概念，Lightbox 的构建/版本/打包差异见 `lightbox-package`。
- **依赖解析拉不到内部包**：内部包解析走 `srv-rezresolved.woa.com`，需要 `CI_USER`/`CI_TOKEN` 与网络可达（详见 `lightbox-package`）。

> 注意：本 skill 范围限定为 rez 通用概念。写包/改包请改用 `lightbox-package` skill。
