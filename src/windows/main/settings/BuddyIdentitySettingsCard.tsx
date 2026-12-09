import { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, RotateCcw, Save, ShieldCheck, UserRoundPen } from 'lucide-react';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { DEFAULT_BUDDY_NAME, buildDefaultBuddyDescription } from '../../../utils/buddyIdentity';

export function BuddyIdentitySettingsCard() {
  const {
    buddyName,
    buddyIdentity,
    buddyIdentityVerification,
    lastIdentitySyncReport,
    renameBuddy,
    resetBuddyName,
    verifyBuddyIdentityMemory,
  } = useWorkbenchStore();

  const [nameDraft, setNameDraft] = useState(buddyName || DEFAULT_BUDDY_NAME);
  const [descDraft, setDescDraft] = useState(
    buddyIdentity?.description || buildDefaultBuddyDescription(buddyName || DEFAULT_BUDDY_NAME),
  );
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    setNameDraft(buddyName || DEFAULT_BUDDY_NAME);
  }, [buddyName]);

  useEffect(() => {
    setDescDraft(
      buddyIdentity?.description || buildDefaultBuddyDescription(buddyName || DEFAULT_BUDDY_NAME),
    );
  }, [buddyIdentity?.description, buddyName]);

  const handleSave = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const trimmed = nameDraft.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      const currentDefault = buildDefaultBuddyDescription(buddyName || DEFAULT_BUDDY_NAME);
      const customDescription =
        descDraft.trim() && descDraft.trim() !== currentDefault ? descDraft.trim() : undefined;
      await renameBuddy(trimmed, { description: customDescription });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await resetBuddyName();
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyMemory = async () => {
    if (verifying) return;
    setVerifying(true);
    try {
      await verifyBuddyIdentityMemory();
    } finally {
      setVerifying(false);
    }
  };

  const verification = buddyIdentityVerification ?? lastIdentitySyncReport?.verification ?? null;

  return (
    <section
      data-testid="buddy-identity-settings-card"
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <UserRoundPen size={15} className="text-[var(--dcc-secondary)]" />
            <span>全局伙伴名称与身份配置（Global Buddy Identity）</span>
          </h2>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">
            统一以全局状态管理默认名称「{DEFAULT_BUDDY_NAME}」；改名后自动同步全部界面标题、Agent 描述与指令、Manifest 配置、桌宠/托盘、Feed 订阅署名以及长期记忆（IDENTITY.md / SOUL.md / MEMORY.md / HEARTBEAT.md）。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            data-testid="buddy-identity-active-badge"
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--dcc-text)]"
          >
            <CheckCircle2 size={12} className="text-[#22c55e]" />
            <span>当前全局名称：{buddyName}</span>
          </span>
          <button
            type="button"
            onClick={() => void handleVerifyMemory()}
            disabled={verifying}
            className="inline-flex h-[28px] items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
          >
            <RefreshCw size={11.5} className={verifying ? 'animate-spin' : ''} />
            <span>校验记忆一致性</span>
          </button>
        </div>
      </div>

      <form onSubmit={(ev) => void handleSave(ev)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
              全局伙伴名称（默认 {DEFAULT_BUDDY_NAME}）
            </span>
            <input
              data-testid="buddy-identity-name-input"
              type="text"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder={DEFAULT_BUDDY_NAME}
              maxLength={48}
              className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12.5px] font-medium text-[var(--dcc-text)] focus:border-[var(--dcc-focus-border)] focus:outline-none"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
              全局角色描述（自动随名称同步，可自定义）
            </span>
            <input
              data-testid="buddy-identity-desc-input"
              type="text"
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              placeholder={buildDefaultBuddyDescription(nameDraft || DEFAULT_BUDDY_NAME)}
              className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)] focus:border-[var(--dcc-focus-border)] focus:outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--dcc-muted)]">
            <span className="rounded bg-[var(--dcc-canvas)] px-2 py-0.5 border border-[var(--dcc-card-border)]">
              UI 全部窗口
            </span>
            <span className="rounded bg-[var(--dcc-canvas)] px-2 py-0.5 border border-[var(--dcc-card-border)]">
              Manifest &amp; Prompt
            </span>
            <span className="rounded bg-[var(--dcc-canvas)] px-2 py-0.5 border border-[var(--dcc-card-border)]">
              IDENTITY / SOUL / MEMORY
            </span>
            <span className="rounded bg-[var(--dcc-canvas)] px-2 py-0.5 border border-[var(--dcc-card-border)]">
              桌宠 · 托盘 · Feed
            </span>
          </div>

          <div className="flex items-center gap-2">
            {buddyName !== DEFAULT_BUDDY_NAME && (
              <button
                type="button"
                data-testid="buddy-identity-reset-btn"
                onClick={() => void handleReset()}
                disabled={saving}
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
              >
                <RotateCcw size={12.5} />
                <span>恢复默认 ({DEFAULT_BUDDY_NAME})</span>
              </button>
            )}
            <button
              type="submit"
              data-testid="buddy-identity-save-btn"
              disabled={saving || !nameDraft.trim()}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-50"
            >
              <Save size={12.5} />
              <span>{saving ? '同步中…' : '保存并全局同步'}</span>
            </button>
          </div>
        </div>
      </form>

      {verification && (
        <div
          data-testid="buddy-identity-memory-verification"
          className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5 text-[11.5px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-[var(--dcc-text)]">
              <ShieldCheck
                size={13.5}
                className={verification.verified ? 'text-[#22c55e]' : 'text-[#f59e0b]'}
              />
              <span>
                {verification.verified
                  ? '记忆与配置一致性校验通过'
                  : '检测到记忆或配置存在待同步项'}
              </span>
            </div>
            <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              IDENTITY.md: {verification.identityMdName} · 残留旧称: {verification.staleReferencesRemaining}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
            <span>IDENTITY.md {verification.identityMdName === buddyName ? '✓' : '×'}</span>
            <span>· SOUL.md {verification.soulMdSynced ? '✓' : '×'}</span>
            <span>· MEMORY.md {verification.memoryMdSynced ? '✓' : '×'}</span>
            <span>· HEARTBEAT.md {verification.heartbeatMdSynced ? '✓' : '×'}</span>
            <span>· Manifest {verification.manifestSynced ? '✓' : '×'}</span>
          </div>
          {verification.issues.length > 0 && (
            <div className="mt-1 text-[11px] text-[#f59e0b]">
              {verification.issues.join('；')}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
