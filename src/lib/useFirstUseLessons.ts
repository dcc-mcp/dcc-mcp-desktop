import { useEffect } from 'react';
import i18n from '../i18n';
import { useGuidanceStore } from '../stores/useGuidanceStore';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import { completedReply, isFirstTaskPrompt, type FirstUseTopic } from './firstUse';

// Observe transitions only. Never replay saved tabs or drafts as first-use events.
export function useFirstUseLessons() {
  useEffect(() => {
    const syncSuccess = (next: ReturnType<typeof useWorkbenchStore.getState>) => {
      const { checklistFlags: flags, markChecklistFlag: mark } = useGuidanceStore.getState();
      if (!flags.connectedDcc && next.instances.some(instance => instance.online === true)) mark('connectedDcc');
      if (!flags.completedReply && next.threads.some(thread => thread.turns.some(completedReply))) mark('completedReply');
      if (!flags.verifiedFirstTask && next.threads.some(thread =>
        thread.turns.some(turn => isFirstTaskPrompt(turn.userText) && completedReply(turn)))) mark('verifiedFirstTask');
      if (!flags.choseAssistant && next.preferredAssistantId && next.cuemeshOnline &&
        next.cuemeshAgents.some(a => a.id === next.preferredAssistantId && a.can_chat && a.available && !a.available_pending)) {
        mark('choseAssistant');
      }
    };
    syncSuccess(useWorkbenchStore.getState());
    return useWorkbenchStore.subscribe((next, before) => {
      const guide = useGuidanceStore.getState();
      if (next.threads !== before.threads || next.instances !== before.instances ||
          next.cuemeshAgents !== before.cuemeshAgents || next.preferredAssistantId !== before.preferredAssistantId ||
          next.cuemeshOnline !== before.cuemeshOnline) {
        syncSuccess(next);
      }
      if (next.toastMessage || next.railView === 'settings') return;
      let topic: FirstUseTopic | undefined;
      if (next.dccSetupTargetId && !before.dccSetupTargetId) topic = 'dcc';
      else if (next.specialistModalOpen && !before.specialistModalOpen) topic = 'assistant';
      else if (!before.composerText && next.composerText &&
        next.activeThreadId === before.activeThreadId && next.railView === 'home') topic = 'composer';
      if (topic && guide.takeTip(topic)) next.showToast(i18n.t(`guidance.tips.${topic}Tip`));
    });
  }, []);
}

// A tab request alone does not complete a milestone. Wait for its real surface to mount.
export function useMountedLesson(topic: 'magpie' | 'browser', visible: boolean) {
  useEffect(() => {
    if (!visible) return;
    const guide = useGuidanceStore.getState();
    guide.markChecklistFlag(topic === 'browser' ? 'openedBrowser' : 'openedMagpie');
    const wb = useWorkbenchStore.getState();
    if (!wb.toastMessage && guide.takeTip(topic)) wb.showToast(i18n.t(`guidance.tips.${topic}Tip`));
  }, [topic, visible]);
}
