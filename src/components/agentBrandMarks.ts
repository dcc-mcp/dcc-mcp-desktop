import { createElement, type ComponentType } from 'react';
import Antigravity from '@lobehub/icons/es/Antigravity';
import Claude from '@lobehub/icons/es/Claude';
import ClaudeCode from '@lobehub/icons/es/ClaudeCode';
import CodeBuddy from '@lobehub/icons/es/CodeBuddy';
import Codex from '@lobehub/icons/es/Codex';
import Cursor from '@lobehub/icons/es/Cursor';
import DeepSeek from '@lobehub/icons/es/DeepSeek';
import GeminiCLI from '@lobehub/icons/es/GeminiCLI';
import GithubCopilot from '@lobehub/icons/es/GithubCopilot';
import Goose from '@lobehub/icons/es/Goose';
import GrokBot from '@lobehub/icons/es/GrokBot';
import HermesAgent from '@lobehub/icons/es/HermesAgent';
import Kimi from '@lobehub/icons/es/Kimi';
import Kiro from '@lobehub/icons/es/Kiro';
import Magpie from '@lobehub/icons/es/Magpie';
import OpenClaw from '@lobehub/icons/es/OpenClaw';
import OpenCode from '@lobehub/icons/es/OpenCode';
import Pi from '@lobehub/icons/es/Pi';
import Qwen from '@lobehub/icons/es/Qwen';
import WorkBuddy from '@lobehub/icons/es/WorkBuddy';
import { installToolId, toolAliases } from '../lib/agentInstallViewModel';

type Mark = { label: string; Icon: ComponentType<{ size?: number }> };

function packageMark(file: 'nodejs' | 'npm'): Mark['Icon'] {
  return function PackageMark({ size = 16 }) {
    return createElement('img', { src: '/branding/tools/' + file + '.svg', alt: '', 'aria-hidden': true,
      width: size, height: size, draggable: false, className: 'shrink-0 object-contain' });
  };
}

// Visual identity only. Never infer an installed command or a chat route from a mark.
const marks = new Map<string, Mark>([
  ['codex', { label: 'Codex', Icon: Codex.Color }],
  ['claude-code', { label: 'Claude Code', Icon: ClaudeCode.Color }],
  ['claude-desktop', { label: 'Claude', Icon: Claude }],
  ['github-copilot', { label: 'GitHub Copilot CLI', Icon: GithubCopilot }],
  ['gemini-cli', { label: 'Gemini CLI', Icon: GeminiCLI.Color }],
  ['antigravity', { label: 'Google Antigravity', Icon: Antigravity.Color }],
  ['cursor', { label: 'Cursor', Icon: Cursor }],
  ['codebuddy', { label: 'CodeBuddy', Icon: CodeBuddy.Color }],
  ['workbuddy', { label: 'WorkBuddy', Icon: WorkBuddy.Color }],
  ['opencode', { label: 'OpenCode', Icon: OpenCode }],
  ['openclaw', { label: 'OpenClaw', Icon: OpenClaw.Color }],
  ['openmausbot', { label: 'OpenMausBot', Icon: OpenClaw.Color }],
  ['pi', { label: 'Pi', Icon: Pi }],
  ['qwen-code', { label: 'Qwen Code', Icon: Qwen.Color }],
  ['kimi-cli', { label: 'Kimi CLI', Icon: Kimi }],
  ['goose', { label: 'Goose', Icon: Goose }],
  ['hermes-agent', { label: 'Hermes Agent', Icon: HermesAgent }],
  ['kiro-cli', { label: 'Kiro CLI', Icon: Kiro }],
  ['magpie', { label: 'Magpie', Icon: Magpie }],
  ['grok-bot', { label: 'Grok Bot', Icon: GrokBot }],
  ['dsh', { label: 'DeepSeek Harness', Icon: DeepSeek.Color }],
  ['node', { label: 'Node.js', Icon: packageMark('nodejs') }],
  ['npm', { label: 'npm', Icon: packageMark('npm') }],
]);

const visualAliases = new Map([
  ['nodejs', 'node'], ['node.js', 'node'], ['grok', 'grok-bot'], ['deepseek', 'dsh'],
]);

/** Export the same display marks for offline clients, without any install or dispatch data. */
export function agentBrandCatalog() {
  const aliases = [...toolAliases, ...visualAliases];
  return Array.from(marks, ([id, mark]) => ({
    id, ...mark, aliases: aliases.filter(([, key]) => key === id).map(([alias]) => alias),
  }));
}

export function agentBrandMark(raw: string) {
  const id = installToolId(raw);
  return marks.get(visualAliases.get(id) ?? id);
}
