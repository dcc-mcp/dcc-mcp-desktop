import type { ComponentType } from 'react';
import { Bot, Box } from 'lucide-react';
import Claude from '@lobehub/icons/es/Claude';
import ClaudeCode from '@lobehub/icons/es/ClaudeCode';
import Codex from '@lobehub/icons/es/Codex';
import Cursor from '@lobehub/icons/es/Cursor';
import GeminiCLI from '@lobehub/icons/es/GeminiCLI';
import GithubCopilot from '@lobehub/icons/es/GithubCopilot';
import Goose from '@lobehub/icons/es/Goose';
import HermesAgent from '@lobehub/icons/es/HermesAgent';
import Kimi from '@lobehub/icons/es/Kimi';
import Kiro from '@lobehub/icons/es/Kiro';
import Magpie from '@lobehub/icons/es/Magpie';
import OpenCode from '@lobehub/icons/es/OpenCode';
import OpenClaw from '@lobehub/icons/es/OpenClaw';
import Pi from '@lobehub/icons/es/Pi';
import Qwen from '@lobehub/icons/es/Qwen';

type IntegrationKind = 'agent' | 'dcc';

interface IntegrationIconProps {
  kind: IntegrationKind;
  integrationId: string;
  size?: number;
  muted?: boolean;
}

type AgentIconComponent = ComponentType<{ size?: number; className?: string }>;

const AGENT_ICONS: Record<string, AgentIconComponent> = {
  codex: Codex,
  'claude-code': ClaudeCode,
  'claude-desktop': Claude,
  'gemini-cli': GeminiCLI,
  'github-copilot': GithubCopilot,
  cursor: Cursor,
  opencode: OpenCode,
  'kimi-cli': Kimi,
  'qwen-code': Qwen,
  goose: Goose,
  'hermes-agent': HermesAgent,
  'kiro-cli': Kiro,
  openclaw: OpenClaw,
  pi: Pi,
  magpie: Magpie,
};

const DCC_ASSETS: Record<string, { label: string; src: string }> = {
  blender: { label: 'Blender', src: '/branding/dcc/blender.svg' },
  maya: { label: 'Autodesk Maya', src: '/branding/dcc/maya.svg' },
  unreal: { label: 'Unreal Engine', src: '/branding/dcc/unreal.svg' },
  houdini: { label: 'Houdini', src: '/branding/dcc/houdini.svg' },
  unity: { label: 'Unity', src: '/branding/dcc/unity.svg' },
  zbrush: { label: 'ZBrush', src: '/branding/dcc/zbrush.svg' },
  'substance-painter': { label: 'Adobe Substance 3D Painter', src: '/branding/dcc/substance-painter.svg' },
  substance: { label: 'Adobe Substance 3D', src: '/branding/dcc/substance-painter.svg' },
  cinema4d: { label: 'Cinema 4D', src: '/branding/dcc/cinema4d.svg' },
};

function normalizeIntegrationId(integrationId: string) {
  return integrationId
    .trim()
    .toLowerCase()
    .replace(/^local-/, '')
    .replace(/[_\s]+/g, '-')
    .replace(/-\d+$/, '')
    .replace(/-01$/, '');
}

export default function IntegrationIcon({ kind, integrationId, size = 32, muted = false }: IntegrationIconProps) {
  const normalizedId = normalizeIntegrationId(integrationId);

  if (kind === 'agent') {
    const AgentGlyph = AGENT_ICONS[normalizedId];

    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[8px] ${muted ? 'opacity-45 grayscale' : ''}`}
        style={{ width: size, height: size }}
        title={integrationId}
      >
        {AgentGlyph ? <AgentGlyph size={size} /> : <Bot size={Math.max(15, size - 8)} aria-hidden="true" className="text-[#b7e5ef]" />}
      </span>
    );
  }

  const asset = DCC_ASSETS[
    normalizedId === 'c4d'
      ? 'cinema4d'
      : normalizedId === 'ue'
        ? 'unreal'
        : normalizedId === 'zbrush-cua'
          ? 'zbrush'
          : normalizedId
  ];

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[8px] bg-[#222d31] ${muted ? 'opacity-45 grayscale' : ''}`}
      style={{ width: size, height: size }}
      title={asset?.label ?? integrationId}
      role="img"
      aria-label={`${asset?.label ?? integrationId} icon`}
    >
      {asset ? <img src={asset.src} alt="" width={size} height={size} className="h-full w-full object-contain p-1.5" /> : <Box size={Math.max(14, size - 8)} aria-hidden="true" className="text-[#a7c7cd]" />}
    </span>
  );
}
