import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('WeComBindingPanel removes fake local placeholder binding and duplicate source ID inputs', () => {
  const src = readRel('src/windows/main/integrations/WeComBindingPanel.tsx');
  assert.doesNotMatch(src, /创建本地占位绑定/, 'misleading local placeholder binding button must stay removed');
  assert.doesNotMatch(src, /confirmWecomScanSession/, 'UI must not invoke fake local companion confirm');
  const sourceInputMatches = src.match(/setSourceIdInput\(/g) ?? [];
  assert.equal(sourceInputMatches.length, 1, 'there must be exactly one Source ID input inside the advanced foldout');
  assert.match(src, /probeWecomCredentials/, 'BYO tab must support live WeCom WebSocket credential probing');
  assert.match(src, /reconnectWecomInstallation/, 'installed WeCom cards must expose live WS reconnect');
  assert.match(src, /WS 长连接在线/, 'installed WeCom cards must surface live WS connected status');
});

test('Personal WeChat iLink QR panel is wired into AgentBotBindingDrawer', () => {
  const panel = readRel('src/windows/main/integrations/WeChatBindingPanel.tsx');
  assert.match(panel, /beginWechatScanInstall/);
  assert.match(panel, /pollWechatScanStatus/);
  assert.match(panel, /verifyWechatScanPin/);
  assert.match(panel, /SvgQrCode/);
  assert.match(panel, /iLink 在线/);

  const modals = readRel('src/windows/main/SpecialistAgentModals.tsx');
  assert.match(modals, /export \{ AgentBotBindingDrawer \} from '\.\/AgentBotBindingDrawer'/);
  const drawer = readRel('src/windows/main/AgentBotBindingDrawer.tsx');
  assert.match(drawer, /import \{ WeChatBindingPanel \} from '\.\/integrations\/WeChatBindingPanel'/);
  assert.match(drawer, /import \{ WeComBindingPanel \} from '\.\/integrations\/WeComBindingPanel'/);
  assert.match(drawer, /onClick=\{\(\) => void startPairing\('wechat'\)\}/);
  assert.match(drawer, /onClick=\{\(\) => void startPairing\('wecom'\)\}/);
  assert.match(drawer, /pairing === 'wechat'\s*\?\s*<WeChatBindingPanel agentId=\{agentId\} agentName=\{agentName\}/);
  assert.match(drawer, /:\s*<WeComBindingPanel agentId=\{agentId\} agentName=\{agentName\}/);
  assert.doesNotMatch(drawer, /beginWechatScanInstall|beginWecomScanInstall|testBotChannelMessage/);
});

test('GitHubConnectionCard and CodeReviewPrView remove hardcoded orgs and wire CueMesh GitHub onboarding', () => {
  const card = readRel('src/windows/main/integrations/GitHubConnectionCard.tsx');
  assert.match(card, /prepareGitHubAppManifest/, 'must support 1-click CueMesh GitHub App Manifest creation');
  assert.match(card, /beginGitHubDeviceFlow/, 'must support zero-backend GitHub Device Flow');
  assert.match(card, /updateGitHubConfig/, 'must support PAT verification and PR scope config');
  assert.match(card, /checkGitHubWatchDeltas/, 'must support PR watch delta checks');

  const review = readRel('src/windows/main/CodeReviewPrView.tsx');
  assert.match(review, /GitHubConnectionCard/);
  assert.match(review, /submitGitHubPrReview/);
  assert.match(review, /mergeGitHubPr/);
  assert.match(review, /codex-pr-github-connect-pill/);

  const plugins = readRel('src/windows/main/PluginsMarketplaceView.tsx');
  assert.match(plugins, /plugin\.id === 'github' && <GitHubConnectionCard/);

  const assayBridge = readRel('src-tauri/src/assay_bridge.rs');
  assert.match(assayBridge, /involves:@me/, 'fallback PR query must default to involves:@me');
  assert.doesNotMatch(
    assayBridge,
    /"try-auroraview"\.to_string\(\)/,
    'fallback PR orgs must no longer hardcode dcc-mcp/try-auroraview/vx-org',
  );
});

test('CodeRabbit hardening regressions stay enforced across review drafts, chaos runner, and proactive updates', () => {
  const review = readRel('src/windows/main/CodeReviewPrView.tsx');
  assert.match(review, /reviewDraftsByPr/, 'PR review drafts must be isolated per PR ID');

  const chaos = readRel('scripts/bombadil-chaos-verify.mjs');
  assert.doesNotMatch(chaos, /spawnSync/, 'native bombadil runner must use async spawn so preview server responds');
  assert.match(chaos, /import \{[^}]*\bspawn\b[^}]*\} from 'node:child_process'/);

  const proactiveStore = readRel('src/stores/useProactiveAgentStore.ts');
  assert.match(proactiveStore, /previewSimulated/, 'only explicit local preview notices may simulate upgrades');
  assert.doesNotMatch(
    proactiveStore,
    /updater\.installUpdate\(/,
    'non-disruptive hot update must never silently run the destructive desktop installer mid-session',
  );

  const whatsNew = readRel('src/components/guidance/WhatsNewShowcaseModal.tsx');
  assert.match(whatsNew, /dcc-scroll-thin-responsive/, 'What\'s New master rail must allow horizontal scroll at narrow widths');
});
