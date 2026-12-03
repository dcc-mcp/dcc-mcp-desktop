# Magpie × CueMesh Design System (`system.md`)

Reusable craft, token, hierarchy, and interaction specification for products built on `CueMesh` (`Chatbot`, `Personal Agent`, `Agent Team`, `dcc-mcp-desktop`, and `AuroraView` embedded panels).

---

## 1. Direction & Feel

- **World:** Color-calibrated VFX grading suite and Magpie native control deck — calm, tactile, matte dark, zero visual chatter.
- **Core Philosophy ("Calm by Default" & "Sleep by Default"):**
  - Agents spend 99% of their lifecycle asleep at `0 tok/hr`. Idle UI must never pulse, spin, or demand attention.
  - Machine noise (`Event Inbox` webhooks, watch-folder bursts, heartbeats) stays quarantined from human attention (`Outbox` briefing).
  - Strictly **no** neon glow, **no** purple-blue AI gradients, **no** decorative 3D effects, and **no** cards-inside-cards-inside-cards nesting.

---

## 2. Surface Elevation & Token Architecture

Single neutral zinc-charcoal hue family shifting only in lightness; borders are whisper-quiet (`1px` solid low-contrast hex or `rgba(255,255,255,0.07)`).

| Token | Value | Role |
| :--- | :--- | :--- |
| `--dcc-inset` | `#0e0e10` | Recessed prompt inputs, search boxes, code/log wells |
| `--dcc-sidebar` | `#111112` | Primary navigation rail, tray footer, recessed headers |
| `--dcc-canvas` | `#141415` | Primary workspace background |
| `--dcc-card` | `#1a1a1d` | Standard elevated card, message container, kanban item |
| `--dcc-elevated` | `#202024` | Active nav pill, hover state, floating popovers/modals |
| `--dcc-divider` | `#222225` | Structural pane dividers and subtle rules |
| `--dcc-ring` | `rgba(255, 255, 255, 0.07)` | Inset media/viewport frame outline |

### Four-Tier Text Hierarchy
1. **Primary (`--dcc-text` `#ececef`):** Focal titles, active labels, primary body copy, hero metrics.
2. **Secondary (`--dcc-secondary` `#b4b4bc`):** Supporting descriptions, inactive controls, diff previews.
3. **Muted (`--dcc-muted` `#8e8e93`):** Metadata, secondary attributes, inactive nav items.
4. **Subtle (`--dcc-subtle` `#5c5c62`):** Tracked uppercase section headers, placeholders, revision/hash watermarks.

### Semantic Lifecycle & Always-On Tokens
- **Sleeping (`0 tok/hr`):** Hollow `6px` ring (`border: 1px solid #71717a`, transparent fill).
- **Connected / Approved (`--dcc-connected` `#22c55e`):** Confirmed instance link, approved SHA-256 artifact, green expect assertion.
- **Awake / Running (`--dcc-running` `#3b82f6`):** Active prompt run or workflow step (`dcc-pulse` gentle opacity breath).
- **Deferred / Pending Decision (`--dcc-deferred` `#f59e0b`):** Zero-token paused approval gate (`dcc-plan` or high-risk write awaiting human decision).
- **Failed / Blocked (`--dcc-failed` `#ef4444`):** HTTP `412` review gate block, failed assertion, or Outbox channel delivery error.

---

## 3. Typography, Scale & Spacing

- **UI Sans:** `'Instrument Sans', 'Atkinson Hyperlegible Next', sans-serif`
  - View Focal Title: `16px / 600 / tracking -0.015em`
  - Card / Item Title: `13px / 600`
  - Body / Stream Copy: `13px / 400 / line-height 1.55`
  - Dense Workbench Control: `11px–12px / 500`
  - Section Eyebrow: `9px–10px / 500 / uppercase / tracking 0.14em–0.16em` (`IBM Plex Mono`)
- **Telemetry Mono:** `'IBM Plex Mono', monospace` with `font-variant-numeric: tabular-nums` on all PIDs, ports, token counts, timers, revisions, and SHA-256 hashes.
- **Spacing & Radii (4px grid, concentric):**
  - Outer modals / floating panels: `10px` radius, `16px` padding.
  - Cards / plan containers: `8px` radius, `12px–14px` padding.
  - Nested sandboxes / buttons / inputs: `5px–6px` radius (`outerRadius - padding` concentric rule).

---

## 4. Reusable Component Patterns

- **Primary Action Button:** `bg-[#ececef] text-[#111112] hover:bg-white rounded-[6px] px-3 py-1.5 text-[11px] font-semibold active:scale-[0.97]`
- **Secondary Action Button:** `border border-[#32323a] bg-[#1c1c21] text-[#d4d4d8] hover:border-[#494954] hover:text-white rounded-[6px] px-2.5 py-1.5 text-[11px] active:scale-[0.97]`
- **SleepStateBadge:** Compact pill displaying `Sleeping · 0 tok`, `Awake · Running`, or `Deferred · 0 tok`.
- **ToolCallCapsule:** Single-line `28px` collapsible tool receipt (`tool_name · target · duration_ms`), expanding to command + output well only on click.
- **PlanGateCard (`Deferred Permission`):** Amber-accented `#191816` container binding exact target context, opaque MCP App sandbox preview, Before/After projection, and single-click batch confirmation.
- **ArtifactVersionGate:** Version list with SHA-256 digest and `Approve` / `Changes Requested` controls enforcing CueMesh's `412` pre-Done check.

---

## 5. Motion Discipline

- **Durations:** Button press `120ms`, tab glide `200ms–240ms`, panel entrance `180ms` (`cubic-bezier(0.22, 1, 0.36, 1)`).
- **High-frequency actions (`Cmd+K`, session switch, filter pills):** `0ms` layout animation — instant response.
- **GPU-only properties:** Animate `transform` and `opacity` exclusively; honor `prefers-reduced-motion: reduce`.
