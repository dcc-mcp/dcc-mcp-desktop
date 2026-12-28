import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Activity,
  AlertCircle,
  AppWindow,
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  GitBranch,
  Layers,
  Layout,
  Minus,
  Monitor,
  Network,
  Package,
  PanelBottom,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Square,
  Terminal,
  Volume2,
  Waypoints,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import AgentCanvasView from './AgentCanvasView';
import { NativePreviewGuard } from '../../components/ConversationGallery';
import { PreviewGuard } from '../../vendor/conversation/Gallery';
import { CueMeshKitWorkbench } from '../../cuemesh-ui';
import RuntimeUpdateCard from './RuntimeUpdateCard';
import ComponentVersionsCard from './ComponentVersionsCard';
import DesktopUpdateCard from './DesktopUpdateCard';
import DccInventoryView from './DccInventoryView';
import type { CueMeshRequest } from './cuemesh/chatRequests';
import {
  CUEMESH_OPEN_LOCATION_EVENT,
  parseCueMeshOpenLocation,
  type CueMeshOpenLocation,
} from '../tray/quickPanelContract';
import SkillMarketplaceView from './SkillMarketplaceView';
import OpenApiExplorerView from './OpenApiExplorerView';
import ObservabilityView from './ObservabilityView';
import type { WorkspaceLink } from './remote/workspaceClient';
import IntegrationIcon from '../../components/IntegrationIcon';
import { DCC_CATALOG, resolveDccCatalogEntry } from '../../config/dccCatalog';
import DccMcpBrand from '../../components/DccMcpBrand';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { useGatewayStore } from '../../stores/useGatewayStore';
import { BUDDY_ROLE_COLORS, BUDDY_ROLE_LABELS } from '../../types/buddy';
import { gatewayUrlMatchesLocalSidecar } from '../../api/gatewayRoute';
import type { GatewayCallEvent, GatewayRuntimeStatus, SidecarLog, SidecarStatus } from '../../types/gateway';

// ============================================================================
// 1. Core datasets: CLI + MCP dual-channel Agents / native-protocol DCC instances / plugins & marketplace
// ============================================================================

const INITIAL_AGENTS = [
  {
    id: 'codex',
    name: 'Codex',
    version: 'CLI 0.117.0',
    updateTo: '0.118.2',
    connected: true,
    mark: 'CX',
    markBg: '#1f2430',
    markColor: '#93c5fd',
    ingressMode: 'CLI + Skills (推荐)',
    ingressShort: 'CLI',
    scopeProfile: '全部已启用插件 (10)',
    configPath: '~/.codex/skills/dcc-mcp/SKILL.md',
    shimBinary: '~/.local/bin/dccmcp (ENV: DCCMCP_CLIENT=codex)',
    callsToday: 184,
    descConnected: '已注入 CLI Shim 与按需 SKILL.md · 父进程嗅探已就绪',
    descUnconnected: '未接入 · 使用 Codex CLI 默认本地环境',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    version: '2.1.33',
    updateTo: '2.1.35',
    connected: true,
    mark: 'CC',
    markBg: '#261e1b',
    markColor: '#e08b6b',
    ingressMode: 'CLI + Skills (推荐)',
    ingressShort: 'CLI',
    scopeProfile: '全部已启用插件 (10)',
    configPath: '~/.claude/plugins/dcc-mcp/.claude-plugin/plugin.json',
    shimBinary: '~/.local/bin/dccmcp (ENV: DCCMCP_CLIENT=claude-code)',
    callsToday: 142,
    descConnected: '已挂载本地插件包与 CLI 转发器 · 零上下文膨胀',
    descUnconnected: '未接入 · 使用 Claude Code 默认工具链',
  },
  {
    id: 'dcc-agent-sdk',
    name: 'dcc-agent-sdk',
    version: '0.9.4',
    updateTo: null,
    connected: true,
    mark: 'SD',
    markBg: '#1f2024',
    markColor: '#d4d4d8',
    ingressMode: 'CLI + MCP 双通道',
    ingressShort: 'SDK',
    scopeProfile: '仅 Blender + CUA',
    configPath: './pyproject.toml -> dcc-mcp-core==0.9.4',
    shimBinary: 'unix:///tmp/dccmcp.sock (Direct IPC)',
    callsToday: 60,
    descConnected: '通过本地 IPC Socket 直连 DCCMCP Server · 支持批量管线脚本',
    descUnconnected: '未接入 · SDK 处于离线沙箱模式',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    version: '1.14.2',
    updateTo: null,
    connected: true,
    mark: 'CU',
    markBg: '#202024',
    markColor: '#e4e4e7',
    ingressMode: 'MCP Bridge (元工具)',
    ingressShort: 'MCP',
    scopeProfile: '只读场景检视',
    configPath: '~/.cursor/mcp.json -> mcpServers.dccmcp',
    shimBinary: 'dccmcp mcp-shim --meta-only (仅暴露 3 个元工具)',
    callsToday: 32,
    descConnected: '通过精简 MCP 元工具桥接入 · 按需拉取子命令 Schema',
    descUnconnected: '未接入 · 未写入 .cursor/mcp.json',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    version: '2.4.1',
    updateTo: '2.4.3',
    connected: true,
    mark: 'OC',
    markBg: '#1e2022',
    markColor: '#a1a1aa',
    ingressMode: 'CLI + Skills (推荐)',
    ingressShort: 'CLI',
    scopeProfile: '全部已启用插件 (10)',
    configPath: '~/.config/opencode/skills/dcc-mcp/SKILL.md',
    shimBinary: '~/.local/bin/dccmcp (PID Sniffing)',
    callsToday: 0,
    descConnected: '已注入 CLI 转发器与技能索引 · 待命',
    descUnconnected: '未接入 · 使用 OpenCode 自有配置',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    version: '0.33.0',
    updateTo: null,
    connected: true,
    mark: 'GM',
    markBg: '#1d222b',
    markColor: '#93c5fd',
    ingressMode: 'CLI + Skills (推荐)',
    ingressShort: 'CLI',
    scopeProfile: '仅 Blender + CUA',
    configPath: '~/.gemini/skills/dcc-mcp/SKILL.md',
    shimBinary: '~/.local/bin/dccmcp',
    callsToday: 0,
    descConnected: '已注入 CLI 技能目录 · 支持多窗口指定实例调用',
    descUnconnected: '未接入 · 使用 Gemini CLI 默认配置',
  },
  // Unconnected Agents
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    version: '1.7.0',
    updateTo: null,
    connected: false,
    mark: 'CD',
    markBg: '#221d1b',
    markColor: '#d97757',
    ingressMode: 'MCP Bridge (元工具)',
    ingressShort: 'MCP',
    scopeProfile: '只读场景检视',
    configPath: '~/Library/Application Support/Claude/claude_desktop_config.json',
    shimBinary: 'dccmcp mcp-shim --stdio',
    callsToday: 0,
    descConnected: '已向 claude_desktop_config.json 写入单入口元工具桥',
    descUnconnected: '未接入 · 开启后自动写入 MCP 元工具桥，关闭即恢复原配置',
  },
  {
    id: 'kimi-code',
    name: 'Kimi Code',
    version: '1.5.0',
    updateTo: null,
    connected: false,
    mark: 'KM',
    markBg: '#1d2228',
    markColor: '#7dd3fc',
    ingressMode: 'CLI + Skills (推荐)',
    ingressShort: 'CLI',
    scopeProfile: '全部已启用插件 (10)',
    configPath: '~/.kimi/skills/dcc-mcp/SKILL.md',
    shimBinary: '~/.local/bin/dccmcp',
    callsToday: 0,
    descConnected: '已注入 CLI 转发器与 SKILL.md',
    descUnconnected: '未接入 · 使用 Kimi Code 默认设置',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    version: '1.19.1',
    updateTo: null,
    connected: false,
    mark: 'WS',
    markBg: '#1f1f23',
    markColor: '#a1a1aa',
    ingressMode: 'CLI + MCP 双通道',
    ingressShort: 'MCP',
    scopeProfile: '全部已启用插件 (10)',
    configPath: '~/.codeium/windsurf/mcp_config.json',
    shimBinary: 'dccmcp mcp-shim',
    callsToday: 0,
    descConnected: '已同步 CLI 与 MCP 双入口配置',
    descUnconnected: '未接入 · 使用 Windsurf 自有配置',
  },
];

// ============================================================================
// 2. Minimal atomic UI primitives (native toggle switch / badges / viewport wireframe)
// ============================================================================

function MagpieToggle({ checked, onChange, disabled = false, size = 'md' }) {
  const dims = size === 'sm' ? 'h-[18px] w-[32px]' : 'h-[20px] w-[36px]';
  const thumbDims = size === 'sm' ? 'h-[12px] w-[12px]' : 'h-[14px] w-[14px]';
  const translateOn = size === 'sm' ? 'translate-x-[15px]' : 'translate-x-[17px]';

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled && onChange) onChange();
      }}
      className={`relative inline-flex ${dims} shrink-0 items-center rounded-full border transition-colors duration-150 ${
        disabled
          ? 'opacity-40 cursor-not-allowed bg-[#1c1c1f] border-[#2a2a2f]'
          : checked
          ? 'cursor-pointer bg-[#f4f4f5] border-[#f4f4f5]'
          : 'cursor-pointer bg-[#27272a] border-[#36363c] hover:border-[#4b4b53]'
      }`}
    >
      <span
        className={`inline-block ${thumbDims} transform rounded-full transition-transform duration-150 ${
          checked ? `${translateOn} bg-[#141416]` : 'translate-x-[2px] bg-[#a1a1aa]'
        }`}
      />
    </button>
  );
}

// Minimalist node/hub geometric emblem representing the dcc-mcp gateway
function DccMcpGlyph({ size = 16 }) {
  return (
    <img
      src="/branding/dcc-mcp-desktop-mark.svg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="shrink-0 object-contain"
    />
  );
}

function StatusDot({ state = 'connected' }) {
  const cls =
    state === 'running'
      ? 'bg-[#3b82f6]'
      : state === 'failed'
      ? 'bg-[#ef4444]'
      : state === 'completed' || state === 'connected'
      ? 'bg-[#22c55e]'
      : 'bg-[#71717a]';
  return <span className={`inline-block w-[7px] h-[7px] rounded-full shrink-0 ${cls}`} />;
}

// Center hub Bezier routing topology (shared by tray popover and main window routing view)
function CircularHubRoutingGraph({ lifecycleState, gatewayPort, compact = false, onSelectNode }) {
  // SVG coordinate space: 346x154 (compact tray) or 760x230 (expanded main window)
  const isRunning = lifecycleState === 'running';
  const isFailed = lifecycleState === 'failed';
  const isCompleted = lifecycleState === 'completed';

  if (compact) {
    return (
      <div className="relative w-full h-[156px] bg-[#1c1c20] border border-[#28282d] rounded-[12px] overflow-hidden select-none">
        {/* Background Bezier curves SVG */}
        <svg viewBox="0 0 350 156" className="absolute inset-0 w-full h-full pointer-events-none">
          {/* Left 3 Agents to center hub (cx=175, cy=78, r=21) */}
          <path
            d="M 134 36 C 150 36, 146 72, 154 76"
            fill="none"
            stroke={isRunning ? '#3b82f6' : '#34343c'}
            strokeWidth={isRunning ? '1.6' : '1.2'}
          />
          <path
            d="M 134 78 L 154 78"
            fill="none"
            stroke="#34343c"
            strokeWidth="1.2"
          />
          <path
            d="M 134 120 C 150 120, 146 84, 154 80"
            fill="none"
            stroke={isFailed ? '#ef4444' : '#34343c'}
            strokeWidth={isFailed ? '1.5' : '1.2'}
          />

          {/* Center hub to right 3 target DCC instances */}
          {/* Top target: Blender 4.2 */}
          <path
            d="M 196 75 C 208 75, 206 42, 220 42"
            fill="none"
            stroke={isRunning ? '#3b82f6' : isCompleted ? '#22c55e' : '#34343c'}
            strokeWidth={isRunning || isCompleted ? '1.7' : '1.2'}
          />
          {isRunning && (
            <circle cx="209" cy="56" r="3.5" fill="#3b82f6" stroke="#1c1c20" strokeWidth="1.2" />
          )}

          {/* Middle target: dcc-cua · ZBrush */}
          <path
            d="M 196 78 L 220 78"
            fill="none"
            stroke="#34343c"
            strokeWidth="1.2"
          />

          {/* Bottom target: Unreal 5.4 (renders red error marker when failed) */}
          <path
            d="M 196 81 C 208 81, 206 114, 220 114"
            fill="none"
            stroke={isFailed ? '#ef4444' : '#3b82f6'}
            strokeWidth="1.4"
            strokeOpacity={isFailed ? '1' : '0.45'}
          />
          {isFailed && (
            <circle cx="209" cy="99" r="3.5" fill="#ef4444" stroke="#1c1c20" strokeWidth="1.2" />
          )}
        </svg>

        {/* Left column: caller Agent pills */}
        <div className="absolute left-3 top-0 bottom-0 flex flex-col justify-center gap-2.5 w-[122px]">
          <button
            onClick={() => onSelectNode && onSelectNode('codex')}
            className={`self-end px-2.5 h-[28px] rounded-[8px] bg-[#242429] border text-[12px] flex items-center gap-1.5 transition-colors cursor-pointer ${
              isRunning ? 'border-[#3b82f6]/70 text-[#f4f4f5]' : 'border-[#303036] text-[#e4e4e7]'
            }`}
          >
            <span className="w-4 h-4 rounded-[4px] bg-[#3b82f6] text-[#fff] text-[9px] font-mono font-bold flex items-center justify-center">
              &gt;_
            </span>
            <span className="font-medium">Codex</span>
          </button>

          <button
            onClick={() => onSelectNode && onSelectNode('dcc-agent-sdk')}
            className="self-end px-2.5 h-[28px] rounded-[8px] bg-[#242429] border border-[#303036] text-[12px] text-[#e4e4e7] flex items-center gap-1.5 cursor-pointer"
          >
            <DccMcpGlyph size={16} />
            <span className="truncate max-w-[92px]">dcc-agent-sdk</span>
          </button>

          <button
            onClick={() => onSelectNode && onSelectNode('claude-code')}
            className={`self-end px-2.5 h-[28px] rounded-[8px] bg-[#242429] border text-[12px] flex items-center gap-1.5 cursor-pointer ${
              isFailed ? 'border-[#ef4444]/60 text-[#f4f4f5]' : 'border-[#303036] text-[#e4e4e7]'
            }`}
          >
            <span className="w-3.5 h-3.5 rounded-[3px] bg-[#d97757]/20 text-[#e08b6b] text-[9px] font-mono font-bold flex items-center justify-center">
              C
            </span>
            <span className="font-medium">Claude Code</span>
          </button>
        </div>

        {/* Center hub: local DCCMCP daemon gateway */}
        <button
          title={`DCCMCP Server (127.0.0.1:${gatewayPort || '未配置'} · 统一汇聚 CLI Shim 与 MCP)`}
          onClick={() => onSelectNode && onSelectNode('server')}
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[42px] h-[42px] rounded-full bg-[#232329] border border-[#34343d] hover:border-[#52525e] flex items-center justify-center transition-colors cursor-pointer"
        >
          <DccMcpGlyph size={17} />
        </button>

        {/* Right column: native non-MCP DCC instance pills */}
        <div className="absolute right-3 top-0 bottom-0 flex flex-col justify-center gap-2.5 w-[128px]">
          <button
            onClick={() => onSelectNode && onSelectNode('blender-01')}
            className={`self-start px-2.5 h-[28px] rounded-[8px] bg-[#242429] border text-[12px] flex items-center gap-1.5 max-w-full cursor-pointer ${
              isRunning
                ? 'border-[#3b82f6]/70 text-[#f4f4f5]'
                : isCompleted
                ? 'border-[#22c55e]/60 text-[#f4f4f5]'
                : 'border-[#303036] text-[#e4e4e7]'
            }`}
          >
            <IntegrationIcon kind="dcc" integrationId="blender" size={17} />
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isRunning ? 'bg-[#3b82f6]' : isCompleted ? 'bg-[#22c55e]' : 'bg-[#a1a1aa]'
              }`}
            />
            <span className="truncate font-medium">Blender #1</span>
          </button>

          <button
            onClick={() => onSelectNode && onSelectNode('zbrush-cua')}
            className="self-start px-2.5 h-[28px] rounded-[8px] bg-[#242429] border border-[#303036] text-[12px] text-[#d4d4d8] flex items-center gap-1.5 max-w-full cursor-pointer"
          >
            <IntegrationIcon kind="dcc" integrationId="zbrush" size={17} />
            <span className="w-2 h-2 rounded-full bg-[#71717a] shrink-0" />
            <span className="truncate">dcc-cua · ZB</span>
          </button>

          <button
            onClick={() => onSelectNode && onSelectNode('ue-01')}
            className={`self-start px-2.5 h-[28px] rounded-[8px] bg-[#242429] border text-[12px] flex items-center gap-1.5 max-w-full cursor-pointer ${
              isFailed ? 'border-[#7f1d1d] text-[#fca5a5]' : 'border-[#303036] text-[#d4d4d8]'
            }`}
          >
            <IntegrationIcon kind="dcc" integrationId="unreal" size={17} muted={isFailed} />
            {isFailed ? (
              <X className="w-3.5 h-3.5 text-[#ef4444] shrink-0 stroke-[2.5]" />
            ) : (
              <span className="w-2 h-2 rounded-full bg-[#71717a] shrink-0" />
            )}
            <span className="truncate font-medium">Unreal 5.4</span>
          </button>
        </div>
      </div>
    );
  }

  // Wide main-window hub routing graph (CLI Shim vs MCP Shim -> DCCMCP Server -> Socket/RPC/CUA)
  return (
    <div className="relative w-full h-[256px] bg-[#161619] border border-[#26262b] rounded-[12px] overflow-hidden select-none">
      <svg viewBox="0 0 820 256" className="absolute inset-0 w-full h-full pointer-events-none">
        {/* Left -> Center 4 curves */}
        {[46, 98, 154, 208].map((y, i) => {
          const activeBlue = i === 0 && isRunning;
          const activeRed = i === 2 && isFailed;
          return (
            <path
              key={i}
              d={`M 255 ${y} C 325 ${y}, 330 128, 376 128`}
              fill="none"
              stroke={activeBlue ? '#3b82f6' : activeRed ? '#ef4444' : '#32323a'}
              strokeWidth={activeBlue || activeRed ? '1.8' : '1.2'}
            />
          );
        })}

        {/* Center -> Right 4 curves */}
        {[46, 98, 154, 208].map((y, i) => {
          const activeBlue = i === 0 && isRunning;
          const activeGreen = i === 0 && isCompleted;
          const activeRed = i === 3 && isFailed;
          return (
            <g key={i}>
              <path
                d={`M 444 128 C 490 128, 495 ${y}, 565 ${y}`}
                fill="none"
                stroke={
                  activeRed
                    ? '#ef4444'
                    : activeBlue
                    ? '#3b82f6'
                    : activeGreen
                    ? '#22c55e'
                    : '#32323a'
                }
                strokeWidth={activeBlue || activeRed || activeGreen ? '1.8' : '1.2'}
              />
              {activeBlue && <circle cx="508" cy="84" r="4" fill="#3b82f6" stroke="#161619" strokeWidth="1.5" />}
              {activeRed && <circle cx="508" cy="172" r="4" fill="#ef4444" stroke="#161619" strokeWidth="1.5" />}
            </g>
          );
        })}
      </svg>

      {/* Left column: Agent + channel badge (CLI Shim vs MCP Bridge) */}
      <div className="absolute left-5 top-0 bottom-0 w-[232px] flex flex-col justify-center gap-3">
        {[
          { id: 'codex', name: 'Codex', mode: 'CLI Shim · dccmcp exec', highlight: isRunning ? 'blue' : null },
          { id: 'dcc-agent-sdk', name: 'dcc-agent-sdk', mode: 'Unix Socket IPC', highlight: null },
          { id: 'claude-code', name: 'Claude Code', mode: 'CLI Shim · SKILL.md', highlight: isFailed ? 'red' : null },
          { id: 'cursor', name: 'Cursor', mode: 'MCP Bridge (3 元工具)', highlight: null },
        ].map((item) => (
          <button
            key={item.id}
            onClick={() => onSelectNode && onSelectNode(item.id)}
            className={`w-full px-3 h-[38px] rounded-[8px] bg-[#1e1e23] border flex items-center justify-between text-left transition-colors cursor-pointer ${
              item.highlight === 'blue'
                ? 'border-[#3b82f6]'
                : item.highlight === 'red'
                ? 'border-[#ef4444]/80'
                : 'border-[#2c2c33] hover:border-[#3f3f48]'
            }`}
          >
            <span className="text-[12.5px] font-medium text-[#f4f4f5]">{item.name}</span>
            <span className="px-1.5 py-0.5 rounded bg-[#151518] border border-[#292930] font-mono text-[10.5px] text-[#a1a1aa]">
              {item.mode}
            </span>
          </button>
        ))}
      </div>

      {/* Center node: resident DCCMCP Server daemon */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center">
        <button
          onClick={() => onSelectNode && onSelectNode('server')}
          className="w-[66px] h-[66px] rounded-full bg-[#202026] border border-[#383842] hover:border-[#525260] flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors"
        >
          <DccMcpGlyph size={20} />
          <span className="text-[9.5px] font-mono text-[#a1a1aa]">:{gatewayPort || '未配置'}</span>
        </button>
        <span className="mt-1.5 text-[11px] font-mono text-[#71717a]">DCCMCP Server</span>
      </div>

      {/* Right column: target DCC instances and native protocols */}
      <div className="absolute right-5 top-0 bottom-0 w-[236px] flex flex-col justify-center gap-3">
        {[
          { id: 'blender-01', label: 'Blender 4.2 #1', proto: 'Python Socket :51231', state: isRunning ? 'running' : 'connected' },
          { id: 'maya-01', label: 'Maya 2025 #1', proto: 'CommandPort :51238', state: 'connected' },
          { id: 'zbrush-cua', label: 'dcc-cua · ZBrush', proto: 'Win32 HWND 窗口控制', state: 'connected' },
          { id: 'ue-01', label: 'Unreal 5.4 · Level_01', proto: 'Editor WebSocket', state: isFailed ? 'failed' : 'connected' },
        ].map((inst) => (
          <button
            key={inst.id}
            onClick={() => onSelectNode && onSelectNode(inst.id)}
            className={`w-full px-3 h-[38px] rounded-[8px] bg-[#1e1e23] border flex items-center justify-between text-left transition-colors cursor-pointer ${
              inst.state === 'failed'
                ? 'border-[#7f1d1d] text-[#fca5a5]'
                : inst.state === 'running'
                ? 'border-[#3b82f6]'
                : 'border-[#2c2c33] hover:border-[#3f3f48]'
            }`}
          >
            <span className="flex items-center gap-2 text-[12.5px] font-medium truncate">
              <IntegrationIcon kind="dcc" integrationId={inst.id} size={22} muted={inst.state === 'failed'} />
              {inst.state === 'failed' ? (
                <X className="w-3.5 h-3.5 text-[#ef4444] shrink-0 stroke-[2.5]" />
              ) : (
                <StatusDot state={inst.state} />
              )}
              <span className="truncate">{inst.label}</span>
            </span>
            <span className="font-mono text-[10.5px] text-[#8b8b93] shrink-0">{inst.proto}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ViewportWireframePreview() {
  return <div className="flex h-[140px] items-center justify-center rounded-[8px] border border-[#26262b] bg-[#111113] text-[12px] text-[#8b8b93]">
    暂无此调用的视口快照
  </div>;
}

// ============================================================================
// 3. System tray popover component
// ============================================================================

function TrayMiniWindow({
  lifecycleState,
  gatewayPort,
  agents,
  dccInstances,
  ecosystemItems,
  feedItems,
  onToggleAgent,
  onOpenMain,
  onSelectFeedItem,
  onCloseOverlay,
  isOverlay = false,
}) {
  const [miniTab, setMiniTab] = useState('route'); // 'agents' | 'instances' | 'skills' | 'route'
  const [probing, setProbing] = useState(false);
  const [miniSkillQuery, setMiniSkillQuery] = useState('');

  const connectedAgentCount = agents.filter((a) => a.connected).length;

  const triggerProbe = () => {
    setProbing(true);
    setTimeout(() => setProbing(false), 500);
  };

  return (
    <div className="w-[388px] h-[576px] bg-[#161618] border border-[#2b2b31] rounded-[16px] shadow-2xl flex flex-col overflow-hidden text-[#f4f4f5] select-none">
      {/* 1. Header: brand + refresh & settings icons */}
      <div className="h-[46px] px-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <DccMcpBrand size={18} showLabel={false} />
          <span className="text-[15px] font-semibold tracking-tight text-[#f4f4f5]">DCC Buddy</span>
        </div>
        <div className="flex items-center gap-2.5 text-[#a1a1aa]">
          <button
            title="刷新实例与心跳"
            onClick={triggerProbe}
            className="p-1 rounded hover:bg-[#232328] hover:text-[#f4f4f5] transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-[15px] h-[15px] ${probing ? 'animate-spin text-[#f4f4f5]' : ''}`} />
          </button>
          <button
            title="打开主窗口设置"
            onClick={() => onOpenMain('daemon')}
            className="p-1 rounded hover:bg-[#232328] hover:text-[#f4f4f5] transition-colors cursor-pointer"
          >
            <Settings className="w-[15px] h-[15px]" />
          </button>
          {isOverlay && onCloseOverlay && (
            <button
              title="收起悬浮窗"
              onClick={onCloseOverlay}
              className="p-1 rounded hover:bg-[#232328] hover:text-[#f4f4f5] transition-colors cursor-pointer"
            >
              <X className="w-[15px] h-[15px]" />
            </button>
          )}
        </div>
      </div>

      {/* 2. Four-segment pill navigation: Agents | Instances | Skills | Routes */}
      <div className="px-4 pb-2.5 shrink-0">
        <div className="grid grid-cols-4 gap-1 bg-[#131315] p-1 rounded-[10px] border border-[#222227]">
          {[
            { id: 'agents', label: `Agent ${connectedAgentCount}` },
            { id: 'instances', label: `实例 ${dccInstances.length}` },
            { id: 'skills', label: '技能 144' },
            { id: 'route', label: '路由' },
          ].map((tab) => {
            const active = miniTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setMiniTab(tab.id)}
                className={`h-[30px] rounded-[8px] text-[12.5px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#25252b] text-[#f4f4f5] font-medium border border-[#34343c]'
                    : 'text-[#9ca3af] hover:text-[#e4e4e7]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Switchable main content area */}
      <div className="flex-1 overflow-y-auto px-4 space-y-2.5 pb-2">
        {/* === TAB: Routes (default view) === */}
        {miniTab === 'route' && (
          <>
            {/* Recent gateway events */}
            <div className="px-0.5 py-0.5 flex items-center justify-between text-[12.5px]">
              <div className="flex items-center gap-2 text-[#a1a1aa]">
                <StatusDot state={lifecycleState} />
                <span>
                  最近 <strong className="text-[#f4f4f5] font-semibold">{feedItems.length}</strong> 条网关事件
                </span>
              </div>
              <button
                onClick={() => onOpenMain('topology')}
                className="text-[#a1a1aa] hover:text-[#f4f4f5] transition-colors cursor-pointer"
              >
                打开路由
              </button>
            </div>

            {/* Center hub Bezier routing card */}
            <CircularHubRoutingGraph
              compact
              lifecycleState={lifecycleState}
              gatewayPort={gatewayPort}
              onSelectNode={() => onOpenMain('topology')}
            />

            {/* Live execution trace feed card (two-line rows) */}
            <div className="bg-[#1c1c20] border border-[#28282d] rounded-[12px] divide-y divide-[#25252a] overflow-hidden">
              {feedItems.length === 0 && <p className="px-3.5 py-3 text-[12px] text-[#8b8b93]">暂无网关事件</p>}
              {feedItems.map((item) => (
                <div
                  key={item.id}
                  onClick={() => onSelectFeedItem(item)}
                  className="px-3.5 py-2.5 hover:bg-[#222227] transition-colors cursor-pointer space-y-1"
                >
                  {/* Row 1: Agent icon + name + dark command pill + timestamp */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-[18px] h-[18px] rounded-[5px] text-[9.5px] font-mono font-bold flex items-center justify-center shrink-0 border border-[#32323a]"
                        style={{ backgroundColor: item.badgeBg, color: item.badgeColor }}
                      >
                        {item.mark}
                      </span>
                      <span className="text-[12.5px] font-medium text-[#f4f4f5] shrink-0">{item.agent}</span>
                      <span className="px-2 py-0.5 rounded-[5px] bg-[#141417] border border-[#29292f] font-mono text-[11px] text-[#d4d4d8] truncate">
                        {item.pill}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-[#71717a] shrink-0">{item.time}</span>
                  </div>

                  {/* Row 2: arrow + target execution summary + latency/retry */}
                  <div className="flex items-center justify-between gap-2 text-[12px] pl-0.5">
                    <div className="flex items-center gap-1.5 min-w-0 truncate">
                      <span
                        className={`font-mono ${
                          item.state === 'running'
                            ? 'text-[#3b82f6]'
                            : item.state === 'failed'
                            ? 'text-[#ef4444]'
                            : 'text-[#71717a]'
                        }`}
                      >
                        →
                      </span>
                      <span
                        className={`truncate ${
                          item.state === 'failed'
                            ? 'text-[#fca5a5]'
                            : item.state === 'running'
                            ? 'text-[#d4d4d8]'
                            : 'text-[#9ca3af]'
                        }`}
                      >
                        {item.detail}
                      </span>
                    </div>

                    {item.state === 'failed' ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenMain('traces');
                        }}
                        className="text-[11px] text-[#f4f4f5] hover:underline shrink-0 cursor-pointer"
                      >
                        查看调用记录
                      </button>
                    ) : (
                      item.metrics && (
                        <span className="text-[11px] font-mono text-[#71717a] shrink-0">{item.metrics}</span>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* === TAB: Agent quick-toggle list === */}
        {miniTab === 'agents' && (
          <div className="bg-[#1c1c20] border border-[#28282d] rounded-[12px] divide-y divide-[#25252a]">
            {agents.slice(0, 7).map((ag) => (
              <div key={ag.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] font-medium text-[#f4f4f5]">{ag.name}</span>
                    <span className="px-1.5 py-0.2 rounded bg-[#141417] border border-[#2b2b32] font-mono text-[10px] text-[#a1a1aa]">
                      {ag.ingressShort}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#71717a] truncate mt-0.5">{ag.configPath}</div>
                </div>
                <MagpieToggle size="sm" checked={ag.connected} onChange={() => onToggleAgent(ag.id)} />
              </div>
            ))}
          </div>
        )}

        {/* === TAB: Instances (running DCC windows and protocols) === */}
        {miniTab === 'instances' && (
          <div className="bg-[#1c1c20] border border-[#28282d] rounded-[12px] divide-y divide-[#25252a]">
            {dccInstances.length === 0 ? (
              <div className="px-3.5 py-4 text-center text-[11.5px] text-[#71717a]">
                当前网关暂无在线 DCC 实例
              </div>
            ) : dccInstances.map((inst) => {
              const isErr = inst.status === 'error';
              const isBusy = inst.status === 'busy';
              return (
                <div key={inst.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <IntegrationIcon kind="dcc" integrationId={inst.iconId} size={22} muted={isErr} />
                      {isErr ? (
                        <X className="w-3.5 h-3.5 text-[#ef4444]" />
                      ) : (
                        <StatusDot state={isBusy ? 'running' : 'connected'} />
                      )}
                      <span className="text-[12.5px] font-medium text-[#f4f4f5]">{inst.windowTag}</span>
                      <span className="font-mono text-[11px] text-[#9ca3af] truncate">{inst.scene}</span>
                    </div>
                    <div className="text-[11px] font-mono text-[#71717a] mt-0.5">
                      {inst.protocol} · {inst.endpoint}
                    </div>
                  </div>
                  <span className="text-[11px] text-[#8b8b93] shrink-0">
                    {isErr ? '未响应' : isBusy || inst.lockedBy ? '占用中' : '空闲'}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* === TAB: Skills (on-demand CLI skill search) === */}
        {miniTab === 'skills' && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#71717a] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={miniSkillQuery}
                onChange={(e) => setMiniSkillQuery(e.target.value)}
                placeholder="检索 CLI 技能包 (共 144 项)..."
                className="w-full h-[30px] pl-8 pr-3 rounded-[8px] bg-[#1c1c20] border border-[#2b2b31] text-[12px] text-[#f4f4f5] placeholder-[#71717a] focus:outline-none"
              />
            </div>
            <div className="bg-[#1c1c20] border border-[#28282d] rounded-[12px] divide-y divide-[#25252a]">
              {ecosystemItems
                .filter(
                  (it) =>
                    !miniSkillQuery ||
                    it.name.toLowerCase().includes(miniSkillQuery.toLowerCase()) ||
                    it.cliPrefix.toLowerCase().includes(miniSkillQuery.toLowerCase())
                )
                .slice(0, 6)
                .map((it) => (
                  <div key={it.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[#e4e4e7] truncate">{it.name}</div>
                      <div className="text-[10.5px] font-mono text-[#71717a] truncate">{it.cliPrefix}</div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-[#141417] border border-[#29292f] text-[10px] text-[#a1a1aa] shrink-0">
                      {it.badge}
                    </span>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>

      {/* 4. Footer action bar: Open Main Window | Quit */}
      <div className="h-[40px] px-4 border-t border-[#232328] flex items-center justify-between text-[12.5px] shrink-0 bg-[#151517]">
        <span className="font-mono text-[11px] text-[#63636b]">127.0.0.1:{gatewayPort || '未配置'}</span>
        <div className="flex items-center gap-4">
          <button
            onClick={() => onOpenMain('agents')}
            className="text-[#a1a1aa] hover:text-[#f4f4f5] transition-colors cursor-pointer"
          >
            打开主窗口
          </button>
          <button
            onClick={() => (onCloseOverlay ? onCloseOverlay() : onOpenMain('agents'))}
            className="text-[#a1a1aa] hover:text-[#f4f4f5] transition-colors cursor-pointer"
          >
            退出
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 4. Top-level Gateway Center app (supports tray, main window, and docked preview modes)
// ============================================================================

export default function App() {
  const gatewayRuntime = useGatewayStore((state) => state.runtime);
  const gatewayRegistry = gatewayRuntime.sidecar.registry;
  const gatewayRegistryNeedsAttention = gatewayRuntime.health.reachable && !gatewayRuntime.health.verified;
  const gatewayUrl = useGatewayStore((state) => state.gatewayUrl);
  const gatewayRouteIsLocal = gatewayUrlMatchesLocalSidecar(gatewayUrl, gatewayRuntime.sidecar);
  const applyGatewayUrl = useGatewayStore((state) => state.setGatewayUrl);
  const resetGatewayRoute = useGatewayStore((state) => state.resetGatewayUrl);
  const gatewayConnectionError = useGatewayStore((state) => state.connectionError);
  const gatewayEvents = useGatewayStore((state) => state.events);
  const gatewayLogs = useGatewayStore((state) => state.logs);
  const refreshGateway = useGatewayStore((state) => state.refreshGateway);
  const refreshAgents = useGatewayStore((state) => state.refreshAgents);
  const connectGateway = useGatewayStore((state) => state.connectGateway);
  const setRuntime = useGatewayStore((state) => state.setRuntime);
  const setLog = useGatewayStore((state) => state.setLog);
  const startGateway = useGatewayStore((state) => state.startGateway);
  const stopGateway = useGatewayStore((state) => state.stopGateway);
  const restartGateway = useGatewayStore((state) => state.restartGateway);
  const buddySidecar = useBuddyStore((state) => state.sidecar);
  const buddySessions = useBuddyStore((state) => state.sessions);
  const buddyEvents = useBuddyStore((state) => state.recentEvents);
  const buddyTransport = useBuddyStore((state) => state.transport);
  const connectBuddy = useBuddyStore((state) => state.connectBuddy);
  const refreshBuddy = useBuddyStore((state) => state.refreshBuddy);
  const [gatewayUrlDraft, setGatewayUrlDraft] = useState(gatewayUrl);

  useEffect(() => {
    setGatewayUrlDraft(gatewayUrl);
  }, [gatewayUrl]);

  useEffect(() => {
    void refreshGateway();
    void refreshAgents();
    const refreshTimer = window.setInterval(() => {
      void refreshGateway();
    }, 5000);
    const statusListener = listen<GatewayRuntimeStatus | SidecarStatus>('gateway://status', ({ payload }) => setRuntime(payload));
    const logListener = listen<SidecarLog>('gateway://log', ({ payload }) => setLog(payload));
    return () => {
      window.clearInterval(refreshTimer);
      void statusListener.then((stop) => stop());
      void logListener.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const stopCalls = connectGateway();
    return stopCalls;
  }, [connectGateway, gatewayUrl]);

  useEffect(() => {
    const stopBuddy = connectBuddy();
    return stopBuddy;
  }, [connectBuddy]);

  // Window display mode: 'main' (main window) | 'tray' (standalone tray popover)
  const [windowMode, setWindowMode] = useState('main');
  // Overlay a floating tray preview in the bottom-right corner to inspect live sync
  const [floatingTrayOpen] = useState(false);

  // Main window sidebar routes: 'agents' | 'dcc' | 'artifacts' | 'topology' | 'daemon' | 'plugins' | 'traces'
  const [navigation, setNavigation] = useState({ active: 'agents', visitedDcc: false });
  const { active: activeNav, visitedDcc } = navigation;
  const setActiveNav = useCallback((active: string) => {
    setNavigation((state) => active === state.active ? state
      : { active, visitedDcc: state.visitedDcc || active === 'dcc' });
  }, []);
  const [cueMeshRequest, setCueMeshRequest] = useState<CueMeshRequest>();
  const [workspace, setWorkspace] = useState<WorkspaceLink>();
  const [quickPanelLocation, setQuickPanelLocation] = useState<{
    id: number;
    location: CueMeshOpenLocation;
  }>();
  const quickPanelLocationId = useRef(0);
  const handleQuickPanelLocationHandled = useCallback((id: number) => {
    setQuickPanelLocation((current) => current?.id === id ? undefined : current);
  }, []);
  const openDccInCueMesh = useCallback((id: string) => {
    setCueMeshRequest({ kind: 'instance', id });
    setActiveNav('agents');
  }, [setActiveNav]);
  const askAgentToSetUpDcc = useCallback((prompt: string) => {
    setCueMeshRequest({ kind: 'installation', prompt });
    setActiveNav('agents');
  }, [setActiveNav]);
  const isWorkspace = activeNav === 'agents' || activeNav === 'teams' || activeNav === 'dcc';
  const settingsRoutes = [
    { id: 'daemon', label: '服务网关' },
    { id: 'topology', label: '路由与拓扑' }, { id: 'traces', label: '调用日志' },
    { id: 'openapi', label: 'OpenAPI' },
  ];
  const isSettingsRoute = settingsRoutes.some(({ id }) => id === activeNav);
  const refreshCalls = useGatewayStore((state) => state.refreshCalls);
  useEffect(() => {
    if (activeNav !== 'traces') return;
    void refreshCalls();
    const timer = window.setInterval(() => void refreshCalls(), 4000);
    return () => window.clearInterval(timer);
  }, [activeNav, refreshCalls]);

  useEffect(() => {
    const unlisten = listen<string>('open-main-route', ({ payload }) => {
      setActiveNav(payload || 'agents');
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [setActiveNav]);

  useEffect(() => {
    let disposed = false;
    let retryTimer: number | undefined;
    let unlisten: (() => void) | undefined;
    const register = () => {
      void listen<unknown>(CUEMESH_OPEN_LOCATION_EVENT, ({ payload }) => {
        const location = parseCueMeshOpenLocation(payload);
        if (!location || disposed) return;
        setActiveNav('agents');
        setQuickPanelLocation({ id: ++quickPanelLocationId.current, location });
      }).then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      }).catch(() => {
        if (!disposed) retryTimer = window.setTimeout(register, 1000);
      });
    };
    register();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      unlisten?.();
    };
  }, [setActiveNav]);

  const [lifecycleState, setLifecycleState] = useState('stopped');

  useEffect(() => {
    if (gatewayRuntime.sidecar.state === 'failed') {
      setLifecycleState('failed');
      return;
    }
    if (gatewayRuntime.sidecar.state === 'starting') {
      setLifecycleState('running');
      return;
    }
    if (buddySessions.some((session) => session.status === 'failed')) {
      setLifecycleState('failed');
      return;
    }
    if (buddySessions.some((session) => ['capture', 'busy', 'search', 'connecting'].includes(session.status))) {
      setLifecycleState('running');
      return;
    }
    if (gatewayRuntime.health.verified) {
      const latest = gatewayEvents[0];
      setLifecycleState(latest?.status === 'failed' ? 'failed' : latest?.status === 'running' ? 'running' : 'connected');
    } else {
      setLifecycleState('stopped');
    }
  }, [buddySessions, gatewayEvents, gatewayRuntime]);

  // Core state (live instances and artifacts from gateway; plugin catalog from unified DCC Catalog)
  const liveGatewayInstances = useGatewayStore((state) => state.instances);
  const [agents, setAgents] = useState(INITIAL_AGENTS);
  const [unconnectedFolded, setUnconnectedFolded] = useState(false);

  const dccInstances = useMemo(
    () =>
      liveGatewayInstances.map((inst) => {
        const entry = resolveDccCatalogEntry(inst.dcc_app);
        const appLabel = entry?.shortName ?? entry?.name ?? inst.dcc_app;
        return {
          id: inst.instance_id,
          iconId: entry?.id ?? inst.dcc_app,
          shortTitle: inst.display_id ?? [appLabel, inst.version].filter(Boolean).join(' '),
          windowTag: inst.display_id ?? appLabel,
          scene: inst.scene_basename ?? inst.files?.[0] ?? '未打开场景',
          protocol: inst.protocol,
          endpoint: inst.instance_id,
          pid: inst.pid,
          lockedBy: inst.active_trace_id ?? null,
          bridgePkg: entry?.adapter ? `dcc-mcp-${entry.adapter}` : inst.dcc_app,
          path: inst.scene_path ?? inst.files?.[0] ?? '未绑定场景路径',
          status: inst.status,
          baseHealthy: inst.status !== 'error',
        };
      }),
    [liveGatewayInstances],
  );

  const ecosystemItems = useMemo(
    () =>
      DCC_CATALOG.products
        .filter((entry) => Boolean(entry.adapter || entry.bridgeSkill))
        .map((entry) => ({
          id: `catalog-${entry.id}`,
          tab: 'skills',
          iconId: entry.id,
          name: `${entry.id}/${entry.bridgeSkill ?? entry.adapter ?? entry.id}`,
          subSlug: entry.name,
          desc: `${entry.name} (${entry.protocol})`,
          badge: entry.protocol,
          cliPrefix: `dccmcp exec ${entry.adapter ?? entry.id}`,
          enabled: true,
          mark: entry.monogram,
          markBg: entry.bg,
          markColor: entry.fg,
        })),
    [],
  );

  const artifacts = useMemo(
    () =>
      gatewayEvents
        .filter((event) => Boolean(event.artifact))
        .map((event) => ({
          id: event.artifact!.id,
          name: event.artifact!.filename,
          spec: `${event.target.dcc_app} · ${event.skill_action}`,
          size: event.duration_ms ? `${event.duration_ms} ms` : '—',
          time: new Date(event.timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
          status: event.status,
          agent: event.agent.display_name,
          ingress: event.ingress.toUpperCase(),
          cliCmd: event.agent.raw_command ?? `${event.ingress} → ${event.skill_action}`,
          targetDcc: `${event.target.dcc_app}${event.target.scene_name ? ` · ${event.target.scene_name}` : ''}`,
          protocol: event.target.protocol,
          traceId: event.trace_id,
        })),
    [gatewayEvents],
  );

  const [pluginSearch, setPluginSearch] = useState('');

  // Inspector drawer and install guide modal
  const [inspectedAgentId, setInspectedAgentId] = useState(null);
  const [inspectedLineage, setInspectedLineage] = useState(null);
  const [selectedTopologyNode, setSelectedTopologyNode] = useState(null);

  const observedFeedItems = useMemo(() => {
    return gatewayEvents.slice(0, 8).map((event) => {
      const agent = event.agent ?? { id: 'unknown', display_name: 'Unknown Agent' };
      const target = event.target ?? { instance_id: 'unknown', dcc_app: 'DCC', protocol: 'cua_window' as const };
      return {
        id: event.request_id ?? event.trace_id,
        agent: agent.display_name,
        mark: agent.display_name.slice(0, 2).toUpperCase(),
        badgeBg: event.ingress === 'mcp' ? '#1f3850' : '#20252b',
        badgeColor: event.ingress === 'mcp' ? '#72d5ef' : '#d4d4d8',
        pill: `${event.ingress} · ${event.skill_action}`,
        time: new Date(event.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        state: event.status,
        detail: event.error?.message ?? `${target.dcc_app} · ${event.skill_action}`,
        metrics: event.duration_ms ? `${event.duration_ms} ms · ${target.protocol}` : target.protocol,
        cliCmd: agent.raw_command ?? `${event.ingress} → ${event.skill_action}`,
        targetDcc: `${target.dcc_app}${target.scene_name ? ` · ${target.scene_name}` : ''}`,
        protocol: target.protocol,
      };
    });
  }, [gatewayEvents]);
  const visibleFeedItems = observedFeedItems;

  const refreshObservedCalls = () => {
    void refreshGateway();
    void refreshCalls();
  };

  const toggleAgent = (id) => {
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, connected: !a.connected } : a)));
  };

  const updateAgentField = (id, field, val) => {
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, [field]: val } : a)));
  };

  const connectedAgents = useMemo(() => agents.filter((a) => a.connected), [agents]);
  const availableAgents = useMemo(() => agents.filter((a) => !a.connected), [agents]);
  const inspectedAgent = useMemo(
    () => agents.find((a) => a.id === inspectedAgentId) || null,
    [agents, inspectedAgentId]
  );

  const selectedTopologyEvents = useMemo(() => {
    if (!selectedTopologyNode) return gatewayEvents.slice(0, 6);
    return gatewayEvents
      .filter((event) => event.agent.id === selectedTopologyNode || event.target.instance_id === selectedTopologyNode)
      .slice(0, 6);
  }, [gatewayEvents, selectedTopologyNode]);

  const topologyNodeLabel = useMemo(() => {
    if (!selectedTopologyNode) return '全部路由';
    if (selectedTopologyNode === 'server') return 'DCCMCP Server';
    const matchedInstance = dccInstances.find((inst) => inst.id === selectedTopologyNode);
    if (matchedInstance) return matchedInstance.shortTitle;
    const matchedAgent = agents.find((agent) => agent.id === selectedTopologyNode);
    if (matchedAgent) return matchedAgent.name;
    const matchedEntry = resolveDccCatalogEntry(selectedTopologyNode);
    return matchedEntry?.name ?? selectedTopologyNode;
  }, [agents, dccInstances, selectedTopologyNode]);

  const navTitleMap = {
    agents: ['接入与使用', 'Agent 接入 (CLI & MCP)'],
    dcc: ['接入与使用', '软件与实例 (DCC Bridges)'],
    artifacts: ['接入与使用', '产物与血缘 (Artifacts)'],
    topology: ['调度与网关', '路由与拓扑'],
    daemon: ['调度与网关', '服务网关 (DCCMCP Server)'],
    openapi: ['调度与网关', 'OpenAPI 接口演示'],
    plugins: ['扩展与生态', '插件与市场'],
    traces: ['可观测', '调用链路与日志'],
  };

  return (
    <div
      className="h-screen w-full bg-[#171719] text-[#f4f4f5] flex flex-col overflow-hidden antialiased"
      style={{ fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif' }}
    >
            {/* ====================================================================
          MODE A: 独立系统托盘小窗口桌面预览模式 (1:1 复刻 Windows 11 右下角托盘场景)
         ==================================================================== */}
      {windowMode === 'tray' ? (
        <div className="flex-1 relative bg-[#0d0d0f] flex flex-col justify-between overflow-hidden">
          {/* Bottom-right floating tray popover */}
          <div className="flex-1 flex items-center justify-center sm:items-end sm:justify-end sm:pr-6 sm:pb-3">
            <TrayMiniWindow
              lifecycleState={lifecycleState}
              gatewayPort={gatewayRuntime.sidecar.port}
              agents={agents}
              dccInstances={dccInstances}
              ecosystemItems={ecosystemItems}
              feedItems={visibleFeedItems}
              onToggleAgent={toggleAgent}
              onOpenMain={(targetTab) => {
                setActiveNav(targetTab || 'agents');
                setWindowMode('main');
              }}
              onSelectFeedItem={(item) => setInspectedLineage(item)}
              onCloseOverlay={() => {}}
            />
          </div>

          {/* Simulated minimal system tray taskbar */}
          <div className="h-[42px] px-5 bg-[#121215] border-t border-[#222227] flex items-center justify-between text-[12px] text-[#a1a1aa] shrink-0">
            <div className="flex items-center gap-3 text-[11.5px] text-[#71717a]">
              <span>Blender 4.2 [char_rig.blend]</span>
              <span>·</span>
              <span>Terminal — codex</span>
            </div>
            <div className="flex items-center gap-3.5">
              <ChevronUp className="w-3.5 h-3.5 text-[#8b8b93]" />
              <button
                onClick={() => setWindowMode('main')}
                title="点击打开主窗口"
                className="px-2 py-0.5 rounded bg-[#24242a] border border-[#363640] text-[#f4f4f5] flex items-center gap-1.5 text-[11px] cursor-pointer"
              >
                <DccMcpBrand size={12} showLabel={false} />
                <span>DCC Buddy</span>
              </button>
              <Wifi className="w-3.5 h-3.5 text-[#a1a1aa]" />
              <Volume2 className="w-3.5 h-3.5 text-[#a1a1aa]" />
              <div className="text-right leading-tight font-mono text-[10.5px] text-[#d4d4d8]">
                <div>15:49</div>
                <div className="text-[#71717a]">2026/11/24</div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ====================================================================
            MODE B: Magpie 风格完整主窗口控制台 (含可选右下角托盘悬浮小窗)
           ==================================================================== */
        <div className="flex-1 flex min-h-0 bg-[#1b1b1e] relative">
          <aside aria-label="DCC Buddy 导航" className="flex w-14 shrink-0 select-none flex-col justify-between border-r border-[#29292e] bg-[#171719]">
            <div className="overflow-y-auto">
              {/* Header brand identity + minimize-to-tray button */}
              <div className="flex h-[46px] items-center justify-center">
                <DccMcpBrand size={17} showLabel={false} />
              </div>

              {/* Grouped sidebar navigation */}
              <div className="space-y-0.5 px-2.5 py-2">
                      {[
                        { id: 'agents', label: 'Agent 接入', icon: Cpu },
                        { id: 'teams', label: '多智能体套件', icon: Waypoints },
                        { id: 'dcc', label: '软件与实例', icon: Layers },
                        { id: 'plugins', label: '插件与市场', icon: Puzzle },
                        { id: 'artifacts', label: '产物', icon: Box },
                      ].map((item) => {
                        const Icon = item.icon;
                        const active = activeNav === item.id;
                        return (
                          <button
                            key={item.id}
                            title={item.label}
                            aria-label={item.label}
                            aria-current={active ? 'page' : undefined}
                            onClick={() => setActiveNav(item.id)}
                            className={`flex h-[31px] w-full cursor-pointer items-center justify-center rounded-[7px] transition-colors ${
                              active
                                ? 'bg-[#242429] text-[#f4f4f5] font-medium'
                                : 'text-[#9ca3af] hover:text-[#e4e4e7] hover:bg-[#1a1a1e]'
                            }`}
                          >
                            <Icon className="h-[14px] w-[14px]" strokeWidth={1.75} />
                          </button>
                        );
                      })}
              </div>
            </div>

            {/* Sidebar footer: resident Server + CLI Shim readiness */}
            <div className="p-2.5 border-t border-[#222227] space-y-1">
              <button
                onClick={() => setActiveNav('daemon')}
                title="网关设置"
                aria-label="网关设置"
                aria-current={isSettingsRoute ? 'page' : undefined}
                className={`flex h-[29px] w-full cursor-pointer items-center justify-center rounded-[6px] ${isSettingsRoute
                  ? 'bg-[#242429] text-[#f4f4f5]' : 'text-[#9ca3af] hover:bg-[#1a1a1e] hover:text-[#f4f4f5]'}`}
              >
                <Settings className="w-[14px] h-[14px]" />
              </button>
            </div>
          </aside>

          {/* Right primary content area */}
          <div className="flex-1 flex flex-col min-w-0 bg-[#1b1b1e]">
            {/* Main window top breadcrumb bar */}
            {activeNav !== 'agents' && activeNav !== 'teams' && <header className="h-[46px] px-7 border-b border-[#232328] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-[12.5px]">
                <span className="text-[#71717a]">{navTitleMap[activeNav]?.[0]}</span>
                <span className="text-[#52525b]">/</span>
                <span className="text-[#f4f4f5] font-medium">{navTitleMap[activeNav]?.[1]}</span>
              </div>

              <div className="flex items-center gap-2.5">
                {isSettingsRoute && <button
                  type="button"
                  onClick={() => setActiveNav('dcc')}
                  className="px-2.5 py-1 rounded-[6px] bg-[#202025] hover:bg-[#27272d] border border-[#2e2e35] text-[12px] text-[#e4e4e7] flex items-center gap-1.5 cursor-pointer"
                >
                  <Wrench className="w-3 h-3 text-[#a1a1aa]" />
                  <span>软件与实例</span>
                </button>}
              </div>
            </header>}
            {isSettingsRoute && <nav aria-label="网关设置分类" className="flex shrink-0 flex-wrap gap-1.5 border-b border-[#232328] px-7 py-2">
              {settingsRoutes.map(({ id, label }) => <button key={id} type="button" onClick={() => setActiveNav(id)}
                aria-current={activeNav === id ? 'page' : undefined}
                className={`rounded-md px-2.5 py-1.5 text-xs ${activeNav === id ? 'bg-[#28292e] text-[#f4f4f5]' : 'text-[#a1a1aa] hover:bg-[#242429]'}`}>
                {label}
              </button>)}
            </nav>}

            {/* Main scrollable content area */}
            <main className={isWorkspace ? 'flex min-h-0 flex-1 overflow-hidden' : 'flex-1 overflow-y-auto'}>
              <div className={isWorkspace ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'max-w-[940px] mx-auto px-8 py-6 pb-24'}>
                {/* ==========================================================
                    VIEW 1: Agent 接入 (解决 CLI vs MCP 双通道表述与自动注入检视)
                   ========================================================== */}
                <div className={activeNav === 'agents' ? 'flex min-h-0 min-w-0 flex-1' : 'hidden'}>
                  <PreviewGuard.Provider value={NativePreviewGuard}>
                    <AgentCanvasView
                      gatewayUrl={gatewayUrl}
                      gatewayReachable={gatewayRuntime.health.reachable}
                      gatewayVerified={gatewayRuntime.health.verified}
                      visible={activeNav === 'agents'}
                      cueMeshRequest={cueMeshRequest}
                      onWorkspaceChange={setWorkspace}
                      quickPanelLocation={quickPanelLocation}
                      onQuickPanelLocationHandled={handleQuickPanelLocationHandled}
                      onDesktopNavigate={setActiveNav}
                    />
                  </PreviewGuard.Provider>
                </div>
                {activeNav === 'teams' && <div className="flex min-h-0 min-w-0 flex-1">
                  <CueMeshKitWorkbench />
                </div>}
                {visitedDcc && <div className={activeNav === 'dcc' ? 'flex min-h-0 min-w-0 flex-1' : 'hidden'}>
                  <DccInventoryView visible={activeNav === 'dcc'} onOpenInCueMesh={openDccInCueMesh} onAskAgent={askAgentToSetUpDcc} />
                </div>}

                {activeNav === 'legacy-agents' && (
                  <div>
                    <p className="text-[12.5px] text-[#9ca3af] leading-relaxed">
                      开启「接入」后，<code className="font-mono text-[#e4e4e7]">dcc-mcp</code> 会自动将轻量 CLI 转发器（
                      <code className="font-mono text-[#e4e4e7]">dccmcp</code>）与按需加载的{' '}
                      <code className="font-mono text-[#e4e4e7]">SKILL.md</code> 或精简 MCP 元工具桥注入对应 Agent。所有无状态 CLI 短进程调用与 MCP 会话均统一经本地{' '}
                      <code className="font-mono text-[#e4e4e7]">DCCMCP Server</code> 路由并完整留痕。
                    </p>

                    <div className="mt-3.5 mb-3 flex items-center justify-between text-[12px] text-[#8b8b93]">
                      <span>
                        已自动装配 {connectedAgents.length} 个本机 Agent · 点击任意行可检视注入的 SKILL.md / PATH Shim 详情
                      </span>
                      <button
                        onClick={() => setActiveNav('topology')}
                        className="text-[#d4d4d8] hover:underline cursor-pointer"
                      >
                        查看 CLI + MCP 汇聚拓扑 ›
                      </button>
                    </div>

                    {/* Connected list */}
                    <div className="border-t border-[#242429] divide-y divide-[#242429]">
                      {connectedAgents.map((ag) => (
                        <div
                          key={ag.id}
                          onClick={() => setInspectedAgentId(ag.id)}
                          className="py-3.5 px-2.5 -mx-2.5 rounded-[8px] hover:bg-[#1c1c20] transition-colors flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 cursor-pointer"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div
                              className="w-[28px] h-[28px] rounded-[6px] border border-[#2f2f37] flex items-center justify-center text-[10.5px] font-mono font-semibold shrink-0"
                              style={{ backgroundColor: ag.markBg, color: ag.markColor }}
                            >
                              {ag.mark}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-[13.5px] font-medium text-[#f4f4f5]">{ag.name}</span>
                                <span className="font-mono text-[11.5px] text-[#71717a]">{ag.version}</span>
                                {ag.updateTo && (
                                  <span className="text-[11.5px] text-[#9ca3af]">↑ 更新到 {ag.updateTo}</span>
                                )}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#8b8b93] truncate">
                                <StatusDot
                                  state={
                                    ag.id === 'codex' && lifecycleState === 'running'
                                      ? 'running'
                                      : ag.id === 'claude-code' && lifecycleState === 'failed'
                                      ? 'failed'
                                      : 'connected'
                                  }
                                />
                                <span className="truncate">{ag.descConnected}</span>
                              </div>
                            </div>
                          </div>

                          {/* Right: channel selector + capability scope selector + toggle switch */}
                          <div className="flex items-center gap-2.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <div className="relative">
                              <select
                                value={ag.ingressMode}
                                onChange={(e) => updateAgentField(ag.id, 'ingressMode', e.target.value)}
                                className="appearance-none h-[28px] pl-2.5 pr-6 rounded-[6px] bg-[#202025] hover:bg-[#26262c] border border-[#2f2f36] text-[11.5px] text-[#e4e4e7] focus:outline-none cursor-pointer"
                              >
                                <option value="CLI + Skills (推荐)">CLI + Skills (推荐)</option>
                                <option value="MCP Bridge (元工具)">MCP Bridge (元工具)</option>
                                <option value="CLI + MCP 双通道">CLI + MCP 双通道</option>
                              </select>
                              <ChevronDown className="w-3 h-3 text-[#71717a] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                            </div>

                            <div className="relative hidden md:block">
                              <select
                                value={ag.scopeProfile}
                                onChange={(e) => updateAgentField(ag.id, 'scopeProfile', e.target.value)}
                                className="appearance-none h-[28px] pl-2.5 pr-6 rounded-[6px] bg-[#1c1c21] border border-[#2c2c33] text-[11.5px] text-[#a1a1aa] focus:outline-none cursor-pointer"
                              >
                                <option value="全部已启用插件 (10)">全部已启用插件 (10)</option>
                                <option value="仅 Blender + CUA">仅 Blender + CUA</option>
                                <option value="只读场景检视">只读场景检视</option>
                              </select>
                              <ChevronDown className="w-3 h-3 text-[#71717a] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                            </div>

                            <MagpieToggle checked={ag.connected} onChange={() => toggleAgent(ag.id)} />
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Collapsible section divider */}
                    <div className="py-3 flex items-center justify-center">
                      <button
                        onClick={() => setUnconnectedFolded(!unconnectedFolded)}
                        className="text-[12px] text-[#8b8b93] hover:text-[#f4f4f5] flex items-center gap-1 cursor-pointer"
                      >
                        <span>{unconnectedFolded ? `展开未接入 (${availableAgents.length})` : '收起'}</span>
                        {unconnectedFolded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
                      </button>
                    </div>

                    {/* Unconnected list */}
                    {!unconnectedFolded && availableAgents.length > 0 && (
                      <div>
                        <div className="text-[11.5px] text-[#63636b] mb-2">未接入</div>
                        <div className="border-t border-[#242429] divide-y divide-[#242429]">
                          {availableAgents.map((ag) => (
                            <div
                              key={ag.id}
                              onClick={() => setInspectedAgentId(ag.id)}
                              className="py-3 px-2.5 -mx-2.5 rounded-[8px] hover:bg-[#1c1c20] transition-colors flex items-center justify-between gap-4 cursor-pointer"
                            >
                              <div className="flex items-center gap-3.5 min-w-0">
                                <div className="w-[28px] h-[28px] rounded-[6px] bg-[#1e1e22] border border-[#2a2a30] flex items-center justify-center text-[10.5px] font-mono text-[#8b8b93] shrink-0">
                                  {ag.mark}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-[13.5px] font-medium text-[#d4d4d8]">{ag.name}</span>
                                    <span className="font-mono text-[11.5px] text-[#63636b]">{ag.version}</span>
                                  </div>
                                  <div className="mt-0.5 text-[12px] text-[#71717a] truncate">{ag.descUnconnected}</div>
                                </div>
                              </div>
                              <div className="flex items-center gap-3 shrink-0" onClick={(e) => e.stopPropagation()}>
                                <span className="px-2.5 py-1 rounded-[6px] bg-[#1c1c20] border border-[#292930] text-[11.5px] text-[#8b8b93]">
                                  {ag.ingressMode}
                                </span>
                                <MagpieToggle checked={ag.connected} onChange={() => toggleAgent(ag.id)} />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ==========================================================
                    VIEW 2: 插件与市场 (1:1 对齐用户提供的截图 2 & 3 设计结构)
                   ========================================================== */}
                {activeNav === 'plugins' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242429] pb-4">
                      <label className="relative w-full sm:max-w-[280px]">
                        <Search aria-hidden className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b8b93]" />
                        <input type="search" aria-label="搜索 Skill 市场" value={pluginSearch}
                          onChange={(event) => setPluginSearch(event.target.value)} placeholder="搜索 Skill 市场"
                          className="h-9 w-full rounded-md border border-[#303037] bg-[#1c1c20] pl-8 pr-3 text-xs text-[#f4f4f5]" />
                      </label>
                      <button type="button" onClick={() => {
                        setCueMeshRequest({ kind: 'extensions' });
                        setActiveNav('agents');
                      }} className="rounded-md border border-[#303037] px-3 py-2 text-xs text-[#e4e4e7] hover:bg-[#26262c]">配置 Agent 插件</button>
                    </div>
                    <SkillMarketplaceView search={pluginSearch} onGenerate={() => {
                      setCueMeshRequest({ kind: 'skill' });
                      setActiveNav('agents');
                    }} />
                  </div>
                )}

                {/* ==========================================================
                    VIEW 3: 路由与拓扑 (完整展示 CLI Shim + MCP -> DCCMCP Server -> 原生 DCC)
                   ========================================================== */}
                {activeNav === 'topology' && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-[15px] font-medium text-[#f4f4f5]">
                          双入口同核拓扑（CLI Shim & MCP Bridge → DCCMCP Server → 原生软件连接器）
                        </h2>
                        <p className="text-[12px] text-[#8b8b93] mt-0.5">
                          终端内的短生命周期命令 <code className="font-mono text-[#d4d4d8]">dccmcp exec</code> 通过父进程嗅探与环境变量携带会话身份，与长连接 MCP 统一汇聚至本地 Server 进行多窗口锁调度与审计留痕。
                        </p>
                      </div>
                    </div>

                    <CircularHubRoutingGraph
                      lifecycleState={lifecycleState}
                      gatewayPort={gatewayRuntime.sidecar.port}
                      onSelectNode={(nodeId) => setSelectedTopologyNode(nodeId)}
                    />
                    <p className="text-[11px] text-[#8b8b93]">拓扑示意图；节点和软件名称不表示当前已连接。</p>

                    <section className="grid grid-cols-1 gap-3 lg:grid-cols-[1.15fr_0.85fr]">
                      <div className="rounded-[10px] border border-[#303037] bg-[#202023] p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#8a9aa0]">ROUTE INSPECTOR</div>
                            <h3 className="mt-1 text-[14px] font-medium text-[#f4f4f5]">{topologyNodeLabel}</h3>
                            <p className="mt-1 text-[11px] text-[#9b9ba2]">点击左侧 Agent、中心网关或右侧 DCC 实例查看真实事件关联。</p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button type="button" onClick={() => void refreshGateway()} className="rounded-[6px] border border-[#3b3b43] px-2 py-1 text-[10px] text-[#c4d8dc] hover:bg-[#29292e]">刷新</button>
                            <button type="button" onClick={() => setActiveNav('traces')} className="rounded-[6px] bg-[#e4e4e7] px-2 py-1 text-[10px] font-medium text-[#1b1b1e] hover:bg-white">查看日志</button>
                          </div>
                        </div>
                        <div className="mt-4 grid grid-cols-3 gap-2">
                          <div className="rounded-[7px] border border-[#35353c] bg-[#252529] px-3 py-2"><div className="text-[10px] text-[#8b9a9f]">事件</div><div className="mt-1 font-mono text-[17px] text-[#f4f4f5]">{selectedTopologyEvents.length}</div></div>
                          <div className="rounded-[7px] border border-[#35353c] bg-[#252529] px-3 py-2"><div className="text-[10px] text-[#8b9a9f]">入口</div><div className="mt-1 font-mono text-[17px] text-[#c7eef2]">{selectedTopologyEvents.filter((event) => event.ingress === 'mcp').length ? 'MCP' : 'CLI'}</div></div>
                          <div className="rounded-[7px] border border-[#35353c] bg-[#252529] px-3 py-2"><div className="text-[10px] text-[#8b9a9f]">状态</div><div className="mt-1 flex items-center gap-1.5 text-[12px] text-[#a8e59b]"><StatusDot state={lifecycleState} />{lifecycleState}</div></div>
                        </div>
                      </div>
                      <div className="rounded-[10px] border border-[#303037] bg-[#202023] p-4">
                        <div className="flex items-center justify-between"><h3 className="text-[13px] font-medium text-[#f4f4f5]">最近路由</h3><span className="font-mono text-[10px] text-[#808b90]">trace → target</span></div>
                        <div className="mt-2 divide-y divide-[#303037]">
                          {selectedTopologyEvents.length ? selectedTopologyEvents.slice(0, 4).map((event) => (
                            <button type="button" key={event.trace_id} onClick={() => { setInspectedLineage({ ...event, name: event.skill_action, pill: `${event.ingress} · ${event.skill_action}`, cliCmd: event.agent.raw_command ?? `${event.ingress} → ${event.skill_action}`, agent: event.agent.display_name, protocol: event.target.protocol, state: event.status, metrics: event.duration_ms ? `${event.duration_ms} ms` : event.target.protocol, time: new Date(event.timestamp).toLocaleTimeString() }); }} className="flex w-full items-center gap-2 py-2 text-left hover:bg-[#27272c]">
                              <StatusDot state={event.status} /><span className="min-w-0 flex-1 truncate text-[11px] text-[#d8d8dc]">{event.skill_action}</span><span className="font-mono text-[10px] text-[#7f8c91]">{event.trace_id}</span>
                            </button>
                          )) : <div className="py-4 text-[11px] text-[#85858d]">暂无网关事件，连接 DCC-MCP Server 后会在这里显示。</div>}
                        </div>
                      </div>
                    </section>

                    {/* Three-column connection mechanism comparison cards */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12px]">
                      <div className="p-3.5 rounded-[8px] bg-[#1a1a1e] border border-[#26262c] space-y-1">
                        <div className="font-medium text-[#f4f4f5]">1. Agent 侧调用入口</div>
                        <div className="text-[#8b8b93] leading-relaxed">
                          主流 Agent 优先走 <code className="font-mono text-[#d4d4d8]">SKILL.md + dccmcp CLI</code> 按需加载工具；仅支持 MCP 的客户端走 3 元工具桥，彻底避免数百个 DCC API 塞爆上下文。
                        </div>
                      </div>
                      <div className="p-3.5 rounded-[8px] bg-[#1a1a1e] border border-[#26262c] space-y-1">
                        <div className="font-medium text-[#f4f4f5]">2. DCCMCP Server 统一留痕</div>
                        <div className="text-[#8b8b93] leading-relaxed">
                          监听 <code className="font-mono text-[#d4d4d8]">{gatewayRuntime.sidecar.host}:{gatewayRuntime.sidecar.port || '未配置'}</code> 与 Unix Socket，为每次 CLI 调用生成唯一 TraceID，维护多窗口 PID 互斥锁并防止并发写坏工程文件。
                        </div>
                      </div>
                      <div className="p-3.5 rounded-[8px] bg-[#1a1a1e] border border-[#26262c] space-y-1">
                        <div className="font-medium text-[#f4f4f5]">3. 非 MCP 软件私有适配</div>
                        <div className="text-[#8b8b93] leading-relaxed">
                          向下按软件原生能力自动选择 Python Socket、Maya CommandPort、UE WebSocket 或免插件 <code className="font-mono text-[#d4d4d8]">dcc-cua</code> 窗口级控制。
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ==========================================================
                    VIEW 4: 软件与实例 (多窗口原生桥接状态与 PID 锁)
                   ========================================================== */}
                {activeNav === 'legacy-dcc' && (
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <p className="text-[12.5px] text-[#8b8b93]">
                        当前已握手的本机创作软件窗口实例。同一软件打开多个场景时按独立窗口句柄/端口精准隔离路由。
                      </p>
                      <button
                        onClick={() => setActiveNav('dcc')}
                        className="px-3 py-1.5 rounded-[6px] bg-[#f4f4f5] text-[#141416] text-[12px] font-medium cursor-pointer"
                      >
                        查看软件与实例
                      </button>
                    </div>

                    <div className="border-t border-[#242429] divide-y divide-[#242429]">
                      {dccInstances.length === 0 ? (
                        <div className="py-6 text-center text-[12px] text-[#71717a]">
                          当前网关暂无在线 DCC 实例。启动 DCC 并加载 Bridge 后会自动显示在此处。
                        </div>
                      ) : dccInstances.map((inst) => {
                        const isFailedInst = inst.status === 'error';
                        const isRunningInst = inst.status === 'busy';
                        return (
                          <div key={inst.id} className="py-3.5 flex items-center justify-between gap-4">
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <IntegrationIcon kind="dcc" integrationId={inst.iconId} size={26} muted={isFailedInst} />
                                {isFailedInst ? (
                                  <X className="w-3.5 h-3.5 text-[#ef4444]" />
                                ) : (
                                  <StatusDot state={isRunningInst ? 'running' : 'connected'} />
                                )}
                                <span className="text-[13.5px] font-medium text-[#f4f4f5]">
                                  {inst.shortTitle} ({inst.windowTag})
                                </span>
                                <span className="px-2 py-0.5 rounded bg-[#202025] border border-[#2d2d34] font-mono text-[11px] text-[#d4d4d8]">
                                  {inst.protocol}
                                </span>
                                <span className="font-mono text-[11.5px] text-[#71717a]">
                                  {inst.endpoint} · PID {inst.pid}
                                </span>
                              </div>
                              <div className="text-[12px] font-mono text-[#8b8b93] truncate">
                                场景: {inst.path} · 桥接包: {inst.bridgePkg}
                              </div>
                            </div>

                            <div className="shrink-0 flex items-center gap-2">
                              {isFailedInst ? (
                                <button
                                  onClick={() => void refreshGateway()}
                                  className="px-2.5 py-1 rounded-[6px] bg-[#2a191b] border border-[#7f1d1d] text-[11.5px] text-[#fca5a5] cursor-pointer"
                                >
                                  刷新状态
                                </button>
                              ) : (
                                <span className="px-2.5 py-1 rounded-[6px] bg-[#1e1e23] border border-[#2c2c33] font-mono text-[11px] text-[#a1a1aa]">
                                  --instance {inst.id}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ==========================================================
                    VIEW 5: 产物 (Artifacts) — 反向血缘溯源与 CLI 一键重放
                   ========================================================== */}
                {activeNav === 'artifacts' && (
                  <div className="space-y-4">
                    <p className="text-[12.5px] text-[#8b8b93]">
                      所有经 CLI 或 MCP 导出的模型、贴图与渲染帧均自动关联当时的调用命令行与目标 DCC 窗口快照，点击任意产物可检视完整血缘。
                    </p>

                    <div className="border-t border-[#242429] divide-y divide-[#242429]">
                      {artifacts.map((art) => (
                        <div
                          key={art.id}
                          onClick={() => setInspectedLineage(art)}
                          className="py-3.5 px-2.5 -mx-2.5 rounded-[8px] hover:bg-[#1c1c20] flex items-center justify-between gap-4 cursor-pointer transition-colors"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <StatusDot state="completed" />
                              <span className="text-[13.5px] font-mono font-medium text-[#f4f4f5]">{art.name}</span>
                              <span className="text-[11.5px] text-[#71717a]">{art.size}</span>
                            </div>
                            <div className="text-[12px] text-[#8b8b93] truncate">
                              {art.spec} · 由 <strong className="text-[#d4d4d8] font-normal">{art.agent}</strong> ({art.ingress}) 经{' '}
                              {art.targetDcc} 生成
                            </div>
                          </div>
                          <div className="text-right shrink-0 font-mono text-[11.5px] text-[#71717a]">
                            <div>{art.time}</div>
                            <div>{art.traceId}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* ==========================================================
                    VIEW 6: 可观测 / 调用链路与日志 (统一记录 CLI 短命令与 MCP 会话)
                   ========================================================== */}
                {activeNav === 'traces' && (
                  <div className="space-y-5">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-[14.5px] font-medium text-[#f4f4f5]">
                          网关调用记录
                        </h2>
                        <p className="text-[12px] text-[#8b8b93] mt-0.5">
                          最近的工具调用、目标实例和执行结果。
                        </p>
                      </div>
                      {lifecycleState === 'failed' && (
                        <button
                          onClick={refreshObservedCalls}
                          className="px-3 py-1.5 rounded-[6px] bg-[#f4f4f5] text-[#141416] text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>刷新调用记录</span>
                        </button>
                      )}
                    </div>

                    <div className="bg-[#121214] border border-[#242429] rounded-[10px] divide-y divide-[#1e1e23]">
                      {!observedFeedItems.length && <p className="p-4 text-[12px] text-[#8b8b93]">暂无网关调用记录</p>}
                      {observedFeedItems.map((item) => (
                        <div
                          key={item.id}
                          onClick={() => setInspectedLineage(item)}
                          className="p-3.5 hover:bg-[#19191d] transition-colors cursor-pointer space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-[12.5px]">
                            <div className="flex items-center gap-2">
                              <StatusDot state={item.state} />
                              <span className="font-medium text-[#f4f4f5]">{item.agent}</span>
                              <span className="px-2 py-0.5 rounded bg-[#1d1d22] border border-[#2c2c33] font-mono text-[11px] text-[#d4d4d8]">
                                {item.pill}
                              </span>
                              <span className="font-mono text-[11px] text-[#71717a]">{item.protocol}</span>
                            </div>
                            <span className="font-mono text-[11.5px] text-[#8b8b93]">
                              {item.metrics} · {item.time}
                            </span>
                          </div>
                          <div className="font-mono text-[11.5px] text-[#9ca3af] bg-[#0e0e10] px-2.5 py-1.5 rounded border border-[#202025] truncate">
                            $ {item.cliCmd}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="p-4 rounded-[10px] bg-[#121214] border border-[#242429] space-y-2">
                        <div className="text-[12px] font-medium text-[#d4d4d8]">DCC Buddy 实时状态时间线</div>
                        <ObservabilityView events={gatewayEvents} buddyEvents={buddyEvents} buddySessions={buddySessions}
                          workspace={workspace} onReview={(request) => {
                            if (request.scope !== workspace?.scope) return;
                            setCueMeshRequest(request);
                            setActiveNav('agents');
                          }} />
                      </div>
                      <div className="p-4 rounded-[10px] bg-[#121214] border border-[#242429] space-y-2 font-mono text-[11.5px]">
                        <div className="text-[12px] font-sans font-medium text-[#d4d4d8]">DCCMCP Server 实时守护日志</div>
                        <div className="space-y-1.5 text-[#9ca3af]">
                          {gatewayLogs.length > 0 ? gatewayLogs.slice(-6).map((log, index) => (
                            <div key={`${log.timestamp}-${index}`} className="truncate">
                              [{log.timestamp}] {log.stream.toUpperCase()} {log.message}
                            </div>
                          )) : (
                            <>
                              <div>[15:49:40] INFO ingress.cli: waiting for gateway events</div>
                              <div>[15:49:41] INFO router: local gateway log stream is empty</div>
                              <div className="text-[#71717a]">启动或连接 DCCMCP Server 后，sidecar stdout/stderr 会实时出现在这里</div>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ==========================================================
                    VIEW 7: 服务网关 (DCCMCP Server & CLI Shim 系统级配置)
                   ========================================================== */}
                {activeNav === 'daemon' && (
                  <div className="space-y-4">
                    <DesktopUpdateCard />
                    <RuntimeUpdateCard />
                    <ComponentVersionsCard />
                    <section className="rounded-[8px] border border-[#2b2b31] bg-[#18181b] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-[12px] font-medium text-[#f4f4f5]">DCC Buddy 状态守护 (agent-buddy-daemon)</div>
                          <div className="mt-0.5 font-mono text-[10px] text-[#8e8e93]">
                            {buddySidecar.state} · mode={buddySidecar.mode} · stream={buddyTransport}
                            {buddySidecar.pid ? ` · PID ${buddySidecar.pid}` : ''}
                            {buddySidecar.http_addr ? ` · ${buddySidecar.http_addr}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void refreshBuddy()}
                          className="rounded border border-[#35353b] px-2 py-1 text-[10px] text-[#a1a1aa] hover:text-[#f4f4f5]"
                        >
                          刷新 Buddy
                        </button>
                      </div>
                      {buddySidecar.last_error && (
                        <p className="mt-2 text-[10px] text-[#fca5a5]">{buddySidecar.last_error}</p>
                      )}
                      {buddySessions.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {buddySessions.map((session) => (
                            <span
                              key={session.session}
                              className="inline-flex items-center gap-1.5 rounded border border-[#2c2c34] bg-[#121215] px-2 py-1 font-mono text-[10px] text-[#e4e4e7]"
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: BUDDY_ROLE_COLORS[session.role] }}
                              />
                              <span>{BUDDY_ROLE_LABELS[session.role]}</span>
                              <span className="text-[#8e8e93]">{session.label}</span>
                              <span className="text-[#b7e5ef]">{session.status}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </section>
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void applyGatewayUrl(gatewayUrlDraft);
                      }}
                      className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[#2b2b31] bg-[#18181b] px-3 py-2.5"
                    >
                      <label htmlFor="gateway-route-url" className="text-[11px] text-[#a1a1aa]">当前网关路由</label>
                      <input
                        id="gateway-route-url"
                        value={gatewayUrlDraft}
                        onChange={(event) => setGatewayUrlDraft(event.target.value)}
                        spellCheck={false}
                        className="min-w-[260px] flex-1 rounded border border-[#35353b] bg-[#111113] px-2 py-1.5 font-mono text-[11px] text-[#e4e4e7] outline-none focus:border-[#557b84]"
                      />
                      <span className="rounded border border-[#65452b] bg-[#241e18] px-2 py-1 font-mono text-[9px] text-[#e0b77f]">
                        {gatewayRouteIsLocal ? 'LOCAL SIDECAR' : 'EXPLICIT EXTERNAL'}
                      </span>
                      <button type="submit" className="rounded border border-[#35506b] px-2 py-1 text-[10px] text-[#93c5fd] hover:bg-[#172231]">应用路由</button>
                      <button type="button" onClick={() => void resetGatewayRoute()} className="rounded border border-[#35353b] px-2 py-1 text-[10px] text-[#a1a1aa] hover:text-[#f4f4f5]">恢复本地</button>
                    </form>
                    {gatewayConnectionError && <p role="alert" className="rounded-[7px] border border-[#5b3d23] bg-[#241e18] px-3 py-2 text-[10px] text-[#f0c38a]">{gatewayConnectionError}</p>}
                    {gatewayRouteIsLocal && gatewayRuntime.sidecar.state === 'failed' && gatewayRuntime.sidecar.last_error
                      && <p role="alert" className="rounded-[7px] border border-[#5b3d23] bg-[#241e18] px-3 py-2 text-[10px] text-[#f0c38a]">
                        本机网关启动失败：{gatewayRuntime.sidecar.last_error}
                      </p>}
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-[#2b2b31] bg-[#18181b] px-3 py-2.5">
                      <div className="flex items-center gap-2 text-[12px] text-[#d4d4d8]">
                        <StatusDot state={gatewayRuntime.sidecar.state === 'starting' ? 'running' : gatewayRuntime.sidecar.state === 'failed' || gatewayRegistryNeedsAttention ? 'failed' : gatewayRuntime.health.verified ? 'connected' : 'completed'} />
                        <span>{gatewayRuntime.sidecar.state} · <span className="font-mono">{gatewayUrl}</span> · {gatewayRuntime.health.verified ? '共享注册表已核验' : gatewayRuntime.health.reachable ? '外部数据，目录未核验' : 'gateway offline'}</span>
                        {gatewayRouteIsLocal && gatewayRuntime.sidecar.pid && <span className="font-mono text-[10px] text-[#71717a]">local PID {gatewayRuntime.sidecar.pid}</span>}
                        {!gatewayRuntime.sidecar.pid && gatewayRuntime.health.pid && <span className="font-mono text-[10px] text-[#71717a]">reported PID {gatewayRuntime.health.pid}</span>}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button type="button" onClick={() => void refreshGateway()} className="rounded border border-[#35353b] px-2 py-1 text-[10px] text-[#a1a1aa] hover:text-[#f4f4f5]">刷新</button>
                        <button type="button" onClick={() => void startGateway()} className="rounded border border-[#285635] px-2 py-1 text-[10px] text-[#86efac] hover:bg-[#15271c]">启动</button>
                        <button type="button" onClick={() => void restartGateway()} className="rounded border border-[#35506b] px-2 py-1 text-[10px] text-[#93c5fd] hover:bg-[#172231]">重启</button>
                        <button type="button" onClick={() => void stopGateway()} className="rounded border border-[#5b2d31] px-2 py-1 text-[10px] text-[#fca5a5] hover:bg-[#2a191b]">停止</button>
                      </div>
                    </div>
                    {gatewayRuntime.health.reachable && (
                      <div className={`rounded-[8px] border px-3.5 py-3 ${gatewayRuntime.health.verified ? 'border-[#2b4434] bg-[#17251a]' : 'border-[#65452b] bg-[#241e18]'}`}>
                        <div className={`flex items-center gap-2 text-[12px] font-medium ${gatewayRuntime.health.verified ? 'text-[#bce8c3]' : 'text-[#f0c38a]'}`}>
                          {gatewayRuntime.health.verified ? <Check size={14} /> : <AlertCircle size={14} />}
                          {gatewayRuntime.health.verified ? '网关实例与注册目录已核验' : gatewayRouteIsLocal ? gatewayRegistry.state === 'mismatch' ? '外部网关可用，但注册目录不一致' : '外部网关可用，但注册身份未知' : '显式外部网关可用，本地注册目录核验不适用'}
                        </div>
                        <p className={`mt-1.5 text-[11px] leading-relaxed ${gatewayRuntime.health.verified ? 'text-[#86aa8d]' : 'text-[#c3a47c]'}`}>{gatewayRouteIsLocal ? gatewayRegistry.message : '当前请求直接发往上述外部 URL。实例和调用会标注为 external_unverified，不会与本地共享注册表合并。'}</p>
                        <div className="mt-2 grid gap-1 font-mono text-[10px] text-[#8c8c94] md:grid-cols-2">
                          <span>{gatewayRouteIsLocal ? `registry: ${gatewayRegistry.configured_dir ?? 'unknown'}` : 'route: explicit external; local registry verification not applied'}</span>
                          <span>{gatewayRouteIsLocal ? `instance: ${gatewayRegistry.reported_instance_id ?? 'not exposed'}` : `source: ${gatewayUrl}`}</span>
                        </div>
                        {gatewayRegistryNeedsAttention && (
                          <p className="mt-2 text-[10px] leading-relaxed text-[#9a8064]">外部端点保持可用，但 Desktop 不会把它的实例或调用冒充当前注册目录的数据。核对网关的 --registry-dir 后显式设置 DCC_MCP_REGISTRY_DIR 并重启 Desktop；也可通过 External Console 的 gateway 参数连接已确认的外部路由。Desktop 不会终止、覆盖或接管该网关。</p>
                        )}
                      </div>
                    )}
                    <p className="text-[12.5px] text-[#8b8b93]">
                      本地常驻网关服务负责把无状态的 CLI 命令与 MCP 请求归一化为有状态的实例队列与可观测记录。
                    </p>
                    <div className="border-t border-[#242429] divide-y divide-[#242429] text-[13px]">
                      <div className="py-3.5 flex items-center justify-between">
                        <div>
                          <div className="text-[#f4f4f5] font-medium">DCCMCP Server 本地监听端点</div>
                          <div className="text-[12px] text-[#8b8b93]">同时接收 HTTP REST、Unix Domain Socket 与 MCP SSE 转发</div>
                        </div>
                        <span className="font-mono text-[12px] text-[#e4e4e7]">{gatewayRuntime.sidecar.host}:{gatewayRuntime.sidecar.port || '未配置'}</span>
                      </div>
                      <div className="py-3.5 flex items-center justify-between">
                        <div>
                          <div className="text-[#f4f4f5] font-medium">全局 CLI 转发器软链 (PATH Shim)</div>
                          <div className="text-[12px] text-[#8b8b93]">供 Claude Code / Codex / OpenCode 在任意工作目录直接调用</div>
                        </div>
                        <span className="font-mono text-[12px] text-[#a1a1aa]">~/.local/bin/dccmcp (已就绪)</span>
                      </div>
                      <div className="py-3.5 flex items-center justify-between">
                        <div>
                          <div className="text-[#f4f4f5] font-medium">CLI 父进程自动识别 (Parent-PID Sniffing)</div>
                          <div className="text-[12px] text-[#8b8b93]">即使未注入环境变量，也能识别调用源属于 Codex、Claude 还是手动终端</div>
                        </div>
                        <MagpieToggle checked onChange={() => {}} />
                      </div>
                    </div>
                  </div>
                )}

                {activeNav === 'openapi' && <OpenApiExplorerView baseUrl={gatewayUrl} />}
              </div>
            </main>
          </div>

          {/* Bottom-right live-synced floating tray preview */}
          {floatingTrayOpen && (
            <div className="hidden xl:block fixed right-5 bottom-4 z-30">
              <TrayMiniWindow
                isOverlay
                lifecycleState={lifecycleState}
                gatewayPort={gatewayRuntime.sidecar.port}
                agents={agents}
                dccInstances={dccInstances}
                ecosystemItems={ecosystemItems}
                feedItems={visibleFeedItems}
                onToggleAgent={toggleAgent}
                onOpenMain={(targetTab) => setActiveNav(targetTab || 'topology')}
                onSelectFeedItem={(item) => setInspectedLineage(item)}
                onCloseOverlay={() => {}}
              />
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          抽屉 1: Agent 自动化注入详情检视 (查看注入的 SKILL.md / CLI Shim / MCP JSON)
         ==================================================================== */}
      {inspectedAgent && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex justify-end"
          onClick={() => setInspectedAgentId(null)}
        >
          <div
            className="w-full max-w-[440px] bg-[#161619] border-l border-[#292930] h-full p-6 flex flex-col justify-between overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-[11px] font-mono text-[#71717a]">AUTO-PROVISIONING INSPECTOR</div>
                  <h3 className="text-[16px] font-semibold text-[#f4f4f5] mt-1">
                    {inspectedAgent.name} 自动化连接明细
                  </h3>
                </div>
                <button
                  onClick={() => setInspectedAgentId(null)}
                  className="p-1 text-[#71717a] hover:text-[#f4f4f5] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2 text-[12px]">
                <div className="text-[#8b8b93]">当前接入方式</div>
                <div className="px-3 py-2 rounded-[6px] bg-[#111113] border border-[#25252b] font-mono text-[#e4e4e7]">
                  {inspectedAgent.ingressMode}
                </div>
              </div>

              <div className="space-y-2 text-[12px]">
                <div className="text-[#8b8b93]">自动写入的宿主路径</div>
                <div className="px-3 py-2 rounded-[6px] bg-[#111113] border border-[#25252b] font-mono text-[11.5px] text-[#a1a1aa] break-all">
                  {inspectedAgent.configPath}
                </div>
              </div>

              <div className="space-y-2 text-[12px]">
                <div className="text-[#8b8b93]">
                  {inspectedAgent.ingressMode.includes('CLI')
                    ? '注入的按需引导 SKILL.md 预览（不撑爆上下文）'
                    : '注入的精简 MCP 元工具配置预览'}
                </div>
                <pre className="p-3 rounded-[6px] bg-[#111113] border border-[#25252b] font-mono text-[11px] text-[#a1a1aa] overflow-x-auto leading-relaxed">
                  {inspectedAgent.ingressMode.includes('CLI')
                    ? `---
name: dcc-mcp
description: Control Blender, Maya, UE5 & CUA windows
---
1. Discover live DCC windows:
   \`dccmcp instances --json\`
2. Inspect domain skill on-demand:
   \`dccmcp skill help blender\`
3. Execute deterministic action (logged by daemon):
   \`dccmcp exec <app> <action> --instance <id>\``
                    : `{
  "mcpServers": {
    "dccmcp": {
      "command": "dccmcp",
      "args": ["mcp-shim", "--meta-only"],
      "env": { "DCCMCP_CLIENT": "${inspectedAgent.id}" }
    }
  }
}`}
                </pre>
              </div>
            </div>

            <div className="pt-4 border-t border-[#25252b] flex items-center justify-between">
              <span className="text-[12px] text-[#8b8b93]">关闭开关将无损回滚原配置</span>
              <MagpieToggle
                checked={inspectedAgent.connected}
                onChange={() => toggleAgent(inspectedAgent.id)}
              />
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          抽屉 2: 反向血缘与 CLI 命令重放检视器 (Artifact / Feed Item -> Server -> DCC)
         ==================================================================== */}
      {inspectedLineage && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex justify-end"
          onClick={() => setInspectedLineage(null)}
        >
          <div
            className="w-full max-w-[440px] bg-[#161619] border-l border-[#292930] h-full p-6 flex flex-col justify-between overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-[11px] font-mono text-[#71717a]">EXECUTION & LINEAGE RECORD</div>
                  <h3 className="text-[15px] font-semibold text-[#f4f4f5] mt-1">
                    {inspectedLineage.name || inspectedLineage.pill}
                  </h3>
                </div>
                <button
                  onClick={() => setInspectedLineage(null)}
                  className="p-1 text-[#71717a] hover:text-[#f4f4f5] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ViewportWireframePreview />

              <div className="p-3 rounded-[8px] bg-[#111113] border border-[#25252b] space-y-2 text-[12px]">
                <div className="flex justify-between">
                  <span className="text-[#71717a]">触发 Agent</span>
                  <span className="font-mono text-[#f4f4f5]">{inspectedLineage.agent}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#71717a]">网关守护中心</span>
                  <span className="font-mono text-[#d4d4d8]">{gatewayUrl}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#71717a]">目标软件与协议</span>
                  <span className="font-mono text-[#d4d4d8]">{inspectedLineage.protocol}</span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] text-[#8b8b93]">完整记录的 CLI / Shim 命令（支持一键复现）</div>
                <pre className="p-3 rounded-[6px] bg-[#111113] border border-[#25252b] font-mono text-[11px] text-[#e4e4e7] whitespace-pre-wrap break-all">
                  $ {inspectedLineage.cliCmd}
                </pre>
              </div>
            </div>

            <div className="pt-4 border-t border-[#25252b] flex justify-end gap-2">
              <button
                disabled
                title="当前版本尚不支持重放调用"
                className="px-3.5 py-1.5 rounded-[6px] bg-[#2b2b31] text-[#8b8b93] text-[12px] font-medium cursor-not-allowed"
              >
                暂不支持重放
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
