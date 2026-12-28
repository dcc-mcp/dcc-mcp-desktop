import { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Check,
  Link2,
  Plus,
  RefreshCw,
  Rss,
  Send,
  Tag,
} from 'lucide-react';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { ImBotPlatform } from '../../../types/workbench';
import {
  normalizeFeedSubscriptions,
  normalizeFeedTopicTags,
  SHARED_IM_CHANNEL_PLATFORMS,
} from '../../../utils/feedManager';
import { PlatformPill } from '../SpecialistAgentModals';

const PUSH_SCHEDULES = [
  { expr: '0 9 * * 1-5', label: '工作日 09:00 晨报' },
  { expr: '0 * * * *', label: '每小时整点汇总' },
  { expr: '*/30 * * * *', label: '每 30 分钟实时跟进' },
  { expr: '0 20 * * *', label: '每日 20:00 晚间精选' },
];

export function FeedSubscriptionSettingsCard() {
  const {
    theme,
    botBindings,
    feedItems,
    feedPreferences,
    feedDispatching,
    feedLastDispatchReport,
    refreshBotBindings,
    saveBotBinding,
    setBotDrawerAgentId,
    updateFeedSubscriptions,
    dispatchFeedToChannels,
    loadFeed,
    setRailView,
  } = useWorkbenchStore();

  const [quickBindOpen, setQuickBindOpen] = useState(false);
  const [quickPlatform, setQuickPlatform] = useState<ImBotPlatform>('wecom');
  const [quickName, setQuickName] = useState('');
  const [quickWebhook, setQuickWebhook] = useState('');
  const [quickSecret, setQuickSecret] = useState('');
  const [savingQuick, setSavingQuick] = useState(false);

  useEffect(() => {
    void refreshBotBindings();
  }, [refreshBotBindings]);

  const subs = useMemo(
    () => normalizeFeedSubscriptions(feedPreferences.subscriptions),
    [feedPreferences.subscriptions],
  );
  const dynamicTags = useMemo(
    () => normalizeFeedTopicTags(feedPreferences.topicTags, feedPreferences.topics),
    [feedPreferences.topicTags, feedPreferences.topics],
  );

  const activePlatformSpec = useMemo(
    () =>
      SHARED_IM_CHANNEL_PLATFORMS.find((p) => p.id === quickPlatform) ??
      SHARED_IM_CHANNEL_PLATFORMS[0]!,
    [quickPlatform],
  );

  const toggleChannelId = (channelId: string) => {
    const exists = subs.channelIds.includes(channelId);
    const nextChannelIds = exists
      ? subs.channelIds.filter((id) => id !== channelId)
      : [...subs.channelIds, channelId];
    void updateFeedSubscriptions({
      enabled: nextChannelIds.length > 0 ? true : subs.enabled,
      channelIds: nextChannelIds,
    });
  };

  const toggleTopicId = (topicId: string) => {
    const exists = subs.topicIds.includes(topicId);
    const nextTopicIds = exists
      ? subs.topicIds.filter((id) => id !== topicId)
      : [...subs.topicIds, topicId];
    void updateFeedSubscriptions({ topicIds: nextTopicIds });
  };

  const handleQuickBind = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (savingQuick) return;
    setSavingQuick(true);
    try {
      const botName = quickName.trim() || `动态订阅 · ${activePlatformSpec.label}`;
      const before = useWorkbenchStore.getState();
      const agentId = before.leadAgentId;
      const saved = await saveBotBinding({
        agentId,
        platform: quickPlatform,
        botName,
        webhookUrl: quickWebhook.trim(),
        secretSign: quickSecret.trim(),
        enabled: true,
        autoReply: false,
      });
      const latest = useWorkbenchStore.getState();
      if (!saved || latest.leadAgentId !== agentId) return;
      const candidates = latest.botBindings.filter(row => row.agentId === agentId && row.enabled &&
        row.botName === botName && row.platform === quickPlatform && !before.botBindings.some(old => old.id === row.id));
      if (candidates.length !== 1) return;
      const created = candidates[0];
      if (!subs.channelIds.includes(created.id)) {
        await updateFeedSubscriptions({
          enabled: true,
          channelIds: [...subs.channelIds, created.id],
        });
      }
      setQuickName('');
      setQuickWebhook('');
      setQuickSecret('');
      setQuickBindOpen(false);
    } finally {
      setSavingQuick(false);
    }
  };

  return (
    <section
      data-feed-subscription-card="true"
      data-theme-mode={theme}
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 text-[var(--dcc-text)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Rss size={15} className="shrink-0 text-[var(--dcc-feed-accent)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              动态流（Feed）多渠道订阅与自动推送
            </h2>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono-tabular text-[10px] ${
                subs.enabled && subs.channelIds.length > 0
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-connected)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
              }`}
            >
              {subs.enabled && subs.channelIds.length > 0
                ? `已订阅 ${subs.channelIds.length} 个通道`
                : '未启用推送'}
            </span>
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">
            直接复用已配置的企业微信、微信、飞书、钉钉及自定义 Webhook 通道，按自定义动态标签推送精选热点（当前缓存 {feedItems.length} 条）。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRailView('feed')}
            className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            查看动态流
          </button>
          <button
            type="button"
            onClick={() => setBotDrawerAgentId(useWorkbenchStore.getState().leadAgentId)}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 py-1 text-[11.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
          >
            <Link2 size={12} />
            <span>管理企微 / 微信 / 飞书 / 钉钉通道</span>
          </button>
        </div>
      </div>

      {/* Master Subscription & Auto-Push Toggles */}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dcc-text)]">
              <Bell size={13} className="text-[var(--dcc-feed-accent)]" />
              <span>启用动态流频道订阅</span>
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--dcc-muted)]">
              向下方勾选的共享通道推送精选动态速递
            </div>
          </div>
          <input
            type="checkbox"
            checked={subs.enabled}
            onChange={(e) => void updateFeedSubscriptions({ enabled: e.target.checked })}
            className="h-4 w-4 accent-[var(--dcc-feed-accent)]"
          />
        </label>

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dcc-text)]">
              <RefreshCw size={13} className="text-[var(--dcc-connected)]" />
              <span>实时刷新发现新动态时自动推送</span>
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--dcc-muted)]">
              仅推送增量新增条目，不会重复轰炸历史缓存
            </div>
          </div>
          <input
            type="checkbox"
            checked={subs.autoPushOnRefresh}
            onChange={(e) =>
              void updateFeedSubscriptions({ autoPushOnRefresh: e.target.checked })
            }
            className="h-4 w-4 accent-[var(--dcc-feed-accent)]"
          />
        </label>
      </div>

      {/* Shared IM Channels Selector (Reuses botBindings across WeCom / WeChat / Feishu / DingTalk / Webhook) */}
      <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[var(--dcc-text)]">
            选择推送目标通道（复用共享 Bot 通道 · {botBindings.length} 个可用）
          </span>
          <button
            type="button"
            onClick={() => setQuickBindOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <Plus size={12} />
            <span>{quickBindOpen ? '收起快速绑定' : '快速绑定新通道'}</span>
          </button>
        </div>

        {botBindings.length === 0 ? (
          <div className="rounded-[11px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 py-4 text-center text-[11.5px] text-[var(--dcc-muted)]">
            尚未检测到已绑定的 IM 通道。点击上方「快速绑定新通道」或「管理企微 / 微信 / 飞书 / 钉钉通道」完成绑定后即可订阅推送。
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {botBindings.map((binding) => {
              const selected = subs.channelIds.includes(binding.id);
              return (
                <button
                  key={binding.id}
                  type="button"
                  onClick={() => toggleChannelId(binding.id)}
                  className={`flex items-center justify-between gap-2.5 rounded-[11px] border px-3 py-2.5 text-left transition-colors ${
                    selected
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <PlatformPill platform={binding.platform} />
                      <span className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                        {binding.botName}
                      </span>
                    </div>
                    <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                      {binding.webhookUrl
                        ? binding.webhookUrl.replace(/^https?:\/\//i, '').slice(0, 42)
                        : binding.cuemeshChannelId
                          ? `CueMesh 通道 · ${binding.cuemeshChannelId}`
                          : `状态: ${binding.lastStatus || 'ready'}`}
                    </div>
                  </div>
                  <span
                    className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border ${
                      selected
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-transparent'
                    }`}
                  >
                    <Check size={12} />
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {quickBindOpen && (
          <form
            onSubmit={(e) => void handleQuickBind(e)}
            className="space-y-2.5 rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] p-3 text-[11.5px]"
          >
            <div className="flex flex-wrap gap-1.5">
              {SHARED_IM_CHANNEL_PLATFORMS.map((pf) => (
                <button
                  key={pf.id}
                  type="button"
                  onClick={() => setQuickPlatform(pf.id)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    quickPlatform === pf.id
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {pf.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-[var(--dcc-muted)]">{activePlatformSpec.description}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
                placeholder={`通道名称（如：${activePlatformSpec.shortLabel}动态播报群）`}
                className="h-[32px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-text)]"
              />
              <input
                type="password" autoComplete="off" spellCheck={false}
                value={quickWebhook}
                onChange={(e) => setQuickWebhook(e.target.value)}
                placeholder={activePlatformSpec.webhookPlaceholder}
                className="h-[32px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
              />
            </div>
            {activePlatformSpec.supportsSignature && (
              <input
                type="password"
                autoComplete="off" spellCheck={false}
                value={quickSecret}
                onChange={(e) => setQuickSecret(e.target.value)}
                placeholder="可选加签密钥（钉钉 SEC... / 飞书校验 Secret）"
                className="h-[32px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
              />
            )}
            <div className="flex items-center justify-between gap-2">
              {quickPlatform === 'wecom' ? (
                <button
                  type="button"
                  onClick={() => setBotDrawerAgentId(useWorkbenchStore.getState().leadAgentId)}
                  className="text-[11px] text-[var(--dcc-feed-accent)] hover:underline"
                >
                  需要企微扫码智能机器人长连接？点此打开扫码绑定 →
                </button>
              ) : (
                <span className="text-[10.5px] text-[var(--dcc-muted)]">
                  保存后将自动加入共享通道库并勾选订阅
                </span>
              )}
              <button
                type="submit"
                disabled={savingQuick}
                className="inline-flex h-[30px] items-center gap-1 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
              >
                <Plus size={12} />
                <span>{savingQuick ? '保存中…' : '保存并订阅'}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Subscribed Dynamic Topic Tags */}
      <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--dcc-text)]">
          <Tag size={12.5} className="text-[var(--dcc-muted)]" />
          <span>订阅标签过滤（不选则默认推送全部启用标签）</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {dynamicTags
            .filter((t) => t.enabled)
            .map((tag) => {
              const checked = subs.topicIds.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => toggleTopicId(tag.id)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                    checked
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {checked ? '✓ ' : ''}
                  {tag.label}
                </button>
              );
            })}
        </div>
      </div>

      {/* Push Limit, Schedule & Immediate Dispatch Action */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--dcc-divider)] pt-3">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <select
            value={subs.scheduleExpr}
            onChange={(e) => void updateFeedSubscriptions({ scheduleExpr: e.target.value })}
            className="h-[30px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11.5px] text-[var(--dcc-text)]"
          >
            {PUSH_SCHEDULES.map((item) => (
              <option key={item.expr} value={item.expr}>
                {item.label}
              </option>
            ))}
          </select>

          <select
            value={subs.maxItemsPerPush}
            onChange={(e) =>
              void updateFeedSubscriptions({ maxItemsPerPush: Number(e.target.value) || 5 })
            }
            className="h-[30px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11.5px] text-[var(--dcc-text)]"
          >
            {[3, 5, 8, 10].map((n) => (
              <option key={n} value={n}>
                每次最多 {n} 条
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadFeed(true)}
            className="inline-flex h-[30px] items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={12} />
            <span>先拉取最新</span>
          </button>

          <button
            type="button"
            disabled={feedDispatching || subs.channelIds.length === 0}
            onClick={() => void dispatchFeedToChannels()}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-45"
          >
            <Send size={12} />
            <span>{feedDispatching ? '推送中…' : '立即推送至已选通道'}</span>
          </button>
        </div>
      </div>

      {feedLastDispatchReport && (
        <div className="space-y-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11px]">
          <div className="flex items-center justify-between text-[var(--dcc-secondary)]">
            <span>
              最近一次推送：{feedLastDispatchReport.itemCount} 条动态 ·{' '}
              {feedLastDispatchReport.results.filter((r) => r.delivered).length}/
              {feedLastDispatchReport.results.length} 个通道成功
            </span>
            <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
              {feedLastDispatchReport.dispatchedAt.slice(11, 19)}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {feedLastDispatchReport.results.map((r) => (
              <span
                key={r.bindingId}
                className={`rounded-full border px-2 py-0.5 font-mono-tabular text-[10px] ${
                  r.delivered
                    ? 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-connected)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-warning)]'
                }`}
              >
                {r.botName} ({r.platform}) · {r.delivered ? '已送达' : r.error || '失败'}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
