import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowRightLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Layers,
  RefreshCw,
  Split,
  Workflow,
} from 'lucide-react';
import { openExternalUrl } from '../../../api/workbenchCommands';
import { AGENT_PLATFORM_CATALOG } from '../../../config/platformDownloads';
import { useGuidanceStore } from '../../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

interface OrchestrationPolicy {
  maxNestingDepth: number;
  autoCloseCompletedWorkers: boolean;
  allowCoordinatorApproval: boolean;
}

const POLICY_STORAGE_KEY = 'dcc_buddy_orchestration_policy_v1';

function loadPolicy(): OrchestrationPolicy {
  try {
    const raw = window.localStorage.getItem(POLICY_STORAGE_KEY);
    if (!raw) {
      return {
        maxNestingDepth: 4,
        autoCloseCompletedWorkers: true,
        allowCoordinatorApproval: false,
      };
    }
    const parsed = JSON.parse(raw) as Partial<OrchestrationPolicy>;
    return {
      maxNestingDepth:
        typeof parsed.maxNestingDepth === 'number' &&
        parsed.maxNestingDepth >= 1 &&
        parsed.maxNestingDepth <= 8
          ? parsed.maxNestingDepth
          : 4,
      autoCloseCompletedWorkers: parsed.autoCloseCompletedWorkers !== false,
      allowCoordinatorApproval: Boolean(parsed.allowCoordinatorApproval),
    };
  } catch {
    return {
      maxNestingDepth: 4,
      autoCloseCompletedWorkers: true,
      allowCoordinatorApproval: false,
    };
  }
}

function savePolicy(policy: OrchestrationPolicy): void {
  try {
    window.localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(policy));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

const STUB_INSTALL_CMD = 'cuemesh skills install-stub orchestration --all';
const STUB_INSPECT_CMD = 'cuemesh skills get orchestration';

export function OrchestrationSettingsPage() {
  const { t } = useTranslation();
  const { cuemeshAgents, cuemeshRuntimes, detectedAgents, showToast, refreshRuntimeConfig } =
    useWorkbenchStore();
  const { checklistFlags, markChecklistFlag } = useGuidanceStore();
  const [policy, setPolicy] = useState<OrchestrationPolicy>(() => loadPolicy());
  const [rechecking, setRechecking] = useState(false);

  const installed = checklistFlags.installedOrchestration;

  const detectedSet = useMemo(() => {
    const haystack = [
      ...cuemeshAgents.map((a) => `${a.id} ${a.name} ${a.provider || ''} ${a.type || ''}`),
      ...cuemeshRuntimes.map((r) => `${r.agent_id} ${r.name || ''} ${r.provider || ''} ${r.type || ''}`),
      ...detectedAgents.filter((a) => a.installed).map((a) => `${a.id} ${a.display_name}`),
    ]
      .join(' ')
      .toLowerCase();

    const ids = new Set<string>(['cuemesh']);
    for (const entry of AGENT_PLATFORM_CATALOG) {
      if (entry.runtimeKeywords.some((kw) => haystack.includes(kw))) {
        ids.add(entry.id);
      }
    }
    return ids;
  }, [cuemeshAgents, cuemeshRuntimes, detectedAgents]);

  const updatePolicy = (patch: Partial<OrchestrationPolicy>) => {
    setPolicy((prev) => {
      const next = { ...prev, ...patch };
      savePolicy(next);
      return next;
    });
  };

  const handleInstallStub = async () => {
    markChecklistFlag('installedOrchestration');
    await navigator.clipboard?.writeText(STUB_INSTALL_CMD).catch(() => undefined);
    showToast(t('guidance.orchestration.installToast'));
  };

  const handleRecheck = async () => {
    setRechecking(true);
    try {
      await refreshRuntimeConfig();
      showToast(t('guidance.orchestration.recheckToast'));
    } finally {
      setRechecking(false);
    }
  };

  const usagePatterns = useMemo(
    () => [
      {
        id: 'handoff',
        icon: ArrowRightLeft,
        title: t('guidance.orchestration.patternHandoffTitle'),
        desc: t('guidance.orchestration.patternHandoffDesc'),
        prompt:
          'Use cuemesh CLI orchestration to hand off the current DCC scene review task with full context to a fresh worker.',
      },
      {
        id: 'worktree',
        icon: GitBranch,
        title: t('guidance.orchestration.patternWorktreeTitle'),
        desc: t('guidance.orchestration.patternWorktreeDesc'),
        prompt:
          'Hand off this branch implementation to an agent running in a separate git worktree via cuemesh tasks create.',
      },
      {
        id: 'staged',
        icon: Layers,
        title: t('guidance.orchestration.patternStagedTitle'),
        desc: t('guidance.orchestration.patternStagedDesc'),
        prompt:
          'Run a staged CueMesh workflow: stage 1 audit scene topology, stage 2 fix normals, stage 3 verify render.',
      },
      {
        id: 'parallel',
        icon: Split,
        title: t('guidance.orchestration.patternParallelTitle'),
        desc: t('guidance.orchestration.patternParallelDesc'),
        prompt:
          'Split independent Maya, Houdini, and Blender validation checks across parallel CueMesh worker agents.',
      },
      {
        id: 'pr',
        icon: Workflow,
        title: t('guidance.orchestration.patternPrTitle'),
        desc: t('guidance.orchestration.patternPrDesc'),
        prompt:
          'Assign each sub-agent its own git worktree so parallel feature changes can be reviewed as small focused PRs.',
      },
    ],
    [t],
  );

  return (
    <div className="space-y-5" data-testid="settings-orchestration-page">
      {/* Main Orchestration Skill Card */}
      <section className="space-y-4 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <Workflow size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
              <h2 className="text-[14px] font-semibold text-[var(--dcc-text)]">
                {t('guidance.orchestration.skillTitle')}
              </h2>
              <span
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                  installed
                    ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 text-[var(--dcc-connected)]'
                    : 'border-[var(--dcc-warning)]/35 bg-[var(--dcc-warning)]/10 text-[var(--dcc-warning)]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    installed ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-warning)]'
                  }`}
                />
                {installed
                  ? t('guidance.orchestration.installed')
                  : t('guidance.orchestration.notInstalled')}
              </span>
            </div>
            <p className="text-[12px] leading-[1.55] text-[var(--dcc-muted)]">
              {t('guidance.orchestration.skillDesc')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="orchestration-install-btn"
            onClick={() => void handleInstallStub()}
            className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
          >
            {installed ? <Check size={13} /> : <Download size={13} />}
            <span>
              {installed
                ? t('guidance.orchestration.reinstallBtn')
                : t('guidance.orchestration.installBtn')}
            </span>
          </button>
          <button
            type="button"
            disabled={rechecking}
            onClick={() => void handleRecheck()}
            className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
          >
            <RefreshCw size={12.5} className={rechecking ? 'animate-spin' : ''} />
            <span>{t('guidance.orchestration.recheckBtn')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(STUB_INSPECT_CMD).catch(() => undefined);
              showToast(`${t('guidance.common.copied')}: ${STUB_INSPECT_CMD}`);
            }}
            className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[11px] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <Copy size={11.5} />
            <span>{STUB_INSPECT_CMD}</span>
          </button>
        </div>

        {/* Agent Coverage Matrix */}
        <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3.5">
          <div>
            <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
              {t('guidance.orchestration.coverageTitle')}
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              {t('guidance.orchestration.coverageDesc')}
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {AGENT_PLATFORM_CATALOG.map((platform) => {
              const ready = detectedSet.has(platform.id);
              const stubActive = ready && installed;
              return (
                <button
                  key={platform.id}
                  type="button"
                  onClick={() => {
                    if (!ready) {
                      void openExternalUrl(platform.downloadUrl);
                    } else {
                      showToast(
                        `${platform.name} · ${
                          stubActive
                            ? t('guidance.orchestration.stubReady')
                            : t('guidance.orchestration.cliDetected')
                        }`,
                      );
                    }
                  }}
                  title={
                    ready
                      ? `${platform.name}`
                      : `${platform.name} — ${t('guidance.common.officialDownload')}`
                  }
                  className={`inline-flex h-[26px] items-center gap-1.5 rounded-[7px] border px-2 text-[11.5px] transition-colors ${
                    stubActive
                      ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-canvas)] text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <span
                    className="grid h-4 w-4 shrink-0 place-items-center rounded-[4px] font-mono-tabular text-[9.5px] font-semibold"
                    style={{
                      backgroundColor: `${platform.accentColor}20`,
                      color: platform.accentColor,
                    }}
                  >
                    {platform.short}
                  </span>
                  <span className="font-medium">{platform.name}</span>
                  <span
                    className={`text-[10.5px] ${
                      stubActive
                        ? 'text-[var(--dcc-connected)]'
                        : ready
                          ? 'text-[var(--dcc-secondary)]'
                          : 'text-[var(--dcc-muted)]'
                    }`}
                  >
                    {stubActive
                      ? t('guidance.orchestration.statusLinked')
                      : ready
                        ? t('guidance.orchestration.statusDetected')
                        : t('guidance.orchestration.statusMissing')}
                  </span>
                  {!ready && <ExternalLink size={10} className="text-[var(--dcc-muted)]" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Policy Controls */}
        <div className="space-y-3 border-t border-[var(--dcc-divider)] pt-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                {t('guidance.orchestration.nestingDepthTitle')}
              </div>
              <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
                {t('guidance.orchestration.nestingDepthDesc')}
              </p>
            </div>
            <input
              type="number"
              min={1}
              max={8}
              value={policy.maxNestingDepth}
              onChange={(e) => {
                const n = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(n)) {
                  updatePolicy({ maxNestingDepth: Math.max(1, Math.min(8, n)) });
                }
              }}
              aria-label={t('guidance.orchestration.nestingDepthTitle')}
              className="h-[32px] w-[72px] shrink-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-right font-mono-tabular text-[12.5px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
            />
          </div>

          <PolicyToggleRow
            title={t('guidance.orchestration.autoCloseTitle')}
            desc={t('guidance.orchestration.autoCloseDesc')}
            checked={policy.autoCloseCompletedWorkers}
            onChange={(checked) => updatePolicy({ autoCloseCompletedWorkers: checked })}
          />

          <PolicyToggleRow
            title={t('guidance.orchestration.coordinatorApproveTitle')}
            desc={t('guidance.orchestration.coordinatorApproveDesc')}
            checked={policy.allowCoordinatorApproval}
            onChange={(checked) => updatePolicy({ allowCoordinatorApproval: checked })}
          />
        </div>
      </section>

      {/* Usage Patterns */}
      <section className="space-y-3 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div>
          <h3 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
            {t('guidance.orchestration.howToUseTitle')}
          </h3>
          <p className="mt-0.5 text-[12px] text-[var(--dcc-muted)]">
            {t('guidance.orchestration.howToUseDesc')}
          </p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {usagePatterns.map((pattern) => {
            const Icon = pattern.icon;
            return (
              <button
                key={pattern.id}
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(pattern.prompt).catch(() => undefined);
                  showToast(t('guidance.orchestration.patternCopiedToast', { title: pattern.title }));
                }}
                className="flex items-start gap-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
              >
                <Icon size={14} className="mt-0.5 shrink-0 text-[var(--dcc-secondary)]" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                    {pattern.title}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-[1.45] text-[var(--dcc-muted)]">
                    {pattern.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function PolicyToggleRow({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-[var(--dcc-divider)] pt-3">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">{title}</div>
        <p className="mt-0.5 text-[11.5px] leading-[1.5] text-[var(--dcc-muted)]">{desc}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'border-[var(--dcc-text)] bg-[var(--dcc-ink-btn)]'
            : 'border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)]'
        }`}
      >
        <span
          className={`inline-block h-[14px] w-[14px] rounded-full transition-transform ${
            checked
              ? 'translate-x-[18px] bg-[var(--dcc-ink-btn-fg)]'
              : 'translate-x-[2px] bg-[var(--dcc-muted)]'
          }`}
        />
      </button>
    </div>
  );
}
