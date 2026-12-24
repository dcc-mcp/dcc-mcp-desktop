# Bundle baseline

Measured on 2026-12-01 with the repository's existing Node, Vite, and locked dependency tree. Command:

```powershell
vx just test-agent-ui-comparison
```

| Output | Minified | Gzip |
| --- | ---: | ---: |
| Shared entry | 17.8 KiB | 6.0 KiB |
| AuroraView lazy chunk | 26.5 KiB | 8.6 KiB |
| AuroraView CSS | 12.2 KiB | 2.7 KiB |
| assistant-ui + Pierre lazy chunk | 372.7 KiB | 105.1 KiB |
| DeepSeek contract-probe chunk | 3.5 KiB | 1.2 KiB |
| Shared UI chunk | 457.2 KiB | 136.1 KiB |
| Complete emitted output | 12,152.4 KiB across 411 files | 2,575.2 KiB |

The 411-file count is dominated by Pierre/Shiki's on-demand language, grammar, and theme modules. Those files are lazy assets rather than one eagerly loaded bundle and will not all be requested for this fixture. They remain relevant to installation footprint, integrity review, update cost, and release size.

Installed directory sizes from `audit.mjs` in this environment:

| Package | Version | Directory size | License |
| --- | --- | ---: | --- |
| `@assistant-ui/react` | 0.15.38 | 2.9 MiB | MIT |
| `@pierre/diffs` | 1.7.1 | 11.4 MiB | Apache-2.0 |
| `react-resizable-panels` | 4.27.0 | 2.8 MiB | MIT |
| AuroraView in-repository core, including tests and docs | 0.1.0 | 178.2 KiB | MIT |
| AuroraView retained vendor snapshot | 0.1.0 | 65.8 KiB | MIT |
| Global `@deepseek-ai/dsh` tree | 0.2.2-rc.5 | 1.1 GiB | MIT |

The recommended production direction remains the existing AuroraView shared message model. A compact command card can be adapted from Agent Elements without importing its complete registry. Pierre should be adopted only with an explicit direct dependency, a pinned version, and a deliberate decision that richer diff rendering justifies its syntax-asset graph. DeepSeek Harness remains a reference and a separately hosted comparison because its Web UI is coupled to Cordis and its server-injected transport.
