import { exactDccKey } from '../../../config/dccCatalog.js';
import {
  completeTarget, type AgentGuidance, type GuidanceLabel, type InstanceSkills, type SkillTarget,
} from '../../../api/homeSkillPreferences.js';
import type { CueMeshAgentProfile, SkillStub } from '../../../types/workbench.js';
import { hostPolicy } from '../../../vendor/conversation/HostTheme.js';
import type { HomeGroup } from '../homePreferences.js';

export const phases = [
  'general', 'concept', 'modeling', 'rigging', 'animation', 'lookdev', 'fx', 'rendering', 'compositing', 'review', 'publish',
] as const;
export type Phase = typeof phases[number];
export interface SkillPin {
  skillId: string;
  agentId: string;
  host: string;
  phase: Phase;
  group: HomeGroup;
}
/** Presentation and verified source are transient. Only SkillPin is persisted. */
export type StageAction = SkillPin & {
  source?: 'guidance' | 'instance';
  display?: GuidanceLabel;
  automatic?: boolean;
};
export const pinLimit = 32;
export const pinKey = (pin: SkillPin) => [pin.agentId, pin.host, pin.phase, pin.group, pin.skillId].join('|');
export const hostKey = (id: string) => hostPolicy(id)?.id ?? exactDccKey(id);
const validSkill = (id: unknown): id is string =>
  typeof id === 'string' && id.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
const validAgent = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(id) && !id.includes('..');

/** Only bounded identifiers cross a restart. A saved pin cannot register a skill. */
export function readPins(input: unknown): SkillPin[] {
  const pins = new Map<string, SkillPin>();
  if (Array.isArray(input)) for (const row of input) {
    if (!row || !validSkill(row.skillId) || !validAgent(row.agentId) ||
        typeof row.host !== 'string' || (row.host !== 'desktop' && hostKey(row.host) !== row.host) ||
        !phases.includes(row.phase) || (row.group !== 'shortcuts' && row.group !== 'gallery')) continue;
    const { skillId, agentId, host, phase, group } = row;
    const pin = { skillId, agentId, host, phase, group };
    pins.set(pinKey(pin), pin);
    if (pins.size === pinLimit) break;
  }
  return [...pins.values()];
}

export type SkillStatus = 'available' | 'discovered' | 'disabled';
export interface SkillScope {
  agentId: string;
  host: string;
  instanceId?: string;
  pid?: number;
  verified?: { target: SkillTarget; states: InstanceSkills };
  guidance?: AgentGuidance;
  agents: readonly CueMeshAgentProfile[];
}

// The current bridge and native scanner publish SkillStub. Respect additional
// restrictions if projected, without opening files or interpreting skill prose.
export type Registration = SkillStub & {
  available?: boolean;
  disabled?: boolean;
  enabled?: boolean;
  status?: string;
  metadata?: { 'dcc-mcp'?: { dcc?: string; tools?: string } };
};
const localSources = new Set(['~/.agents/skills', 'agents', 'codex', 'claude']);
type CatalogItem = Registration | { instanceOnly: true; id: string; name: string; description?: never }
  | (GuidanceLabel & { guidanceFor: string });

export function registeredSkills(skills: readonly Registration[], instance?: InstanceSkills, guidance?: AgentGuidance) {
  const catalog = new Map<string, CatalogItem>();
  for (const skill of skills) {
    if (!validSkill(skill?.id) || skill.source === 'built-in' ||
        (typeof skill.path === 'string' && skill.path.startsWith('builtin://'))) continue;
    catalog.set(skill.id, catalog.has(skill.id) ? { ...skill, enabled: false } : skill);
  }
  // A gateway-only skill has no local file or invented SkillStub.
  for (const id of instance?.keys() ?? []) {
    if (validSkill(id) && !catalog.has(id)) catalog.set(id, { instanceOnly: true, id, name: id });
  }
  if (guidance) for (const [id, item] of guidance.items) {
    if (validSkill(id) && !catalog.has(id)) catalog.set(id, { ...item, guidanceFor: guidance.agentId });
  }
  return catalog;
}

export function enabledAgent(agent: CueMeshAgentProfile) {
  return validAgent(agent.id) && agent.can_chat !== false && agent.enabled !== false &&
    agent.available !== false && !agent.available_pending;
}

function instanceStatus(scope: SkillScope, id: string) {
  const target = scope.verified?.target;
  return target && completeTarget(target) && target.id === scope.instanceId && target.pid === scope.pid &&
    target.app === scope.host && scope.host !== 'desktop' ? scope.verified.states.get(id) : undefined;
}

/** Availability here means selectable as a draft chip, never execution authority. */
export function skillStatus(skill: CatalogItem | undefined, scope: SkillScope): SkillStatus {
  const agent = scope.agents.find(item => item.id === scope.agentId);
  if (!skill || !agent || !enabledAgent(agent) || !scope.host) return 'disabled';
  if ('guidanceFor' in skill) {
    return skill.guidanceFor === scope.agentId && scope.guidance?.agentId === scope.agentId &&
      scope.guidance.items.has(skill.id) ? 'available' : 'disabled';
  }
  const state = instanceStatus(scope, skill.id);
  if ('instanceOnly' in skill) return state ?? 'disabled';
  if (skill.enabled === false || skill.disabled === true ||
      skill.available === false || skill.status === 'disabled' || skill.status === 'unavailable') return 'disabled';
  const metadata = skill.metadata?.['dcc-mcp'];
  const declared = metadata?.dcc;
  if (declared !== undefined && (typeof declared !== 'string' || hostKey(declared) !== scope.host)) return 'disabled';
  if (!localSources.has(skill.source) || typeof skill.path !== 'string' || !skill.path.trim() ||
      typeof skill.has_tools_yaml !== 'boolean' ||
      (skill.status !== undefined && skill.status !== 'available' && skill.status !== 'loaded')) return 'discovered';
  // Never trust BuddyInstance.loadedSkills, which includes a synthetic router.
  if (state) return state;
  if (skill.has_tools_yaml || metadata?.tools !== undefined) return 'discovered';
  return 'available';
}

export function recommendSkills(pins: readonly SkillPin[], catalog: ReadonlyMap<string, CatalogItem>,
  scope: SkillScope, phase: Phase, visible: (group: HomeGroup) => boolean = () => true) {
  const eligible: StageAction[] = [];
  const occupied = new Set<string>();
  const key = (pin: SkillPin) => pin.phase + '|' + pin.skillId;
  for (const pin of pins) {
    if (pin.agentId !== scope.agentId || pin.host !== scope.host) continue;
    // A hidden personal placement must not reappear in another group.
    occupied.add(key(pin));
    const item = catalog.get(pin.skillId);
    if (!visible(pin.group) || !item || skillStatus(item, scope) !== 'available') continue;
    if ('guidanceFor' in item) {
      eligible.push({ ...pin, source: 'guidance', display: scope.guidance.items.get(pin.skillId) });
    } else if (instanceStatus(scope, pin.skillId) === 'available') {
      eligible.push({ ...pin, source: 'instance' });
    } else eligible.push(pin);
  }
  const { guidance, agentId, host } = scope;
  if (guidance?.agentId === agentId && scope.agents.some(agent => agent.id === agentId && enabledAgent(agent))) {
    const placements = readPins(guidance.shortcuts.filter(row => row.host === host)
      .map(row => ({ ...row, agentId })));
    for (const pin of placements) {
      const display = guidance.items.get(pin.skillId);
      if (!display || !visible(pin.group) || occupied.has(key(pin))) continue;
      occupied.add(key(pin));
      eligible.push({ ...pin, source: 'guidance', automatic: true, display });
    }
  }
  return {
    pins: eligible.filter(pin => pin.phase === phase),
    stages: new Set(eligible.map(pin => pin.phase)),
  };
}
