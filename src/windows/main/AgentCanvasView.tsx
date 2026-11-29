import { ReactNode, memo, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Check, CircleDot, LayoutDashboard, PanelRight, Plug, Plus, RefreshCw, RotateCcw, Save, Search, Settings2, Sparkles, Trash2, Users, Waypoints, X } from 'lucide-react';
import { AgentThread, AgentWorkspace, type AgentPendingTurn } from '@auroraview/agent-ui';
import { WorkspacePreview } from './cuemesh/WorkspacePreview';
import { useLiveUnrealCanvas } from './cuemesh/useLiveUnrealCanvas';
import { Button as LobeButton, Segmented as LobeSegmented } from '@lobehub/ui';
import { deleteAgentProfile, listAgentProfiles, listAgentSkills, resetAgentSession, runAgentPrompt, saveAgentProfile, scanLocalAgents } from '../../api/tauriCommands';
import IntegrationIcon from '../../components/IntegrationIcon';
import DccMcpBrand from '../../components/DccMcpBrand';
import CueMeshView from './CueMeshView';
import type { AgentProfile, AgentSkill, AgentTransport, DetectedAgent } from '../../types/agent';

interface AgentCanvasViewProps {
  gatewayUrl: string; gatewayReachable: boolean; visible: boolean; requestedDcc?: { id: string };
}
type ChatRole = 'user' | 'assistant' | 'system';
type MessageStatus = 'pending' | 'streaming' | 'complete' | 'error';
type WorkspaceTab = 'overview' | 'agents' | 'connectors' | 'skills' | 'cuemesh';
type OnboardingStepId = 'runtime' | 'agent' | 'context';
interface ChatMessage { id: string; role: ChatRole; text: string; created_at: string; status?: MessageStatus }

const ONBOARDING_STORAGE_KEY = 'dcc-mcp.agent-onboarding.dismissed';
const SESSION_STORAGE_PREFIX = 'dcc-mcp.agent-session.v2';
const now = () => new Date().toISOString();
const storageGet = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const storageSet = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* best effort */ } };
function loadMessages(id: string): ChatMessage[] {
  const saved = storageGet(`${SESSION_STORAGE_PREFIX}.${id}`);
  try {
    const messages: unknown = saved ? JSON.parse(saved) : [];
    return Array.isArray(messages)
      ? messages.filter((item: ChatMessage | null) => item && item.status !== 'pending' && item.status !== 'streaming')
      : [];
  } catch {
    return [];
  }
}

const localChatLabels = {
  history: '本地 Agent 对话记录', input: '本地 Agent 消息', send: '发送消息',
  waiting: '等待回复', copy: '复制回复', latest: '跳到最新消息',
};

function selectDetectedTransport(agent: DetectedAgent): AgentTransport {
  const transports = agent.supported_transports ?? [];
  if (agent.executable && transports.includes('acp')) return 'acp';
  if (transports.includes('mcp')) return 'mcp';
  if (transports.includes('stream')) return 'stream';
  return transports[0] ?? 'mcp';
}

const makeProfile = (seed?: Partial<AgentProfile>): AgentProfile => ({
  id: seed?.id ?? `agent-${Date.now()}`, name: seed?.name ?? 'New DCC Agent',
  description: seed?.description ?? 'A local agent connected to DCC-MCP.', transport: seed?.transport ?? 'acp',
  command: seed?.command ?? null, args: seed?.args ?? [], endpoint: seed?.endpoint ?? null,
  model: seed?.model ?? null, system_prompt: seed?.system_prompt ?? 'You are a precise DCC production assistant.',
  skills: seed?.skills ?? [], dcc_mcp_enabled: seed?.dcc_mcp_enabled ?? true, enabled: seed?.enabled ?? true,
  created_at: seed?.created_at ?? now(), updated_at: now(),
});

function IconButton({ label, onClick, children, disabled = false }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="rounded-[7px] border border-transparent p-1.5 text-[#85858d] transition-colors hover:border-[#303036] hover:bg-[#242428] hover:text-[#f4f4f5] disabled:cursor-not-allowed disabled:opacity-40">{children}</button>;
}

async function streamChat(profile: AgentProfile, messages: ChatMessage[], gatewayUrl: string, onDelta?: (delta: string) => void) {
  const endpoint = profile.endpoint?.trim();
  if (!endpoint) throw new Error('Stream agent endpoint is empty.');
  const instructions = [profile.system_prompt.trim(), profile.skills.length ? `Enabled local skills: ${profile.skills.join(', ')}` : ''].filter(Boolean).join('\n\n');
  const response = await fetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
    body: JSON.stringify({ model: profile.model || undefined, messages: [...(instructions ? [{ role: 'system', content: instructions }] : []), ...messages.filter((item) => item.role !== 'system').map(({ role, text }) => ({ role, content: text }))], stream: true, metadata: { dcc_mcp_gateway: gatewayUrl, dcc_mcp_skills: profile.skills } }),
  });
  if (!response.ok) throw new Error(`Stream agent returned HTTP ${response.status}`);
  if (!response.body) return response.text();
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let output = '';
  const consume = (line: string) => {
    const data = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
    if (!data || data === '[DONE]') return;
    try {
      const payload = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>; content?: string };
      const delta = payload.choices?.[0]?.delta?.content ?? payload.choices?.[0]?.message?.content ?? payload.content ?? '';
      output += delta; if (delta) onDelta?.(delta);
    } catch { output += data; onDelta?.(data); }
  };
  while (true) { const { done, value } = await reader.read(); buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done }); const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''; lines.forEach(consume); if (done) break; }
  if (buffer.trim()) consume(buffer);
  return output || 'The stream completed without text.';
}

export default memo(function AgentCanvasView({ gatewayUrl, gatewayReachable, visible, requestedDcc }: AgentCanvasViewProps) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]); const [skills, setSkills] = useState<AgentSkill[]>([]); const [detectedAgents, setDetectedAgents] = useState<DetectedAgent[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Record<string, ChatMessage[]>>({});
  const [pending, setPending] = useState<AgentPendingTurn & { profileId: string }>();
  const [search, setSearch] = useState('');
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('cuemesh');
  const [showEditor, setShowEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [panel, setPanel] = useState<'history' | 'conversation' | 'preview'>('conversation');
  const sending = useRef(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => storageGet(ONBOARDING_STORAGE_KEY) === 'true');
  const managementLoaded = useRef(false);
  const liveUnreal = useLiveUnrealCanvas(visible && gatewayReachable, requestedDcc?.id);
  const liveUnrealKey = liveUnreal && `${liveUnreal.instanceId}:${liveUnreal.graph.document_id}`;

  useEffect(() => {
    if (liveUnrealKey) {
      setPreview(true);
      setPanel('preview');
    }
  }, [liveUnrealKey]);

  const refresh = async () => { setError(null); try { const [saved, localSkills, localAgents] = await Promise.all([listAgentProfiles(), listAgentSkills(), scanLocalAgents()]); const savedIds = new Set(saved.map((profile) => profile.id)); const mergedAgents = localAgents.map((agent) => ({ ...agent, connected: agent.connected || savedIds.has(`local-${agent.id}`) })); setProfiles(saved); setSkills(localSkills); setDetectedAgents(mergedAgents); setSelectedId((current) => current ?? saved[0]?.id ?? null); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } };
  useEffect(() => {
    if (!visible || workspaceTab === 'cuemesh' || managementLoaded.current) return;
    managementLoaded.current = true;
    void refresh();
  }, [visible, workspaceTab]);
  useEffect(() => { if (requestedDcc) setWorkspaceTab('cuemesh'); }, [requestedDcc]);
  useEffect(() => {
    for (const [id, session] of Object.entries(sessions)) {
      storageSet(`${SESSION_STORAGE_PREFIX}.${id}`, JSON.stringify(session));
    }
  }, [sessions]);

  const messages = useMemo(() => selectedId ? sessions[selectedId] ?? loadMessages(selectedId) : [], [selectedId, sessions]);
  function updateMessages(id: string, update: (items: ChatMessage[]) => ChatMessage[]) {
    setSessions((current) => ({ ...current, [id]: update(current[id] ?? loadMessages(id)) }));
  }

  const selected = useMemo(() => profiles.find((profile) => profile.id === selectedId) ?? null, [profiles, selectedId]);
  const installedAgents = detectedAgents.filter((agent) => agent.installed);
  const filteredProfiles = useMemo(() => { const query = search.trim().toLowerCase(); return query ? profiles.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(query)) : profiles; }, [profiles, search]);
  const isAgentConnected = (agent: DetectedAgent) => agent.connected || profiles.some((profile) => profile.id === `local-${agent.id}`);
  const onboardingSteps: Array<{ id: OnboardingStepId; label: string; detail: string; target: WorkspaceTab; complete: boolean }> = [
    { id: 'runtime', label: '确认本地 Agent runtime', detail: '发现已安装的 ACP、Stream 或 MCP runtime', target: 'connectors', complete: installedAgents.length > 0 },
    { id: 'agent', label: '配置一个 Agent', detail: '选择连接方式并保存一个可对话的 Agent profile', target: 'agents', complete: profiles.length > 0 },
    { id: 'context', label: '挂载 skills 和 DCC context', detail: '让 Agent 能调用本地制作流程和 DCC-MCP gateway', target: 'skills', complete: profiles.some((profile) => profile.dcc_mcp_enabled || profile.skills.length > 0) },
  ];
  const readyCount = onboardingSteps.filter((step) => step.complete).length; const onboardingComplete = readyCount === onboardingSteps.length;
  const tabs: Array<{ id: WorkspaceTab; label: string; count?: number; icon: typeof LayoutDashboard }> = [{ id: 'overview', label: 'Overview', icon: LayoutDashboard }, { id: 'agents', label: 'Agents', count: profiles.length, icon: Users }, { id: 'connectors', label: 'Connectors', count: installedAgents.length, icon: Plug }, { id: 'skills', label: 'Skills', count: skills.length, icon: Sparkles }, { id: 'cuemesh', label: 'CueMesh', icon: Waypoints }];

  const makeDetectedProfile = (agent: DetectedAgent): AgentProfile => {
    const transport = selectDetectedTransport(agent);
    return makeProfile({
      id: `local-${agent.id}`,
      name: agent.display_name,
      description: `${agent.display_name} detected on this computer.`,
      transport,
      command: agent.executable ?? agent.id,
      args: agent.default_args ?? [],
    });
  };

  const createProfile = (agent?: DetectedAgent) => {
    const profile = agent ? makeDetectedProfile(agent) : makeProfile();
    setProfiles((current) => [...current.filter((item) => item.id !== profile.id), profile]);
    setSelectedId(profile.id);
    setPanel('conversation');
    setWorkspaceTab('agents');
    setNotice(agent ? `${agent.display_name} 已识别，可以继续配置。` : '填写 Agent 配置后即可开始对话。');
    setShowEditor(true);
  };

  const connectDetectedAgent = async (agent: DetectedAgent) => {
    if (!agent.installed || busy) return;
    const existing = profiles.find((item) => item.id === `local-${agent.id}`);
    const profile = existing ?? makeDetectedProfile(agent);
    setBusy(true);
    setError(null);
    try {
      const saved = await saveAgentProfile(profile);
      setProfiles(saved);
      setSelectedId(profile.id);
      setPanel('conversation');
      setWorkspaceTab('agents');
        setShowEditor(false);
      setNotice(`${agent.display_name} 的本地对话配置已保存。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const updateSelected = (patch: Partial<AgentProfile>) => { if (selected) setProfiles((current) => current.map((profile) => profile.id === selected.id ? { ...profile, ...patch, updated_at: now() } : profile)); };
  const selectProfile = (profile: AgentProfile) => { setSelectedId(profile.id); setWorkspaceTab('agents'); setPanel('conversation'); setError(null); setNotice(null); };

  const saveSelected = async () => { if (!selected) return; setBusy(true); setError(null); try { setProfiles(await saveAgentProfile(selected)); setSelectedId(selected.id); setShowEditor(false); setNotice(`${selected.name} 已保存。`); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); } };
  const removeSelected = async () => { if (!selected) return; setBusy(true); try { const next = await deleteAgentProfile(selected.id); setProfiles(next); setSelectedId(next[0]?.id ?? null); updateMessages(selected.id, () => []); setShowEditor(false); setNotice('Agent 已删除。'); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); } };
  const resetConversation = async () => { if (!selected || busy) return; setBusy(true); try { await resetAgentSession(selected.id); updateMessages(selected.id, () => []); setNotice('已创建新的对话会话。'); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); } };
  const testConnection = async () => { if (!selected || busy) return; if (selected.transport === 'mcp') { setNotice('MCP route 已配置。请从支持 MCP 的外部 Agent 客户端发起调用。'); return; } setBusy(true); setError(null); try { const response = selected.transport === 'acp' ? await runAgentPrompt({ profile: selected, prompt: 'Reply with exactly: connection ok', gatewayUrl }) : { text: await streamChat(selected, [{ id: 'probe', role: 'user', text: 'Reply with exactly: connection ok', created_at: now() }], gatewayUrl) }; updateMessages(selected.id, (current) => [...current, { id: `probe-${Date.now()}`, role: 'system', text: `Connection test · ${response.text}`, created_at: now(), status: 'complete' }]); setNotice('连接测试完成。'); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); } };

  async function submitPrompt(prompt: string) {
    if (!selected || selected.transport === 'mcp' || !selected.enabled || busy || sending.current) return;
    const profile = selected;
    const key = crypto.randomUUID();
    const createdAt = new Date();
    const userMessage: ChatMessage = { id: `${key}-user`, role: 'user', text: prompt, created_at: createdAt.toISOString() };
    const history = messages.filter((item): item is ChatMessage & { role: 'user' | 'assistant' } => item.role !== 'system')
      .map(({ role, text }) => ({ role, text }));

    sending.current = true;
    setPending({ profileId: profile.id, key, input: prompt, text: '', createdAt });
    updateMessages(profile.id, (items) => [...items, userMessage]);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const text = profile.transport === 'stream'
        ? await streamChat(profile, [...messages, userMessage], gatewayUrl, (delta) => {
          setPending((turn) => turn?.key === key ? { ...turn, text: turn.text + delta } : turn);
        })
        : (await runAgentPrompt({ profile, prompt, gatewayUrl, history })).text;
      updateMessages(profile.id, (items) => [...items, { id: `${key}-assistant`, role: 'assistant', text, created_at: now() }]);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      updateMessages(profile.id, (items) => [...items, { id: `${key}-error`, role: 'system', text: detail, created_at: now(), status: 'error' }]);
    } finally {
      sending.current = false;
      setPending(undefined);
      setBusy(false);
    }
  }
  const toggleSkill = (skillId: string) => { if (selected) updateSelected({ skills: selected.skills.includes(skillId) ? selected.skills.filter((id) => id !== skillId) : [...selected.skills, skillId] }); };

  const renderConversation = () => {
    if (!selected) return <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-[#71717a]"><Bot size={30} /><div className="text-[14px] text-[#d4d4d8]">创建你的第一个 Agent</div><p className="max-w-[360px] text-[11px] leading-relaxed">从本机 runtime 开始，或者手动配置一个 ACP、Stream 或 MCP Agent。</p><button type="button" onClick={() => createProfile()} className="rounded-[7px] bg-[#e4e4e7] px-3 py-2 text-[11px] font-medium text-[#141416]">开始配置</button></div>;
    const activeTurn = pending?.profileId === selected.id ? pending : undefined;
    const lastMessage = messages.at(-1);
    const systemMessage = lastMessage?.role === 'system' ? lastMessage : undefined;
    return <AgentThread key={selected.id}
      messages={messages
        .filter((item) => !activeTurn || item.id !== `${activeTurn.key}-user`)
        .map(({ id, role, text, created_at }) => ({ id, role, content: text, createdAt: new Date(created_at) }))}
      pending={activeTurn}
      enabled={!busy && selected.enabled && selected.transport !== 'mcp'}
      onSend={submitPrompt}
      labels={{ ...localChatLabels, placeholder: selected.transport === 'mcp' ? '由外部 MCP 客户端调用' : `给 ${selected.name} 一个任务…` }}
      assistantIdentity={<IntegrationIcon kind="agent" integrationId={selected.id} size={18} />}
      emptyState={<div className="cm-empty">
        <h2>{selected.transport === 'mcp' ? 'MCP 工具连接' : `和 ${selected.name} 开始工作`}</h2>
        {selected.transport === 'mcp' && <p>从已接入的 MCP 客户端发起工具调用。</p>}
      </div>}
      status={(notice || error || systemMessage) && <p className={error || systemMessage?.status === 'error' ? 'cm-error' : 'cm-chat-notice'}
        role={error || systemMessage?.status === 'error' ? 'alert' : 'status'}>{error ?? notice ?? systemMessage?.text}</p>}
      controls={<span className="cm-local-context">{[selected.transport.toUpperCase(), selected.dcc_mcp_enabled && 'DCC-MCP',
        ...selected.skills.map((id) => id.split(':').at(-1))].filter(Boolean).join(' · ')}</span>} />;
  };

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#121214]">
    <header className={workspaceTab === 'cuemesh' ? 'hidden' : 'flex items-center justify-between border-b border-[#242429] bg-[#151517] px-5 py-4'}><div><div className="flex items-center gap-2"><DccMcpBrand size={28} showLabel={false} /><h2 className="text-[15px] font-semibold text-[#f4f4f5]">Agent 接入</h2></div><p className="mt-1 pl-9 text-[11px] text-[#71717a]">管理本地 Agent、连接器和 DCC-MCP context</p></div><div className="flex items-center gap-2"><span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] ${gatewayReachable ? 'border-[#2b5a38] bg-[#17251a] text-[#9be65d]' : 'border-[#5b3d23] bg-[#2a2118] text-[#fdba74]'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{gatewayReachable ? 'Gateway ready' : 'Gateway offline'}</span><IconButton label="刷新本地状态" onClick={() => void refresh()}><RefreshCw size={14} /></IconButton></div></header>
    <nav className={workspaceTab === 'cuemesh' ? 'hidden' : 'flex items-center border-b border-[#242429] bg-[#151517] px-4 py-2'}><LobeSegmented value={workspaceTab} size="small" className="dcc-workspace-segmented" options={tabs.map((tab) => { const Icon = tab.icon; return { value: tab.id, label: <span className="flex items-center gap-1.5"><Icon size={13} />{tab.label}{typeof tab.count === 'number' && <span className="font-mono text-[9px] text-[#b7e5ef]">{tab.count}</span>}</span> }; })} onChange={(value) => setWorkspaceTab(value as WorkspaceTab)} /></nav>
    <div className={workspaceTab === 'cuemesh' ? 'flex min-h-0 min-w-0 flex-1' : 'hidden'}>
      <CueMeshView visible={visible && workspaceTab === 'cuemesh'} requestedDcc={requestedDcc} liveUnreal={liveUnreal}
        onManageLocal={(section) => setWorkspaceTab(section)} />
    </div>
    {workspaceTab === 'overview' && <div className="flex-1 overflow-y-auto p-5"><div className="mx-auto max-w-[1040px]"><div className="mb-5 flex items-end justify-between gap-5"><div><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">LOCAL CONTROL PLANE</div><h3 className="mt-2 text-[24px] font-semibold text-[#f4f4f5]">把 Agent 和 DCC 连接到同一个工作区</h3><p className="mt-2 max-w-[620px] text-[12px] text-[#85858d]">选择本机已有的 Agent runtime，配置 skill 和 DCC-MCP context，然后从同一个会话开始工作。</p></div><LobeButton type="primary" size="small" icon={<Plus size={13} />} onClick={() => createProfile()} className="dcc-lobe-action shrink-0">创建 Agent</LobeButton></div><div className="grid grid-cols-3 gap-3"><div className="rounded-[9px] border border-[#2b4434] bg-[#17251a] p-3.5"><div className="text-[10px] text-[#8db694]">Gateway</div><div className="mt-2 text-[18px] font-semibold text-[#dfffc2]">{gatewayReachable ? 'Ready' : 'Offline'}</div><div className="mt-1 font-mono text-[10px] text-[#6f8f75]">127.0.0.1:9765</div></div><div className="rounded-[9px] border border-[#2d3440] bg-[#191d24] p-3.5"><div className="text-[10px] text-[#8c9aaa]">Local runtimes</div><div className="mt-2 text-[18px] font-semibold text-[#dce8f3]">{installedAgents.length}</div><div className="mt-1 text-[10px] text-[#6e7784]">detected on this computer</div></div><div className="rounded-[9px] border border-[#2d3d43] bg-[#182326] p-3.5"><div className="text-[10px] text-[#8aaeb5]">Skills available</div><div className="mt-2 text-[18px] font-semibold text-[#d9f7fb]">{skills.length}</div><div className="mt-1 text-[10px] text-[#6d9299]">local and registry sources</div></div></div><section className="mt-5 rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-4"><div className="mb-3 flex items-center justify-between"><div><h4 className="text-[13px] font-semibold text-[#f4f4f5]">首次配置</h4><p className="mt-1 text-[10px] text-[#71717a]">完成这几步即可开始对话</p></div><div className="flex items-center gap-2"><span className="font-mono text-[10px] text-[#9be65d]">{readyCount} / {onboardingSteps.length} ready</span>{!onboardingComplete && <button type="button" onClick={() => { if (onboardingDismissed) { storageSet(ONBOARDING_STORAGE_KEY, 'false'); setOnboardingDismissed(false); } else { storageSet(ONBOARDING_STORAGE_KEY, 'true'); setOnboardingDismissed(true); } }} className="text-[10px] text-[#71717a]">{onboardingDismissed ? '重新打开' : '稍后再说'}</button>}</div></div><div className={onboardingDismissed && !onboardingComplete ? 'hidden' : 'divide-y divide-[#242429]'}>{onboardingSteps.map((step) => <button key={step.id} type="button" onClick={() => { setWorkspaceTab(step.target); if (step.id === 'agent' && !profiles.length) createProfile(); }} className="flex w-full items-center gap-3 py-3 text-left hover:bg-[#1e1e22]"><span className={`flex h-6 w-6 items-center justify-center rounded-full ${step.complete ? 'bg-[#20351f] text-[#9be65d]' : 'bg-[#28282d] text-[#77777f]'}`}>{step.complete ? <Check size={13} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}</span><span className="min-w-0 flex-1"><span className="block text-[12px] text-[#e4e4e7]">{step.label}</span><span className="block text-[10px] text-[#71717a]">{step.detail}</span></span><span className="rounded border border-[#303036] px-2 py-1 text-[10px] text-[#b7e5ef]">{step.complete ? '查看' : '设置'}</span></button>)}</div></section><section className="mt-5"><div className="mb-3 flex items-center justify-between"><div><h4 className="text-[13px] font-semibold text-[#f4f4f5]">On this computer</h4><p className="mt-1 text-[10px] text-[#71717a]">检测到的 runtime 可以一键接入为 Agent</p></div><button type="button" onClick={() => setWorkspaceTab('connectors')} className="text-[10px] text-[#b7e5ef]">查看全部</button></div><div className="grid grid-cols-2 gap-2.5">{installedAgents.slice(0, 4).map((agent) => <button key={agent.id} type="button" onClick={() => void connectDetectedAgent(agent)} className="flex items-center gap-3 rounded-[9px] border border-[#2a2a30] bg-[#18181b] p-3 text-left hover:border-[#4d7c82]"><IntegrationIcon kind="agent" integrationId={agent.id} size={32} /><span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium text-[#e4e4e7]">{agent.display_name}</span><span className="block truncate font-mono text-[10px] text-[#6e7c83]">{agent.version} · {(agent.supported_transports ?? []).join(' / ')}</span></span><Plus size={14} className="text-[#9be65d]" /></button>)}</div></section></div></div>}
    {workspaceTab === 'connectors' && <div className="flex-1 overflow-y-auto p-5"><div className="mx-auto max-w-[1040px]"><div className="mb-5 flex items-end justify-between"><div><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">LOCAL RUNTIMES</div><h3 className="mt-2 text-[22px] font-semibold text-[#f4f4f5]">Connectors</h3><p className="mt-1 text-[11px] text-[#71717a]">发现本机已安装的 Agent，并为它们创建可对话配置。</p></div><button type="button" onClick={() => void refresh()} className="flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef]"><RefreshCw size={12} />刷新</button></div><div className="grid grid-cols-2 gap-3">{detectedAgents.map((agent) => <button key={agent.id} type="button" disabled={!agent.installed} onClick={() => void connectDetectedAgent(agent)} className="flex min-h-[104px] items-start gap-3 rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-3.5 text-left hover:border-[#4d7c82] disabled:cursor-default disabled:opacity-60"><IntegrationIcon kind="agent" integrationId={agent.id} size={32} muted={!agent.installed} /><span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-[12px] font-semibold text-[#e4e4e7]">{agent.display_name}</span><span className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] ${agent.installed ? 'bg-[#20351f] text-[#9be65d]' : 'bg-[#242428] text-[#77777f]'}`}>{isAgentConnected(agent) ? 'Connected' : agent.installed ? 'Ready' : 'Unavailable'}</span></span><span className="mt-1 block truncate font-mono text-[10px] text-[#71717a]">{agent.version}</span><span className="mt-1 block truncate text-[10px] text-[#5f8e96]">{(agent.detected_from ?? []).join(' + ') || 'available profile'} · {(agent.supported_transports ?? []).join(' / ')}{agent.provider_count != null ? ` · ${agent.provider_count} providers` : ''}</span></span>{agent.installed && <span className={`mt-1 rounded-full px-2 py-1 text-[9px] font-medium ${isAgentConnected(agent) ? 'bg-[#20351f] text-[#9be65d]' : 'bg-[#202f3f] text-[#93c5fd]'}`}>{isAgentConnected(agent) ? '已接入' : '一键接入'}</span>}</button>)}</div></div></div>}
    {workspaceTab === 'skills' && <div className="flex-1 overflow-y-auto p-5"><div className="mx-auto max-w-[1040px]"><div className="mb-5"><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">LOCAL CAPABILITIES</div><h3 className="mt-2 text-[22px] font-semibold text-[#f4f4f5]">Skills</h3><p className="mt-1 text-[11px] text-[#71717a]">选择 skills 后，它们会注入 Agent 的 system context。{selected ? `当前 Agent · ${selected.name}` : '先选择一个 Agent 再挂载 skill。'}</p></div><div className="grid grid-cols-2 gap-2.5">{skills.map((skill) => { const enabled = selected?.skills.includes(skill.id) ?? false; return <button key={skill.id} type="button" disabled={!selected} onClick={() => toggleSkill(skill.id)} className={`flex items-start gap-3 rounded-[9px] border p-3 text-left ${enabled ? 'border-[#466b70] bg-[#1d3034]' : 'border-[#2a2a30] bg-[#18181b]'} disabled:cursor-default disabled:opacity-60`}><span className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#242428] text-[#b7e5ef]"><Sparkles size={13} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-medium text-[#e4e4e7]">{skill.name}</span><span className="mt-1 block line-clamp-2 text-[10px] text-[#77777f]">{skill.description}</span><span className="mt-1 block font-mono text-[9px] text-[#5f8e96]">{skill.source}</span></span>{enabled && <Check size={14} className="text-[#9be65d]" />}</button>; })}</div></div></div>}
    {workspaceTab === 'agents' && <AgentWorkspace className="cm-workbench" preset="desktop"
      layoutKey="dcc-mcp-desktop.local" layout={{ historyPercent: 23, previewPercent: 32 }}
      labels={{ history: 'Agent', conversation: '对话', preview: '预览' }}
      resizeLabels={{ history: '调整 Agent 侧栏宽度', preview: '调整预览宽度' }}
      selectedPanel={panel} onPanelChange={setPanel} previewVisible={preview}
      preview={<WorkspacePreview key={selectedId} liveUnreal={liveUnreal} />}
      history={<aside className="flex h-full min-h-0 flex-col bg-[#151517]" aria-label="本地 Agent"><div className="flex items-center justify-between border-b border-[#242429] px-3 py-3"><div><div className="text-[13px] font-medium text-[#f4f4f5]">Agent 工作区</div><div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#66666f]">local workspace</div></div><IconButton label="刷新本地 Agent" onClick={() => void refresh()}><RefreshCw size={14} /></IconButton></div><div className="flex items-center gap-2 border-b border-[#242429] px-3 py-2"><Search size={13} className="text-[#66666f]" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索 Agent" className="min-w-0 flex-1 bg-transparent text-[11px] text-[#ececef] outline-none placeholder:text-[#5c5c62]" /></div><div className="flex-1 overflow-y-auto p-2">{filteredProfiles.map((profile) => <button key={profile.id} type="button" aria-current={selectedId === profile.id ? 'page' : undefined} onClick={() => selectProfile(profile)} className={`mb-1 flex w-full items-center gap-2 rounded-[7px] px-2.5 py-2 text-left ${selectedId === profile.id ? 'bg-[#28282f] text-[#f4f4f5]' : 'text-[#a1a1aa] hover:bg-[#202024]'}`}><IntegrationIcon kind="agent" integrationId={profile.id || profile.name} size={28} /><span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium">{profile.name}</span><span className="block truncate font-mono text-[9px] text-[#66666f]">{profile.transport} · {profile.skills.length} skills</span></span><CircleDot size={10} className={profile.enabled ? 'text-[#22c55e]' : 'text-[#52525b]'} /></button>)}{!filteredProfiles.length && <div className="px-2 py-4 text-[11px] text-[#66666f]">还没有自定义 Agent</div>}</div><div className="border-t border-[#242429] p-2"><LobeButton type="primary" size="small" block icon={<Plus size={13} />} onClick={() => createProfile()} className="dcc-lobe-action">创建 Agent</LobeButton></div></aside>}>
      <section className="cm-conversation"><header className="flex items-center justify-between border-b border-[#242429] px-4 py-3"><div className="flex min-w-0 items-center gap-3"><IntegrationIcon kind="agent" integrationId={selected?.id ?? selected?.name ?? 'dcc-agent-sdk'} size={32} /><div className="min-w-0"><h2 className="truncate text-[14px] font-medium text-[#f4f4f5]">{selected?.name ?? '选择或创建一个 Agent'}</h2><p className="truncate text-[11px] text-[#71717a]">{selected?.description ?? '在侧边栏创建本地 Agent，并为它安装 skill。'}</p></div>{selected && <span className="rounded border border-[#285a65] bg-[#163237] px-2 py-0.5 font-mono text-[10px] text-[#72d5ef]">{selected.transport}</span>}</div><div className="flex items-center gap-1.5"><span className={`flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] ${gatewayReachable ? 'border-[#245635] bg-[#15271c] text-[#86efac]' : 'border-[#5b3d23] bg-[#2a2118] text-[#fdba74]'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />DCC-MCP {gatewayReachable ? 'ready' : 'offline'}</span>{selected && <><IconButton label="新建对话" onClick={() => void resetConversation()} disabled={busy}><RotateCcw size={14} /></IconButton><IconButton label="编辑 Agent" onClick={() => setShowEditor(true)}><Settings2 size={14} /></IconButton></>}
        <button type="button" aria-label="切换预览面板" aria-pressed={preview} title="切换预览面板" className="cm-icon"
          onClick={() => { setPanel(preview ? 'conversation' : 'preview'); setPreview(!preview); }}><PanelRight size={17} /></button>
      </div></header>{renderConversation()}</section>
    </AgentWorkspace>}
    {showEditor && selected && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-5"><div className="w-full max-w-[580px] rounded-[12px] border border-[#34343b] bg-[#18181b] p-5 shadow-2xl"><div className="mb-4 flex items-start justify-between"><div><div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#66666f]">AGENT CONFIGURATION</div><h3 className="mt-1 text-[16px] font-medium text-[#f4f4f5]">{selected.name}</h3><p className="mt-1 text-[11px] text-[#71717a]">配置连接方式、DCC context 和 system prompt。</p></div><IconButton label="关闭配置" onClick={() => setShowEditor(false)}><X size={15} /></IconButton></div><div className="grid grid-cols-2 gap-3 text-[11px]"><label className="space-y-1"><span className="text-[#8e8e93]">名称</span><input value={selected.name} onChange={(event) => updateSelected({ name: event.target.value })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none" /></label><label className="space-y-1"><span className="text-[#8e8e93]">Transport</span><select value={selected.transport} onChange={(event) => updateSelected({ transport: event.target.value as AgentTransport })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none"><option value="acp">ACP · local process</option><option value="stream">Stream · HTTP/SSE</option><option value="mcp">MCP · tool route</option></select></label><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">描述</span><input value={selected.description} onChange={(event) => updateSelected({ description: event.target.value })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none" /></label>{selected.transport === 'acp' ? <><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">ACP command</span><input value={selected.command ?? ''} onChange={(event) => updateSelected({ command: event.target.value || null })} placeholder="例如 gemini" className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f4f5] outline-none" /></label><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">Arguments</span><input value={selected.args.join(' ')} onChange={(event) => updateSelected({ args: event.target.value.trim() ? event.target.value.trim().split(/\s+/) : [] })} placeholder="例如 --acp" className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f4f5] outline-none" /></label></> : selected.transport === 'stream' ? <><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">Stream endpoint</span><input value={selected.endpoint ?? ''} onChange={(event) => updateSelected({ endpoint: event.target.value || null })} placeholder="https://…" className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f4f5] outline-none" /></label><label className="space-y-1"><span className="text-[#8e8e93]">Model</span><input value={selected.model ?? ''} onChange={(event) => updateSelected({ model: event.target.value || null })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f5f5] outline-none" /></label></> : null}<label className="col-span-2 flex items-center gap-2 rounded border border-[#2a2a30] bg-[#131315] px-2 py-2 text-[#d4d4d8]"><input type="checkbox" checked={selected.dcc_mcp_enabled} onChange={(event) => updateSelected({ dcc_mcp_enabled: event.target.checked })} /><span>为此 Agent 附加本地 DCC-MCP gateway context</span></label><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">System prompt</span><textarea rows={4} value={selected.system_prompt} onChange={(event) => updateSelected({ system_prompt: event.target.value })} className="w-full resize-none rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none" /></label></div><div className="mt-5 flex items-center justify-between"><button type="button" onClick={() => void removeSelected()} disabled={busy} className="flex items-center gap-1.5 text-[11px] text-[#fca5a5] disabled:opacity-40"><Trash2 size={13} />删除</button><div className="flex items-center gap-2"><button type="button" onClick={() => void testConnection()} disabled={busy} className="rounded border border-[#35506b] px-3 py-1.5 text-[11px] text-[#93c5fd] disabled:opacity-40">测试连接</button><LobeButton type="primary" size="small" icon={<Save size={13} />} onClick={() => void saveSelected()} disabled={busy} loading={busy}>保存 Agent</LobeButton></div></div></div></div>}
  </div>;
});
