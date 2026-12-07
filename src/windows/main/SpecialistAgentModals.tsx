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
import { WeComBindingPanel } from './integrations/WeComBindingPanel';

const PLATFORM_SHORT: Record<ImBotPlatform, string> = {
  feishu: '飞书',
  dingtalk: '钉钉',
  wecom: '企微',
  webhook: 'Webhook',
};

export function PlatformPill({ platform }: { platform: ImBotPlatform }) {
  const { t } = useTranslation();
  const labelMap: Record<ImBotPlatform, string> = {
    feishu: t('bots.platformFeishu'),
    dingtalk: t('bots.platformDingtalk'),
    wecom: t('bots.platformWecom'),
    webhook: t('bots.platformWebhook'),
  };
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--dcc-secondary)]">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]" />
      <span>{labelMap[platform]}</span>
    </span>
  );
}

export function CreateSpecialistAgentModal() {
  // Single Personal Agent architecture (`Voxy`): legacy specialist creator is kept as a safe no-op export
  return null;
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

  const agentName = runtimeConfig?.agentName || 'Voxy';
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

            <div className="grid grid-cols-4 gap-1.5">
              {(['feishu', 'dingtalk', 'wecom', 'webhook'] as const).map((pf) => (
                <button
                  key={pf}
                  type="button"
                  onClick={() => setPlatform(pf)}
                  className={`rounded-[8px] border py-1.5 text-[11.5px] transition-colors ${
                    platform === pf
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {PLATFORM_SHORT[pf]}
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
