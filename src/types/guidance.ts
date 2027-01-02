import type { FirstUseTopic } from '../lib/firstUse';
import type { WorkspaceModeId } from '../config/workspaceModes';
import type { RailViewId } from './workbench';

export type GuidanceLocaleCode = 'en-US' | 'zh-CN' | 'ja-JP';

export interface LocalizedCopy {
  'en-US': string;
  'zh-CN': string;
  'ja-JP'?: string;
}

export type AgentPlatformId =
  | 'cuemesh'
  | 'antigravity'
  | 'claude-code'
  | 'codex'
  | 'grok'
  | 'deepseek'
  | 'copilot'
  | 'cursor'
  | 'openclaw'
  | 'workbuddy';

export type ReasoningStrengthId = 'default' | 'low' | 'medium' | 'high' | 'xhigh';

export type EngineOpenMode = 'chat' | 'terminal';

export interface AgentPlatformCatalogEntry {
  id: AgentPlatformId;
  short: string;
  name: string;
  accentColor: string;
  downloadUrl: string;
  defaultModels: string[];
  supportsTerminal: boolean;
  runtimeKeywords: string[];
}

export type GuidanceSettingsTab =
  | 'memory'
  | 'runtimes'
  | 'general'
  | 'appearance'
  | 'language'
  | 'voice'
  | 'mobile'
  | 'channels'
  | 'mcp'
  | 'computer'
  | 'browser'
  | 'automations'
  | 'orchestration'
  | 'accounts'
  | 'emulator'
  | 'updates'
  | 'window'
  | 'debug'
  | 'checklist';

export type GuidanceAction =
  | { type: 'navigate_rail'; view: RailViewId }
  | { type: 'open_settings'; tab: GuidanceSettingsTab }
  | { type: 'set_workspace_mode'; mode: WorkspaceModeId }
  | { type: 'open_specialist_modal' }
  | { type: 'open_right_pane'; tab?: 'artifacts' | 'browser' | 'diff' }
  | { type: 'prefill_prompt'; prompt: LocalizedCopy; send?: boolean }
  | { type: 'open_wizard'; step?: number }
  | { type: 'start_micro_tour' }
  | { type: 'open_whats_new'; version?: string }
  | { type: 'open_external_download'; url: string; label?: string };

export type ShowcaseSchematicPreset =
  | 'spaces-and-projects'
  | 'bot-and-engines'
  | 'computer-control'
  | 'orchestration-cli'
  | 'live-viewport-perf'
  | 'release-notes-preview';

export interface ReleaseFeatureItem {
  id: string;
  category:
    | 'workspace'
    | 'agent'
    | 'dcc'
    | 'voice'
    | 'connectivity'
    | 'control'
    | 'orchestration'
    | 'performance';
  badge: 'new' | 'improved' | 'perf' | 'beta';
  title: LocalizedCopy;
  summary: LocalizedCopy;
  bullets: LocalizedCopy[];
  schematic: ShowcaseSchematicPreset;
  action?: {
    label: LocalizedCopy;
    run: GuidanceAction;
  };
  fallbackDownloadUrl?: string;
}

export interface ReleaseShowcaseManifest {
  schemaVersion: 1;
  version: string;
  releaseDate: string;
  importance: 'major' | 'minor' | 'patch';
  autoShowModalOnUpgrade: boolean;
  headline: LocalizedCopy;
  features: ReleaseFeatureItem[];
}

export type OnboardingStatus = 'pending' | 'completed' | 'skipped';
export type ShowcaseAutoPolicy = 'major_minor' | 'major_only' | 'never';

export interface ChecklistFlags {
  openedRightSplit: boolean;
  createdSpecialist: boolean;
  visitedComputerControl: boolean;
  viewedWhatsNew: boolean;
  startedMicroTour: boolean;
  installedOrchestration: boolean;
  openedBrowser?: boolean;
  openedMagpie?: boolean;
  completedReply?: boolean;
  connectedDcc?: boolean;
  choseAssistant?: boolean;
  verifiedFirstTask?: boolean;
}

export interface PersistedGuidanceState {
  schemaVersion: 1;
  tutorialsEnabled?: boolean;
  seenTips?: FirstUseTopic[];
  resumeStep?: number;
  lastLaunchedVersion: string | null;
  onboardingStatus: OnboardingStatus;
  preferredOpenMode: EngineOpenMode;
  preferredDccStack: string[];
  microTourCompleted: boolean;
  checklistHiddenInSidebar: boolean;
  checklistPinnedInSidebar?: boolean;
  checklistFlags: ChecklistFlags;
  botPromoDismissed: boolean;
  lastSeenShowcaseVersion: string | null;
  autoShowShowcasePolicy: ShowcaseAutoPolicy;
  seenNewBadges: string[];
  dismissedSkillBars: string[];
  visitedSpaceIds: string[];
}

export interface LaunchGuidanceDecision {
  action: 'none' | 'open_wizard' | 'open_whats_new' | 'show_whats_new_pill';
  version?: string;
}
