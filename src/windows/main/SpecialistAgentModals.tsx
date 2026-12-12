import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { isVoxySkin, VOXY_SKINS, type VoxySkin } from '../../types/workbench';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Copy,
  Link2,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ImBotPlatform } from '../../types/workbench';
import { SHARED_IM_CHANNEL_PLATFORMS } from '../../utils/feedManager';
import { WeComBindingPanel } from './integrations/WeComBindingPanel';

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

export function CreateSpecialistAgentModal() {
  const { t } = useTranslation();
  const {
    specialistModalOpen,
    setSpecialistModalOpen,
    createSpecialistAgent,
  } = useWorkbenchStore();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [templateId, setTemplateId] = useState('dcc-main');
  const [avatar, setAvatar] = useState<VoxySkin>('classic');
  const [bindPlatform, setBindPlatform] = useState<ImBotPlatform | 'none'>('none');
  const [botName, setBotName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!specialistModalOpen) return null;

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    try {
      await createSpecialistAgent({
        templateId,
        name: name.trim(),
        avatar,
        description: description.trim() || 'CueMesh 专项智能体',
        instructions:
          instructions.trim() ||
          `You are ${name.trim()}, a focused CueMesh specialist agent collaborating through DCC-MCP and workspace tools.`,
        bindPlatform,
        botName: botName.trim() || undefined,
        webhookUrl: webhookUrl.trim() || undefined,
      });
      setName('');
      setDescription('');
      setInstructions('');
      setBindPlatform('none');
      setBotName('');
      setWebhookUrl('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={() => setSpecialistModalOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[500px] overflow-hidden rounded-[15px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)]"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
      >
        <header className="flex items-center justify-between border-b border-[var(--dcc-divider)] px-5 py-3.5">
          <div>
            <h2 className="text-[14.5px] font-semibold text-[var(--dcc-text)]">
              新建智能体 Bot (CueMesh Agent)
            </h2>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              创建持久化专项 AI 同事，拥有独立会话历史、专属系统提示与可选 IM 频道绑定。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSpecialistModalOpen(false)}
            className="grid h-7 w-7 place-items-center rounded-lg text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={15} />
          </button>
        </header>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5 px-5 py-4 text-[12px]">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">Bot 名称 *</span>
              <input
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：Rig Reviewer / Asset QA"
                className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">运行时模板</span>
              <select
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
              >
                <option value="dcc-main">DCC Studio Lead (通用默认)</option>
                <option value="codex">Codex App-Server</option>
                <option value="claude-lead">Claude Code Runtime</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">职责简介</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="一句话说明该 Bot 负责的工作流或管线环节"
              className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
              系统指令 (Instructions)
            </span>
            <textarea
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="定义角色行为、检查清单或输出格式…"
              className="w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-2.5 text-[var(--dcc-text)]"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">默认形象</span>
              <select
                value={avatar}
                onChange={(e) => isVoxySkin(e.target.value) && setAvatar(e.target.value)}
                className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
              >
                {VOXY_SKINS.map(id => <option key={id} value={id}>{t('personas.' + id)}</option>)}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                绑定外部 IM 频道（可选）
              </span>
              <select
                value={bindPlatform}
                onChange={(e) => setBindPlatform(e.target.value as ImBotPlatform | 'none')}
                className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
              >
                <option value="none">暂不绑定（仅桌面与网页对话）</option>
                <option value="wecom">企业微信</option>
                <option value="wechat">微信通道</option>
                <option value="feishu">飞书机器人</option>
                <option value="dingtalk">钉钉机器人</option>
                <option value="webhook">自定义 Webhook</option>
              </select>
            </label>
          </div>

          {bindPlatform !== 'none' && (
            <div className="grid gap-2.5 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3 sm:grid-cols-2">
              <input
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder="频道机器人名称"
                className="h-[32px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[var(--dcc-text)]"
              />
              <input
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="Webhook URL (可选)"
                className="h-[32px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[var(--dcc-divider)] pt-3">
            <button
              type="button"
              onClick={() => setSpecialistModalOpen(false)}
              className="rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-1.5 text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim()}
              className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-4 py-1.5 font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <Plus size={13.5} />
              <span>{submitting ? '创建中…' : '创建 Bot'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function AgentBotBindingDrawer() {
  const { t } = useTranslation();
  const {
    botDrawerAgentId,
    runtimeConfig,
    botBindings,
    setBotDrawerAgentId,
    saveBotBinding,
    deleteBotBinding,
    testBotChannelMessage,
    showToast,
  } = useWorkbenchStore();

  const [platform, setPlatform] = useState<ImBotPlatform>('feishu');
  const [botName, setBotName] = useState('');
  const [appId, setAppId] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secretSign, setSecretSign] = useState('');
  const [testPrompt, setTestPrompt] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  if (!botDrawerAgentId) return null;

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

            <div className="grid grid-cols-5 gap-1.5">
              {SHARED_IM_CHANNEL_PLATFORMS.map((pf) => (
                <button
                  key={pf.id}
                  type="button"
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

            {platform === 'wecom' ? (
              <WeComBindingPanel agentId={botDrawerAgentId} agentName={agentName} />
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
