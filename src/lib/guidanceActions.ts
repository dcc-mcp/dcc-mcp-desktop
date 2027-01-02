import { openExternalUrl } from '../api/workbenchCommands';
import { pickLocalizedText } from '../config/platformDownloads';
import i18n from '../i18n';
import { useGuidanceStore } from '../stores/useGuidanceStore';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import type { GuidanceAction } from '../types/guidance';
import { firstTaskAdmission, isFirstTaskPrompt } from './firstUse';

/**
 * Single declarative action dispatcher shared by Onboarding Wizard starters,
 * Getting Started Checklist items, Zero-Scrim Micro-Tour, and What's New CTAs.
 */
export function executeGuidanceAction(action: GuidanceAction): void {
  const wb = useWorkbenchStore.getState();
  const gd = useGuidanceStore.getState();

  switch (action.type) {
    case 'navigate_rail':
      wb.setRailView(action.view);
      return;

    case 'open_settings':
      gd.requestSettingsTab(action.tab);
      if (action.tab === 'computer') {
        gd.markChecklistFlag('visitedComputerControl');
      }
      wb.setRailView('settings');
      return;

    case 'set_workspace_mode':
      wb.setWorkspaceMode(action.mode, { applyDefaults: true });
      wb.setRailView('home');
      return;

    case 'open_specialist_modal':
      wb.setSpecialistModalOpen(true);
      return;

    case 'open_right_pane':
      wb.setRailView('home');
      if (wb.rightPaneCollapsed) {
        wb.toggleRightPane();
      }
      if (action.tab === 'artifacts') {
        wb.openArtifactTab();
      } else if (action.tab === 'browser') {
        wb.openBrowserTab();
      } else if (action.tab === 'diff') {
        wb.openCodeReviewDiffTab();
      }
      gd.markChecklistFlag('openedRightSplit');
      return;

    case 'prefill_prompt': {
      const text = pickLocalizedText(action.prompt, i18n.language);
      if (action.send) {
        const prompt = text.trim();
        if (!prompt) return;
        if (isFirstTaskPrompt(prompt)) {
          const admission = firstTaskAdmission(wb);
          if (admission.ready === false) {
            gd.openWizard(admission.step);
            return;
          }
          wb.setRailView('home');
          void wb.sendPrompt(prompt, undefined, { preservePendingInputs: true, queuedDccRun: admission.intent });
          return;
        }
        wb.setRailView('home');
        void wb.sendPrompt(prompt, undefined, { preservePendingInputs: true });
        return;
      }
      wb.setRailView('home');
      wb.setComposerText(text);
      return;
    }

    case 'open_wizard':
      gd.openWizard(action.step);
      return;

    case 'start_micro_tour':
      wb.setRailView('home');
      gd.startMicroTour(1);
      return;

    case 'open_whats_new':
      gd.openWhatsNew(action.version);
      return;

    case 'open_external_download':
      void openExternalUrl(action.url).catch(() => {
        if (typeof window !== 'undefined') {
          window.open(action.url, '_blank', 'noopener,noreferrer');
        }
      });
      return;
  }
}
