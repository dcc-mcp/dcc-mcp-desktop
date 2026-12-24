import { useFirstUseLessons } from '../../lib/useFirstUseLessons';
import { useEffect, useState } from 'react';
import {
  AgentTeachingCoachOverlay,
  useTeachingCoach,
  type AgentTeachingFlow,
  type AgentTeachingSurface,
} from '@auroraview/agent-ui/teaching-coach';
import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { WorkbenchAvatar } from '../WorkbenchAvatar';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

function buildDesktopTeachingFlows(companionName: string): Record<string, AgentTeachingFlow> {
  return {
    'workbench-tour': {
      id: 'workbench-tour',
      title: '工作台引导',
      appName: 'DCC Buddy',
      companionName,
      steps: [
        {
          id: 'tour-composer',
          title: '对话与多模态指令',
          instruction: '直接输入需求、粘贴截图，或输入 @ / $ 引用文件、技能与 DCC 场景对象。',
          targetSelector: 'textarea',
          targetLabel: '输入指令',
          shortcuts: ['Ctrl+K', '@', '$'],
          fallbackCorrection: '点击底部对话输入框即可开始，或按 Ctrl+K 快速聚焦。',
        },
        {
          id: 'tour-feed',
          title: '灵感与技术动态',
          instruction: '在左侧切换到灵感动态，按标签筛选并渐进式浏览瀑布流内容。',
          targetSelector: '[data-rail-view="feed"], button[title*="动态"], button[title*="Feed"]',
          targetLabel: '灵感动态',
          shortcuts: ['Alt+←', 'Alt+→'],
          fallbackCorrection: '点击左侧导航栏中的灵感动态图标，或直接点「帮我做这一步」跳转。',
        },
        {
          id: 'tour-tasks',
          title: '工单与任务看板',
          instruction: '在工单面板同步 Jira / ShotGrid / GitHub PR，并与子 Agent 线程自动绑定。',
          targetSelector: '[data-rail-view="tasks"], button[title*="工单"], button[title*="Tasks"]',
          targetLabel: '工单看板',
          shortcuts: ['Ctrl+P'],
          fallbackCorrection: '点击左侧工单看板图标即可查看待审批任务与外部同步项。',
        },
      ],
    },
    'blender-extrude-demo': {
      id: 'blender-extrude-demo',
      title: 'Blender 陪伴式建模教学',
      appName: 'Blender',
      companionName,
      steps: [
        {
          id: 'blender-edit-mode',
          title: '进入编辑模式并选中顶面',
          instruction: '按 Tab 进入编辑模式，按 3 切换到面选择，点击立方体顶面。',
          shortcuts: ['Tab', '3'],
          fallbackCorrection: '当前未处于面选择模式。按 Tab 进入编辑模式后再按 3。',
        },
        {
          id: 'blender-extrude-z',
          title: '沿 Z 轴挤出 2 米方柱',
          instruction: '按 E 挤出后锁定 Z 轴输入 2 并回车确认。',
          shortcuts: ['Ctrl+Z', 'E', 'Z', '2', 'Enter'],
          fallbackCorrection: '方向或高度不对，确认后 Ctrl+Z，再按 E → Z → 2 → 回车。',
        },
        {
          id: 'blender-verify',
          title: '核对尺寸并回传结果',
          instruction: '检查物体 Z 轴高度为 2.0m，完成后即可继续下一步。',
          shortcuts: ['N'],
          fallbackCorrection: '可点击「帮我做这一步」，完成后控制权会自动交还给你，支持撤销。',
        },
      ],
    },
  };
}

export function DesktopTeachingCoachHost({
  placement,
}: {
  placement?: 'top-center' | 'bottom-left';
} = {}) {
  useFirstUseLessons();
  const { runtimeConfig, setRailView, showToast } = useWorkbenchStore();
  const companionName = runtimeConfig?.agentName || BUDDY_NAME;
  const [surface, setSurface] = useState<AgentTeachingSurface>('island');
  const flows = buildDesktopTeachingFlows(companionName);

  const coach = useTeachingCoach(flows['workbench-tour'], {
    initialActive: false,
    initialMode: 'coach',
    onAssistStep: async (step) => {
      if (step.id === 'tour-feed') {
        setRailView('feed');
      } else if (step.id === 'tour-tasks') {
        setRailView('work');
      } else if (step.id === 'tour-composer') {
        setRailView('home');
      }
      showToast(`${companionName} 已代为完成「${step.title}」，控制权已交还`);
    },
    onUndoAssist: async (step) => {
      showToast(`已撤销「${step.title}」，回到该步骤`);
    },
    onComplete: (flow) => {
      showToast(`已完成「${flow.title}」全部引导步骤`);
    },
  });

  useEffect(() => {
    const onStart = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        flowId?: string;
        surface?: AgentTeachingSurface;
        params?: Record<string, string>;
      }>).detail;
      const flowKey = detail?.flowId && flows[detail.flowId] ? detail.flowId : 'workbench-tour';
      const nextSurface =
        detail?.surface ||
        (detail?.params?.surface === 'hud' ? 'hud' : flowKey.startsWith('blender') ? 'hud' : 'island');
      setSurface(nextSurface);
      const startIdx = detail?.params?.step ? Math.max(0, Number(detail.params.step) - 1) : 0;
      coach.start(flows[flowKey], Number.isFinite(startIdx) ? startIdx : 0);
    };

    const onToggle = () => {
      if (coach.active) {
        coach.stop();
      } else {
        setSurface('island');
        coach.start(flows['workbench-tour'], 0);
      }
    };

    const onCorrection = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        headline?: string;
        detail?: string;
        shortcuts?: string[];
      }>).detail;
      if (!coach.active) return;
      coach.reportCorrection({
        headline: detail?.headline || '请先修正',
        detail:
          detail?.detail ||
          coach.currentStep?.fallbackCorrection ||
          '检测到操作偏差，可按提示撤销重试或点击「帮我做这一步」。',
        shortcuts: detail?.shortcuts ?? coach.currentStep?.shortcuts,
      });
    };

    window.addEventListener('dcc:start-teaching-flow', onStart);
    window.addEventListener('dcc:toggle-teaching-flow', onToggle);
    window.addEventListener('dcc:report-teaching-correction', onCorrection);
    return () => {
      window.removeEventListener('dcc:start-teaching-flow', onStart);
      window.removeEventListener('dcc:toggle-teaching-flow', onToggle);
      window.removeEventListener('dcc:report-teaching-correction', onCorrection);
    };
  }, [coach, flows]);

  if (!coach.active) return null;

  return (
    <AgentTeachingCoachOverlay
      coach={coach}
      active={coach.active}
      flow={coach.flow}
      surface={surface}
      placement={placement || (surface === 'island' ? 'top-center' : 'bottom-left')}
      dimBackdrop={false}
      avatar={<WorkbenchAvatar size={20} live={false} />}
      labels={{
        modeObserve: '观察',
        modeCoach: '陪伴',
        modeAssist: '代做',
        assistStep: '帮我做这一步',
        assistingStep: '执行中…',
        undoAssist: '撤销并交还',
        markDone: '完成',
        nextStep: '下一步',
        prevStep: '上一步',
        restart: '重新演示',
        close: '退出教学',
        expand: '展开指引',
        collapse: '收起为灵动岛',
        stuckPrompt: '卡住了？点「帮我做这一步」，完成后交还给你。',
        wrongMoveQuick: '我好像做错了',
        askPlaceholder: '说说卡在哪一步，或让我直接帮你做…',
        completedTitle: '教学完成',
        completedHint: '所有步骤已核验通过',
      }}
      onAskCoach={(msg) => {
        if (/帮我|代做|你来/.test(msg)) {
          void coach.triggerAssist();
          return;
        }
        coach.reportCorrection({
          headline: '请先修正',
          detail:
            coach.currentStep?.fallbackCorrection ||
            `收到：「${msg}」。可先撤销上一步，或点击「帮我做这一步」。`,
          shortcuts: coach.currentStep?.shortcuts,
        });
      }}
    />
  );
}
