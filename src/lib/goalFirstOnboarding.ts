import { DCC_ECOSYSTEM_CATALOG } from '../components/DccBrandLogo';
import { FIRST_TASK_PROMPT_MARKER } from './firstUse';
import type { DetectedDcc } from '../types/dcc';
import type { GuidanceLocaleCode, LocalizedCopy } from '../types/guidance';

export type CreativeGoalId = 'model' | 'lookdev' | 'animate' | 'inspect';

export interface CreativeGoal {
  id: CreativeGoalId;
  title: LocalizedCopy;
  summary: LocalizedCopy;
  firstTask: LocalizedCopy;
}

export const CREATIVE_GOALS: CreativeGoal[] = [
  {
    id: 'model',
    title: {
      'en-US': 'Model something new',
      'zh-CN': '新建一个模型',
      'ja-JP': '新しいモデルを作る',
    },
    summary: {
      'en-US': 'Plan and shape an asset in your creative software.',
      'zh-CN': '在创作软件中规划并搭建一个资产。',
      'ja-JP': '制作ソフトでアセットの計画と造形を進めます。',
    },
    firstTask: {
      'en-US': 'Help me plan the steps to model a simple prop in the connected editor. Do not modify the scene yet.',
      'zh-CN': '帮我规划在当前已连接编辑器中制作一个简单道具的步骤，先不要修改场景。',
      'ja-JP': '接続中のエディターで簡単な小道具を作る手順を計画してください。まだシーンは変更しないでください。',
    },
  },
  {
    id: 'lookdev',
    title: {
      'en-US': 'Try materials and lighting',
      'zh-CN': '尝试材质与灯光',
      'ja-JP': 'マテリアルとライティングを試す',
    },
    summary: {
      'en-US': 'Compare looks and lighting ideas without changing your original asset.',
      'zh-CN': '在不改动原始资产的前提下比较质感与灯光方案。',
      'ja-JP': '元のアセットを変えずに質感や照明の案を比較します。',
    },
    firstTask: {
      'en-US': 'Suggest a read-only material and lighting check for the connected scene. Do not change anything.',
      'zh-CN': '为当前已连接场景给出只读的材质与灯光检查建议，不要做任何修改。',
      'ja-JP': '接続中のシーンのマテリアルと照明を読み取り専用で確認する案を提示してください。変更しないでください。',
    },
  },
  {
    id: 'animate',
    title: {
      'en-US': 'Prepare an animation',
      'zh-CN': '准备一段动画',
      'ja-JP': 'アニメーションを準備する',
    },
    summary: {
      'en-US': 'Organize a shot or motion pass and check what is already in the scene.',
      'zh-CN': '梳理镜头或动作流程，并先检查场景里已有的内容。',
      'ja-JP': 'カットやモーションの流れを整理し、既存のシーン内容を確認します。',
    },
    firstTask: {
      'en-US': 'Inspect the connected scene in read-only mode and summarize objects that could be animated. Do not modify anything.',
      'zh-CN': '只读检查当前已连接场景，总结可用于动画的对象，不要做任何修改。',
      'ja-JP': '接続中のシーンを読み取り専用で確認し、アニメーション対象になり得るオブジェクトをまとめてください。変更しないでください。',
    },
  },
  {
    id: 'inspect',
    title: {
      'en-US': 'Understand a scene',
      'zh-CN': '看懂一个场景',
      'ja-JP': 'シーンを把握する',
    },
    summary: {
      'en-US': 'Get a plain-language summary of what is open before making changes.',
      'zh-CN': '在动手修改前，先用平实语言了解当前打开的内容。',
      'ja-JP': '変更の前に、開いている内容をわかりやすい言葉で把握します。',
    },
    firstTask: {
      'en-US': 'Inspect the currently connected sample scene in read-only mode. Report the scene name and object count only. Do not modify, create or delete anything.',
      'zh-CN': '请以只读方式检查当前已连接的示例场景，只返回场景名称与对象数量，不要修改、创建或删除任何内容。',
      'ja-JP': '現在接続中のサンプルシーンを読み取り専用で確認し、シーン名とオブジェクト数のみを返してください。変更・作成・削除は行わないでください。',
    },
  },
];

export function pickLocalized(value: LocalizedCopy, locale: string): string {
  const lang = locale.startsWith('en') ? 'en-US' : locale.startsWith('ja') ? 'ja-JP' : 'zh-CN';
  return value[lang] || value['en-US'];
}

export function creativeGoalById(id: CreativeGoalId | null | undefined): CreativeGoal | undefined {
  return CREATIVE_GOALS.find(goal => goal.id === id);
}

export function firstTaskPrompt(goal: CreativeGoal | undefined, locale: GuidanceLocaleCode | string): LocalizedCopy {
  const base = goal?.firstTask ??
    CREATIVE_GOALS.find(item => item.id === 'inspect')!.firstTask;
  const prefix = `${FIRST_TASK_PROMPT_MARKER} `;
  return {
    'en-US': prefix + base['en-US'],
    'zh-CN': prefix + base['zh-CN'],
    'ja-JP': prefix + (base['ja-JP'] || base['en-US']),
  };
}

export type DetectedAppState = 'detected' | 'installed' | 'connected' | 'callable' | 'offline';

export interface DetectedAppRow {
  id: string;
  name: string;
  state: DetectedAppState;
  label: string;
  setupAvailable: boolean;
}

export interface DetectedAppEvidence {
  /** Installed programs from the local DCC scan. */
  detected: readonly DetectedDcc[];
  /** Online instances from the live workbench roster. */
  onlineInstances: readonly string[];
  /** Offline instances from the live workbench roster. */
  offlineInstances?: readonly string[];
  t: (key: string) => string;
}

export function appDisplayName(id: string): string {
  const catalog = DCC_ECOSYSTEM_CATALOG.find(item => item.id === id.toLowerCase());
  return catalog
    ? catalog.name.replace(/^(?:Autodesk|Adobe|SideFX|Foundry|Maxon|Epic Games)\s+/i, '')
    : id.toUpperCase();
}

function stateLabel(state: DetectedAppState, t: (key: string) => string): string {
  const key: Record<DetectedAppState, string> = {
    detected: 'guidance.wizard.pluginStateDetected',
    installed: 'guidance.wizard.pluginStateInstalled',
    connected: 'guidance.wizard.pluginStateConnected',
    callable: 'guidance.wizard.pluginStateCallable',
    offline: 'guidance.wizard.pluginStateOffline',
  };
  return t(key[state]);
}

/**
 * Minimal, actionable plugin states derived from live detection and gateway evidence.
 * Never reports a detected program or a selected assistant as a verified DCC connection.
 */
export function deriveDetectedApps(params: DetectedAppEvidence): DetectedAppRow[] {
  const { detected, onlineInstances, offlineInstances = [], t } = params;
  const online = new Set(onlineInstances.map(id => id.toLowerCase()));
  const offline = new Set(offlineInstances.map(id => id.toLowerCase()));
  const byId = new Map<string, DetectedDcc>();
  for (const app of detected) {
    if (!app.installed) continue;
    const key = app.id.toLowerCase();
    const previous = byId.get(key);
    if (!previous || (app.bridge_installed && !previous.bridge_installed)) byId.set(key, app);
  }
  for (const id of [...offline, ...online]) {
    const key = id.toLowerCase();
    if (byId.has(key)) continue;
    byId.set(key, {
      id: key,
      app_name: appDisplayName(key),
      version: '',
      protocol: '',
      installed: false,
      executable_path: null,
      detected_from: [],
      bridge_installed: online.has(key),
      bridge_supported: true,
      software_install_supported: false,
      software_uninstall_supported: false,
      installer: null,
    });
  }
  return [...byId.values()].map((app) => {
    const key = app.id.toLowerCase();
    const state: DetectedAppState = online.has(key)
      ? 'callable'
      : offline.has(key)
        ? 'offline'
        : app.bridge_installed
          ? 'connected'
          : app.installed
            ? 'installed'
            : 'detected';
    return {
      id: app.id,
      name: app.app_name || appDisplayName(app.id),
      state,
      label: stateLabel(state, t),
      setupAvailable: state !== 'callable',
    };
  }).sort((a, b) => {
    const rank: Record<DetectedAppState, number> = {
      callable: 0, connected: 1, installed: 2, detected: 3, offline: 4,
    };
    return rank[a.state] - rank[b.state] || a.name.localeCompare(b.name);
  });
}
