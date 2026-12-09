import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { BuddyAvatar } from '../../../components/BuddyMascot';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import {
  buildDefaultBuddyDescription,
  DEFAULT_BUDDY_NAME,
  sanitizeBuddyName,
} from '../../../utils/buddyIdentity';

/**
 * Global DCC Buddy Profile, Appearance, and Memory Identity Verification card in Settings.
 */
export function BuddyIdentitySettingsCard() {
  const { t } = useTranslation();
  const {
    skin,
    setSkin,
    buddyIdentity,
    buddyIdentityVerification,
    buddyIdentitySaving,
    buddyIdentityLastSync,
    refreshBuddyIdentity,
    updateGlobalBuddyIdentity,
    verifyBuddyIdentityMemorySync,
  } = useWorkbenchStore();

  const [nameDraft, setNameDraft] = useState(buddyIdentity.name);
  const [descDraft, setDescDraft] = useState(buddyIdentity.description);
  const [roleDraft, setRoleDraft] = useState(buddyIdentity.role);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    setNameDraft(buddyIdentity.name);
    setDescDraft(buddyIdentity.description);
    setRoleDraft(buddyIdentity.role);
  }, [buddyIdentity.name, buddyIdentity.description, buddyIdentity.role]);

  useEffect(() => {
    void refreshBuddyIdentity();
  }, [refreshBuddyIdentity]);

  const cleanName = sanitizeBuddyName(nameDraft);
  const hasChanges =
    Boolean(cleanName && cleanName !== buddyIdentity.name) ||
    descDraft.trim() !== buddyIdentity.description.trim() ||
    roleDraft.trim() !== buddyIdentity.role.trim();

  const handleSave = async () => {
    if (!cleanName) return;
    await updateGlobalBuddyIdentity({
      name: cleanName,
      description: descDraft.trim() || buildDefaultBuddyDescription(cleanName),
      role: roleDraft.trim() || undefined,
    });
  };

  const handleReset = async () => {
    await updateGlobalBuddyIdentity({ resetToDefault: true });
  };

  const handleVerify = async () => {
    setVerifying(true);
    try {
      await verifyBuddyIdentityMemorySync();
    } finally {
      setVerifying(false);
    }
  };

  const verification = buddyIdentityVerification;
  const verified = Boolean(verification?.verified);

  return (
    <section
      data-testid="buddy-identity-settings-card"
      className="space-y-4 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
            <BuddyAvatar skin={skin} size={30} animated={false} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                {t('settings.buddyIdentityTitle')}
              </h3>
              <span className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                {buddyIdentity.name}
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">
              {t('settings.buddyIdentityDesc')}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleVerify()}
          disabled={verifying || buddyIdentitySaving}
          className="inline-flex h-[28px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
        >
          <RefreshCw size={12} className={verifying ? 'animate-spin' : ''} />
          <span>{t('settings.buddyVerifyBtn')}</span>
        </button>
      </div>

      {/* Appearance Switcher (Standard Terminology: Classic / Fold) */}
      <div className="space-y-1.5">
        <div className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
          {t('settings.appearanceLabel')}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(['classic', 'fold'] as const).map((variant) => {
            const active = skin === variant;
            return (
              <button
                key={variant}
                type="button"
                onClick={() => setSkin(variant)}
                className={`flex items-center gap-2.5 rounded-[9px] border px-3 py-2 text-left transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)]'
                }`}
              >
                <BuddyAvatar skin={variant} size={22} animated={false} />
                <div className="min-w-0">
                  <div className="text-[12px] font-medium">{t(`appearances.${variant}`)}</div>
                  <div className="truncate text-[10.5px] text-[var(--dcc-muted)]">
                    {variant === 'classic' ? '经典几何方块造型' : '柔和折纸造型'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Global Assistant Name & Description Form */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="block text-[11.5px] font-medium text-[var(--dcc-secondary)]">
            {t('settings.buddyNameLabel')}
          </span>
          <input
            type="text"
            value={nameDraft}
            maxLength={48}
            placeholder={DEFAULT_BUDDY_NAME}
            onChange={(e) => setNameDraft(e.target.value)}
            className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12.5px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)]"
          />
        </label>

        <label className="space-y-1">
          <span className="block text-[11.5px] font-medium text-[var(--dcc-secondary)]">
            {t('settings.buddyRoleLabel')}
          </span>
          <input
            type="text"
            value={roleDraft}
            onChange={(e) => setRoleDraft(e.target.value)}
            className="h-[34px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12.5px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)]"
          />
        </label>
      </div>

      <label className="block space-y-1">
        <span className="block text-[11.5px] font-medium text-[var(--dcc-secondary)]">
          {t('settings.buddyDescLabel')}
        </span>
        <textarea
          rows={2}
          value={descDraft}
          onChange={(e) => setDescDraft(e.target.value)}
          className="w-full resize-none rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[12px] leading-relaxed text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)]"
        />
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => void handleReset()}
          disabled={buddyIdentitySaving || buddyIdentity.name === DEFAULT_BUDDY_NAME}
          className="inline-flex h-[32px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-45"
        >
          <RotateCcw size={12.5} />
          <span>{t('settings.buddyResetBtn')}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={buddyIdentitySaving || !cleanName || !hasChanges}
          className="inline-flex h-[32px] items-center gap-1.5 rounded-[8px] bg-[var(--dcc-send-bg)] px-3.5 text-[12px] font-medium text-[var(--dcc-send-fg)] transition-opacity hover:opacity-90 disabled:opacity-45"
        >
          <Save size={12.5} />
          <span>
            {buddyIdentitySaving
              ? t('settings.buddySavingBtn')
              : t('settings.buddySaveCascadeBtn')}
          </span>
        </button>
      </div>

      {/* Memory & Manifest Consistency Verification Receipt */}
      {verification && (
        <div
          data-testid="buddy-memory-verification-panel"
          className={`space-y-2 rounded-[10px] border p-3 text-[11.5px] ${
            verified
              ? 'border-[#22c55e]/35 bg-[#22c55e]/5'
              : 'border-[#f59e0b]/40 bg-[#f59e0b]/10'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-[var(--dcc-text)]">
              {verified ? (
                <ShieldCheck size={14} className="text-[#22c55e]" />
              ) : (
                <AlertTriangle size={14} className="text-[#f59e0b]" />
              )}
              <span>
                {verified
                  ? t('settings.buddyMemoryVerified')
                  : t('settings.buddyMemoryNeedsAttention')}
              </span>
            </div>
            <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {t('settings.buddyStaleRefs', {
                count: verification.staleReferencesRemaining,
              })}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-4">
            {[
              { label: t('buddy.profileDoc'), ok: verification.identityMdName === buddyIdentity.name },
              { label: t('buddy.instructionsDoc'), ok: verification.soulMdSynced },
              { label: t('buddy.memoryDoc'), ok: verification.memoryMdSynced },
              { label: t('buddy.automationsDoc'), ok: verification.heartbeatMdSynced },
            ].map((item) => (
              <div
                key={item.label}
                className="flex items-center gap-1.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-1"
              >
                <CheckCircle2
                  size={12}
                  className={item.ok ? 'text-[#22c55e]' : 'text-[#f59e0b]'}
                />
                <span className="truncate text-[var(--dcc-secondary)]">{item.label}</span>
              </div>
            ))}
          </div>

          {buddyIdentityLastSync && buddyIdentityLastSync.memoryFilesUpdated.length > 0 && (
            <div className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {t('settings.buddyLastUpdatedFiles', {
                files: buddyIdentityLastSync.memoryFilesUpdated.join(', '),
              })}
            </div>
          )}

          {verification.issues.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[#f59e0b]">
              {verification.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
