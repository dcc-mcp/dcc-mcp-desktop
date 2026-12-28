import { AgentActivityDots } from '@auroraview/agent-ui/streaming-cards';
import { useVisibleActivity } from '../../vendor/conversation/ActivityDots';
import { ConversationReply } from '../../vendor/conversation/Reply';
import { planThrottledCommit } from '../../vendor/conversation/streamReveal';
import { FormEvent, KeyboardEvent, ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Check, CircleDot, LayoutDashboard, MessageSquare, Plug, Plus, RefreshCw, RotateCcw, Save, Search, Send, Settings2, Sparkles, Trash2, Users, Waypoints, X } from 'lucide-react';
import { Button as LobeButton, Segmented as LobeSegmented } from '@lobehub/ui';
import { deleteAgentProfile, listAgentProfiles, listAgentSkills, provisionAgent, resetAgentSession, runAgentPrompt, saveAgentProfile, scanLocalAgents } from '../../api/tauriCommands';
import IntegrationIcon from '../../components/IntegrationIcon';
import DccMcpBrand from '../../components/DccMcpBrand';
import { AgentInstallPanelHost } from '../../components/guidance/AgentInstallPanelHost';
import { AgentModelSelector } from '../../components/guidance/AgentModelSelector';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { BUDDY_ROLE_COLORS, BUDDY_STATUS_PRIORITY } from '../../types/buddy';
import CueMeshView, { type CueMeshModelControlState } from './CueMeshView';
import { detectedAgentTransport, unavailableAgentMessage } from './agentDiscovery';
import { publicAgentText, readLocalAgentReply, type ReplyPreview } from './localAgentStream';
import type { CueMeshRequest } from './cuemesh/chatRequests';
import type { WorkspaceLink } from './remote/workspaceClient';
import type { CueMeshOpenLocation } from '../tray/quickPanelContract';
import type { AgentProfile, AgentSkill, AgentTransport, DetectedAgent } from '../../types/agent';
import { resolveAgentCommand } from '../../lib/managedAgentResolver';

interface AgentCanvasViewProps {
  onWorkspaceChange?: (link?: WorkspaceLink) => void;
  gatewayUrl: string; gatewayReachable: boolean; gatewayVerified: boolean; visible: boolean; cueMeshRequest?: CueMeshRequest;
  quickPanelLocation?: { id: number; location: CueMeshOpenLocation };
  onQuickPanelLocationHandled?: (id: number) => void;
  onDesktopNavigate?: (route: 'dcc' | 'plugins' | 'artifacts' | 'daemon') => void;
}
type ChatRole = 'user' | 'assistant' | 'system';
type MessageStatus = 'pending' | 'streaming' | 'complete' | 'interrupted' | 'error';
type WorkspaceTab = 'overview' | 'agents' | 'connectors' | 'skills' | 'cuemesh';
type OnboardingStepId = 'runtime' | 'agent' | 'context';
interface ChatMessage { id: string; role: ChatRole; text: string; created_at: string; status?: MessageStatus }

const ONBOARDING_STORAGE_KEY = 'dcc-mcp.agent-onboarding.dismissed';
const SESSION_STORAGE_PREFIX = 'dcc-mcp.agent-session.v2';
const now = () => new Date().toISOString();
const storageGet = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const storageSet = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* best effort */ } };
const storageRemove = (key: string) => { try { localStorage.removeItem(key); } catch { /* best effort */ } };

function saveMessages(profileId: string, messages: ChatMessage[]) {
  storageSet(`${SESSION_STORAGE_PREFIX}.${profileId}`, JSON.stringify(messages));
}

function restoreMessages(saved: string | null): ChatMessage[] {
  if (!saved) return [];
  try {
    const rows = JSON.parse(saved);
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row: ChatMessage): ChatMessage[] => {
      if (!row || typeof row.text !== 'string' || typeof row.id !== 'string') return [];
      if (row.role === 'assistant') row = { ...row, text: publicAgentText(row.text) };
      // Local requests cannot resume. Keep partial output available for copying.
      if (row.role === 'assistant' && (row.status === 'pending' || row.status === 'streaming')) {
        return row.text.trim() ? [{ ...row, status: 'interrupted' }] : [];
      }
      return [row];
    });
  } catch {
    return [];
  }
}

const makeProfile = (seed?: Partial<AgentProfile>): AgentProfile => ({
  id: seed?.id ?? `agent-${Date.now()}`, name: seed?.name ?? 'New DCC Agent',
  description: seed?.description ?? 'A local agent connected to DCC-MCP.', transport: seed?.transport ?? 'acp',
  command: seed?.command ?? null, args: seed?.args ?? [], endpoint: seed?.endpoint ?? null,
  model: seed?.model ?? null, system_prompt: seed?.system_prompt ?? 'You are a precise DCC production assistant.',
  skills: seed?.skills ?? [], dcc_mcp_enabled: seed?.dcc_mcp_enabled ?? true, enabled: seed?.enabled ?? true,
  created_at: seed?.created_at ?? now(), updated_at: now(),
});

function MessageText({ text }: { text: string }) {
  return <div className="space-y-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed">{text.split('\n').map((line, index) => <span key={`${index}-${line.slice(0, 8)}`} className="block min-h-[1em]">{line || ' '}</span>)}</div>;
}

function IconButton({ label, onClick, children, disabled = false }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="rounded-[7px] border border-transparent p-1.5 text-[#85858d] transition-colors hover:border-[#303036] hover:bg-[#242428] hover:text-[#f4f4f5] disabled:cursor-not-allowed disabled:opacity-40">{children}</button>;
}

async function streamChat(
  profile: AgentProfile, messages: ChatMessage[], gatewayUrl: string,
  signal: AbortSignal, onText?: ReplyPreview,
) {
  const endpoint = profile.endpoint?.trim();
  if (!endpoint) throw new Error('Stream agent endpoint is empty.');
  const instructions = [profile.system_prompt.trim(), profile.skills.length ? `Enabled local skills: ${profile.skills.join(', ')}` : ''].filter(Boolean).join('\n\n');
  const response = await fetch(endpoint, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json, text/plain' },
    body: JSON.stringify({ model: profile.model || undefined, messages: [...(instructions ? [{ role: 'system', content: instructions }] : []), ...messages.filter((item) => item.role !== 'system').map(({ role, text }) => ({ role, content: text }))], stream: true, metadata: { dcc_mcp_gateway: gatewayUrl, dcc_mcp_skills: profile.skills } }),
  });
  return readLocalAgentReply(response, onText);
}

const LocalReply = memo(function LocalReply({ message, visible }: { message: ChatMessage; visible: boolean }) {
  const running = message.status === 'pending' || message.status === 'streaming';
  const active = useVisibleActivity(visible && running);
  return <>
    <ConversationReply text={message.text} running={running} waiting="" copy="复制回复" />
    {active && <p className="av-run-status" role="status" aria-live="polite">
      <AgentActivityDots variant="compact" />
      {message.text ? '正在回复' : '等待首段回复'}
    </p>}
    {message.status === 'interrupted' && <div className="dc-system" role="status">回复已中断</div>}
  </>;
});

export default memo(function AgentCanvasView({ gatewayUrl, gatewayReachable, gatewayVerified, visible, cueMeshRequest,
  quickPanelLocation, onQuickPanelLocationHandled, onDesktopNavigate, onWorkspaceChange }: AgentCanvasViewProps) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]); const [skills, setSkills] = useState<AgentSkill[]>([]); const [detectedAgents, setDetectedAgents] = useState<DetectedAgent[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [localSession, setLocalSession] = useState<{
    profileId: string; signal: AbortSignal; messages: ChatMessage[]; pending: boolean;
  } | null>(null);
  const session = localSession?.profileId === selectedId ? localSession : null;
  const { profileId: ownerId, messages = [] } = session ?? {};
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const draft = selectedId ? drafts.get(selectedId) ?? '' : '';
  const setDraft = (value: string) => setDrafts(current => {
    if (!selectedId) return current;
    const next = new Map(current);
    if (value) next.set(selectedId, value);
    else next.delete(selectedId);
    return next;
  });
  const [search, setSearch] = useState('');
  const [managing, setManaging] = useState(false);
  const busy = managing || !!session?.pending;
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('cuemesh'); const [showEditor, setShowEditor] = useState(false); const [error, setError] = useState<string | null>(null); const [notice, setNotice] = useState<string | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => storageGet(ONBOARDING_STORAGE_KEY) === 'true');
  const managementLoaded = useRef(false);
  const buddySidecar = useBuddyStore((state) => state.sidecar);
  const buddySessions = useBuddyStore((state) => state.sessions);
  const buddyTransport = useBuddyStore((state) => state.transport);
  const [installRefreshToken, setInstallRefreshToken] = useState(0);
  const [cueMeshModelState, setCueMeshModelState] = useState<CueMeshModelControlState | null>(null);
  const topBuddySession = useMemo(
    () =>
      [...buddySessions].sort(
        (left, right) => BUDDY_STATUS_PRIORITY[right.status] - BUDDY_STATUS_PRIORITY[left.status],
      )[0] ?? null,
    [buddySessions],
  );

  const refresh = async (syncInstallPanel = false) => { setError(null); if (syncInstallPanel) setInstallRefreshToken((token) => token + 1); try { const [saved, localSkills, localAgents] = await Promise.all([listAgentProfiles(), listAgentSkills(), scanLocalAgents()]); const savedIds = new Set(saved.map((profile) => profile.id)); const mergedAgents = localAgents.map((agent) => ({ ...agent, connected: agent.connected || savedIds.has(`local-${agent.id}`) })); setProfiles(saved); setSkills(localSkills); setDetectedAgents(mergedAgents); setSelectedId((current) => current ?? saved[0]?.id ?? null); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } };
  useEffect(() => {
    if (!visible || workspaceTab === 'cuemesh' || managementLoaded.current) return;
    managementLoaded.current = true;
    void refresh();
  }, [visible, workspaceTab]);
  useEffect(() => { if (cueMeshRequest) setWorkspaceTab('cuemesh'); }, [cueMeshRequest]);
  useEffect(() => { if (quickPanelLocation) setWorkspaceTab('cuemesh'); }, [quickPanelLocation]);
  useEffect(() => {
    if (!selectedId) {
      setLocalSession(null);
      return;
    }
    const owner = new AbortController();
    setLocalSession({
      profileId: selectedId, signal: owner.signal, pending: false,
      messages: restoreMessages(storageGet(`${SESSION_STORAGE_PREFIX}.${selectedId}`)),
    });
    return () => owner.abort();
  }, [selectedId]);

  useEffect(() => {
    if (ownerId && messages.length) saveMessages(ownerId, messages);
  }, [messages, ownerId]);

  const updateSession = (changes: { messages?: ChatMessage[]; pending?: boolean }) => {
    // A profile can be reopened before its previous request settles.
    if (!session || session.signal.aborted) return;
    setLocalSession(current => current?.signal === session.signal ? { ...current, ...changes } : current);
  };

  const selected = useMemo(() => profiles.find((profile) => profile.id === selectedId) ?? null, [profiles, selectedId]);
  const installedAgents = detectedAgents.filter((agent) => agent.installed);
  const handleCueMeshModelSelect = useCallback(async (value: string) => {
    if (!cueMeshModelState) return;
    setError(null);
    try {
      await cueMeshModelState.onSelect(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [cueMeshModelState]);
  const handleInstallAgentsChanged = useCallback((nextAgents: DetectedAgent[]) => {
    const savedIds = new Set(profiles.map((profile) => profile.id));
    setDetectedAgents(nextAgents.map((agent) => ({
      ...agent,
      connected: agent.connected || savedIds.has(`local-${agent.id}`),
    })));
  }, [profiles]);
  const filteredProfiles = useMemo(() => { const query = search.trim().toLowerCase(); return query ? profiles.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(query)) : profiles; }, [profiles, search]);
  const isAgentConnected = (agent: DetectedAgent) => agent.connected || profiles.some((profile) => profile.id === `local-${agent.id}`);
  const onboardingSteps: Array<{ id: OnboardingStepId; label: string; detail: string; target: WorkspaceTab; complete: boolean }> = [
    { id: 'runtime', label: '确认本地 Agent runtime', detail: '发现已安装的 ACP、Stream 或 MCP runtime', target: 'connectors', complete: installedAgents.length > 0 },
    { id: 'agent', label: '配置一个 Agent', detail: '选择连接方式并保存一个可对话的 Agent profile', target: 'agents', complete: profiles.length > 0 },
    { id: 'context', label: '挂载 skills 和 DCC context', detail: '让 Agent 能调用本地制作流程和 DCC-MCP gateway', target: 'skills', complete: profiles.some((profile) => profile.dcc_mcp_enabled || profile.skills.length > 0) },
  ];
  const readyCount = onboardingSteps.filter((step) => step.complete).length; const onboardingComplete = readyCount === onboardingSteps.length;
  const tabs: Array<{ id: WorkspaceTab; label: string; count?: number; icon: typeof LayoutDashboard }> = [{ id: 'overview', label: 'Overview', icon: LayoutDashboard }, { id: 'agents', label: 'Agents', count: profiles.length, icon: Users }, { id: 'connectors', label: 'Connectors', count: installedAgents.length, icon: Plug }, { id: 'skills', label: 'Skills', count: skills.length, icon: Sparkles }, { id: 'cuemesh', label: 'CueMesh', icon: Waypoints }];

  const makeDetectedProfile = (agent: DetectedAgent, transport: AgentTransport): AgentProfile => {
    const resolved = resolveAgentCommand(agent);
    return makeProfile({
      id: `local-${agent.id}`,
      name: agent.display_name,
      description: `${agent.display_name} detected on this computer.`,
      transport,
      command: resolved.command ?? agent.id,
      args: resolved.args,
    });
  };

  const createProfile = () => {
    const profile = makeProfile();
    setProfiles((current) => [...current.filter((item) => item.id !== profile.id), profile]);
    setSelectedId(profile.id);
    setWorkspaceTab('agents');
    setNotice('填写 Agent 配置后即可开始对话。');
    setShowEditor(true);
  };

  const connectDetectedAgent = async (agent: DetectedAgent) => {
    if (!agent.installed || busy) return;
    const existing = profiles.find((item) => item.id === `local-${agent.id}`);
    if (existing) {
      setSelectedId(existing.id);
      setWorkspaceTab('agents');
      setShowEditor(false);
      setError(null);
      setNotice('已打开保存的配置，请先测试连接。');
      return;
    }
    const transport = detectedAgentTransport(agent);
    if (!transport) {
      setError(null);
      setNotice(unavailableAgentMessage(agent));
      return;
    }
    const profile = makeDetectedProfile(agent, transport);
    setManaging(true);
    setError(null);
    let provisioningNotice = '';
    try {
      if (agent.managed_config_supported === false) {
        provisioningNotice = `${agent.display_name} 的聊天配置已保存，请测试连接；DCC 能力取决于该 Agent 的 MCP 支持。`;
      } else {
        try {
          await provisionAgent(agent.id, 'dual', true);
        } catch (cause) {
          provisioningNotice = `本地 profile 已保存，但 ${agent.display_name} 的受管配置未写入。${cause instanceof Error ? cause.message : String(cause)}`;
        }
      }
      const saved = await saveAgentProfile(profile);
      setProfiles(saved);
      setDetectedAgents((current) => current.map((item) => item.id === agent.id ? { ...item, connected: true } : item));
      setSelectedId(profile.id);
      setWorkspaceTab('agents');
      setShowEditor(false);
      setNotice(provisioningNotice || (profile.transport === 'mcp'
        ? `${agent.display_name} 的工具路由配置已保存；内置对话需要支持的聊天适配器。`
        : `${agent.display_name} 的配置已保存，请先测试连接。`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setManaging(false);
    }
  };
  const updateSelected = (patch: Partial<AgentProfile>) => { if (selected) setProfiles((current) => current.map((profile) => profile.id === selected.id ? { ...profile, ...patch, updated_at: now() } : profile)); };
  const selectProfile = (profile: AgentProfile) => { setSelectedId(profile.id); setWorkspaceTab('agents'); setError(null); setNotice(null); };

  const saveSelected = async () => { if (!selected) return; setManaging(true); setError(null); try { setProfiles(await saveAgentProfile(selected)); setSelectedId(selected.id); setShowEditor(false); setNotice(`${selected.name} 已保存。`); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setManaging(false); } };
  const removeSelected = async () => { if (!selected) return; setManaging(true); try { const next = await deleteAgentProfile(selected.id); setProfiles(next); setSelectedId(next[0]?.id ?? null); setDraft(''); setShowEditor(false); setNotice('Agent 已删除。'); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setManaging(false); } };
  const resetConversation = async () => {
    if (!selected || !session || busy) return;
    updateSession({ pending: true });
    try {
      await resetAgentSession(selected.id);
      if (session.signal.aborted) return;
      storageRemove(`${SESSION_STORAGE_PREFIX}.${session.profileId}`);
      updateSession({ messages: [] });
      setNotice('已创建新的对话会话。');
    } catch {
      if (!session.signal.aborted) setError('新建对话失败，请重试。');
    } finally {
      updateSession({ pending: false });
    }
  };

  const testConnection = async () => {
    if (!selected || !session || busy) return;
    if (selected.transport === 'mcp') {
      setNotice('MCP route 已配置。请从支持 MCP 的外部 Agent 客户端发起调用。');
      return;
    }
    updateSession({ pending: true });
    setError(null);
    const prompt = 'Reply with exactly: connection ok';
    try {
      const text = selected.transport === 'acp'
        ? publicAgentText((await runAgentPrompt({ profile: selected, prompt, gatewayUrl })).text)
        : await streamChat(selected, [{ id: 'probe', role: 'user', text: prompt, created_at: now() }], gatewayUrl, session.signal);
      if (session.signal.aborted) return;
      updateSession({ messages: [...messages, {
        id: `probe-${Date.now()}`, role: 'system', text: `Connection test · ${text}`, created_at: now(), status: 'complete',
      }] });
      setNotice('连接测试完成。');
    } catch {
      if (!session.signal.aborted) setError('Agent 连接测试失败，请检查连接配置。');
    } finally {
      updateSession({ pending: false });
    }
  };

  const submitPrompt = async (event: FormEvent) => {
    event.preventDefault();
    const prompt = draft.trim();
    if (!selected || !session || session.signal.aborted || !prompt || busy) return;
    if (selected.transport === 'mcp') {
      setNotice('MCP route 不提供 Desktop 内置聊天。请使用已接入的 MCP client 调用本地 gateway。');
      return;
    }

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`, role: 'user', text: prompt, created_at: now(), status: 'complete',
    };
    const next = [...messages, userMessage];
    const assistant: ChatMessage = {
      id: `assistant-${Date.now()}`, role: 'assistant', text: '', created_at: now(),
      status: selected.transport === 'stream' ? 'streaming' : 'pending',
    };
    updateSession({ messages: [...next, assistant], pending: true });
    setDraft('');
    setError(null);
    setNotice(null);

    let text = '';
    let status: MessageStatus = 'complete';
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    let lastPreview = 0;
    const publish = () => {
      clearTimeout(previewTimer);
      previewTimer = undefined;
      lastPreview = performance.now();
      updateSession({ messages: [...next, { ...assistant, text }] });
    };
    const interrupt = () => {
      clearTimeout(previewTimer);
      // Flush the last coalesced delta to its original transcript before detaching.
      saveMessages(session.profileId, text.trim() ? [...next, { ...assistant, text, status: 'interrupted' }] : next);
    };
    session.signal.addEventListener('abort', interrupt, { once: true });
    try {
      if (selected.transport === 'stream') {
        text = await streamChat(selected, next, gatewayUrl, session.signal, (published, snapshot) => {
          if (session.signal.aborted) return;
          text = published;
          const plan = planThrottledCommit(lastPreview, performance.now(), 50);
          if (snapshot || plan.immediate) publish();
          else if (!previewTimer && 'delayMs' in plan) previewTimer = setTimeout(publish, plan.delayMs);
        });
      } else {
        const history = messages
          .filter((item): item is ChatMessage & { role: 'user' | 'assistant' } => item.role !== 'system')
          .map(({ role, text }) => ({ role, text }));
        const response = await runAgentPrompt({ profile: selected, prompt, gatewayUrl, history });
        text = publicAgentText(response.text);
        if (response.stop_reason && response.stop_reason !== 'end_turn') status = 'interrupted';
      }
    } catch {
      status = 'interrupted';
    } finally {
      clearTimeout(previewTimer);
      session.signal.removeEventListener('abort', interrupt);
    }
    const reply: ChatMessage = text.trim()
      ? { ...assistant, text, status }
      : { id: `error-${Date.now()}`, role: 'system', text: '未收到 Agent 回复，请检查连接后重试。', created_at: now(), status: 'error' };
    updateSession({ messages: [...next, reply], pending: false });
  };
  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } };
  const toggleSkill = (skillId: string) => { if (selected) updateSelected({ skills: selected.skills.includes(skillId) ? selected.skills.filter((id) => id !== skillId) : [...selected.skills, skillId] }); };

  const renderConversation = () => {
    if (!selected) return <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-[#71717a]"><Bot size={30} /><div className="text-[14px] text-[#d4d4d8]">创建你的第一个 Agent</div><p className="max-w-[360px] text-[11px] leading-relaxed">从本机 runtime 开始，或者手动配置一个 ACP、Stream 或 MCP Agent。</p><button type="button" onClick={() => createProfile()} className="rounded-[7px] bg-[#e4e4e7] px-3 py-2 text-[11px] font-medium text-[#141416]">开始配置</button></div>;
    return <>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#242429] px-4 py-2"><span className="mr-1 font-mono text-[9px] uppercase tracking-[0.12em] text-[#66666f]">context</span>{selected.skills.map((skillId) => <span key={skillId} className="rounded bg-[#20252b] px-2 py-1 font-mono text-[10px] text-[#b7e5ef]">{skillId.split(':').pop()}</span>)}{selected.dcc_mcp_enabled && <span className="rounded bg-[#1e2c25] px-2 py-1 font-mono text-[10px] text-[#86efac]">dcc-mcp gateway</span>}{!selected.skills.length && !selected.dcc_mcp_enabled && <span className="text-[10px] text-[#66666f]">未附加 context</span>}</div>
      <div className="dc-transcript flex-1 space-y-4 overflow-y-auto p-4">
        {selected.transport === 'mcp' && <div className="mx-auto mt-12 max-w-[560px] rounded-[10px] border border-[#2b4d55] bg-[#162a31] p-4 text-center"><Waypoints size={24} className="mx-auto mb-3 text-[#8bd5df]" /><div className="text-[14px] text-[#d4d4d8]">MCP tool route 已就绪</div><p className="mt-2 text-[11px] leading-relaxed text-[#9fc1c5]">这个 Agent 由外部 MCP client 发起调用。Desktop 负责保存 route 和 DCC-MCP context，不会伪装成聊天进程。</p></div>}
        {!messages.length && selected.transport !== 'mcp' && <div className="mx-auto mt-12 max-w-[520px] text-center"><MessageSquare size={24} className="mx-auto mb-3 text-[#3f3f46]" /><div className="text-[14px] text-[#d4d4d8]">和 {selected.name} 开始工作</div><p className="mt-1 text-[11px] leading-relaxed text-[#71717a]">Agent 可以检查场景、调用 DCC-MCP 工具，或者执行本地工作流。</p><div className="mt-5 grid gap-2 sm:grid-cols-3">{['检查当前 DCC 连接', '总结当前场景状态', '列出可用制作 skills'].map((suggestion) => <button key={suggestion} type="button" onClick={() => setDraft(suggestion)} className="rounded-[8px] border border-[#2a2a30] bg-[#18181b] px-2.5 py-2 text-left text-[10px] text-[#a1a1aa] hover:border-[#4d7c82] hover:text-[#e4e4e7]">{suggestion}</button>)}</div></div>}
        {messages.map(message => <div key={message.id} className="mx-auto max-w-[720px]">
          {message.role === 'system'
            ? <div className="dc-system" role={message.status === 'error' ? 'alert' : 'status'}><MessageText text={message.text} /></div>
            : message.role === 'user'
              ? <div className="dc-request">{message.text}</div>
              : <LocalReply message={message} visible={visible} />}
        </div>)}
      </div>
      {(notice || error) && <div role={error ? 'alert' : 'status'} className={`mx-4 mb-2 flex items-center justify-between gap-3 rounded-[7px] border px-3 py-2 text-[11px] ${error ? 'border-[#5b2d31] bg-[#2a191b] text-[#fca5a5]' : 'border-[#2b4d55] bg-[#162a31] text-[#b7e5ef]'}`}><span>{error ?? notice}</span><button type="button" aria-label="关闭提示" onClick={() => { setError(null); setNotice(null); }}><X size={13} /></button></div>}
      <form onSubmit={submitPrompt} className="border-t border-[#242429] p-3"><div className="rounded-[10px] border border-[#303036] bg-[#171719] p-2 transition-colors focus-within:border-[#4e7a84]"><textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onComposerKeyDown} rows={3} disabled={selected.transport === 'mcp'} placeholder={selected.transport === 'mcp' ? 'MCP route 由外部 client 调用' : `给 ${selected.name} 一个任务…`} className="w-full resize-none bg-transparent px-1 text-[12px] leading-relaxed text-[#f4f4f5] outline-none placeholder:text-[#66666f] disabled:cursor-not-allowed disabled:opacity-50" /><div className="flex items-center justify-between gap-3 pt-1"><span className="min-w-0 truncate font-mono text-[9px] text-[#66666f]">{selected.dcc_mcp_enabled ? 'DCC-MCP context attached' : 'No DCC context'} · {selected.transport === 'mcp' ? 'external MCP client' : 'Enter 发送 · Shift+Enter 换行'}</span><button type="submit" disabled={!session || busy || !draft.trim() || selected.transport === 'mcp'} className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] bg-[#e4e4e7] px-3 py-1.5 text-[11px] font-medium text-[#141416] disabled:cursor-not-allowed disabled:opacity-40">{busy ? '处理中…' : '发送'}<Send size={12} /></button></div></div></form>
    </>;
  };

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#121214]">
    <header className={workspaceTab === 'cuemesh' ? 'hidden' : 'flex items-center justify-between border-b border-[#242429] bg-[#151517] px-5 py-4'}><div><div className="flex items-center gap-2"><DccMcpBrand size={28} showLabel={false} /><h2 className="text-[15px] font-semibold text-[#f4f4f5]">Agent 接入</h2></div><p className="mt-1 pl-9 text-[11px] text-[#71717a]">管理本地 Agent、连接器和 DCC-MCP context</p></div><div className="flex items-center gap-2"><span className="flex items-center gap-1.5 rounded-full border border-[#2d3740] bg-[#181c22] px-2.5 py-1 font-mono text-[10px] text-[#b7e5ef]"><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: topBuddySession ? BUDDY_ROLE_COLORS[topBuddySession.role] : buddySidecar.state === 'running' ? '#22c55e' : '#71717a' }} />Buddy {buddySidecar.state === 'running' ? `${buddySessions.length} active (${buddyTransport})` : buddySidecar.mode}</span><span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] ${gatewayReachable && gatewayVerified ? 'border-[#2b5a38] bg-[#17251a] text-[#9be65d]' : gatewayReachable ? 'border-[#65452b] bg-[#241e18] text-[#f0c38a]' : 'border-[#5b3d23] bg-[#2a2118] text-[#fdba74]'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{gatewayReachable ? gatewayVerified ? 'Gateway verified' : 'External gateway' : 'Gateway offline'}</span><IconButton label="刷新本地状态" onClick={() => void refresh(true)}><RefreshCw size={14} /></IconButton></div></header>
    <nav className={workspaceTab === 'cuemesh' ? 'hidden' : 'flex items-center border-b border-[#242429] bg-[#151517] px-4 py-2'}><LobeSegmented value={workspaceTab} size="small" className="dcc-workspace-segmented" options={tabs.map((tab) => { const Icon = tab.icon; return { value: tab.id, label: <span className="flex items-center gap-1.5"><Icon size={13} />{tab.label}{typeof tab.count === 'number' && <span className="font-mono text-[9px] text-[#b7e5ef]">{tab.count}</span>}</span> }; })} onChange={(value) => setWorkspaceTab(value as WorkspaceTab)} /></nav>
    {workspaceTab !== 'cuemesh' && workspaceTab !== 'agents' && (notice || error) && <div role={error ? 'alert' : 'status'} className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-[7px] border border-[#35506b] px-3 py-2 text-[11px] text-[#b7e5ef]"><span>{error ?? notice}</span><button type="button" aria-label="关闭提示" onClick={() => { setError(null); setNotice(null); }}><X size={13} /></button></div>}
    <div className={workspaceTab === 'cuemesh' ? 'flex min-h-0 min-w-0 flex-1' : 'hidden'}>
      <CueMeshView visible={visible && workspaceTab === 'cuemesh'} modelControlsActive={visible && workspaceTab === 'overview'} chatRequest={cueMeshRequest}
        quickPanelLocation={quickPanelLocation}
        onQuickPanelLocationHandled={onQuickPanelLocationHandled}
        onModelStateChange={setCueMeshModelState}
        onWorkspaceChange={onWorkspaceChange}
        onManageLocal={(section) => setWorkspaceTab(section)} onDesktopNavigate={onDesktopNavigate} />
    </div>
    {workspaceTab === 'overview' && <div className="flex-1 overflow-y-auto p-5"><div className="mx-auto max-w-[1040px]"><div className="mb-5 flex items-end justify-between gap-5"><div><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">LOCAL CONTROL PLANE</div><h3 className="mt-2 text-[24px] font-semibold text-[#f4f4f5]">把 Agent 和 DCC 连接到同一个工作区</h3><p className="mt-2 max-w-[620px] text-[12px] text-[#85858d]">选择本机已有的 Agent runtime，配置 skill 和 DCC-MCP context，然后从同一个会话开始工作。</p></div><LobeButton type="primary" size="small" icon={<Plus size={13} />} onClick={() => createProfile()} className="dcc-lobe-action shrink-0">创建 Agent</LobeButton></div><div className="grid grid-cols-3 gap-3"><div className="rounded-[9px] border border-[#2b4434] bg-[#17251a] p-3.5"><div className="text-[10px] text-[#8db694]">Gateway</div><div className="mt-2 text-[18px] font-semibold text-[#dfffc2]">{gatewayReachable ? gatewayVerified ? 'Ready' : 'External' : 'Offline'}</div><div className="mt-1 font-mono text-[10px] text-[#6f8f75]">{gatewayUrl}</div></div><div className="rounded-[9px] border border-[#2d3440] bg-[#191d24] p-3.5"><div className="text-[10px] text-[#8c9aaa]">Local runtimes</div><div className="mt-2 text-[18px] font-semibold text-[#dce8f3]">{installedAgents.length}</div><div className="mt-1 text-[10px] text-[#6e7784]">detected on this computer</div></div><div className="rounded-[9px] border border-[#2d3d43] bg-[#182326] p-3.5"><div className="text-[10px] text-[#8aaeb5]">Skills available</div><div className="mt-2 text-[18px] font-semibold text-[#d9f7fb]">{skills.length}</div><div className="mt-1 text-[10px] text-[#6d9299]">local and registry sources</div></div></div><section className="mt-5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"><div className="mb-3 flex items-start justify-between gap-3"><div className="min-w-0"><h4 className="text-[13px] font-semibold text-[var(--dcc-text)]">当前会话模型</h4><p className="mt-1 text-[10px] text-[var(--dcc-muted)]">{cueMeshModelState?.agentName ? `${cueMeshModelState.agentName} · ` : ''}{cueMeshModelState?.detail ?? '模型状态同步自当前 CueMesh 会话。'}</p></div>{cueMeshModelState?.onRetry && <button type="button" onClick={cueMeshModelState.onRetry} className="shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] px-2.5 py-1 text-[10px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">{cueMeshModelState.status === 'error' ? '重试' : '加载模型选项'}</button>}</div>{cueMeshModelState?.error && <div role="alert" className="mb-2 rounded-[7px] border border-[var(--dcc-failed)] bg-[var(--dcc-canvas)] px-2.5 py-1.5 text-[10.5px] text-[var(--dcc-failed)]">{cueMeshModelState.error}</div>}{cueMeshModelState?.status === 'ready' && cueMeshModelState.models.length > 0 ? <AgentModelSelector models={cueMeshModelState.models} value={cueMeshModelState.value} onChange={handleCueMeshModelSelect} disabled={cueMeshModelState.disabled} compact /> : <div className="rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-3 text-[11px] text-[var(--dcc-muted)]">{cueMeshModelState?.status === 'loading' ? (cueMeshModelState.detail ?? '正在读取 CueMesh 模型选项…') : cueMeshModelState?.status === 'error' ? '暂时无法读取可选模型，请重试或前往 CueMesh 查看状态。' : (cueMeshModelState?.detail ?? '等待 CueMesh 连接后加载可用模型。')}</div>}</section><section className="mt-5 rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-4"><div className="mb-3 flex items-center justify-between"><div><h4 className="text-[13px] font-semibold text-[#f4f4f5]">首次配置</h4><p className="mt-1 text-[10px] text-[#71717a]">完成这几步即可开始对话</p></div><div className="flex items-center gap-2"><span className="font-mono text-[10px] text-[#9be65d]">{readyCount} / {onboardingSteps.length} ready</span>{!onboardingComplete && <button type="button" onClick={() => { if (onboardingDismissed) { storageRemove(ONBOARDING_STORAGE_KEY); setOnboardingDismissed(false); } else { storageSet(ONBOARDING_STORAGE_KEY, 'true'); setOnboardingDismissed(true); } }} className="text-[10px] text-[#71717a]">{onboardingDismissed ? '重新打开' : '稍后再说'}</button>}</div></div><div className={onboardingDismissed && !onboardingComplete ? 'hidden' : 'divide-y divide-[#242429]'}>{onboardingSteps.map((step) => <button key={step.id} type="button" onClick={() => { setWorkspaceTab(step.target); if (step.id === 'agent' && !profiles.length) createProfile(); }} className="flex w-full items-center gap-3 py-3 text-left hover:bg-[#1e1e22]"><span className={`flex h-6 w-6 items-center justify-center rounded-full ${step.complete ? 'bg-[#20351f] text-[#9be65d]' : 'bg-[#28282d] text-[#77777f]'}`}>{step.complete ? <Check size={13} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}</span><span className="min-w-0 flex-1"><span className="block text-[12px] text-[#e4e4e7]">{step.label}</span><span className="block text-[10px] text-[#71717a]">{step.detail}</span></span><span className="rounded border border-[#303036] px-2 py-1 text-[10px] text-[#b7e5ef]">{step.complete ? '查看' : '设置'}</span></button>)}</div></section><section className="mt-5"><div className="mb-3 flex items-center justify-between"><div><h4 className="text-[13px] font-semibold text-[#f4f4f5]">On this computer</h4><p className="mt-1 text-[10px] text-[#71717a]">检测到的 runtime 可以一键接入为 Agent</p></div><button type="button" onClick={() => setWorkspaceTab('connectors')} className="text-[10px] text-[#b7e5ef]">查看全部</button></div><div className="grid grid-cols-2 gap-2.5">{installedAgents.slice(0, 4).map((agent) => <button key={agent.id} type="button" onClick={() => void connectDetectedAgent(agent)} className="flex items-center gap-3 rounded-[9px] border border-[#2a2a30] bg-[#18181b] p-3 text-left hover:border-[#4d7c82]"><IntegrationIcon kind="agent" integrationId={agent.id} size={32} /><span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium text-[#e4e4e7]">{agent.display_name}</span><span className="block truncate font-mono text-[10px] text-[#6e7c83]">{agent.version} · {(agent.supported_transports ?? []).join(' / ') || '无自动连接'}</span></span><Plus size={14} className="text-[#9be65d]" /></button>)}</div></section></div></div>}
    {workspaceTab === 'connectors' && <div className="flex-1 overflow-y-auto p-5"><div className="mx-auto max-w-[1040px]"><div className="mb-5 flex items-end justify-between"><div><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">LOCAL RUNTIMES</div><h3 className="mt-2 text-[22px] font-semibold text-[#f4f4f5]">Connectors</h3><p className="mt-1 text-[11px] text-[#71717a]">发现本机已安装的 Agent，并为它们创建可对话配置。</p></div><button type="button" onClick={() => void refresh(true)} className="flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef]"><RefreshCw size={12} />刷新</button></div><AgentInstallPanelHost refreshToken={installRefreshToken} onAgentsChanged={handleInstallAgentsChanged} /><div className="mt-5 grid grid-cols-2 gap-3">{detectedAgents.map((agent) => <button key={agent.id} type="button" disabled={!agent.installed} onClick={() => void connectDetectedAgent(agent)} className="flex min-h-[104px] items-start gap-3 rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-3.5 text-left hover:border-[#4d7c82] disabled:cursor-default disabled:opacity-60"><IntegrationIcon kind="agent" integrationId={agent.id} size={32} muted={!agent.installed} /><span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-[12px] font-semibold text-[#e4e4e7]">{agent.display_name}</span><span className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] ${(isAgentConnected(agent) || (agent.installed && detectedAgentTransport(agent))) ? 'bg-[#20351f] text-[#9be65d]' : 'bg-[#242428] text-[#77777f]'}`}>{isAgentConnected(agent) ? '已配置' : !agent.installed ? '未发现' : detectedAgentTransport(agent) ? '可配置' : '需设置'}</span></span><span className="mt-1 block truncate font-mono text-[10px] text-[#71717a]">{agent.version}</span><span className="mt-1 block truncate text-[10px] text-[#5f8e96]">{(agent.detected_from ?? []).join(' + ') || 'available profile'} · {(agent.supported_transports ?? []).join(' / ') || '无自动连接'}{agent.provider_count != null ? ` · ${agent.provider_count} providers` : ''}</span></span>{agent.installed && <span className={`mt-1 rounded-full px-2 py-1 text-[9px] font-medium ${isAgentConnected(agent) ? 'bg-[#20351f] text-[#9be65d]' : 'bg-[#202f3f] text-[#93c5fd]'}`}>{isAgentConnected(agent) ? '已配置' : detectedAgentTransport(agent) ? '配置' : '查看连接方式'}</span>}</button>)}</div></div></div>}
    {workspaceTab === 'skills' && <div className="flex-1 overflow-y-auto p-5"><div className="mx-auto max-w-[1040px]"><div className="mb-5"><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">LOCAL CAPABILITIES</div><h3 className="mt-2 text-[22px] font-semibold text-[#f4f4f5]">Skills</h3><p className="mt-1 text-[11px] text-[#71717a]">选择 skills 后，它们会注入 Agent 的 system context。{selected ? `当前 Agent · ${selected.name}` : '先选择一个 Agent 再挂载 skill。'}</p></div><div className="grid grid-cols-2 gap-2.5">{skills.map((skill) => { const enabled = selected?.skills.includes(skill.id) ?? false; return <button key={skill.id} type="button" disabled={!selected} onClick={() => toggleSkill(skill.id)} className={`flex items-start gap-3 rounded-[9px] border p-3 text-left ${enabled ? 'border-[#466b70] bg-[#1d3034]' : 'border-[#2a2a30] bg-[#18181b]'} disabled:cursor-default disabled:opacity-60`}><span className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#242428] text-[#b7e5ef]"><Sparkles size={13} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-medium text-[#e4e4e7]">{skill.name}</span><span className="mt-1 block line-clamp-2 text-[10px] text-[#77777f]">{skill.description}</span><span className="mt-1 block font-mono text-[9px] text-[#5f8e96]">{skill.source}</span></span>{enabled && <Check size={14} className="text-[#9be65d]" />}</button>; })}</div></div></div>}
    {workspaceTab === 'agents' && <div className="flex min-h-0 flex-1 overflow-hidden"><aside className="flex w-[246px] shrink-0 flex-col border-r border-[#242429] bg-[#151517]"><div className="flex items-center justify-between border-b border-[#242429] px-3 py-3"><div><div className="text-[13px] font-medium text-[#f4f4f5]">Agent 工作区</div><div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#66666f]">local workspace</div></div><IconButton label="刷新本地 Agent" onClick={() => void refresh()}><RefreshCw size={14} /></IconButton></div><div className="flex items-center gap-2 border-b border-[#242429] px-3 py-2"><Search size={13} className="text-[#66666f]" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索 Agent" className="min-w-0 flex-1 bg-transparent text-[11px] text-[#ececef] outline-none placeholder:text-[#5c5c62]" /></div><div className="flex-1 overflow-y-auto p-2">{filteredProfiles.map((profile) => <button key={profile.id} type="button" onClick={() => selectProfile(profile)} className={`mb-1 flex w-full items-center gap-2 rounded-[7px] px-2.5 py-2 text-left ${selectedId === profile.id ? 'bg-[#28282f] text-[#f4f4f5]' : 'text-[#a1a1aa] hover:bg-[#202024]'}`}><IntegrationIcon kind="agent" integrationId={profile.id || profile.name} size={28} /><span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium">{profile.name}</span><span className="block truncate font-mono text-[9px] text-[#66666f]">{profile.transport} · {profile.skills.length} skills</span></span><CircleDot size={10} className={profile.enabled ? 'text-[#22c55e]' : 'text-[#52525b]'} /></button>)}{!filteredProfiles.length && <div className="px-2 py-4 text-[11px] text-[#66666f]">还没有自定义 Agent</div>}</div><div className="border-t border-[#242429] p-2"><LobeButton type="primary" size="small" block icon={<Plus size={13} />} onClick={() => createProfile()} className="dcc-lobe-action">创建 Agent</LobeButton></div></aside><section className="flex min-w-0 flex-1 flex-col"><header className="flex items-center justify-between border-b border-[#242429] px-4 py-3"><div className="flex min-w-0 items-center gap-3"><IntegrationIcon kind="agent" integrationId={selected?.id ?? selected?.name ?? 'dcc-agent-sdk'} size={32} /><div className="min-w-0"><h2 className="truncate text-[14px] font-medium text-[#f4f4f5]">{selected?.name ?? '选择或创建一个 Agent'}</h2><p className="truncate text-[11px] text-[#71717a]">{selected?.description ?? '在侧边栏创建本地 Agent，并为它安装 skill。'}</p></div>{selected && <span className="rounded border border-[#285a65] bg-[#163237] px-2 py-0.5 font-mono text-[10px] text-[#72d5ef]">{selected.transport}</span>}</div><div className="flex items-center gap-1.5"><span className={`flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] ${gatewayReachable && gatewayVerified ? 'border-[#245635] bg-[#15271c] text-[#86efac]' : gatewayReachable ? 'border-[#65452b] bg-[#241e18] text-[#f0c38a]' : 'border-[#5b3d23] bg-[#2a2118] text-[#fdba74]'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />DCC-MCP {gatewayReachable ? gatewayVerified ? 'ready' : 'external' : 'offline'}</span>{selected && <><IconButton label="新建对话" onClick={() => void resetConversation()} disabled={busy}><RotateCcw size={14} /></IconButton><IconButton label="编辑 Agent" onClick={() => setShowEditor(true)}><Settings2 size={14} /></IconButton></>}</div></header>{renderConversation()}</section></div>}
    {showEditor && selected && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-5"><div className="w-full max-w-[580px] rounded-[12px] border border-[#34343b] bg-[#18181b] p-5 shadow-2xl"><div className="mb-4 flex items-start justify-between"><div><div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#66666f]">AGENT CONFIGURATION</div><h3 className="mt-1 text-[16px] font-medium text-[#f4f4f5]">{selected.name}</h3><p className="mt-1 text-[11px] text-[#71717a]">配置连接方式、DCC context 和 system prompt。</p></div><IconButton label="关闭配置" onClick={() => setShowEditor(false)}><X size={15} /></IconButton></div><div className="grid grid-cols-2 gap-3 text-[11px]"><label className="space-y-1"><span className="text-[#8e8e93]">名称</span><input value={selected.name} onChange={(event) => updateSelected({ name: event.target.value })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none" /></label><label className="space-y-1"><span className="text-[#8e8e93]">Transport</span><select value={selected.transport} onChange={(event) => updateSelected({ transport: event.target.value as AgentTransport })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none"><option value="acp">ACP · local process</option><option value="stream">Stream · HTTP/SSE</option><option value="mcp">MCP · tool route</option></select></label><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">描述</span><input value={selected.description} onChange={(event) => updateSelected({ description: event.target.value })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none" /></label>{selected.transport === 'acp' ? <><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">ACP command</span><input value={selected.command ?? ''} onChange={(event) => updateSelected({ command: event.target.value || null })} placeholder="例如 gemini" className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f4f5] outline-none" /></label><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">Arguments</span><input value={selected.args.join(' ')} onChange={(event) => updateSelected({ args: event.target.value.trim() ? event.target.value.trim().split(/\s+/) : [] })} placeholder="例如 --acp" className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f4f5] outline-none" /></label></> : selected.transport === 'stream' ? <><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">Stream endpoint</span><input value={selected.endpoint ?? ''} onChange={(event) => updateSelected({ endpoint: event.target.value || null })} placeholder="https://…" className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f4f5] outline-none" /></label><label className="space-y-1"><span className="text-[#8e8e93]">Model</span><input value={selected.model ?? ''} onChange={(event) => updateSelected({ model: event.target.value || null })} className="w-full rounded border border-[#303036] bg-[#111113] px-2 py-1.5 font-mono text-[#f4f5f5] outline-none" /></label></> : null}<label className="col-span-2 flex items-center gap-2 rounded border border-[#2a2a30] bg-[#131315] px-2 py-2 text-[#d4d4d8]"><input type="checkbox" checked={selected.dcc_mcp_enabled} onChange={(event) => updateSelected({ dcc_mcp_enabled: event.target.checked })} /><span>为此 Agent 附加本地 DCC-MCP gateway context</span></label><label className="col-span-2 space-y-1"><span className="text-[#8e8e93]">System prompt</span><textarea rows={4} value={selected.system_prompt} onChange={(event) => updateSelected({ system_prompt: event.target.value })} className="w-full resize-none rounded border border-[#303036] bg-[#111113] px-2 py-1.5 text-[#f4f4f5] outline-none" /></label></div><div className="mt-5 flex items-center justify-between"><button type="button" onClick={() => void removeSelected()} disabled={busy} className="flex items-center gap-1.5 text-[11px] text-[#fca5a5] disabled:opacity-40"><Trash2 size={13} />删除</button><div className="flex items-center gap-2"><button type="button" onClick={() => void testConnection()} disabled={busy} className="rounded border border-[#35506b] px-3 py-1.5 text-[11px] text-[#93c5fd] disabled:opacity-40">测试连接</button><LobeButton type="primary" size="small" icon={<Save size={13} />} onClick={() => void saveSelected()} disabled={busy} loading={busy}>保存 Agent</LobeButton></div></div></div></div>}
  </div>;
});
