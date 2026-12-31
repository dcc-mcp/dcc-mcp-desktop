import React, { useEffect, useMemo, useState } from 'react';
import { LayersIcon } from '@auroraview/icons/ui';
import { ChatGlyph } from '../../components/ui/choiceIcons';
import {
  Bot,
  Command,
  Inbox,
  Kanban,
  Search,
  Server,
  Users,
  X,
} from 'lucide-react';
import type { CueDomainId } from '../adapters/presets';
import type { CueProductArchetype } from '../sdk/types';
import { useCueKitStore, type WorkspaceSection } from '../store/useCueKitStore';
import { CueOutboxPanel } from '../views/CueOutboxPanel';
import { CueRuntimeSettingsPanel } from '../views/CueRuntimeSettingsPanel';
import { CueStudioSessionPanel } from '../views/CueStudioSessionPanel';
import { CueTeamsBoardPanel } from '../views/CueTeamsBoardPanel';
import { CueChatbotShell } from './CueChatbotShell';

export interface CueShellProps {
  gatewayExtension?: React.ReactNode;
}

/**
 * Turnkey Archetype 2: <CuePersonalAgentShell />
 * Always-On 1v1 Personal Agent product shell (Outbox Briefing + Studio Roster/Memory + Runtime/Backups).
 */
export function CuePersonalAgentShell({ gatewayExtension }: CueShellProps) {
  return <CueRailWorkspaceShell mode="personal-agent" gatewayExtension={gatewayExtension} />;
}

/**
 * Turnkey Archetype 3: <CueAgentTeamShell />
 * Full Multi-Agent Team product shell (Outbox + Personal Studio + 5-State Kanban/Pipelines/Grants + Infra).
 */
export function CueAgentTeamShell({ gatewayExtension }: CueShellProps) {
  return <CueRailWorkspaceShell mode="agent-team" gatewayExtension={gatewayExtension} />;
}

function CueRailWorkspaceShell({
  mode,
  gatewayExtension,
}: {
  mode: 'personal-agent' | 'agent-team';
  gatewayExtension?: React.ReactNode;
}) {
  const {
    productTitle,
    activeSection,
    setActiveSection,
    endpointStatus,
    supportsGatewayInfra,
    outboxItems,
    agents,
    workItems,
    targets,
    selectAgent,
    selectWorkItem,
    setTeamsSubTab,
    setSurfaceMode,
  } = useCueKitStore();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const badges = useMemo(() => {
    const pendingApprovals = outboxItems.filter((i) => !i.archived && i.pending_decision).length;
    const sleepingAgents = agents.filter((a) => a.sleep_state === 'sleeping').length;
    const reviewItems = workItems.filter((w) => w.status === 'in_review').length;
    return { pendingApprovals, sleepingAgents, reviewItems };
  }, [outboxItems, agents, workItems]);

  const navItems = useMemo(() => {
    const items: Array<{
      id: WorkspaceSection;
      group: string;
      label: string;
      icon: typeof Inbox;
      badge?: string;
      badgeTone?: 'amber' | 'muted';
    }> = [
      {
        id: 'briefing',
        group: 'ALWAYS-ON WORKSPACE',
        label: '当值简报 · Outbox',
        icon: Inbox,
        badge: badges.pendingApprovals > 0 ? String(badges.pendingApprovals) : undefined,
        badgeTone: 'amber',
      },
      {
        id: 'personal',
        group: 'ALWAYS-ON WORKSPACE',
        label: mode === 'personal-agent' ? '我的助理 · Studio' : '贴身副驾 · Studio',
        icon: Bot,
        badge: `${badges.sleepingAgents}/${agents.length} 休眠`,
        badgeTone: 'muted',
      },
    ];

    if (mode === 'agent-team') {
      items.push({
        id: 'teams',
        group: 'ALWAYS-ON WORKSPACE',
        label: '团队协同 · Teams',
        icon: Kanban,
        badge: badges.reviewItems > 0 ? `${badges.reviewItems} 待审` : undefined,
        badgeTone: 'amber',
      });
    }

    items.push({
      id: 'infrastructure',
      group: 'SYSTEM & RUNTIME',
      label: supportsGatewayInfra ? '网关与快照 · Infra' : '运行时与备份 · Settings',
      icon: Server,
    });

    return items;
  }, [mode, badges, agents.length, supportsGatewayInfra]);

  const paletteItems = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    const list = [
      ...agents.map((ag) => ({
        id: `ag-${ag.id}`,
        group: 'Agents',
        label: `切换角色：${ag.name}`,
        meta: `${ag.model} · ${ag.sleep_state}`,
        run: () => {
          setSurfaceMode('desktop');
          selectAgent(ag.id);
          setActiveSection('personal');
        },
      })),
      ...targets.map((t) => ({
        id: `tg-${t.id}`,
        group: 'Targets',
        label: `绑定环境：${t.display_id}`,
        meta: `${t.pid_or_ref} · ${t.resource_name}`,
        run: () => setSurfaceMode('embedded-dock', t.id),
      })),
      ...(mode === 'agent-team'
        ? workItems.map((wi) => ({
            id: `wi-${wi.id}`,
            group: 'Work Items',
            label: `${wi.code} · ${wi.title}`,
            meta: wi.status,
            run: () => {
              selectWorkItem(wi.id);
              setTeamsSubTab('board');
              setActiveSection('teams');
            },
          }))
        : []),
    ];
    if (!q) return list;
    return list.filter(
      (i) => i.label.toLowerCase().includes(q) || i.meta.toLowerCase().includes(q),
    );
  }, [
    paletteQuery,
    agents,
    targets,
    workItems,
    mode,
    selectAgent,
    setActiveSection,
    setSurfaceMode,
    selectWorkItem,
    setTeamsSubTab,
  ]);

  const effectiveSection =
    mode === 'personal-agent' && activeSection === 'teams' ? 'briefing' : activeSection;

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
      <aside className="flex w-[224px] shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-3 select-none">
        <div className="mb-3 flex items-center gap-2 px-1.5 py-1">
          <div className="flex h-6 w-6 items-center justify-center rounded-[5px] border border-[#3f3f46] bg-[#1a1a1f] font-mono text-[9px] font-semibold text-[#ececef]">
            CM
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold tracking-tight text-[#ececef]">
              {productTitle}
            </div>
            <div className="font-mono text-[9px] uppercase text-[#5c5c62]">
              {mode === 'agent-team' ? 'AGENT TEAM EDITION' : 'PERSONAL AGENT'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="mb-4 flex items-center justify-between rounded-[6px] border border-[#24242a] bg-[#151518] px-2.5 py-1.5 text-[11px] text-[#8e8e93] hover:border-[#383842] hover:text-[#ececef]"
        >
          <span className="flex items-center gap-1.5">
            <Search size={12} /> 快速跳转…
          </span>
          <span className="inline-flex items-center gap-0.5 rounded border border-[#2c2c34] bg-[#1b1b20] px-1 font-mono text-[9px] text-[#71717a]">
            <Command size={9} />K
          </span>
        </button>

        <nav className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {['ALWAYS-ON WORKSPACE', 'SYSTEM & RUNTIME'].map((group) => (
            <div key={group}>
              <div className="px-2 pb-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-[#5c5c62]">
                {group}
              </div>
              <div className="space-y-0.5">
                {navItems
                  .filter((item) => item.group === group)
                  .map((item) => {
                    const Icon = item.icon;
                    const active = effectiveSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveSection(item.id)}
                        className={`flex w-full items-center justify-between rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors ${
                          active
                            ? 'bg-[#202026] font-medium text-[#ececef]'
                            : 'text-[#8e8e93] hover:bg-[#18181c] hover:text-[#d4d4d8]'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <Icon
                            size={14}
                            className={active ? 'text-[#ececef]' : 'text-[#71717a]'}
                          />
                          <span>{item.label}</span>
                        </span>
                        {item.badge && (
                          <span
                            className={`rounded px-1.5 py-0.2 font-mono text-[9px] tabular-nums ${
                              item.badgeTone === 'amber'
                                ? 'bg-[#f59e0b]/15 text-[#fbbf24]'
                                : 'bg-[#1a1a1f] text-[#71717a]'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </nav>

        <div className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-3 font-mono text-[10px] text-[#8e8e93] tabular-nums">
          <div className="flex items-center justify-between px-1.5">
            <span className="flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  endpointStatus.status === 'ok' ? 'bg-[#22c55e]' : 'bg-[#f59e0b]'
                }`}
              />
              CueMesh
            </span>
            <span className="text-[#71717a]">
              {endpointStatus.status === 'ok' ? 'Connected' : 'Offline Preview'}
            </span>
          </div>
          {supportsGatewayInfra && (
            <div className="flex items-center justify-between px-1.5">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
                DCC-MCP
              </span>
              <span className="text-[#71717a]">127.0.0.1:18730</span>
            </div>
          )}
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-hidden">
        {effectiveSection === 'briefing' && <CueOutboxPanel />}
        {effectiveSection === 'personal' && <CueStudioSessionPanel />}
        {effectiveSection === 'teams' && <CueTeamsBoardPanel />}
        {effectiveSection === 'infrastructure' && (
          <CueRuntimeSettingsPanel gatewayExtension={gatewayExtension} />
        )}
      </main>

      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-20"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[520px] overflow-hidden rounded-[10px] border border-[#303038] bg-[#17171b] shadow-2xl"
          >
            <div className="flex items-center gap-2 border-b border-[#24242b] px-3.5 py-2.5">
              <Search size={14} className="text-[#8e8e93]" />
              <input
                autoFocus
                type="text"
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="搜索角色、绑定上下文或工作项…"
                className="flex-1 bg-transparent text-[13px] text-[#ececef] placeholder-[#5c5c62] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="text-[#71717a] hover:text-[#ececef]"
              >
                <X size={14} />
              </button>
            </div>
            <div className="max-h-[300px] divide-y divide-[#202026] overflow-y-auto">
              {paletteItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    item.run();
                    setPaletteOpen(false);
                    setPaletteQuery('');
                  }}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[#212127]"
                >
                  <div>
                    <div className="font-mono text-[9px] uppercase text-[#71717a]">
                      {item.group}
                    </div>
                    <div className="text-[12px] font-medium text-[#ececef]">{item.label}</div>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-[#8e8e93]">
                    {item.meta}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * <CueMeshKitWorkbench />
 * Hosts a slim top Product Archetype & Domain Switcher so teams can live-verify all three
 * CueMesh product forms (Agent Team / Personal Agent / Chatbot) across DCC & Generic domains.
 */
export function CueMeshKitWorkbench({ gatewayExtension }: CueShellProps) {
  const { archetype, domainId, setArchetype, switchDomain } = useCueKitStore();

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      {/* Slim Product Archetype & Domain Preset Bar */}
      <div className="flex h-[36px] shrink-0 items-center justify-between gap-2 border-b border-[#1f1f24] bg-[#0d0d0f] px-3.5 text-[11px] select-none">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717a]">
            @cuemesh/ui 产品形态:
          </span>
          <div className="flex items-center rounded-[6px] border border-[#25252c] bg-[#151519] p-0.5">
            {(
              [
                ['agent-team', 'Agent Team (多智能体团队)', Users],
                ['personal-agent', 'Personal Agent (全天候个人助理)', Bot],
                ['chatbot', 'Chatbot (轻量多会话对话)', ChatGlyph],
              ] as Array<[CueProductArchetype, string, typeof Users]>
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setArchetype(key)}
                className={`inline-flex items-center gap-1.5 rounded-[4px] px-2.5 py-0.5 text-[10.5px] transition-colors ${
                  archetype === key
                    ? 'bg-[#e4e4e7] font-semibold text-[#111112]'
                    : 'text-[#8e8e93] hover:text-[#ececef]'
                }`}
              >
                <Icon size={11} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden font-mono text-[10px] text-[#71717a] sm:inline">
            业务域适配器:
          </span>
          <div className="flex items-center rounded-[6px] border border-[#25252c] bg-[#151519] p-0.5">
            {(
              [
                ['dcc-studio', 'DCC Studio (Maya / Blender / UE)'],
                ['general-team', 'General SaaS / 研发团队'],
              ] as Array<[CueDomainId, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => switchDomain(id)}
                className={`inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 text-[10.5px] transition-colors ${
                  domainId === id
                    ? 'bg-[#272730] font-medium text-[#ececef]'
                    : 'text-[#71717a] hover:text-[#d4d4d8]'
                }`}
              >
                <LayersIcon decorative size={10} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {archetype === 'chatbot' && <CueChatbotShell />}
        {archetype === 'personal-agent' && (
          <CuePersonalAgentShell gatewayExtension={gatewayExtension} />
        )}
        {archetype === 'agent-team' && (
          <CueAgentTeamShell gatewayExtension={gatewayExtension} />
        )}
      </div>
    </div>
  );
}
