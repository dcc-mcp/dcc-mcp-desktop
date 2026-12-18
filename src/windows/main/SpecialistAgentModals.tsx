import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { VOXY_SKINS, type VoxySkin } from '../../types/workbench';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronUp,
  Check,
  Copy,
  CornerDownLeft,
  Link2,
  Monitor,
  Pencil,
  Plus,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import {
  AgentEnginePicker,
  type AgentEngineSelection,
} from '../../components/guidance/AgentEnginePicker';
import { findPlatformCatalogEntry } from '../../config/platformDownloads';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ImBotPlatform } from '../../types/workbench';
import { SHARED_IM_CHANNEL_PLATFORMS } from '../../utils/feedManager';
import { WeComBindingPanel } from './integrations/WeComBindingPanel';
import { WeChatBindingPanel } from './integrations/WeChatBindingPanel';

const PLATFORM_SHORT: Record<ImBotPlatform, string> = {
  feishu: '飞书',
  dingtalk: '钉钉',
  wecom: '企微',
  wechat: '微信',
  webhook: 'Webhook',
};

export function PlatformPill({ platform }: { platform: ImBotPlatform }) {
  const { t } = useTranslation();
  const labelMap: Record<ImBotPlatform, string> = {
    feishu: t('bots.platformFeishu'),
    dingtalk: t('bots.platformDingtalk'),
    wecom: t('bots.platformWecom'),
    wechat: t('bots.platformWechat'),
    webhook: t('bots.platformWebhook'),
  };
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--dcc-secondary)]">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-connected)]" />
      <span>{labelMap[platform] || platform}</span>
    </span>
  );
}

interface BotTemplatePreset {
  id: string;
  templateId: string;
  name: string;
  description: string;
  instructions: string;
  avatar: VoxySkin;
}

const BOT_TEMPLATE_PRESETS: ReadonlyArray<BotTemplatePreset> = [
  {
    id: 'dcc-lead',
    templateId: 'dcc-main',
    name: 'DCC Studio Lead',
    description: '跨软件场景协作与 DCC-MCP 管线总控',
    instructions:
      'You coordinate multi-DCC scene inspections, topology checks, and asset handoffs via CueMesh and DCC-MCP typed tools.',
    avatar: 'fold',
  },
  {
    id: 'rig-cloth',
    templateId: 'dcc-main',
    name: 'Rig & Cloth TD',
    description: '负责骨骼权重检查、布料解算与动画烘焙交接',
    instructions:
      'Inspect rig hierarchies, skin weights, cloth simulation caches, and animation FBX round-trips across Maya, Blender, and Unreal.',
    avatar: 'rig',
  },
  {
    id: 'houdini-fx',
    templateId: 'codex',
    name: 'Procedural FX Specialist',
    description: '程序化资产、SOP/LOP 节点图优化与植被变体生成',
    instructions:
      'Build and audit procedural networks, SpeedTree/Houdini asset parameters, and USD/FBX export integrity.',
    avatar: 'param',
  },
  {
    id: 'pipeline-qa',
    templateId: 'claude-lead',
    name: 'Pipeline QA Reviewer',
    description: '命名规范、UV/法线验收与自动化回归报告',
    instructions:
      'Audit polygon counts, normals, UV shells, material bindings, and produce structured pass/fail QA reports.',
    avatar: 'code',
  },
];

const EFFORT_SHORT_LABEL: Record<AgentEngineSelection['effort'], string> = {
  default: '默认',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
};

export function CreateSpecialistAgentModal() {
  const { t } = useTranslation();
  const {
    specialistModalOpen,
    setSpecialistModalOpen,
    createSpecialistAgent,
    cuemeshRuntimes,
    detectedAgents,
    refreshRuntimeConfig,
  } = useWorkbenchStore();

  useOverlayOcclusion(specialistModalOpen);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [templateId, setTemplateId] = useState('dcc-main');
  const [avatar, setAvatar] = useState<VoxySkin>('fold');
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [templateDrawerOpen, setTemplateDrawerOpen] = useState(false);
  const [hostTarget, setHostTarget] = useState<'local-windows' | 'local-wsl'>('local-windows');
  const [enginePickerOpen, setEnginePickerOpen] = useState(true);
  const [engineSelection, setEngineSelection] = useState<AgentEngineSelection>({
    platformId: 'cuemesh',
    model: 'Voxy Lead (Default)',
    effort: 'high',
    openMode: 'chat',
  });
  const [channelExpanded, setChannelExpanded] = useState(false);
  const [bindPlatform, setBindPlatform] = useState<ImBotPlatform | 'none'>('none');
  const [botName, setBotName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [hintDismissed, setHintDismissed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );

  useEffect(() => {
    if (!specialistModalOpen) return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [specialistModalOpen]);

  const discoveredExternal = useMemo(() => {
    const installed = detectedAgents.filter((a) => a.installed);
    if (installed.length > 0) return installed[0];
    return null;
  }, [detectedAgents]);

  const activePlatform = findPlatformCatalogEntry(engineSelection.platformId);

  const runCreate = async () => {
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    try {
      const resolvedTemplateId =
        engineSelection.platformId === 'codex'
          ? 'codex'
          : engineSelection.platformId === 'claude-code'
            ? 'claude-lead'
            : templateId;
      const engineDirective = `Execution engine: ${activePlatform.name} (${engineSelection.model}, reasoning=${engineSelection.effort}, mode=${engineSelection.openMode}, host=${hostTarget}).`;
      await createSpecialistAgent({
        templateId: resolvedTemplateId,
        name: name.trim(),
        avatar,
        description:
          description.trim() ||
          `${activePlatform.name} · ${engineSelection.model}`,
        instructions: instructions.trim()
          ? `${instructions.trim()}\n\n${engineDirective}`
          : `You are ${name.trim()}, a focused CueMesh specialist agent collaborating through DCC-MCP and workspace tools. ${engineDirective}`,
        bindPlatform,
        botName: botName.trim() || undefined,
        webhookUrl: webhookUrl.trim() || undefined,
      });
      useGuidanceStore.getState().markChecklistFlag('createdSpecialist');
      setName('');
      setDescription('');
      setInstructions('');
      setBindPlatform('none');
      setBotName('');
      setWebhookUrl('');
      setChannelExpanded(false);
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!specialistModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSpecialistModalOpen(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void runCreate();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!specialistModalOpen) return null;

  const applyTemplate = (preset: BotTemplatePreset) => {
    setName(preset.name);
    setDescription(preset.description);
    setInstructions(preset.instructions);
    setTemplateId(preset.templateId);
    setAvatar(preset.avatar);
    setTemplateDrawerOpen(false);
  };

  const applyDiscoveredHint = () => {
    if (!discoveredExternal) return;
    setName(`${discoveredExternal.display_name} Bot`);
    setDescription(`由本地 ${discoveredExternal.display_name} 运行时驱动的 CueMesh 专项智能体`);
    setHintDismissed(true);
  };

  return (
    <div
      data-testid="create-specialist-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-bot-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/58 p-3 backdrop-blur-[2px] sm:p-4"
      onClick={() => setSpecialistModalOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="dcc-modal-sheen flex max-h-[88vh] w-full max-w-[540px] flex-col overflow-hidden rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)]"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
      >
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--dcc-divider)] px-5 py-3.5">
          <h2
            id="create-bot-modal-title"
            className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]"
          >
            {t('guidance.createBot.title')}
          </h2>
          <button
            type="button"
            onClick={() => setSpecialistModalOpen(false)}
            aria-label={t('guidance.common.close')}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={15} />
          </button>
        </header>

        {/* Scrollable Body */}
        <form
          id="create-specialist-bot-form"
          onSubmit={(e) => {
            e.preventDefault();
            void runCreate();
          }}
          className="dcc-scroll-thin flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[12.5px]"
        >
          {/* Auto-discovered local runtime hint banner */}
          {discoveredExternal && !hintDismissed && (
            <div className="flex items-center justify-between gap-2.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-[var(--dcc-secondary)]">
                <Sparkles size={13} className="shrink-0 text-[var(--dcc-warning)]" />
                <span className="truncate">
                  {t('guidance.createBot.discoveredHint', {
                    name: discoveredExternal.display_name,
                  })}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={applyDiscoveredHint}
                  className="h-[24px] whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                >
                  {t('guidance.createBot.oneClickFill')}
                </button>
                <button
                  type="button"
                  onClick={() => setHintDismissed(true)}
                  aria-label={t('guidance.common.dismiss')}
                  className="grid h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          {/* Avatar + Borderless Title Row (Orca Rhythm) */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={() => setAvatarPickerOpen((prev) => !prev)}
                title={t('guidance.createBot.changeAvatar')}
                className="relative grid h-[52px] w-[52px] shrink-0 place-items-center rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] transition-colors hover:border-[var(--dcc-border-strong)]"
              >
                <AssistantAvatar skin={avatar} size={36} animate={false} />
                <span className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-secondary)]">
                  <Pencil size={10} />
                </span>
              </button>

              <div className="min-w-0 flex-1 space-y-1">
                <input
                  autoFocus
                  required
                  data-testid="create-bot-name-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('guidance.createBot.namePlaceholder')}
                  className="w-full bg-transparent text-[18px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]/70 focus:outline-none"
                />
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('guidance.createBot.subtitlePlaceholder')}
                  className="w-full bg-transparent text-[12px] text-[var(--dcc-muted)] placeholder:text-[var(--dcc-muted)]/60 focus:outline-none"
                />
              </div>
            </div>

            {avatarPickerOpen && (
              <div className="flex flex-wrap gap-1.5 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-2">
                {VOXY_SKINS.map((sk) => (
                  <button
                    key={sk}
                    type="button"
                    onClick={() => {
                      setAvatar(sk);
                      setAvatarPickerOpen(false);
                    }}
                    className={`flex items-center gap-1.5 rounded-[8px] border px-2 py-1 text-[11.5px] transition-colors ${
                      avatar === sk
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'border-transparent bg-transparent text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]'
                    }`}
                  >
                    <AssistantAvatar skin={sk} size={20} animate={false} />
                    <span>{t(`personas.${sk}`)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Role & Instructions Textarea */}
          <div>
            <textarea
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder={t('guidance.createBot.instructionsPlaceholder')}
              className="w-full resize-none rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-[12.5px] leading-[1.55] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
            />
          </div>

          {/* Host + Execution Engine Selectors (Strict label + chevron separation) */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-medium text-[var(--dcc-muted)]">
                {t('guidance.createBot.hostLabel')}
              </div>
              <div className="relative flex h-[36px] items-center rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5">
                <Monitor size={13} className="mr-2 shrink-0 text-[var(--dcc-muted)]" />
                <select
                  value={hostTarget}
                  onChange={(e) =>
                    setHostTarget(e.target.value as 'local-windows' | 'local-wsl')
                  }
                  aria-label={t('guidance.createBot.hostLabel')}
                  className="h-full min-w-0 flex-1 appearance-none bg-transparent pr-5 text-[12.5px] text-[var(--dcc-text)] focus:outline-none"
                >
                  <option value="local-windows">
                    {t('guidance.createBot.hostLocalWindows')}
                  </option>
                  <option value="local-wsl">
                    {t('guidance.createBot.hostLocalWsl')}
                  </option>
                </select>
                <ChevronDown
                  size={13}
                  className="pointer-events-none absolute right-2.5 shrink-0 text-[var(--dcc-muted)]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11.5px] font-medium text-[var(--dcc-muted)]">
                {t('guidance.createBot.engineLabel')}
              </div>
              <button
                type="button"
                data-testid="create-bot-engine-trigger"
                onClick={() => setEnginePickerOpen((prev) => !prev)}
                className="flex h-[36px] w-full items-center gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-left text-[12.5px] text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: activePlatform.accentColor }}
                />
                <span className="min-w-0 flex-1 truncate">
                  {activePlatform.name} · {engineSelection.model} ·{' '}
                  {EFFORT_SHORT_LABEL[engineSelection.effort]}
                </span>
                {enginePickerOpen ? (
                  <ChevronUp size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                ) : (
                  <ChevronDown size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                )}
              </button>
            </div>
          </div>

          {/* Inline 3-Column Orca Engine Picker */}
          {enginePickerOpen && (
            <AgentEnginePicker
              value={engineSelection}
              onChange={setEngineSelection}
              runtimes={cuemeshRuntimes}
              detectedAgents={detectedAgents}
              onRefresh={() => void refreshRuntimeConfig()}
              compact={viewportWidth < 540}
            />
          )}

          {/* Optional External IM Channel Binding Accordion */}
          <div className="rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]/70">
            <button
              type="button"
              onClick={() => setChannelExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-[12px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              <span className="truncate font-medium">
                {t('guidance.createBot.optionalChannelTitle')}
                {bindPlatform !== 'none' ? ` · ${PLATFORM_SHORT[bindPlatform]}` : ''}
              </span>
              {channelExpanded ? (
                <ChevronUp size={13} className="shrink-0 text-[var(--dcc-muted)]" />
              ) : (
                <ChevronDown size={13} className="shrink-0 text-[var(--dcc-muted)]" />
              )}
            </button>

            {channelExpanded && (
              <div className="space-y-2.5 border-t border-[var(--dcc-divider)] p-3">
                <select
                  value={bindPlatform}
                  onChange={(e) => setBindPlatform(e.target.value as ImBotPlatform | 'none')}
                  className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]"
                >
                  <option value="none">{t('guidance.createBot.channelNone')}</option>
                  <option value="wecom">企业微信</option>
                  <option value="wechat">微信通道</option>
                  <option value="feishu">飞书机器人</option>
                  <option value="dingtalk">钉钉机器人</option>
                  <option value="webhook">自定义 Webhook</option>
                </select>

                {bindPlatform !== 'none' && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      value={botName}
                      onChange={(e) => setBotName(e.target.value)}
                      placeholder="频道机器人名称"
                      className="h-[32px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]"
                    />
                    <input
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="Webhook URL (可选)"
                      className="h-[32px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Preset Template Picker Drawer */}
          {templateDrawerOpen && (
            <div className="grid gap-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-2.5 sm:grid-cols-2">
              {BOT_TEMPLATE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyTemplate(preset)}
                  className="flex items-start gap-2.5 rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-2.5 text-left transition-colors hover:border-[var(--dcc-border-strong)]"
                >
                  <AssistantAvatar skin={preset.avatar} size={24} animate={false} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-semibold text-[var(--dcc-text)]">
                      {preset.name}
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-[11px] text-[var(--dcc-muted)]">
                      {preset.description}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </form>

        {/* Footer */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--dcc-divider)] px-5 py-3">
          <button
            type="button"
            onClick={() => setTemplateDrawerOpen((prev) => !prev)}
            className="text-[12px] font-medium text-[var(--dcc-muted)] transition-colors hover:text-[var(--dcc-text)]"
          >
            {t('guidance.createBot.pickTemplate')}
          </button>

          <button
            type="submit"
            form="create-specialist-bot-form"
            disabled={submitting || !name.trim()}
            data-testid="create-bot-submit-btn"
            className="inline-flex h-[34px] shrink-0 items-center gap-2 whitespace-nowrap rounded-[9px] bg-[var(--dcc-ink-btn)] px-4 text-[12.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-45"
          >
            <span>
              {submitting ? t('guidance.createBot.creating') : t('guidance.createBot.createBtn')}
            </span>
            <span className="inline-flex items-center gap-0.5 rounded-[5px] bg-black/15 px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium opacity-80">
              <span>Ctrl</span>
              <CornerDownLeft size={9.5} />
            </span>
          </button>
        </footer>
      </div>
    </div>
  );
}

export function AgentBotBindingDrawer() {
  const agentId = useWorkbenchStore((s) => s.botDrawerAgentId);
  const initialPlatform = useWorkbenchStore((s) => s.botDrawerInitialPlatform);
  if (!agentId) return null;
  return <BindingDrawerContent key={agentId + ':' + (initialPlatform ?? 'default')}
    botDrawerAgentId={agentId} initialPlatform={initialPlatform} />;
}

function BindingDrawerContent({ botDrawerAgentId, initialPlatform }: {
  botDrawerAgentId: string;
  initialPlatform: 'wecom' | null;
}) {
  const { t } = useTranslation();
  const {
    runtimeConfig,
    botBindings,
    setBotDrawerAgentId,
    saveBotBinding,
    deleteBotBinding,
    testBotChannelMessage,
    showToast,
  } = useWorkbenchStore();

  const [platform, setPlatform] = useState<ImBotPlatform>(initialPlatform ?? 'feishu');
  const [botName, setBotName] = useState('');
  const [appId, setAppId] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secretSign, setSecretSign] = useState('');
  const [testPrompt, setTestPrompt] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  const agentName = runtimeConfig?.agentName || BUDDY_NAME;
  const agentBindings = botBindings.filter((b) => !b.agentId || b.agentId === botDrawerAgentId);

  const handleSave = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const resolvedName = botName.trim() || `${agentName} · ${platform.toUpperCase()}`;
    await saveBotBinding({
      agentId: botDrawerAgentId,
      platform,
      botName: resolvedName,
      appId: appId.trim(),
      webhookUrl: webhookUrl.trim(),
      secretSign: secretSign.trim(),
      enabled: true,
      autoReply: true,
    });
    setBotName('');
    setAppId('');
    setWebhookUrl('');
    setSecretSign('');
  };

  const copyCallback = async (id: string, url: string) => {
    await navigator.clipboard.writeText(url).catch(() => undefined);
    setCopiedId(id);
    showToast(t('toast.copied'));
    window.setTimeout(() => setCopiedId(null), 1500);
  };

  const triggerTest = async (bindingId: string) => {
    setDispatchingId(bindingId);
    try {
      await testBotChannelMessage(
        bindingId,
        testPrompt.trim() || t('bots.testDefaultPrompt'),
        'Studio Lead',
      );
    } finally {
      setDispatchingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
      onClick={() => setBotDrawerAgentId(null)}
    >
      <div
        className="flex h-full w-full max-w-[490px] flex-col border-l border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)]"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between border-b border-[var(--dcc-divider)] px-5 py-4">
          <div className="space-y-1 pr-3">
            <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--dcc-text)]">
              <Link2 size={15} className="text-[var(--dcc-secondary)]" />
              <span>{t('bots.drawerTitle', { agent: agentName })}</span>
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--dcc-muted)]">
              {t('bots.drawerSubtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBotDrawerAgentId(null)}
            className="grid h-7 w-7 place-items-center rounded-lg text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={15} />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <section className="space-y-2.5">
            <div className="text-[11.5px] font-semibold text-[var(--dcc-secondary)]">
              {t('bots.boundChannelsHeader', { count: agentBindings.length })}
            </div>

            {agentBindings.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-4 text-center text-[12px] text-[var(--dcc-muted)]">
                {t('bots.noBoundChannels')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {agentBindings.map((b) => (
                  <div
                    key={b.id}
                    className="space-y-2.5 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <PlatformPill platform={b.platform} />
                        <strong className="truncate text-[13px] text-[var(--dcc-text)]">
                          {b.botName}
                        </strong>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {b.lastRunId && (
                          <span className="rounded bg-[var(--dcc-code-pill)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                            {t('bots.lastRunBadge', { runId: b.lastRunId.slice(0, 10) })}
                          </span>
                        )}
                        {!b.cuemeshChannelId && (
                          <button
                            type="button"
                            onClick={() => void deleteBotBinding(b.id)}
                            className="rounded p-1 text-[var(--dcc-muted)] hover:text-[#ef4444]"
                            title={t('bots.deleteBtn')}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-[10.5px] text-[var(--dcc-muted)]">
                        {t('bots.callbackUrlLabel')}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <code className="flex-1 truncate rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                          {b.callbackUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copyCallback(b.id, b.callbackUrl)}
                          className="inline-flex h-[26px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                        >
                          {copiedId === b.id ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-2.5">
                      <div className="text-[10.5px] font-medium text-[var(--dcc-muted)]">
                        {t('bots.testSectionHeader')}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          value={testPrompt}
                          onChange={(e) => setTestPrompt(e.target.value)}
                          placeholder={t('bots.testInputPlaceholder')}
                          className="h-[32px] flex-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
                        />
                        <button
                          type="button"
                          disabled={dispatchingId === b.id}
                          onClick={() => void triggerTest(b.id)}
                          className="inline-flex h-[32px] shrink-0 items-center gap-1 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
                        >
                          <Send size={12} />
                          <span>{t('bots.testSendBtn')}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="space-y-3 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
            <div className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
              {t('bots.addChannelHeader')}
            </div>

            <div className="space-y-1.5">
              <div className="grid grid-cols-5 gap-1.5">
                {SHARED_IM_CHANNEL_PLATFORMS.map((pf) => (
                  <button
                    key={pf.id}
                    type="button"
                    data-testid={`bot-channel-tab-${pf.id}`}
                    aria-pressed={platform === pf.id}
                    onClick={() => setPlatform(pf.id)}
                    className={`rounded-[8px] border py-1.5 text-[11.5px] transition-colors ${
                      platform === pf.id
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    {PLATFORM_SHORT[pf.id]}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between text-[10.5px] text-[var(--dcc-muted)]">
                <span>
                  {platform === 'wecom' || platform === 'wechat'
                    ? '双向长连接 / 官方扫码通道（由 CueMesh 实时托管收发）'
                    : '群机器人 Webhook / HTTP 回调通道（单向推送与 Ingress 接入）'}
                </span>
              </div>
            </div>

            {platform === 'wecom' ? (
              <WeComBindingPanel agentId={botDrawerAgentId} agentName={agentName}
                initialTab={initialPlatform === 'wecom' ? 'existing' : 'scan'}
                setupAction={initialPlatform === 'wecom' ? t('desktopGuide.live.bindAction') : undefined} />
            ) : platform === 'wechat' ? (
              <WeChatBindingPanel agentId={botDrawerAgentId} agentName={agentName} />
            ) : (
              <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">{t('bots.botNameLabel')}</span>
                  <input
                    value={botName}
                    onChange={(e) => setBotName(e.target.value)}
                    placeholder={t('bots.botNamePlaceholder')}
                    className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-text)]"
                  />
                </label>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">{t('bots.appIdLabel')}</span>
                  <input
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="cli_a7... / ding..."
                    className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">{t('bots.webhookUrlLabel')}</span>
                  <input
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={t('bots.webhookUrlPlaceholder')}
                    className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                  />
                </label>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">{t('bots.secretSignLabel')}</span>
                  <input
                    type="password"
                    value={secretSign}
                    onChange={(e) => setSecretSign(e.target.value)}
                    placeholder="SEC..."
                    className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>

                <button
                  type="submit"
                  className="inline-flex h-[34px] w-full items-center justify-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] text-[12.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                >
                  <Plus size={14} />
                  <span>{t('bots.saveBindingBtn')}</span>
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
