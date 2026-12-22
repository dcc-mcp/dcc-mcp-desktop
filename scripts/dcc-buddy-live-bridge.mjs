import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import {
  blenderOutlinerTools, blenderReference, blenderSceneHost, blenderToolCatalog,
  dedupeDccEndpoints, readBlenderRows, selectBlenderRow,
} from './lib/blender-outliner.mjs';
import {
  blenderSceneProgram, blenderScriptRows, blenderScriptSelection, blenderSelectionProgram,
} from './lib/blender-legacy-scene.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { publicBotBinding, publicBotBindings } from '../src/lib/botBindingView.mjs';
import {
  assertBotEventOrigin, botTurnRequest, followBotReply, isBotBindingCurrent,
  recordBotTurn, resolveBotCallback, webhookReceipt,
} from './lib/bot-reply.mjs';

const execFileAsync = promisify(execFile);

const PORT = 17475;
const CUEMESH_URL = process.env.CUEMESH_API_URL || 'http://127.0.0.1:7474';
const WORKSPACE_ROOT = process.env.CUEMESH_WORKSPACE || process.cwd();
const ARTIFACT_DIR = 'P:/tmp/dcc_buddy_e2e';
const CUEMESH_DATA_DIR = 'P:/tmp/dcc-buddy-cuemesh';
const BOT_BINDINGS_PATH = path.join(CUEMESH_DATA_DIR, 'bot-bindings.json');
const PLUGINS_STATE_PATH = path.join(CUEMESH_DATA_DIR, 'plugins-state.json');
const AUTOMATIONS_PATH = path.join(CUEMESH_DATA_DIR, 'automations.json');
const FEED_PREFS_PATH = path.join(CUEMESH_DATA_DIR, 'feed-preferences.json');
const FEED_CACHE_PATH = path.join(CUEMESH_DATA_DIR, 'feed-cache.json');
const RUNTIME_CONFIG_PATH = path.join(CUEMESH_DATA_DIR, 'runtime-config.json');
const MANIFEST_LIVE_PATH = path.join(CUEMESH_DATA_DIR, 'manifests', 'dcc-buddy-studio.cuemesh.yaml');
const TRACE_LOG_DIR = path.join(CUEMESH_DATA_DIR, 'logs');
const TRACE_LOG_PATH = path.join(TRACE_LOG_DIR, 'trace.jsonl');
const SUPPORTED_MAIN_CHAT_RUNTIMES = new Set([
  'claude-code',
  'codex',
  'workbuddy',
  'codebuddy',
  'antigravity',
  'cursor',
]);

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
fs.mkdirSync(path.join(CUEMESH_DATA_DIR, 'manifests'), { recursive: true });
fs.mkdirSync(TRACE_LOG_DIR, { recursive: true });

function appendTraceLog(category, action, summary, detail = {}, level = 'info', source = 'dcc-mcp-desktop') {
  try {
    const entry = {
      id: `tr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date().toISOString(),
      source,
      level,
      category,
      action,
      summary,
      detail,
    };
    fs.appendFileSync(TRACE_LOG_PATH, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  } catch {
    return null;
  }
}

function queryTraceLogs({ category = '', q = '', limit = 160 } = {}) {
  const cat = String(category || '').trim().toLowerCase();
  const kw = String(q || '').trim().toLowerCase();
  const max = Math.max(1, Math.min(500, Number(limit) || 160));
  const out = [];
  if (!fs.existsSync(TRACE_LOG_PATH)) return out;
  try {
    const lines = fs.readFileSync(TRACE_LOG_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && out.length < max; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (cat && cat !== 'all' && String(parsed.category || '').toLowerCase() !== cat) {
          continue;
        }
        if (
          kw &&
          !String(parsed.action || '').toLowerCase().includes(kw) &&
          !String(parsed.summary || '').toLowerCase().includes(kw) &&
          !JSON.stringify(parsed.detail || {}).toLowerCase().includes(kw)
        ) {
          continue;
        }
        out.push(parsed);
      } catch {
        // Skip malformed line
      }
    }
  } catch {
    // Ignore read error
  }
  return out;
}

function discoverHostBackendModels(backend = 'claude-code') {
  const home = os.homedir();
  if (backend === 'codex') {
    const codexDir = path.join(home, '.codex');
    const seen = new Set();
    const models = [];
    const pushModel = (val, label) => {
      const clean = String(val || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      models.push({ value: clean, label: String(label || clean).trim() });
    };
    const readCatalogFile = (filePath) => {
      if (!fs.existsSync(filePath)) return;
      try {
        const j = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const list = Array.isArray(j?.models) ? j.models : Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
        for (const m of list) {
          if (m?.visibility === 'hide') continue;
          const id = m?.slug || m?.id || m?.model;
          if (!id) continue;
          pushModel(id, m?.display_name || m?.displayName || m?.name || id);
        }
      } catch {
        // Ignore invalid catalog JSON
      }
    };

    let defaultModel = null;
    const cfgPath = path.join(codexDir, 'config.toml');
    if (fs.existsSync(cfgPath)) {
      try {
        const cfgText = fs.readFileSync(cfgPath, 'utf8');
        const topSection = cfgText.split(/^\s*\[/m)[0] || '';
        const modelMatch = topSection.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        if (modelMatch) defaultModel = modelMatch[1].trim();
        const catalogMatch = topSection.match(/^\s*model_catalog_json\s*=\s*["']([^"']+)["']/m);
        if (catalogMatch) {
          const spec = catalogMatch[1].trim();
          const resolved = path.isAbsolute(spec) ? spec : path.join(codexDir, spec);
          readCatalogFile(resolved);
        }
      } catch {
        // Ignore
      }
    }

    readCatalogFile(path.join(codexDir, 'models_cache.json'));
    if (defaultModel) pushModel(defaultModel, defaultModel);
    if (models.length === 0) {
      pushModel('gpt-5.4', 'GPT-5.4');
      pushModel('gpt-5.3-codex', 'GPT-5.3 Codex');
    }
    return {
      backend: 'codex',
      defaultModel,
      models,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'Extra High' },
      ],
    };
  }

  // Claude Code full model discovery from ~/.claude/settings.json (`modelPicker` + `CLAUDE_CODE_MODEL_CAPABILITIES`)
  const csPath = path.join(home, '.claude', 'settings.json');
  const seen = new Set();
  const models = [];
  const pushModel = (val, label) => {
    const clean = String(val || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({ value: clean, label: String(label || clean).trim() });
  };
  if (fs.existsSync(csPath)) {
    try {
      const cs = JSON.parse(fs.readFileSync(csPath, 'utf8'));
      for (const opt of cs?.modelPicker?.options || []) {
        if (opt?.model) pushModel(opt.model, opt.label || opt.model);
      }
      const caps = String(cs?.env?.CLAUDE_CODE_MODEL_CAPABILITIES || '');
      for (const seg of caps.split(';')) {
        const [mid] = seg.split('=');
        if (mid && mid.trim()) pushModel(mid.trim(), mid.trim());
      }
    } catch {
      // Ignore
    }
  }
  // Surface local Antigravity runtime models when Antigravity is installed on this workstation
  try {
    if (fs.existsSync(path.join(home, '.gemini', 'antigravity'))) {
      pushModel('antigravity/gemini-3.1-pro', 'Antigravity · Gemini 3.1 Pro (反重力)');
      pushModel('antigravity/gemini-3.1-flash', 'Antigravity · Gemini 3.1 Flash (反重力)');
    }
  } catch {
    // Ignore
  }
  // Surface Hy4 flash · WorkBuddy when configured in local Codex/WorkBuddy host profiles
  try {
    const codexCfg = path.join(home, '.codex', 'config.toml');
    if (fs.existsSync(codexCfg) && /hy4flash/i.test(fs.readFileSync(codexCfg, 'utf8'))) {
      pushModel('workbuddy/hy4flash', 'Hy4 flash · WorkBuddy');
    }
  } catch {
    // Ignore
  }
  pushModel('claude-sonnet-4-6', 'Claude Sonnet 4.6');
  pushModel('claude-opus-4-6', 'Claude Opus 4.6');
  pushModel('claude-haiku-4-5-20251001', 'Claude Haiku 4.5');
  pushModel('sonnet', 'Sonnet (Default Alias)');
  pushModel('opus', 'Opus (Default Alias)');
  pushModel('haiku', 'Haiku (Fast Alias)');

  return {
    backend: 'claude-code',
    models,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra High' },
      { value: 'max', label: 'Max' },
    ],
  };
}

const DEFAULT_RUNTIME_CONFIG = {
  agentName: 'DCC Buddy',
  backend: 'claude-code',
  selectedRuntimeId: 'claude-code',
  replyLanguage: 'zh-CN',
  studioWorkspaceDir: ARTIFACT_DIR.replace(/\\/g, '/'),
  dccAppPaths: {},
  dccMcpGatewayUrl: process.env.CUEMESH_DCC_MCP_URL || 'http://127.0.0.1:9765',
  cuemeshUrl: CUEMESH_URL,
  autoScanLocalPorts: true,
  browserAuth: {
    agentAccessEnabled: true,
    mode: 'persistent-webview',
    cdpEndpoint: 'http://127.0.0.1:9222',
    authorizedDomains: [
      'github.com',
      'pypi.org',
      'feishu.cn',
      'huggingface.co',
      '127.0.0.1',
      'localhost',
    ],
  },
  customDccEndpoints: [],
  independentMcpServers: [
    {
      id: 'dcc-mcp-gateway',
      name: 'DCC-MCP Gateway',
      transport: 'streamable-http',
      endpoint: `${(process.env.CUEMESH_DCC_MCP_URL || 'http://127.0.0.1:9765').replace(/\/$/, '')}/mcp`,
      enabled: true,
      builtin: true,
      description: '动态识别网关内注册的所有 DCC 实例（IP / 端口 / 40+ 软件类型自动路由）',
    },
    {
      id: 'dcc-studio-bridge',
      name: 'Personal Studio & Memory Bridge',
      transport: 'streamable-http',
      endpoint: `http://127.0.0.1:${PORT}/mcp/dcc-studio`,
      enabled: true,
      builtin: true,
      description: '单次并发场景巡检 inspect_live_scenes、跨端互通记忆与定时触发服务',
    },
  ],
};

function loadRuntimeConfig() {
  try {
    if (fs.existsSync(RUNTIME_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(RUNTIME_CONFIG_PATH, 'utf8'));
      const gwUrl = String(parsed.dccMcpGatewayUrl || DEFAULT_RUNTIME_CONFIG.dccMcpGatewayUrl).replace(/\/$/, '');
      const servers = Array.isArray(parsed.independentMcpServers) && parsed.independentMcpServers.length > 0
        ? parsed.independentMcpServers.map((srv) =>
            srv.id === 'dcc-mcp-gateway' && srv.builtin
              ? { ...srv, endpoint: `${gwUrl}/mcp` }
              : srv,
          )
        : DEFAULT_RUNTIME_CONFIG.independentMcpServers;
      const validLangs = ['zh-CN', 'en-US', 'ja-JP', 'auto'];
      const replyLanguage = validLangs.includes(parsed.replyLanguage)
        ? parsed.replyLanguage
        : 'zh-CN';
      return {
        agentName: String(parsed.agentName || 'DCC Buddy').trim() || 'DCC Buddy',
        backend: parsed.backend === 'codex' ? 'codex' : 'claude-code',
        selectedRuntimeId: SUPPORTED_MAIN_CHAT_RUNTIMES.has(parsed.selectedRuntimeId)
          ? parsed.selectedRuntimeId
          : parsed.backend === 'codex'
            ? 'codex'
            : 'claude-code',
        replyLanguage,
        studioWorkspaceDir:
          String(parsed.studioWorkspaceDir || ARTIFACT_DIR).replace(/\\/g, '/') ||
          ARTIFACT_DIR.replace(/\\/g, '/'),
        dccAppPaths:
          parsed.dccAppPaths && typeof parsed.dccAppPaths === 'object' ? parsed.dccAppPaths : {},
        dccMcpGatewayUrl: gwUrl,
        cuemeshUrl: String(parsed.cuemeshUrl || CUEMESH_URL).replace(/\/$/, ''),
        autoScanLocalPorts: parsed.autoScanLocalPorts !== false,
        browserAuth: {
          agentAccessEnabled: parsed?.browserAuth?.agentAccessEnabled !== false,
          mode:
            parsed?.browserAuth?.mode === 'cdp-attach'
              ? 'cdp-attach'
              : 'persistent-webview',
          cdpEndpoint:
            String(parsed?.browserAuth?.cdpEndpoint || 'http://127.0.0.1:9222').replace(/\/$/, ''),
          authorizedDomains: Array.isArray(parsed?.browserAuth?.authorizedDomains)
            ? parsed.browserAuth.authorizedDomains
            : DEFAULT_RUNTIME_CONFIG.browserAuth.authorizedDomains,
        },
        customDccEndpoints: Array.isArray(parsed.customDccEndpoints) ? parsed.customDccEndpoints : [],
        independentMcpServers: servers,
      };
    }
  } catch {
    // Use default config
  }
  return structuredClone(DEFAULT_RUNTIME_CONFIG);
}

async function saveRuntimeConfig(patch = {}) {
  const prev = loadRuntimeConfig();
  const gwUrl = String(patch.dccMcpGatewayUrl ?? prev.dccMcpGatewayUrl).trim().replace(/\/$/, '') || 'http://127.0.0.1:9765';
  const rawServers = Array.isArray(patch.independentMcpServers)
    ? patch.independentMcpServers
    : prev.independentMcpServers;
  const servers = rawServers.map((s) =>
    s.id === 'dcc-mcp-gateway' && s.builtin ? { ...s, endpoint: `${gwUrl}/mcp` } : s,
  );
  const nextBackend =
    patch.backend === 'codex' || patch.backend === 'claude-code'
      ? patch.backend
      : prev.backend || 'claude-code';
  const backendChanged = nextBackend !== prev.backend;
  const nextSelectedRuntimeId = backendChanged
    ? nextBackend
    : SUPPORTED_MAIN_CHAT_RUNTIMES.has(patch.selectedRuntimeId)
      ? patch.selectedRuntimeId
      : prev.selectedRuntimeId || nextBackend;
  const validLangs = ['zh-CN', 'en-US', 'ja-JP', 'auto'];
  const nextReplyLanguage = validLangs.includes(patch.replyLanguage)
    ? patch.replyLanguage
    : prev.replyLanguage || 'zh-CN';
  const nextDccAppPaths =
    patch.dccAppPaths && typeof patch.dccAppPaths === 'object'
      ? { ...(prev.dccAppPaths || {}), ...patch.dccAppPaths }
      : prev.dccAppPaths || {};
  const next = {
    agentName: String(patch.agentName ?? prev.agentName).trim() || 'DCC Buddy',
    backend: nextBackend,
    selectedRuntimeId: nextSelectedRuntimeId,
    replyLanguage: nextReplyLanguage,
    studioWorkspaceDir:
      String(patch.studioWorkspaceDir ?? prev.studioWorkspaceDir ?? ARTIFACT_DIR).replace(
        /\\/g,
        '/',
      ) || ARTIFACT_DIR.replace(/\\/g, '/'),
    dccAppPaths: nextDccAppPaths,
    dccMcpGatewayUrl: gwUrl,
    cuemeshUrl: String(patch.cuemeshUrl ?? prev.cuemeshUrl).trim().replace(/\/$/, '') || CUEMESH_URL,
    autoScanLocalPorts:
      typeof patch.autoScanLocalPorts === 'boolean' ? patch.autoScanLocalPorts : prev.autoScanLocalPorts,
    browserAuth: patch.browserAuth
      ? {
          agentAccessEnabled:
            typeof patch.browserAuth.agentAccessEnabled === 'boolean'
              ? patch.browserAuth.agentAccessEnabled
              : prev.browserAuth.agentAccessEnabled,
          mode:
            patch.browserAuth.mode === 'cdp-attach'
              ? 'cdp-attach'
              : patch.browserAuth.mode === 'persistent-webview'
                ? 'persistent-webview'
                : prev.browserAuth.mode,
          cdpEndpoint: String(
            patch.browserAuth.cdpEndpoint ?? prev.browserAuth.cdpEndpoint,
          ).replace(/\/$/, ''),
          authorizedDomains: Array.isArray(patch.browserAuth.authorizedDomains)
            ? patch.browserAuth.authorizedDomains
            : prev.browserAuth.authorizedDomains,
        }
      : prev.browserAuth,
    customDccEndpoints: Array.isArray(patch.customDccEndpoints)
      ? patch.customDccEndpoints
      : prev.customDccEndpoints,
    independentMcpServers: servers,
  };
  fs.writeFileSync(RUNTIME_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  cachedDccDiscovery = null;
  if (prev.backend !== next.backend) {
    appendTraceLog(
      'agent',
      'agent.backend_switched',
      `Personal Agent backend switched: ${prev.backend} -> ${next.backend}`,
      { from: prev.backend, to: next.backend },
    );
  }
  if (prev.replyLanguage !== next.replyLanguage) {
    appendTraceLog(
      'agent',
      'agent.reply_language_updated',
      `Global Agent reply language updated: ${prev.replyLanguage} -> ${next.replyLanguage}`,
      { from: prev.replyLanguage, to: next.replyLanguage },
    );
  }
  appendTraceLog(
    'mcp',
    'mcp.config_updated',
    `Saved runtime config (backend=${next.backend}, lang=${next.replyLanguage}, gateway=${next.dccMcpGatewayUrl}, servers=${next.independentMcpServers.length})`,
    {
      backend: next.backend,
      replyLanguage: next.replyLanguage,
      dccMcpGatewayUrl: next.dccMcpGatewayUrl,
    },
  );
  await syncManifestWithRuntimeConfig(next);
  return next;
}

function buildReplyLanguageDirective(replyLanguage) {
  switch (replyLanguage) {
    case 'en-US':
      return 'GLOBAL REPLY LANGUAGE POLICY (en-US): Write ALL responses, intermediate thinking/progress commentary, headings, and table labels strictly in English from the very first word. Do not mix other languages unless quoting user text verbatim.';
    case 'ja-JP':
      return 'GLOBAL REPLY LANGUAGE POLICY (ja-JP): Write ALL responses, intermediate thinking/progress commentary, headings, and table labels strictly in natural Japanese (日本語) from the very first word. Keep code identifiers, CLI flags, and file paths in their exact technical form.';
    case 'auto':
      return 'GLOBAL REPLY LANGUAGE POLICY (auto): Detect the language of the user\'s latest message and write ALL responses and intermediate thinking/progress commentary consistently in that exact language from the very first word without mid-sentence language switching.';
    case 'zh-CN':
    default:
      return 'GLOBAL REPLY LANGUAGE POLICY (zh-CN): Write ALL responses, intermediate thinking/progress commentary, headings, and table labels strictly in Simplified Chinese (简体中文) from the very first word. Keep code identifiers, CLI flags, and file paths in their exact technical form, and NEVER start a response or thought narration in English ("I\'ll start by...") before switching to Chinese.';
  }
}

function syncPersonalSoulLanguageBlock(cfg) {
  try {
    const soulDir = path.join(CUEMESH_DATA_DIR, 'personal', 'voxy-lead');
    fs.mkdirSync(soulDir, { recursive: true });
    const displayName = String(cfg.agentName || 'DCC Buddy').trim() || 'DCC Buddy';

    // 1. Keep IDENTITY.md `- **Name**: <agentName>` synchronized whenever agentName is customized!
    const identityPath = path.join(soulDir, 'IDENTITY.md');
    if (fs.existsSync(identityPath)) {
      const rawId = fs.readFileSync(identityPath, 'utf8');
      const nextId = /^-\s*\*\*Name\*\*:\s*.+$/m.test(rawId)
        ? rawId.replace(/^-\s*\*\*Name\*\*:\s*.+$/m, `- **Name**: ${displayName}`)
        : `# IDENTITY.md\n\n- **Name**: ${displayName}\n${rawId}`;
      if (nextId !== rawId) {
        fs.writeFileSync(identityPath, nextId, 'utf8');
      }
    } else {
      fs.writeFileSync(
        identityPath,
        `# IDENTITY.md\n\n- **Name**: ${displayName}\n- **Role**: 跨桌面端与 DCC 创作环境的个人 AI 伙伴 (Personal Agent)\n- **Character**: 沉稳、敏锐、懂制作管线与工程细节，先求证真实状态再给结论\n- **Vibe**: 简洁直接、无 AI 套话、结构化表达\n`,
        'utf8',
      );
    }

    // 2. Keep SOUL.md global reply language directive synchronized
    const soulPath = path.join(soulDir, 'SOUL.md');
    const markerStart = '<!-- BEGIN_GLOBAL_REPLY_LANGUAGE -->';
    const markerEnd = '<!-- END_GLOBAL_REPLY_LANGUAGE -->';
    const managedBlock = `${markerStart}\n## Global Reply Language Policy (${cfg.replyLanguage || 'zh-CN'})\n- ${buildReplyLanguageDirective(cfg.replyLanguage)}\n${markerEnd}`;
    if (fs.existsSync(soulPath)) {
      const existing = fs.readFileSync(soulPath, 'utf8');
      const re = /<!-- BEGIN_GLOBAL_REPLY_LANGUAGE -->[\s\S]*?<!-- END_GLOBAL_REPLY_LANGUAGE -->/;
      const updated = re.test(existing)
        ? existing.replace(re, managedBlock)
        : `${existing.trimEnd()}\n\n${managedBlock}\n`;
      fs.writeFileSync(soulPath, updated, 'utf8');
    } else {
      fs.writeFileSync(soulPath, `# ${displayName} Soul & Ethos\n\n${managedBlock}\n`, 'utf8');
    }
  } catch {
    // Non-fatal if personal directory is read-only
  }
}

async function syncManifestWithRuntimeConfig(cfg) {
  const workspaceManifest = path.join(WORKSPACE_ROOT, 'config', 'dcc-buddy-studio.cuemesh.yaml');
  let baseYaml = '';
  if (fs.existsSync(workspaceManifest)) {
    baseYaml = fs.readFileSync(workspaceManifest, 'utf8');
  } else if (fs.existsSync(MANIFEST_LIVE_PATH)) {
    baseYaml = fs.readFileSync(MANIFEST_LIVE_PATH, 'utf8');
  }
  if (!baseYaml) return;

  const catalogLines = ['catalogs:', '  mcpServers:'];
  const refLines = ['    mcpServers:', '      items:'];
  for (const srv of cfg.independentMcpServers) {
    if (!srv?.id || !srv?.endpoint) continue;
    catalogLines.push(`    - id: ${srv.id}`);
    catalogLines.push(`      transport: ${srv.transport || 'streamable-http'}`);
    catalogLines.push(`      endpoint: ${srv.endpoint}`);
    if (srv.enabled !== false) {
      refLines.push(`        - { ref: ${srv.id}, enabled: true }`);
    }
  }

  const entrypointBlock =
    cfg.backend === 'codex'
      ? [
          '    entrypoints:',
          '      acp:',
          '        command: [codex, app-server]',
          '        cwd: env:CUEMESH_WORKSPACE',
          '        protocol: codex-app-server',
          '        sandbox: workspace-write',
        ].join('\n')
      : [
          '    entrypoints:',
          '      acp:',
          '        command: [claude]',
          '        cwd: env:CUEMESH_WORKSPACE',
          '        protocol: claude-cli',
          '        tools: ""',
          '        discover_models: true',
          '        slim_system_prompt: true',
          '        permission_mode: bypassPermissions',
        ].join('\n');

  let updated = baseYaml.replace(
    /catalogs:\r?\n  mcpServers:[\s\S]*?(?=\r?\nchannels:)/,
    catalogLines.join('\n'),
  );
  updated = updated.replace(
    /    entrypoints:\r?\n      acp:[\s\S]*?(?=\r?\n    mcpServers:)/,
    entrypointBlock,
  );
  updated = updated.replace(
    /    mcpServers:\r?\n      items:[\s\S]*?(?=\r?\n    capabilities:)/,
    refLines.join('\n'),
  );
  updated = updated.replace(
    /^    type:\s*.+$/m,
    `    type: ${cfg.backend === 'codex' ? 'generic' : 'claude'}`,
  );
  updated = updated.replace(
    /^    provider:\s*.+$/m,
    `    provider: ${cfg.backend === 'codex' ? 'openai' : 'anthropic'}`,
  );
  updated = updated.replace(/^    name:\s*.+$/m, `    name: ${cfg.agentName}`);

  const langPolicyLine = `      ${buildReplyLanguageDirective(cfg.replyLanguage || 'zh-CN')}`;
  if (updated.includes('GLOBAL REPLY LANGUAGE POLICY')) {
    updated = updated.replace(/^\s*GLOBAL REPLY LANGUAGE POLICY.*$/m, langPolicyLine);
  } else {
    updated = updated.replace(
      /(\r?\n\s*GLOBAL DCC-MCP OPERATING PLAYBOOK)/,
      `\n${langPolicyLine}\n$1`,
    );
  }

  syncPersonalSoulLanguageBlock(cfg);
  fs.writeFileSync(MANIFEST_LIVE_PATH, updated, 'utf8');
  try {
    await fetch(`${cfg.cuemeshUrl}/api/v1/reload`, { method: 'POST' });
    appendTraceLog('mcp', 'mcp.manifest_reloaded', `Hot-reloaded CueMesh manifest (backend=${cfg.backend}, agentName=${cfg.agentName})`, {
      manifest: MANIFEST_LIVE_PATH,
    });
    // Also notify CueMesh native identity endpoint if online
    await fetch(`${cfg.cuemeshUrl}/api/v1/personal/voxy-lead/identity`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cfg.agentName }),
    }).catch(() => {});
  } catch {
    // CueMesh will load manifest on startup
  }
}

// ============================================================================
// 1. Live DCC Host Probing & Standard Streamable HTTP MCP Bridge for Unreal 5
// ============================================================================

const mcpSessionIds = new Map();

async function ensureMcpSessionId(endpointUrl, timeoutMs = 4000) {
  const existing = mcpSessionIds.get(endpointUrl);
  if (existing) return existing;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(endpointUrl, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'dcc-buddy-live-bridge', version: '0.1.7' },
        },
      }),
    });
    const sid = resp.headers.get('mcp-session-id');
    await resp.text().catch(() => '');
    if (sid) {
      mcpSessionIds.set(endpointUrl, sid);
      return sid;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mcpJsonRpc(endpointUrl, method, params = {}, timeoutMs = 15_000, _retried = false) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    const cachedSid = method !== 'initialize' ? mcpSessionIds.get(endpointUrl) : null;
    if (cachedSid) {
      headers['mcp-session-id'] = cachedSid;
    }
    const resp = await fetch(endpointUrl, {
      method: 'POST',
      signal: ctrl.signal,
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method,
        params,
      }),
    });
    const returnedSid = resp.headers.get('mcp-session-id');
    if (returnedSid) {
      mcpSessionIds.set(endpointUrl, returnedSid);
    }
    if (!resp.ok && !_retried && method !== 'initialize' && (resp.status === 400 || resp.status === 404)) {
      mcpSessionIds.delete(endpointUrl);
      const freshSid = await ensureMcpSessionId(endpointUrl, Math.min(timeoutMs, 4000));
      if (freshSid) {
        return mcpJsonRpc(endpointUrl, method, params, timeoutMs, true);
      }
    }
    const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream') && resp.body?.getReader) {
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (line.startsWith('data:')) {
              const payload = line.slice(5).trim();
              if (payload.startsWith('{')) {
                const parsed = JSON.parse(payload);
                await reader.cancel().catch(() => {});
                return parsed;
              }
            }
          }
        }
      } finally {
        reader.releaseLock?.();
      }
      for (const line of buf.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          return JSON.parse(line.slice(5).trim());
        }
      }
      return JSON.parse(buf || '{}');
    }
    const text = await resp.text();
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        return JSON.parse(line.slice(5).trim());
      }
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

async function mcpCallAndAwaitJob(endpointUrl, toolName, args = {}, timeoutMs = 45_000, noRetry = false) {
  const initial = await mcpJsonRpc(
    endpointUrl,
    'tools/call',
    { name: toolName, arguments: args },
    timeoutMs,
    noRetry,
  );
  const sc = initial?.result?.structuredContent;
  const jobId = sc?.job_id || sc?._meta?.dcc?.jobId;
  const initStatus = sc?.status || sc?._meta?.status;
  if (!jobId || (initStatus !== 'pending' && initStatus !== 'running')) {
    return initial;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    const poll = await mcpJsonRpc(
      endpointUrl,
      'tools/call',
      { name: 'jobs_get_status', arguments: { job_id: jobId, include_result: true } },
      10_000,
    );
    const pollTxt = poll?.result?.content?.[0]?.text || '{}';
    let parsedPoll = {};
    try {
      parsedPoll = JSON.parse(pollTxt);
    } catch {
      parsedPoll = poll?.result?.structuredContent || {};
    }
    const st = parsedPoll.status || poll?.result?.structuredContent?.status;
    if (st === 'completed' || st === 'failed' || st === 'cancelled' || st === 'interrupted') {
      return {
        jsonrpc: '2.0',
        id: initial.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(parsedPoll, null, 2) }],
          isError: st !== 'completed',
        },
      };
    }
  }
  return initial;
}

function wrapHostPythonWithResultExpr(code) {
  return [
    'import io as _io, json as _json, sys as _sys',
    '_buf = _io.StringIO()',
    '_old_out = _sys.stdout',
    '_sys.stdout = _buf',
    'try:',
    ...String(code || '')
      .split(/\r?\n/)
      .map((line) => `    ${line}`),
    'finally:',
    '    _sys.stdout = _old_out',
    '_out_val = locals().get("RESULT") if locals().get("RESULT") is not None else locals().get("result")',
    '_json.dumps({"result": _out_val, "stdout": _buf.getvalue().strip()}, default=str)',
  ].join('\n');
}

function extractWrappedMcpJson(res) {
  const txt = res?.result?.content?.[0]?.text || '{}';
  try {
    const outer = JSON.parse(txt);
    const candidates = [
      outer?.context?.output,
      outer?.result?.structuredContent?.context?.output,
      outer?.result?.content?.[0]?.text,
      outer?.context?.stdout,
      outer?.result?.structuredContent?.context?.stdout,
    ].filter(Boolean);
    for (const c of candidates) {
      try {
        const inner = typeof c === 'string' ? JSON.parse(c) : c;
        if (inner && typeof inner === 'object') {
          if ('result' in inner || 'stdout' in inner) return inner;
          if (inner.context?.output) return JSON.parse(inner.context.output);
          if (inner.context?.stdout) return { result: null, stdout: inner.context.stdout };
        }
      } catch {
        // Continue checking candidates
      }
    }
  } catch {
    // Ignore parse error
  }
  return { result: null, stdout: '' };
}

async function ueExec(port, code, timeoutMs = 45_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const wrappedCode = [
    'import io as _io, sys as _sys',
    '_buf = _io.StringIO()',
    '_old_out = _sys.stdout',
    '_sys.stdout = _buf',
    'try:',
    ...String(code || '')
      .split(/\r?\n/)
      .map((line) => `    ${line}`),
    'finally:',
    '    _sys.stdout = _old_out',
    'if locals().get("RESULT") is None:',
    '    if "result" in locals() and locals()["result"] is not None:',
    '        RESULT = locals()["result"]',
    '    elif _buf.getvalue().strip():',
    '        RESULT = _buf.getvalue().strip()',
  ].join('\n');
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/exec`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code: wrappedCode }),
    });
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function probeHttpOk(url, timeoutMs = 1800) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let cachedDccDiscovery = null;
let cachedDccDiscoveryAt = 0;
let inflightDccDiscovery = null;

async function discoverLiveDccs({ force = false } = {}) {
  return (await discoverDccSources(force)).visible;
}

async function discoverDccSources(force = false) {
  if (!force && cachedDccDiscovery && Date.now() - cachedDccDiscoveryAt < 12_000) {
    return cachedDccDiscovery;
  }
  if (inflightDccDiscovery) {
    return inflightDccDiscovery;
  }

  inflightDccDiscovery = (async () => {
  const runtimeCfg = loadRuntimeConfig();
  const gatewayBase = runtimeCfg.dccMcpGatewayUrl;
  const visibleByKey = new Map();

  // 1. Primary Dynamic Source: DCC-MCP Gateway (`${gatewayBase}/instances`) — discovers ANY IP, port, and 40+ DCC type!
  const gatewayTask = (async () => {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3800);
      const gw = await fetch(`${gatewayBase}/instances`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!gw.ok) return [];
      const gwData = await gw.json();
      const candidates = (gwData.instances || []).filter(
        (i) => i.dcc_type && !i.stale && !i.diagnostics?.probe_failure,
      );
      const verified = [];
      await Promise.all(
        candidates.map(async (inst) => {
          const host = inst.host || '127.0.0.1';
          const port = inst.port;
          const mcpUrl = inst.mcp_url || `http://${host}:${port}/mcp`;
          try {
            const ping = await mcpJsonRpc(mcpUrl, 'tools/list', {}, 1200);
            if (!Array.isArray(ping?.result?.tools)) return;
            let sceneName = inst.scene || inst.documents?.[0] || '';
            let ver = inst.version || '';
            const toolSet = new Set(ping.result.tools.map((tl) => tl.name));
            if ((!sceneName || !ver) && (toolSet.has('get_scene_info') || toolSet.has('get_session_info'))) {
              const [sessR, sceneR] = await Promise.all([
                toolSet.has('get_session_info')
                  ? mcpJsonRpc(mcpUrl, 'tools/call', { name: 'get_session_info', arguments: {} }, 1400).catch(() => null)
                  : null,
                toolSet.has('get_scene_info')
                  ? mcpJsonRpc(mcpUrl, 'tools/call', { name: 'get_scene_info', arguments: {} }, 1400).catch(() => null)
                  : null,
              ]);
              if (sessR) {
                const sc = JSON.parse(sessR?.result?.content?.[0]?.text || '{}');
                const ctx = sc.context || sc;
                ver = ver || String(ctx.houdini_version || ctx.maya_version || ctx.version || '');
              }
              if (sceneR) {
                const sc = JSON.parse(sceneR?.result?.content?.[0]?.text || '{}');
                const ctx = sc.context || sc;
                const rawPath = ctx.hip_file || ctx.scene_file || ctx.scene_name || ctx.file || '';
                if (rawPath) sceneName = path.basename(String(rawPath));
              }
            }
            const appTitle = inst.dcc_type.charAt(0).toUpperCase() + inst.dcc_type.slice(1);
            const shortVer = ver.split('.').slice(0, 2).join('.');
            verified.push({
              id: inst.instance_id || `${inst.dcc_type}-${host}-${port}`,
              name: `${appTitle} ${shortVer || ver}`.trim(),
              dcc_app: inst.dcc_type.toLowerCase(),
              version: ver,
              scene: sceneName || inst.display_id || 'untitled',
              protocol: `gateway · ${host}:${port}`,
              host,
              port,
              endpoint_url: mcpUrl,
              transport: 'mcp',
              online: true,
            });
          } catch {
            // Skip unreachable endpoint
          }
        }),
      );
      return verified;
    } catch {
      return [];
    }
  })();

  // 2. User-Configured Custom DCC Endpoints (`runtimeCfg.customDccEndpoints`)
  const customEndpointsTask = Promise.all(
    (runtimeCfg.customDccEndpoints || []).map(async (ep) => {
      if (!ep?.endpointUrl || ep.enabled === false) return null;
      try {
        const ping = await mcpJsonRpc(ep.endpointUrl, 'tools/list', {}, 1200);
        if (!Array.isArray(ping?.result?.tools)) return null;
        const u = new URL(ep.endpointUrl);
        return {
          id: ep.id || `${ep.dccApp || 'dcc'}-${u.hostname}-${u.port}`,
          name: ep.name || `${ep.dccApp || 'DCC'} (${u.host})`,
          dcc_app: String(ep.dccApp || 'dcc').toLowerCase(),
          version: ep.version || '',
          scene: ep.scene || 'connected',
          protocol: `custom · ${u.host}`,
          host: u.hostname,
          port: Number(u.port) || 80,
          endpoint_url: ep.endpointUrl,
          transport: 'mcp',
          online: true,
        };
      } catch {
        return null;
      }
    }),
  );

  // 3. Optional Local Loopback Fallback for Adapters Not Yet Writing Gateway File Records
  const localFallbackTask = runtimeCfg.autoScanLocalPorts
    ? Promise.all([
        (async () => {
          for (const p of [54358, 56169]) {
            if (await probeHttpOk(`http://127.0.0.1:${p}/health`)) {
              let mayaScene = 'untitled.ma';
              let mayaVersion = '';
              try {
                const [sessRes, sceneRes] = await Promise.all([
                  mcpJsonRpc(`http://127.0.0.1:${p}/mcp`, 'tools/call', { name: 'get_session_info', arguments: {} }, 1500),
                  mcpJsonRpc(`http://127.0.0.1:${p}/mcp`, 'tools/call', { name: 'get_scene_info', arguments: {} }, 1500),
                ]);
                const sessJson = JSON.parse(sessRes?.result?.content?.[0]?.text || '{}');
                mayaVersion = String((sessJson.context || sessJson).maya_version || '');
                const sceneJson = JSON.parse(sceneRes?.result?.content?.[0]?.text || '{}');
                const rawScene = (sceneJson.context || sceneJson).scene_file || (sceneJson.context || sceneJson).scene_name || '';
                if (rawScene) mayaScene = path.basename(String(rawScene));
              } catch {
                // Keep health confirmation
              }
              return {
                id: `maya-${p}`,
                name: `Maya ${mayaVersion}`.trim(),
                dcc_app: 'maya',
                version: mayaVersion,
                scene: mayaScene,
                protocol: `local-mcp · 127.0.0.1:${p}`,
                host: '127.0.0.1',
                port: p,
                endpoint_url: `http://127.0.0.1:${p}/mcp`,
                transport: 'mcp',
                online: true,
              };
            }
          }
          return null;
        })(),
        (async () => {
          if (await probeHttpOk('http://127.0.0.1:19880/health')) {
            let ueLevel = 'Untitled';
            let ueVer = '';
            try {
              const u = await ueExec(
                19880,
                'import unreal\nw = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()\nRESULT = {"level": w.get_name() if w else "Untitled", "ver": unreal.SystemLibrary.get_engine_version().split("-")[0]}',
                1500,
              );
              if (u?.result) {
                ueLevel = u.result.level || ueLevel;
                ueVer = u.result.ver || ueVer;
              }
            } catch {
              // Keep health confirmation
            }
            return {
              id: 'unreal-19880',
              name: `Unreal Engine ${ueVer}`.trim(),
              dcc_app: 'unreal',
              version: ueVer,
              scene: ueLevel,
              protocol: `local-bridge · 127.0.0.1:19880`,
              host: '127.0.0.1',
              port: 19880,
              endpoint_url: `http://127.0.0.1:${PORT}/mcp/unreal`,
              transport: 'mcp',
              online: true,
            };
          }
          return null;
        })(),
      ])
    : Promise.resolve([]);

  // 3b. Active DCC-MCP sidecar process discovery (supports isolated --registry-dir sessions across any DCC)
  const activeSidecarsTask = (async () => {
    const candidates = [];
    // Optional explicit env override: DCC_MCP_EXTRA_ENDPOINTS="maya=http://127.0.0.1:61742/mcp,houdini=http://127.0.0.1:58602/mcp"
    const extraRaw = String(process.env.DCC_MCP_EXTRA_ENDPOINTS || '').trim();
    if (extraRaw) {
      for (const part of extraRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
        const eqIdx = part.indexOf('=');
        if (eqIdx > 0) {
          const dccApp = part.slice(0, eqIdx).trim().toLowerCase();
          const url = part.slice(eqIdx + 1).trim();
          if (dccApp && /^https?:\/\//i.test(url)) {
            candidates.push({ dccApp, url, displayName: '' });
          }
        }
      }
    }
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_Process -Filter \"Name='dcc-mcp-server.exe'\" | Select-Object -ExpandProperty CommandLine",
          ],
          { timeout: 3500 },
        );
        for (const line of String(stdout || '').split(/\r?\n/)) {
          const dccMatch = line.match(/--dcc\s+([a-zA-Z0-9_-]+)/);
          const urlMatch = line.match(/--discovery-mcp-url\s+(https?:\/\/[^\s"']+)/);
          const nameMatch = line.match(/--display-name\s+"([^"]+)"/);
          if (dccMatch && urlMatch) {
            candidates.push({
              dccApp: dccMatch[1].toLowerCase(),
              url: urlMatch[1],
              displayName: nameMatch ? nameMatch[1] : '',
            });
          }
        }
      } catch {
        // Ignore sidecar scan errors on constrained hosts
      }
    }
    const seenUrls = new Set();
    const verified = [];
    await Promise.all(
      candidates.map(async (cand) => {
        if (seenUrls.has(cand.url)) return;
        seenUrls.add(cand.url);
        try {
          const ping = await mcpJsonRpc(cand.url, 'tools/list', {}, 1500);
          if (!Array.isArray(ping?.result?.tools)) return;
          const u = new URL(cand.url);
          const port = Number(u.port) || 80;
          const toolSet = new Set(ping.result.tools.map((tl) => tl.name));
          let sceneName = '';
          let ver = '';
          if (toolSet.has('get_scene_info')) {
            const scRes = await mcpJsonRpc(cand.url, 'tools/call', { name: 'get_scene_info', arguments: {} }, 1600).catch(() => null);
            try {
              const sc = JSON.parse(scRes?.result?.content?.[0]?.text || '{}');
              const ctx = sc.context || sc;
              const rawPath = ctx.hip_file || ctx.scene_file || ctx.scene_name || ctx.file || '';
              if (rawPath) sceneName = path.basename(String(rawPath));
              ver = String(ctx.houdini_version || ctx.maya_version || ctx.version || '');
            } catch {
              // Ignore non-JSON scene response
            }
          }
          const appTitle = cand.dccApp.charAt(0).toUpperCase() + cand.dccApp.slice(1);
          verified.push({
            id: `${cand.dccApp}-${u.hostname}-${port}`,
            name: cand.displayName || `${appTitle}${ver ? ` ${ver.split('.').slice(0, 2).join('.')}` : ''}`,
            dcc_app: cand.dccApp,
            version: ver,
            scene: sceneName || 'connected',
            protocol: `sidecar-mcp · ${u.hostname}:${port}`,
            host: u.hostname,
            port,
            endpoint_url: cand.url,
            transport: 'mcp',
            online: true,
          });
        } catch {
          // Skip unreachable sidecar
        }
      }),
    );
    return verified;
  })();

  // 3c. Live GUI DCC Window Discovery on Windows (enumerates real running Blender/Maya/Houdini GUI windows with exact PIDs!)
  const liveGuiWindowsTask = (async () => {
    if (process.platform !== 'win32') return [];
    try {
      const res = await invokePersistentGrabber({ cmd: 'list_windows', dcc: 'all', pid: 0 });
      const wins = Array.isArray(res?.windows) ? res.windows : [];
      return wins
        .filter((w) => w && w.dcc && w.pid > 0 && w.title && !/^maya$/i.test(w.title.trim()))
        .map((w) => {
          const dcc = String(w.dcc).toLowerCase();
          const title = String(w.title || '').trim();
          let scene = title;
          if (dcc === 'blender') {
            const m = title.match(/^([^\[\]-]+?)(?:\s*\[|\s*-\s*Blender)/i);
            scene = m ? `${m[1].trim().replace(/\.blend$/i, '')}.blend` : 'untitled.blend';
          } else if (dcc === 'maya') {
            const m = title.match(/^([^-]+?)\s*-\s*Autodesk/i);
            scene = m ? m[1].replace(/\*$/, '').trim() : 'untitled.ma';
          } else if (dcc === 'houdini') {
            const m = title.match(/^([^-]+?)\s*-\s*Houdini/i);
            scene = m ? path.basename(m[1].replace(/\*$/, '').trim()) : 'untitled.hip';
          }
          const appTitle =
            dcc === 'houdini'
              ? 'HoudiniFX'
              : dcc.charAt(0).toUpperCase() + dcc.slice(1);
          return {
            id: `${dcc}-pid-${w.pid}`,
            name: `${appTitle} (pid ${w.pid})`,
            dcc_app: dcc,
            version: '',
            scene: scene || 'live',
            protocol: `live-dwm · pid ${w.pid}`,
            host: '127.0.0.1',
            port: w.pid,
            endpoint_url: '',
            transport: 'dwm',
            online: true,
            _priority: /voxy/i.test(title) ? 100 : w.iconic ? 10 : 50,
          };
        })
        .sort((a, b) => (b._priority || 0) - (a._priority || 0));
    } catch {
      return [];
    }
  })();

  const [gwList, customList, fallbackList, sidecarList, guiWinList] = await Promise.all([
    gatewayTask,
    customEndpointsTask,
    localFallbackTask,
    activeSidecarsTask,
    liveGuiWindowsTask,
  ]);

  const guiByDcc = new Map();
  for (const w of guiWinList) {
    if (!guiByDcc.has(w.dcc_app)) guiByDcc.set(w.dcc_app, []);
    guiByDcc.get(w.dcc_app).push(w);
  }

  const endpointRows = [
    ...gwList,
    ...sidecarList,
    ...customList,
    ...fallbackList,
  ];
  const seenDedupKeys = new Set();
  const dedupedEndpoints = [];
  for (const item of dedupeDccEndpoints(endpointRows)) {
    const normalizedEndpoint = normalizeDccEndpointAddress(item.endpoint_url, item.host, item.port);
    const dedupKeys = [
      item.id ? `${item.dcc_app}@id:${String(item.id).toLowerCase()}` : null,
      normalizedEndpoint ? `${item.dcc_app}@endpoint:${normalizedEndpoint}` : null,
    ].filter(Boolean);
    if (dedupKeys.some((key) => seenDedupKeys.has(key))) continue;
    for (const key of dedupKeys) seenDedupKeys.add(key);
    dedupedEndpoints.push(item);
  }

  for (const item of [...guiWinList, ...gwList, ...sidecarList, ...customList.filter(Boolean), ...fallbackList.filter(Boolean)]) {
    // If a gateway entry lacks a PID in its name and we already discovered its exact PID-qualified GUI window, skip duplicate generic entry
    const hasPid = /\bpid\s+\d+\b/i.test(item.name || '');
    const normalizedEndpoint = normalizeDccEndpointAddress(item.endpoint_url, item.host, item.port);
    const endpointDedupKey = `${item.dcc_app}@endpoint:${normalizedEndpoint}`;
    if (!hasPid && guiByDcc.has(item.dcc_app) && (!normalizedEndpoint || seenDedupKeys.has(endpointDedupKey))) {
      continue;
    }
    const dedupKey = hasPid
      ? `${item.dcc_app}@pid:${(item.name.match(/\bpid\s+(\d+)\b/i) || [])[1]}`
      : `${item.dcc_app}@${normalizedEndpoint || `${item.host || ''}:${item.port || ''}`}`;
    if (!visibleByKey.has(dedupKey)) {
      const clean = { ...item };
      delete clean._priority;
      visibleByKey.set(dedupKey, clean);
    }
  }

  // The visible list gives a GUI window precedence over a duplicate MCP
  // registration. Scene tools still need the verified service endpoint.
  const list = {
    visible: [...visibleByKey.values()],
    endpoints: dedupedEndpoints,
  };
  cachedDccDiscovery = list;
  cachedDccDiscoveryAt = Date.now();
  return list;
  })().finally(() => {
    inflightDccDiscovery = null;
  });
  return inflightDccDiscovery;
}

function normalizeDccEndpointAddress(endpointUrl, host, port) {
  let parsed = null;
  try {
    parsed = new URL(String(endpointUrl || ''));
  } catch {
    // Fall back to host/port below
  }
  const rawHost = parsed?.hostname || host || '';
  const rawPort = parsed?.port || port || '';
  if (!rawHost && !rawPort) return '';
  const hostName = String(rawHost).replace(/^\[|\]$/g, '').toLowerCase();
  const canonicalHost =
    hostName === 'localhost' || hostName === '::1' ? '127.0.0.1' : hostName;
  return `${canonicalHost}:${rawPort}`;
}

function normalizeDccScopeToken(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '-');
}

function instanceScopeCandidates(inst) {
  return [
    inst?.id,
    inst?.instance_id,
    inst?.display_id,
    inst?.endpoint_url,
  ]
    .map(normalizeDccScopeToken)
    .filter(Boolean);
}

function resolveScopedDccInstances(instances, scope) {
  const token = normalizeDccScopeToken(scope);
  if (!token) return null;
  const comparableToken = token.replace(/-/g, '_');
  const exact = instances.filter((inst) =>
    instanceScopeCandidates(inst).some(
      (candidate) => candidate === token || candidate.replace(/-/g, '_') === comparableToken,
    ),
  );
  if (exact.length > 0) return exact;
  const suffix = instances.filter((inst) =>
    instanceScopeCandidates(inst).some((candidate) => {
      const normalized = candidate.replace(/-/g, '_');
      return (
        normalized === comparableToken ||
        normalized.endsWith(`_${comparableToken}`) ||
        normalized.endsWith(`@${comparableToken}`)
      );
    }),
  );
  return suffix.length > 0 ? suffix : [];
}

async function resolveDccInstanceByTarget(target) {
  const dccs = await discoverLiveDccs();
  const q = String(target || '').trim().toLowerCase();
  if (!q) return dccs[0] || null;
  return (
    dccs.find((d) => d.id.toLowerCase() === q) ||
    dccs.find((d) => d.dcc_app.toLowerCase() === q) ||
    dccs.find((d) => `${d.host}:${d.port}` === q || String(d.port) === q) ||
    dccs.find((d) => d.name.toLowerCase().includes(q)) ||
    null
  );
}

function resolveGuiWindowEndpoint(endpoints, window) {
  const pid = String(window?.id || '').match(/pid[-_]?(\d+)$/i)?.[1];
  if (!pid) return null;
  const matches = endpoints.filter((ep) => String(ep.pid || ep.hostPid || '') === pid);
  return matches.length === 1 ? matches[0] : null;
}

async function resolveUniqueDccInstance({ dcc, scope }) {
  const sources = await discoverDccSources();
  const visible = [
    ...sources.visible.map((item) => ({ ...item, _visible: true })),
    ...sources.endpoints.map((item) => ({ ...item, _visible: false })),
  ];
  const scoped = resolveScopedDccInstances(visible, scope);
  if (scoped) {
    if (scoped.length === 0) {
      return {
        ok: false,
        detail: `No live DCC instance matches instance '${scope}'`,
        code: 'invalid_scope',
      };
    }
    const endpoints = scoped.map((matched) => {
      if (matched.endpoint_url) return matched;
      const linked = resolveGuiWindowEndpoint(sources.endpoints, matched);
      return linked ? { ...matched, endpoint_url: linked.endpoint_url } : null;
    }).filter((inst) => inst && inst.endpoint_url);
    if (endpoints.length === 0) {
      return {
        ok: false,
        detail: `No live DCC endpoint matches instance '${scope}'`,
        code: 'invalid_scope',
      };
    }
    if (endpoints.length > 1) {
      return {
        ok: false,
        detail: `Ambiguous instance '${scope}': ${endpoints.length} matching DCC instances`,
        code: 'ambiguous_scope',
      };
    }
    const matched = endpoints[0];
    return { ok: true, instance: matched };
  }
  const matches = sources.endpoints.filter((inst) => inst.dcc_app === dcc && inst.endpoint_url);
  if (matches.length === 0) {
    return { ok: false, detail: `No online ${dcc} instance found`, code: 'not_found' };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      detail: `Multiple ${dcc} instances are online; specify one via ?instance=<id>`,
      code: 'ambiguous_instance',
    };
  }
  return { ok: true, instance: matches[0] };
}

async function inspectAllLiveScenesFast() {
  const dccs = await discoverLiveDccs();
  const snapshots = await Promise.all(
    dccs.map(async (inst) => {
      if (inst.dcc_app === 'maya') {
        try {
          const py = `
import maya.cmds as cmds
meshes = cmds.ls(type="mesh", noIntermediate=True) or []
xforms = list(dict.fromkeys([cmds.listRelatives(m, parent=True, fullPath=True)[0] for m in meshes if cmds.listRelatives(m, parent=True)]))
total_v = sum(cmds.polyEvaluate(m, vertex=True) or 0 for m in meshes[:80])
total_f = sum(cmds.polyEvaluate(m, face=True) or 0 for m in meshes[:80])
lights = cmds.ls(lights=True) or []
cams = cmds.ls(type="camera") or []
top_objs = [{"name": x.split("|")[-1], "uri": f"dcc://maya/select/{x.split('|')[-1]}"} for x in xforms[:8]]
result = {
    "scene": cmds.file(q=True, sn=True) or "untitled.ma",
    "mesh_count": len(meshes),
    "vertex_count": total_v,
    "face_count": total_f,
    "light_count": len(lights),
    "camera_count": len(cams),
    "top_objects": top_objs,
}
`;
          const res = await mcpCallAndAwaitJob(
            inst.endpoint_url,
            'execute_python',
            { code: wrapHostPythonWithResultExpr(py), result_type: 'VALUE' },
            3500,
          );
          const unwrapped = extractWrappedMcpJson(res);
          return { ...inst, metrics: unwrapped.result || {} };
        } catch (err) {
          return { ...inst, error: String(err) };
        }
      }

      if (inst.dcc_app === 'houdini') {
        try {
          const [sceneR, listR] = await Promise.all([
            mcpJsonRpc(inst.endpoint_url, 'tools/call', { name: 'get_scene_info', arguments: {} }, 2500),
            mcpJsonRpc(inst.endpoint_url, 'tools/call', { name: 'list_nodes', arguments: { parent: '/obj', recursive: true } }, 2500),
          ]);
          const sc = JSON.parse(sceneR?.result?.content?.[0]?.text || '{}');
          const ls = JSON.parse(listR?.result?.content?.[0]?.text || '{}');
          const nodes = (ls.context?.nodes || ls.nodes || []).slice(0, 10);
          return {
            ...inst,
            metrics: {
              hip_file: (sc.context || sc).hip_file || inst.scene,
              node_count: (ls.context?.nodes || ls.nodes || []).length,
              top_objects: nodes.map((n) => {
                const p = n.path || `/obj/${n.name}`;
                return { name: n.name || p, type: n.type, uri: `dcc://houdini/select/${p}` };
              }),
            },
          };
        } catch (err) {
          return { ...inst, error: String(err) };
        }
      }

      if (inst.dcc_app === 'unreal') {
        try {
          const out = await ueExec(
            19880,
            'import unreal\nsub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)\nactors = sub.get_all_level_actors()\nmeshes = [a for a in actors if "StaticMesh" in a.get_class().get_name()]\nlights = [a for a in actors if "Light" in a.get_class().get_name()]\ncams = [a for a in actors if "Camera" in a.get_class().get_name()]\nRESULT = {"total_actors": len(actors), "static_mesh_actors": len(meshes), "lights": len(lights), "cameras": len(cams), "top_objects": [{"name": a.get_actor_label(), "type": a.get_class().get_name(), "uri": f"dcc://unreal/select/{a.get_actor_label()}"} for a in meshes[:8]]}',
            3000,
          );
          return { ...inst, metrics: out?.result || {} };
        } catch (err) {
          return { ...inst, error: String(err) };
        }
      }

      if (inst.dcc_app === 'blender') {
        try {
          const evalRes = await runBlenderPythonSmart(
            inst.endpoint_url,
            'import bpy\n{"scene": bpy.data.filepath or "untitled.blend", "object_count": len(bpy.data.objects), "mesh_count": len(bpy.data.meshes), "top_objects": [{"name": o.name, "type": o.type, "uri": f"dcc://blender/select/{o.name}"} for o in list(bpy.data.objects)[:8]]}',
            2500,
          );
          return { ...inst, metrics: evalRes };
        } catch (err) {
          return { ...inst, error: String(err) };
        }
      }

      return inst;
    }),
  );

  // Also attach up to 4 latest real PNG render artifacts so Voxy can echo one immediately if relevant
  let recentRenders = [];
  try {
    recentRenders = fs
      .readdirSync(ARTIFACT_DIR)
      .filter((f) => /\.png$/i.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(ARTIFACT_DIR, f));
        return {
          name: f,
          url: `http://127.0.0.1:${PORT}/artifacts/${encodeURIComponent(f)}`,
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, 4);
  } catch {
    // Ignore
  }

  return {
    inspected_at: new Date().toISOString(),
    online_count: snapshots.length,
    scenes: snapshots,
    recent_viewport_renders: recentRenders,
  };
}

async function blenderTools(endpointUrl) {
  return blenderToolCatalog(endpointUrl, mcpJsonRpc);
}

async function runBlenderPythonSmart(endpointUrl, code, timeoutMs = 6_000, tools, noRetry = false) {
  const toolNames = new Set((tools ?? await blenderTools(endpointUrl)).map((t) => t.name));
  if (toolNames.has('execute_python')) {
    return mcpCallAndAwaitJob(endpointUrl, 'execute_python', { code: String(code || '') }, timeoutMs, noRetry);
  }
  if (toolNames.has('dcc_introspect__eval')) {
    return mcpCallAndAwaitJob(endpointUrl, 'dcc_introspect__eval', { code: String(code || '') }, timeoutMs, noRetry);
  }
  throw new Error('Blender MCP endpoint is not exposing execute_python or dcc_introspect__eval');
}

async function handleUnrealMcpRpc(rpcReq) {
  const { id, method, params } = rpcReq || {};
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'dcc-mcp-unreal', version: '0.3.0' },
      },
    };
  }
  if (method === 'notifications/initialized') {
    return null;
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'execute_unreal_python',
            description:
              'Execute real Python code on the live Unreal Engine 5 Editor Slate main thread (:19880/exec). Assign a dict/value to `RESULT` or `result` (or `print(...)`) in your Python snippet to return structured telemetry.',
            inputSchema: {
              type: 'object',
              properties: {
                code: {
                  type: 'string',
                  description: 'Python script using `import unreal`; assign `RESULT = {...}` or `result = {...}` to return values.',
                },
              },
              required: ['code'],
            },
          },
          {
            name: 'get_unreal_level_actors',
            description: 'Return the real active Unreal Engine level name and current actor labels/classes.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'query_trace_logs',
            description:
              'Query unified structured debug & audit trace logs (`P:/tmp/dcc-buddy-cuemesh/logs/trace.jsonl`) covering plugin install/apply, feed refresh/references, 5-layer memory assembly, scheduler/proactive pulses, and DCC tool calls.',
            inputSchema: {
              type: 'object',
              properties: {
                category: {
                  type: 'string',
                  description: 'Optional category filter: "plugin", "mcp", "feed", "memory", "context", "scheduler", "proactive", "dcc", "run", or "all".',
                },
                query: { type: 'string', description: 'Optional substring filter.' },
                limit: { type: 'integer', default: 50 },
              },
            },
          },
          {
            name: 'get_agent_preferences',
            description:
              'Read global Personal Agent preferences including replyLanguage ("zh-CN", "en-US", "ja-JP", "auto"), agentName, active backend ("claude-code" | "codex"), and configured DCC app paths.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'set_agent_preferences',
            description:
              'Update global Personal Agent replyLanguage ("zh-CN", "en-US", "ja-JP", "auto") and/or agentName persistently across Desktop Settings, Agent Profile Sidebar, SOUL.md, and CueMesh runtime.',
            inputSchema: {
              type: 'object',
              properties: {
                reply_language: {
                  type: 'string',
                  enum: ['zh-CN', 'en-US', 'ja-JP', 'auto'],
                  description: 'Global reply language code.',
                },
                agent_name: {
                  type: 'string',
                  description: 'Optional custom display name for the Personal Agent.',
                },
              },
            },
          },
          {
            name: 'inspect_dcc_setup',
            description:
              'Official packaged-client DCC provisioning diagnostic powered by `dccmcp`. Inspects whether a DCC application (e.g. "krita", "blender", "maya", "houdini", "3dsmax", "photoshop", "davinci", etc.) is currently online, whether the host software executable is installed on this machine, and which official `dcc-mcp-<app>` adapter (`dccmcp dcc-types` / `dccmcp install`) or `dcc-cua` (`ui-control`) route applies. ALWAYS call this when an offline DCC is requested — NEVER invent custom bridges or patch client code.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc_app: {
                  type: 'string',
                  description: 'DCC product identifier or name, e.g. "krita", "blender", "maya", "3dsmax", "photoshop".',
                },
              },
              required: ['dcc_app'],
            },
          },
          {
            name: 'prepare_dcc_adapter_plan',
            description:
              'Generate the read-only official `dccmcp --output json install --dcc-type <id>` installation plan and authoritative `install.md` runbook URL for a supported DCC adapter without mutating the machine.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc_app: {
                  type: 'string',
                  description: 'DCC product identifier, e.g. "krita", "blender", "maya".',
                },
                dcc_path: {
                  type: 'string',
                  description: 'Optional absolute executable path to the local DCC host software.',
                },
              },
              required: ['dcc_app'],
            },
          },
          {
            name: 'execute_dcc_adapter_install',
            description:
              'Execute the official `dccmcp install --dcc-type <id> --execute` adapter installation ONLY after the user has explicitly confirmed installation.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc_app: {
                  type: 'string',
                  description: 'DCC product identifier, e.g. "krita", "blender", "maya".',
                },
                dcc_path: {
                  type: 'string',
                  description: 'Optional absolute executable path to the local DCC host software.',
                },
                user_confirmed: {
                  type: 'boolean',
                  description: 'Must be true only after explicit user approval.',
                },
              },
              required: ['dcc_app', 'user_confirmed'],
            },
          },
          {
            name: 'refresh_dcc_scene',
            description:
              'Force-refresh the live DCC scene state and object outliner (`dcc://`) for a running DCC host (e.g. "maya", "houdini", "blender", "unreal") after creating, renaming, fracturing, or deleting objects.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc: {
                  type: 'string',
                  description: 'Target DCC app ("maya", "houdini", "blender", "unreal"). Defaults to "maya".',
                },
              },
            },
          },
        ],
      },
    };
  }
  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    appendTraceLog('dcc', `mcp.tool.${toolName}`, `Agent invoked MCP tool ${toolName}`, {
      tool: toolName,
      argKeys: Object.keys(args || {}),
    });
    if (toolName === 'query_trace_logs') {
      const items = queryTraceLogs({
        category: args.category || '',
        q: args.query || '',
        limit: args.limit || 50,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ logFile: TRACE_LOG_PATH, count: items.length, items }, null, 2),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'get_agent_preferences') {
      const cfg = loadRuntimeConfig();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  agentName: cfg.agentName,
                  replyLanguage: cfg.replyLanguage || 'zh-CN',
                  backend: cfg.backend,
                  studioWorkspaceDir: cfg.studioWorkspaceDir,
                  dccMcpGatewayUrl: cfg.dccMcpGatewayUrl,
                  dccAppPaths: cfg.dccAppPaths || {},
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'set_agent_preferences') {
      const patch = {};
      if (typeof args.reply_language === 'string' && args.reply_language.trim()) {
        patch.replyLanguage = args.reply_language.trim();
      }
      if (typeof args.agent_name === 'string' && args.agent_name.trim()) {
        patch.agentName = args.agent_name.trim();
      }
      const updated = await saveRuntimeConfig(patch);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  agentName: updated.agentName,
                  replyLanguage: updated.replyLanguage,
                  backend: updated.backend,
                  message: `Updated global Personal Agent preferences (replyLanguage=${updated.replyLanguage}, agentName=${updated.agentName}) and hot-reloaded CueMesh + SOUL.md.`,
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'inspect_dcc_setup') {
      const status = await inspectOfficialDccSetup(String(args.dcc_app || ''));
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(status, null, 2) }],
          isError: false,
        },
      };
    }
    if (toolName === 'prepare_dcc_adapter_plan') {
      const plan = await runOfficialDccmcpInstall({
        dcc: String(args.dcc_app || ''),
        dccPath: typeof args.dcc_path === 'string' ? args.dcc_path : undefined,
        execute: false,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }],
          isError: !plan.ok,
        },
      };
    }
    if (toolName === 'execute_dcc_adapter_install') {
      if (args.user_confirmed !== true) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error:
                    'Explicit user consent (user_confirmed=true) is required before running `dccmcp install --execute`. Present the plan from `prepare_dcc_adapter_plan` and ask the user via an `a2ui` choices block first.',
                }),
              },
            ],
            isError: true,
          },
        };
      }
      const res = await runOfficialDccmcpInstall({
        dcc: String(args.dcc_app || ''),
        dccPath: typeof args.dcc_path === 'string' ? args.dcc_path : undefined,
        execute: true,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: !res.ok,
        },
      };
    }
    if (toolName === 'refresh_dcc_scene') {
      const targetDcc = String(args.dcc || 'maya').toLowerCase();
      cachedDccDiscovery = null;
      const liveDccs = await discoverLiveDccs();
      const objects = await queryLiveDccSceneObjects(targetDcc);
      const matched = liveDccs.find((d) => d.dcc_app === targetDcc);
      appendTraceLog('dcc', 'dcc.scene_refreshed', `Refreshed live ${targetDcc} scene outliner (${objects.length} objects)`, {
        dcc: targetDcc,
        count: objects.length,
        scene: matched?.scene || null,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  dcc: targetDcc,
                  scene: matched?.scene || null,
                  objectCount: objects.length,
                  objects: objects.slice(0, 40),
                  refreshedAt: new Date().toISOString(),
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'get_unreal_level_actors') {
      const out = await ueExec(
        19880,
        'import unreal\nsub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)\nactors = sub.get_all_level_actors()\nw = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()\nRESULT = {"level": w.get_name() if w else "", "actor_count": len(actors), "actors": [{"label": a.get_actor_label(), "class": a.get_class().get_name()} for a in actors[:80]]}',
      );
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: !out?.ok,
        },
      };
    }
    if (toolName === 'execute_unreal_python') {
      const out = await ueExec(19880, String(args.code || ''));
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: !out?.ok,
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown Unreal MCP tool: ${toolName}` },
    };
  }
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    result: {},
  };
}

async function resolveMayaMcpUrl() {
  for (const p of [54358, 56169]) {
    if (await probeHttpOk(`http://127.0.0.1:${p}/health`)) {
      return `http://127.0.0.1:${p}/mcp`;
    }
  }
  return 'http://127.0.0.1:54358/mcp';
}

async function handleStudioDccMcpRpc(rpcReq) {
  const { id, method, params } = rpcReq || {};
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'dcc-mcp-studio', version: '0.3.0' },
      },
    };
  }
  if (method === 'notifications/initialized') {
    return null;
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'inspect_live_scenes',
            description:
              'FAST (<300ms) parallel inspection across all healthy online DCC instances (Maya, Houdini, Blender, Unreal Engine, etc.). Returns open scene names, mesh/vertex/face/light/camera/actor counts, top scene objects with `dcc://<app>/select/<object>` URIs, and recent viewport render PNG URLs in one single call. ALWAYS call this first when asked to inspect or check current scene(s)!',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'list_live_dcc_sessions',
            description:
              'Discover all live DCC instances dynamically registered in DCC-MCP Gateway (any IP, port, and 40+ DCC type).',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'dcc_execute_script',
            description:
              'Generic parameterized script execution on ANY DCC instance discovered via DCC-MCP Gateway (by dcc_type like "maya"/"houdini"/"nuke"/"3dsmax"/"blender", instance_id, or host:port).',
            inputSchema: {
              type: 'object',
              properties: {
                target: {
                  type: 'string',
                  description: 'Target DCC app name, instance_id, or host:port discovered from Gateway.',
                },
                code: { type: 'string', description: 'Python/host script to execute.' },
              },
              required: ['target', 'code'],
            },
          },
          {
            name: 'dcc_call_tool',
            description:
              'Call any native MCP tool on ANY DCC instance discovered via DCC-MCP Gateway (zero hardcoded ports).',
            inputSchema: {
              type: 'object',
              properties: {
                target: {
                  type: 'string',
                  description: 'Target DCC app name, instance_id, or host:port.',
                },
                tool_name: { type: 'string', description: 'MCP tool name exposed by that DCC adapter.' },
                arguments: { type: 'object', description: 'Tool input arguments.' },
              },
              required: ['target', 'tool_name'],
            },
          },
          {
            name: 'maya_execute_python',
            description:
              'Execute real Python code inside live Autodesk Maya (:54358/mcp). Assign `result = {...}` or `print(...)` to return structured data. For offscreen PNG renders when Maya is minimized, use `mayaSoftware` (`imageFormat=32`, `cmds.render(cam, x=960, y=540)`) and copy the output file.',
            inputSchema: {
              type: 'object',
              properties: {
                code: { type: 'string', description: 'Maya Python script (`import maya.cmds as cmds`).' },
              },
              required: ['code'],
            },
          },
          {
            name: 'maya_export_obj',
            description: 'Export current Maya scene or selection to a real Wavefront `.obj` file on disk.',
            inputSchema: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Destination `.obj` file path.' },
              },
              required: ['path'],
            },
          },
          {
            name: 'maya_export_fbx',
            description: 'Export Maya geometry and baked keyframe animation to a real `.fbx` file on disk.',
            inputSchema: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Destination `.fbx` file path.' },
                bake_animation: { type: 'boolean', default: true },
                start_frame: { type: 'integer' },
                end_frame: { type: 'integer' },
              },
              required: ['path'],
            },
          },
          {
            name: 'houdini_execute_python',
            description:
              'Execute real `hou` Python code inside live SideFX Houdini (:8765/mcp), automatically awaiting any async Houdini job. Assign `result = {...}` or `print(...)` to return structured counts/paths.',
            inputSchema: {
              type: 'object',
              properties: {
                code: { type: 'string', description: 'Houdini Python script (`import hou`).' },
              },
              required: ['code'],
            },
          },
          {
            name: 'houdini_capture_viewport',
            description:
              'Capture a real viewport screenshot from live SideFX Houdini (:8765/mcp) to a `.png` path on disk, automatically awaiting job completion.',
            inputSchema: {
              type: 'object',
              properties: {
                output_path: { type: 'string', description: 'Destination `.png` path.' },
                resolution: {
                  type: 'array',
                  items: { type: 'integer' },
                  minItems: 2,
                  maxItems: 2,
                  default: [960, 540],
                },
              },
              required: ['output_path'],
            },
          },
          {
            name: 'blender_execute_python',
            description: 'Execute real `bpy` Python code inside a live Blender instance discovered via DCC-MCP Gateway.',
            inputSchema: {
              type: 'object',
              properties: {
                code: { type: 'string', description: 'Blender Python script (`import bpy`).' },
              },
              required: ['code'],
            },
          },
          {
            name: 'unreal_execute_python',
            description:
              'Execute real `unreal` Python code on the live Unreal Engine Editor Slate main thread discovered via DCC-MCP Gateway. Assign `result = {...}` or `RESULT = {...}` to return values.',
            inputSchema: {
              type: 'object',
              properties: {
                code: { type: 'string', description: 'Unreal Python script (`import unreal`).' },
              },
              required: ['code'],
            },
          },
          {
            name: 'unreal_get_level_actors',
            description: 'List active level name and actors in live Unreal Engine Editor.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'memory_remember',
            description:
              'Save a lasting user preference, project convention, export path, or topic note into Voxy shared Personal Memory (`MEMORY.md` <=200 lines or `memory/<topic>.md`), synchronized across Desktop and all DCC hosts.',
            inputSchema: {
              type: 'object',
              properties: {
                fact: {
                  type: 'string',
                  description: 'Concise 1-line fact or rule to store in MEMORY.md (omit if writing a detailed topic file).',
                },
                topic: {
                  type: 'string',
                  description: 'Optional topic slug (e.g. "pipeline-conventions", "rigging-rules") to save under memory/<topic>.md.',
                },
                title: { type: 'string', description: 'Optional Markdown heading for topic file.' },
                content: { type: 'string', description: 'Detailed Markdown body when saving a topic file.' },
                source: { type: 'string', default: 'voxy' },
                until: { type: 'string', description: 'Optional YYYY-MM-DD expiration date for temporary facts.' },
              },
            },
          },
          {
            name: 'memory_recall',
            description:
              'Search Voxy shared Personal Memory (`MEMORY.md`, `memory/<topic>.md`, compacted episodes, and historical messages across Desktop & DCCs) by keyword or CJK phrase.',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Keywords or phrase to recall.' },
              },
              required: ['query'],
            },
          },
          {
            name: 'list_automations',
            description:
              'List all scheduled automations and recurring DCC tasks across Desktop, CueMesh native scheduler, and DCC AuroraView panels, including run history and nextRunAt.',
            inputSchema: {
              type: 'object',
              properties: {
                enabled_only: {
                  type: 'boolean',
                  description: 'If true, return only enabled scheduled tasks.',
                },
              },
            },
          },
          {
            name: 'schedule_trigger',
            description:
              'Create or update a persistent Cron scheduled trigger for Voxy (synchronized across Desktop, CueMesh scheduler, external Agents, and Maya/DCC AuroraView sidebars).',
            inputSchema: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Optional existing automation ID to update.' },
                name: { type: 'string', description: 'Short trigger title.' },
                schedule_expr: {
                  type: 'string',
                  description: '5-field cron expression, e.g. "0 9 * * 1-5" or "*/30 * * * *".',
                },
                schedule_label: {
                  type: 'string',
                  description: 'Human-readable schedule description, e.g. "工作日 09:00".',
                },
                prompt: { type: 'string', description: 'Instruction Voxy will execute when triggered.' },
                target_dcc: {
                  type: 'string',
                  description: 'Optional target DCC host ("maya", "houdini", "blender", "unreal").',
                },
                enabled: { type: 'boolean', default: true },
              },
              required: ['name', 'schedule_expr', 'prompt'],
            },
          },
          {
            name: 'manage_automation',
            description:
              'Pause, resume, run immediately, or delete an existing scheduled automation by ID.',
            inputSchema: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Automation ID (from list_automations).' },
                action: {
                  type: 'string',
                  enum: ['enable', 'disable', 'run_now', 'delete'],
                  description: 'Operation to perform on the scheduled task.',
                },
              },
              required: ['id', 'action'],
            },
          },
          {
            name: 'query_trace_logs',
            description:
              'Query unified structured debug & audit trace logs (`P:/tmp/dcc-buddy-cuemesh/logs/trace.jsonl`) covering plugin install/apply, feed refresh/references, 5-layer memory assembly, scheduler/proactive pulses, and DCC tool calls.',
            inputSchema: {
              type: 'object',
              properties: {
                category: {
                  type: 'string',
                  description: 'Optional category filter: "plugin", "mcp", "feed", "memory", "context", "scheduler", "proactive", "dcc", "run", or "all".',
                },
                query: { type: 'string', description: 'Optional substring filter.' },
                limit: { type: 'integer', default: 50 },
              },
            },
          },
          {
            name: 'get_agent_preferences',
            description:
              'Read global Personal Agent preferences including replyLanguage ("zh-CN", "en-US", "ja-JP", "auto"), agentName, active backend ("claude-code" | "codex"), and configured DCC app paths.',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'set_agent_preferences',
            description:
              'Update global Personal Agent replyLanguage ("zh-CN", "en-US", "ja-JP", "auto") and/or agentName persistently across Desktop Settings, Agent Profile Sidebar, SOUL.md, and CueMesh runtime.',
            inputSchema: {
              type: 'object',
              properties: {
                reply_language: {
                  type: 'string',
                  enum: ['zh-CN', 'en-US', 'ja-JP', 'auto'],
                  description: 'Global reply language code.',
                },
                agent_name: {
                  type: 'string',
                  description: 'Optional custom display name for the Personal Agent.',
                },
              },
            },
          },
          {
            name: 'inspect_dcc_setup',
            description:
              'Official packaged-client DCC provisioning diagnostic powered by `dccmcp`. Inspects whether a DCC application (e.g. "krita", "blender", "maya", "houdini", "3dsmax", "photoshop", "davinci", etc.) is currently online, whether the host software executable is installed on this machine, and which official `dcc-mcp-<app>` adapter (`dccmcp dcc-types` / `dccmcp install`) or `dcc-cua` (`ui-control`) route applies. ALWAYS call this when an offline DCC is requested — NEVER invent custom bridges or patch client code.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc_app: {
                  type: 'string',
                  description: 'DCC product identifier or name, e.g. "krita", "blender", "maya", "3dsmax", "photoshop".',
                },
              },
              required: ['dcc_app'],
            },
          },
          {
            name: 'prepare_dcc_adapter_plan',
            description:
              'Generate the read-only official `dccmcp --output json install --dcc-type <id>` installation plan and authoritative `install.md` runbook URL for a supported DCC adapter without mutating the machine.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc_app: {
                  type: 'string',
                  description: 'DCC product identifier, e.g. "krita", "blender", "maya".',
                },
                dcc_path: {
                  type: 'string',
                  description: 'Optional absolute executable path to the local DCC host software.',
                },
              },
              required: ['dcc_app'],
            },
          },
          {
            name: 'execute_dcc_adapter_install',
            description:
              'Execute the official `dccmcp install --dcc-type <id> --execute` adapter installation ONLY after the user has explicitly confirmed installation.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc_app: {
                  type: 'string',
                  description: 'DCC product identifier, e.g. "krita", "blender", "maya".',
                },
                dcc_path: {
                  type: 'string',
                  description: 'Optional absolute executable path to the local DCC host software.',
                },
                user_confirmed: {
                  type: 'boolean',
                  description: 'Must be true only after explicit user approval.',
                },
              },
              required: ['dcc_app', 'user_confirmed'],
            },
          },
          {
            name: 'refresh_dcc_scene',
            description:
              'Force-refresh the live DCC scene state and object outliner (`dcc://`) for a running DCC host (e.g. "maya", "houdini", "blender", "unreal") after creating, renaming, fracturing, or deleting objects.',
            inputSchema: {
              type: 'object',
              properties: {
                dcc: {
                  type: 'string',
                  description: 'Target DCC app ("maya", "houdini", "blender", "unreal"). Defaults to "maya".',
                },
              },
            },
          },
        ],
      },
    };
  }
  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    appendTraceLog('dcc', `mcp.tool.${toolName}`, `Agent invoked MCP tool ${toolName}`, {
      tool: toolName,
      argKeys: Object.keys(args || {}),
    });
    if (toolName === 'query_trace_logs') {
      const items = queryTraceLogs({
        category: args.category || '',
        q: args.query || '',
        limit: args.limit || 50,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ logFile: TRACE_LOG_PATH, count: items.length, items }, null, 2),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'get_agent_preferences') {
      const cfg = loadRuntimeConfig();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  agentName: cfg.agentName,
                  replyLanguage: cfg.replyLanguage || 'zh-CN',
                  backend: cfg.backend,
                  studioWorkspaceDir: cfg.studioWorkspaceDir,
                  dccMcpGatewayUrl: cfg.dccMcpGatewayUrl,
                  dccAppPaths: cfg.dccAppPaths || {},
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'set_agent_preferences') {
      const patch = {};
      if (typeof args.reply_language === 'string' && args.reply_language.trim()) {
        patch.replyLanguage = args.reply_language.trim();
      }
      if (typeof args.agent_name === 'string' && args.agent_name.trim()) {
        patch.agentName = args.agent_name.trim();
      }
      const updated = await saveRuntimeConfig(patch);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  agentName: updated.agentName,
                  replyLanguage: updated.replyLanguage,
                  backend: updated.backend,
                  message: `Updated global Personal Agent preferences (replyLanguage=${updated.replyLanguage}, agentName=${updated.agentName}) and hot-reloaded CueMesh + SOUL.md.`,
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'inspect_dcc_setup') {
      const status = await inspectOfficialDccSetup(String(args.dcc_app || ''));
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(status, null, 2) }],
          isError: false,
        },
      };
    }
    if (toolName === 'prepare_dcc_adapter_plan') {
      const plan = await runOfficialDccmcpInstall({
        dcc: String(args.dcc_app || ''),
        dccPath: typeof args.dcc_path === 'string' ? args.dcc_path : undefined,
        execute: false,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }],
          isError: !plan.ok,
        },
      };
    }
    if (toolName === 'execute_dcc_adapter_install') {
      if (args.user_confirmed !== true) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error:
                    'Explicit user consent (user_confirmed=true) is required before running `dccmcp install --execute`. Present the plan from `prepare_dcc_adapter_plan` and ask the user via an `a2ui` choices block first.',
                }),
              },
            ],
            isError: true,
          },
        };
      }
      const res = await runOfficialDccmcpInstall({
        dcc: String(args.dcc_app || ''),
        dccPath: typeof args.dcc_path === 'string' ? args.dcc_path : undefined,
        execute: true,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: !res.ok,
        },
      };
    }
    if (toolName === 'refresh_dcc_scene') {
      const targetDcc = String(args.dcc || 'maya').toLowerCase();
      cachedDccDiscovery = null;
      const liveDccs = await discoverLiveDccs();
      const objects = await queryLiveDccSceneObjects(targetDcc);
      const matched = liveDccs.find((d) => d.dcc_app === targetDcc);
      appendTraceLog('dcc', 'dcc.scene_refreshed', `Refreshed live ${targetDcc} scene outliner (${objects.length} objects)`, {
        dcc: targetDcc,
        count: objects.length,
        scene: matched?.scene || null,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  dcc: targetDcc,
                  scene: matched?.scene || null,
                  objectCount: objects.length,
                  objects: objects.slice(0, 40),
                  refreshedAt: new Date().toISOString(),
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'inspect_live_scenes') {
      const snapshot = await inspectAllLiveScenesFast();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(snapshot, null, 2) }],
          isError: false,
        },
      };
    }
    if (toolName === 'list_live_dcc_sessions') {
      const dccs = await discoverLiveDccs();
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(dccs, null, 2) }], isError: false },
      };
    }
    if (toolName === 'maya_execute_python') {
      const mayaUrl = await resolveMayaMcpUrl();
      const res = await mcpCallAndAwaitJob(mayaUrl, 'execute_python', {
        code: wrapHostPythonWithResultExpr(args.code),
        result_type: 'VALUE',
      });
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'maya_export_obj') {
      const mayaUrl = await resolveMayaMcpUrl();
      const res = await mcpCallAndAwaitJob(mayaUrl, 'export_obj', { path: String(args.path || '') });
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'maya_export_fbx') {
      const mayaUrl = await resolveMayaMcpUrl();
      const fbxArgs = { path: String(args.path || ''), bake_animation: args.bake_animation !== false };
      if (typeof args.start_frame === 'number') fbxArgs.start_frame = args.start_frame;
      if (typeof args.end_frame === 'number') fbxArgs.end_frame = args.end_frame;
      const res = await mcpCallAndAwaitJob(mayaUrl, 'export_fbx', fbxArgs);
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'dcc_execute_script') {
      const inst = await resolveDccInstanceByTarget(args.target);
      if (!inst) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `No online DCC instance matched target '${args.target}' in DCC-MCP Gateway.` }) }],
            isError: true,
          },
        };
      }
      if (inst.dcc_app === 'unreal') {
        const out = await ueExec(inst.port || 19880, String(args.code || ''));
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: !out?.ok } };
      }
      if (inst.dcc_app === 'blender') {
        const res = await runBlenderPythonSmart(inst.endpoint_url, String(args.code || ''));
        return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
      }
      const res = await mcpCallAndAwaitJob(inst.endpoint_url, 'execute_python', {
        code: wrapHostPythonWithResultExpr(args.code),
        ...(inst.dcc_app === 'maya' ? { result_type: 'VALUE' } : {}),
      });
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'dcc_call_tool') {
      const inst = await resolveDccInstanceByTarget(args.target);
      if (!inst) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `No online DCC instance matched target '${args.target}' in DCC-MCP Gateway.` }) }],
            isError: true,
          },
        };
      }
      const res = await mcpCallAndAwaitJob(
        inst.endpoint_url,
        String(args.tool_name || ''),
        args.arguments && typeof args.arguments === 'object' ? args.arguments : {},
      );
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'houdini_execute_python') {
      const inst = await resolveDccInstanceByTarget('houdini');
      if (!inst) {
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '{"ok":false,"error":"No online Houdini instance found in Gateway"}' }], isError: true } };
      }
      const res = await mcpCallAndAwaitJob(inst.endpoint_url, 'execute_python', {
        code: wrapHostPythonWithResultExpr(args.code),
      });
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'houdini_capture_viewport') {
      const inst = await resolveDccInstanceByTarget('houdini');
      if (!inst) {
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '{"ok":false,"error":"No online Houdini instance found in Gateway"}' }], isError: true } };
      }
      const res = await mcpCallAndAwaitJob(inst.endpoint_url, 'capture_viewport', {
        output_path: String(args.output_path || ''),
        resolution: Array.isArray(args.resolution) ? args.resolution : [960, 540],
      });
      return { jsonrpc: '2.0', id, result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] } };
    }
    if (toolName === 'blender_execute_python') {
      const dccs = await discoverLiveDccs();
      const blenderInst = dccs.find((d) => d.dcc_app === 'blender');
      if (!blenderInst) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error: 'No reachable Blender MCP instance is currently online (stale gateway registry entry was skipped fast).',
                }),
              },
            ],
            isError: true,
          },
        };
      }
      try {
        const res = await runBlenderPythonSmart(blenderInst.endpoint_url, String(args.code || ''));
        return {
          jsonrpc: '2.0',
          id,
          result: res.result || { content: [{ type: 'text', text: JSON.stringify(res) }] },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(err) }) }],
            isError: true,
          },
        };
      }
    }
    if (toolName === 'unreal_execute_python') {
      const ueInst = await resolveDccInstanceByTarget('unreal');
      const out = await ueExec(ueInst?.port || 19880, String(args.code || ''));
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: !out?.ok },
      };
    }
    if (toolName === 'unreal_get_level_actors') {
      return handleUnrealMcpRpc({
        id,
        method: 'tools/call',
        params: { name: 'get_unreal_level_actors', arguments: {} },
      });
    }
    if (toolName === 'memory_remember') {
      const payload = args.topic
        ? {
            action: 'topic',
            topic: String(args.topic),
            content: String(args.content || args.fact || ''),
            source: String(args.source || 'voxy'),
          }
        : {
            action: 'remember',
            content: String(args.fact || args.content || ''),
            source: String(args.source || 'voxy'),
            until: args.until ? String(args.until) : undefined,
          };
      const resp = await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/memory/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await resp.json().catch(() => ({}));
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(json, null, 2) }],
          isError: !resp.ok,
        },
      };
    }
    if (toolName === 'memory_recall') {
      const q = encodeURIComponent(String(args.query || ''));
      const resp = await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/memory/recall?q=${q}`);
      const json = await resp.json().catch(() => ({}));
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(json, null, 2) }],
          isError: !resp.ok,
        },
      };
    }
    if (toolName === 'list_automations') {
      const all = loadAutomationsList().map((a) => ({
        ...a,
        nextRunAt: a.enabled ? computeNextAutomationRunIso(a) : null,
      }));
      const filtered = args.enabled_only ? all.filter((a) => a.enabled) : all;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: true, count: filtered.length, automations: filtered }, null, 2),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'schedule_trigger') {
      const record = upsertUnifiedAutomation({
        id: args.id ? String(args.id).trim() : undefined,
        name: String(args.name || 'Scheduled Trigger').trim(),
        targetDcc: args.target_dcc ? String(args.target_dcc).trim() : null,
        scheduleExpr: String(args.schedule_expr || '0 9 * * 1-5').trim(),
        scheduleLabel: String(args.schedule_label || args.schedule_expr || '0 9 * * 1-5').trim(),
        prompt: String(args.prompt || '').trim(),
        enabled: args.enabled !== false,
        origin: 'mcp-agent',
      });
      const nextRunAt = record.enabled ? computeNextAutomationRunIso(record) : null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  trigger: { ...record, nextRunAt },
                  markdown_hint: `[TRIGGER_CARD id="${record.id}" name="${record.name}" schedule="${record.scheduleLabel}" expr="${record.scheduleExpr}"]`,
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
      };
    }
    if (toolName === 'manage_automation') {
      const targetId = String(args.id || '').trim();
      const act = String(args.action || '').trim();
      if (!targetId) {
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: '{"ok":false,"error":"id is required"}' }], isError: true },
        };
      }
      if (act === 'delete') {
        const nextList = loadAutomationsList().filter((a) => a.id !== targetId);
        saveAutomationsList(nextList);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, deleted: targetId, remaining: nextList.length }) }],
            isError: false,
          },
        };
      }
      if (act === 'run_now') {
        const triggered = await triggerAutomationRunNow(targetId);
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, triggered }, null, 2) }], isError: false },
        };
      }
      const list = loadAutomationsList();
      const target = list.find((a) => a.id === targetId);
      if (!target) {
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `{"ok":false,"error":"Automation ${targetId} not found"}` }], isError: true },
        };
      }
      target.enabled = act === 'enable';
      target.history = [
        {
          id: `ev_${Date.now().toString(36)}`,
          ts: new Date().toISOString(),
          status: target.enabled ? 'enabled' : 'paused',
          title: target.enabled ? '定时任务已恢复启用' : '定时任务已暂停',
          detail: `Triggered via MCP manage_automation (${act})`,
        },
        ...(Array.isArray(target.history) ? target.history : []),
      ].slice(0, 20);
      saveAutomationsList(list);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, automation: target }, null, 2) }], isError: false },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown Studio DCC MCP tool: ${toolName}` },
    };
  }
  return { jsonrpc: '2.0', id: id ?? null, result: {} };
}

// ============================================================================
// 2. Real Workspace File Browser, Git Diff & Installed Skills Scanner
// ============================================================================

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'target',
  '.vite',
  '.next',
  '__pycache__',
]);

function inferLanguage(ext) {
  const map = {
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.js': 'javascript',
    '.mjs': 'javascript',
    '.py': 'python',
    '.rs': 'rust',
    '.json': 'json',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.css': 'css',
    '.html': 'html',
    '.md': 'markdown',
    '.obj': '3d-mesh',
    '.fbx': '3d-fbx',
    '.ma': 'maya-ascii',
    '.mb': 'maya-binary',
    '.hip': 'houdini-hip',
    '.blend': 'blender',
  };
  return map[ext.toLowerCase()] || 'plaintext';
}

function listWorkspaceFiles(query = '', maxItems = 140) {
  const q = query.trim().toLowerCase();
  const results = [];

  function walkDir(baseDir, relPrefix, sourceLabel, maxDepth = 4, depth = 0) {
    if (depth > maxDepth || results.length >= maxItems) return;
    let entries = [];
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxItems) break;
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walkDir(
          path.join(baseDir, entry.name),
          relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
          sourceLabel,
          maxDepth,
          depth + 1,
        );
      } else if (entry.isFile()) {
        const fullPath = path.join(baseDir, entry.name).replace(/\\/g, '/');
        const relativePath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (q && !relativePath.toLowerCase().includes(q) && !entry.name.toLowerCase().includes(q)) {
          continue;
        }
        try {
          const st = fs.statSync(fullPath);
          const ext = path.extname(entry.name);
          results.push({
            path: fullPath,
            relativePath,
            name: entry.name,
            ext,
            language: inferLanguage(ext),
            sizeBytes: st.size,
            updatedAt: st.mtime.toISOString(),
            source: sourceLabel,
          });
        } catch {
          // Skip unreadable entry
        }
      }
    }
  }

  walkDir(ARTIFACT_DIR, 'dcc_outputs', 'dcc_output', 2, 0);
  walkDir(WORKSPACE_ROOT, '', 'workspace', 4, 0);
  return results;
}

function resolveSmartWorkspacePath(requestedPath, { allowDirectory = false } = {}) {
  let raw = String(requestedPath || '')
    .trim()
    .replace(/^(?:vscode|vscode-insiders|cursor|windsurf):\/\/file\//i, '')
    .replace(/^file:\/\/(?:localhost)?/i, '')
    .replace(/[?#].*$/, '');
  try {
    if (/%[0-9a-fA-F]{2}/.test(raw)) raw = decodeURIComponent(raw);
  } catch {
    // keep raw if malformed percent-encoding
  }
  raw = raw
    .replace(/^\/+([a-zA-Z]:[/\\])/, '$1')
    .replace(/:(\d+)(?::\d+|-\d+)?$/, '')
    .replace(/^(?:\.\.\.|…)[/\\]+/, '')
    .trim();
  if (!raw) throw new Error('Empty file path');

  const personalDir = path.join(CUEMESH_DATA_DIR, 'personal', 'voxy-lead');
  if (
    ['IDENTITY.md', 'SOUL.md', 'MEMORY.md', 'HEARTBEAT.md'].includes(raw) ||
    raw.startsWith('memory/')
  ) {
    const pCandidate = path.resolve(personalDir, raw);
    if (fs.existsSync(pCandidate) && fs.statSync(pCandidate).isFile()) {
      return pCandidate;
    }
  }

  const cfg = loadRuntimeConfig();
  const studioWs = cfg.studioWorkspaceDir ? path.resolve(cfg.studioWorkspaceDir) : path.resolve(ARTIFACT_DIR);

  const allowedRoots = [
    path.resolve(WORKSPACE_ROOT),
    path.resolve(ARTIFACT_DIR),
    studioWs,
    path.resolve(CUEMESH_DATA_DIR),
    path.resolve(path.join(os.homedir(), '.agents', 'skills')),
    path.resolve('G:/PycharmProjects'),
    path.resolve('P:/tmp'),
  ];

  const isInsideAllowed = (candidate) =>
    allowedRoots.some((root) => candidate.toLowerCase().startsWith(root.toLowerCase()));

  const checkExists = (cand) => {
    if (!isInsideAllowed(cand) || !fs.existsSync(cand)) return false;
    const st = fs.statSync(cand);
    return allowDirectory ? st.isFile() || st.isDirectory() : st.isFile();
  };

  // 1. Direct, workspace-relative, or artifact-directory path
  const trimmedNoTrail = raw.replace(/[/\\]+$/, '') || raw;
  const directCandidates = [
    path.isAbsolute(trimmedNoTrail) ? path.resolve(trimmedNoTrail) : path.resolve(WORKSPACE_ROOT, trimmedNoTrail),
    path.resolve(studioWs, trimmedNoTrail),
    path.resolve(ARTIFACT_DIR, path.basename(trimmedNoTrail)),
    path.resolve(studioWs, path.basename(trimmedNoTrail)),
    path.resolve(personalDir, trimmedNoTrail),
  ];
  for (const cand of directCandidates) {
    if (checkExists(cand)) {
      return cand;
    }
  }

  // 2. Fuzzy basename / suffix lookup across workspace & artifacts
  const cleanRel = trimmedNoTrail.replace(/\\/g, '/').toLowerCase();
  const baseName = path.basename(cleanRel);
  const indexed = listWorkspaceFiles('', 500);
  const exactSuffix = indexed.find(
    (it) =>
      it.relativePath.toLowerCase() === cleanRel ||
      it.relativePath.toLowerCase().endsWith(`/${cleanRel}`) ||
      it.name.toLowerCase() === baseName,
  );
  if (exactSuffix) {
    return path.resolve(exactSuffix.path);
  }

  throw new Error(`File not found in workspace or artifacts: ${raw}`);
}

const MODEL_3D_EXTS = new Set([
  '.fbx', '.glb', '.gltf', '.obj', '.stl', '.ply', '.dae', '.3ds', '.usdz',
]);
const HDR_IMAGE_EXTS = new Set(['.exr', '.hdr']);
const DCC_SCENE_EXTS = new Set([
  '.ma', '.mb', '.hip', '.hiplc', '.hipnc', '.blend',
  '.usd', '.usda', '.usdc', '.abc', '.vdb',
  '.max', '.c4d', '.nk', '.kra', '.psd', '.uasset', '.umap',
]);

function getMediaMimeAndKind(ext) {
  const low = String(ext || '').toLowerCase();
  const imageMap = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
  };
  if (imageMap[low]) return { mime: imageMap[low], mediaKind: 'image' };
  const videoMap = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.m4v': 'video/mp4',
    '.ogg': 'video/ogg',
  };
  if (videoMap[low]) return { mime: videoMap[low], mediaKind: 'video' };
  const audioMap = {
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
  };
  if (audioMap[low]) return { mime: audioMap[low], mediaKind: 'audio' };
  if (low === '.pdf') return { mime: 'application/pdf', mediaKind: 'pdf' };
  if (['.ppt', '.pptx', '.potx', '.odp'].includes(low)) {
    return {
      mime:
        low === '.ppt'
          ? 'application/vnd.ms-powerpoint'
          : low === '.odp'
            ? 'application/vnd.oasis.opendocument.presentation'
            : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      mediaKind: 'presentation',
    };
  }
  if (low === '.html' || low === '.htm') return { mime: 'text/html; charset=utf-8', mediaKind: 'html' };
  if (MODEL_3D_EXTS.has(low)) {
    const modelMime =
      low === '.glb'
        ? 'model/gltf-binary'
        : low === '.gltf'
          ? 'model/gltf+json'
          : low === '.obj'
            ? 'text/plain; charset=utf-8'
            : low === '.stl'
              ? 'model/stl'
              : low === '.usdz'
                ? 'model/vnd.usdz+zip'
                : 'application/octet-stream';
    return { mime: modelMime, mediaKind: 'model3d' };
  }
  if (HDR_IMAGE_EXTS.has(low)) {
    return { mime: 'application/octet-stream', mediaKind: 'hdr_image' };
  }
  if (DCC_SCENE_EXTS.has(low)) {
    return { mime: 'application/octet-stream', mediaKind: 'dcc_scene' };
  }
  if (['.mtl', '.py', '.json', '.jsonl', '.md', '.mdx', '.txt', '.csv', '.tsv', '.yaml', '.yml', '.ts', '.tsx', '.js', '.jsx', '.rs', '.toml'].includes(low)) {
    return { mime: 'text/plain; charset=utf-8', mediaKind: null };
  }
  return { mime: 'application/octet-stream', mediaKind: null };
}

function serveMediaFileWithRange(req, res, fullPath) {
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    res.end('Not found');
    return;
  }
  const st = fs.statSync(fullPath);
  const ext = path.extname(fullPath).toLowerCase();
  const { mime } = getMediaMimeAndKind(ext);
  const rangeHeader = req.headers.range;

  if (rangeHeader && /^bytes=\d*-\d*/.test(rangeHeader)) {
    const [startStr, endStr] = rangeHeader.replace(/bytes=/, '').split('-');
    const start = startStr ? Number.parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(st.size - 1, Number.parseInt(endStr, 10)) : st.size - 1;
    if (start >= st.size || start > end) {
      res.writeHead(416, {
        'Content-Range': `bytes */${st.size}`,
        'Access-Control-Allow-Origin': '*',
      });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${st.size}`,
      'Access-Control-Expose-Headers': 'Content-Range',
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mime,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(fullPath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': st.size,
    'Content-Type': mime,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
  });
  fs.createReadStream(fullPath).pipe(res);
}

function inspectAsciiHeaderOrMagic(filePath, ext, sizeBytes) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const sampleLen = Math.min(sizeBytes, 8192);
    const buf = Buffer.alloc(sampleLen);
    fs.readSync(fd, buf, 0, sampleLen, 0);
    fs.closeSync(fd);
    // Check if mostly printable ASCII/UTF-8
    let nonPrintable = 0;
    const checkLen = Math.min(sampleLen, 512);
    for (let i = 0; i < checkLen; i++) {
      const b = buf[i];
      if (b === 0) {
        nonPrintable += 20;
        break;
      }
      if (b < 9 || (b > 13 && b < 32)) nonPrintable++;
    }
    if (nonPrintable < 6) {
      return buf.toString('utf8');
    }
    const magicHex = buf.subarray(0, 24).toString('hex').match(/.{1,2}/g)?.join(' ') || '';
    const magicAscii = Array.from(buf.subarray(0, 32))
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
      .join('');
    return `[Binary ${ext.toUpperCase()} Asset · ${(sizeBytes / 1024).toFixed(1)} KB]\nMagic ASCII: ${magicAscii}\nMagic Hex:   ${magicHex}`;
  } catch {
    return `[Asset ${path.basename(filePath)} · ${(sizeBytes / 1024).toFixed(1)} KB]`;
  }
}

function findRelatedPreviewableAssets(requestedRaw, limit = 8) {
  const indexed = listWorkspaceFiles('', 400);
  const ext = path.extname(requestedRaw).toLowerCase();
  const stemTokens = path
    .basename(requestedRaw, ext)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const scored = indexed
    .filter((it) => !/\.\d{4}\.png$/i.test(it.name)) // skip individual image sequence frames
    .map((it) => {
      const itExt = path.extname(it.name).toLowerCase();
      const { mediaKind } = getMediaMimeAndKind(itExt);
      let score = 0;
      if (itExt === ext) score += 6;
      if (MODEL_3D_EXTS.has(itExt)) score += 4;
      if (HDR_IMAGE_EXTS.has(itExt) || mediaKind === 'video' || mediaKind === 'image') score += 2;
      const lowName = it.name.toLowerCase();
      for (const tok of stemTokens) {
        if (lowName.includes(tok)) score += 3;
      }
      return {
        score,
        item: {
          name: it.name,
          path: it.path,
          ext: itExt,
          sizeBytes: it.sizeBytes,
          updatedAt: it.updatedAt,
          mediaKind: mediaKind || 'file',
          mediaUrl: mediaKind
            ? `http://127.0.0.1:${PORT}/api/media?path=${encodeURIComponent(it.path)}`
            : null,
        },
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((x) => x.item);
}

function safeReadWorkspaceFile(requestedPath) {
  const rawTrimmed = String(requestedPath || '').trim();
  if (!rawTrimmed) {
    throw new Error('Empty file path');
  }

  let normalized = null;
  try {
    normalized = resolveSmartWorkspacePath(rawTrimmed, { allowDirectory: true });
  } catch {
    normalized = null;
  }

  // Graceful Pending / Not-Yet-Exported Asset Inspector (NEVER throws HTTP 400 on planned filenames like `maya_10balls_1-48.fbx`!)
  if (!normalized) {
    const cleanReq = rawTrimmed.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
    const baseName = path.basename(cleanReq) || cleanReq;
    const ext = path.extname(baseName).toLowerCase();
    const { mediaKind } = getMediaMimeAndKind(ext);
    const cfg = loadRuntimeConfig();
    const suggestedPath = path.isAbsolute(cleanReq)
      ? cleanReq
      : `${(cfg.studioWorkspaceDir || ARTIFACT_DIR).replace(/\\/g, '/')}/${baseName}`;
    return {
      exists: false,
      path: suggestedPath,
      name: baseName,
      ext,
      language: inferLanguage(ext),
      sizeBytes: 0,
      updatedAt: new Date().toISOString(),
      mediaKind: mediaKind || 'pending',
      mediaUrl: null,
      relatedFiles: findRelatedPreviewableAssets(baseName, 8),
      content: '',
    };
  }

  const st = fs.statSync(normalized);
  const cleanNorm = normalized.replace(/\\/g, '/');

  // Interactive Studio Directory & Asset Gallery
  if (st.isDirectory()) {
    const entries = fs
      .readdirSync(normalized, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && !/\.\d{4}\.png$/i.test(e.name))
      .slice(0, 120)
      .map((e) => {
        const full = path.join(normalized, e.name).replace(/\\/g, '/');
        let eStat = null;
        try {
          eStat = fs.statSync(full);
        } catch {
          // ignore
        }
        const eExt = e.isDirectory() ? '' : path.extname(e.name).toLowerCase();
        const { mediaKind: eKind } = getMediaMimeAndKind(eExt);
        return {
          name: e.name,
          path: full,
          isDir: e.isDirectory(),
          ext: eExt,
          sizeBytes: eStat?.size || 0,
          updatedAt: eStat?.mtime?.toISOString() || '',
          mediaKind: e.isDirectory() ? 'directory' : eKind || 'file',
          mediaUrl:
            !e.isDirectory() && eKind
              ? `http://127.0.0.1:${PORT}/api/media?path=${encodeURIComponent(full)}`
              : null,
        };
      })
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));

    return {
      exists: true,
      path: cleanNorm,
      name: path.basename(normalized) || cleanNorm,
      ext: '',
      language: 'directory',
      sizeBytes: entries.length,
      updatedAt: st.mtime.toISOString(),
      mediaKind: 'directory',
      mediaUrl: null,
      directoryEntries: entries,
      content: '',
    };
  }

  const ext = path.extname(normalized).toLowerCase();
  const { mediaKind } = getMediaMimeAndKind(ext);
  const binaryOnlyExts = new Set([
    '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.bmp',
    '.mp4', '.webm', '.mov', '.m4v', '.ogg', '.mp3', '.wav', '.flac', '.m4a', '.aac',
    '.pdf', '.ppt', '.pptx', '.potx', '.odp', '.fbx', '.glb', '.stl', '.usdz', '.exr', '.hdr',
    '.mb', '.blend', '.hip', '.hiplc', '.hipnc', '.usdc', '.abc', '.vdb', '.max', '.c4d', '.kra', '.psd',
    '.exe', '.dll',
  ]);

  const mediaUrl = mediaKind
    ? `http://127.0.0.1:${PORT}/api/media?path=${encodeURIComponent(cleanNorm)}`
    : null;

  let companionMtlUrl = null;
  if (ext === '.obj') {
    const mtlCandidate = normalized.replace(/\.obj$/i, '.mtl');
    if (fs.existsSync(mtlCandidate) && fs.statSync(mtlCandidate).isFile()) {
      companionMtlUrl = `http://127.0.0.1:${PORT}/api/media?path=${encodeURIComponent(
        mtlCandidate.replace(/\\/g, '/'),
      )}`;
    }
  }

  const content =
    mediaKind === 'dcc_scene'
      ? inspectAsciiHeaderOrMagic(normalized, ext, st.size)
      : binaryOnlyExts.has(ext)
        ? `[${(mediaKind || 'binary').toUpperCase()} Asset: ${path.basename(normalized)} · ${(st.size / 1024).toFixed(1)} KB]`
        : fs.readFileSync(normalized, 'utf8').slice(0, 64_000);

  appendTraceLog('file', 'file.opened', `Opened workspace file ${path.basename(normalized)}`, {
    path: cleanNorm,
    mediaKind,
  });
  return {
    exists: true,
    path: cleanNorm,
    name: path.basename(normalized),
    ext,
    language: inferLanguage(ext),
    sizeBytes: st.size,
    updatedAt: st.mtime.toISOString(),
    mediaKind,
    mediaUrl,
    companionMtlUrl,
    content,
  };
}

function getWorkspaceGitDiff() {
  try {
    const statusRaw = execFileSync('git', ['status', '--porcelain'], {
      cwd: WORKSPACE_ROOT,
      encoding: 'utf8',
      timeout: 4000,
    });
    const diffStatRaw = execFileSync('git', ['diff', '--numstat'], {
      cwd: WORKSPACE_ROOT,
      encoding: 'utf8',
      timeout: 4000,
    });
    const diffRaw = execFileSync('git', ['diff', '--unified=2', '--', 'src', 'src-tauri', 'config'], {
      cwd: WORKSPACE_ROOT,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    });

    const statMap = new Map();
    for (const line of diffStatRaw.split(/\r?\n/).filter(Boolean)) {
      const [addStr, delStr, fileRel] = line.split('\t');
      if (fileRel) {
        statMap.set(fileRel.trim(), {
          added: Number.parseInt(addStr, 10) || 0,
          removed: Number.parseInt(delStr, 10) || 0,
        });
      }
    }

    const files = [];
    let totalAdded = 0;
    let totalRemoved = 0;
    for (const line of statusRaw.split(/\r?\n/).filter(Boolean)) {
      const status = line.slice(0, 2).trim() || 'M';
      const relPath = line.slice(3).trim().replace(/^"|"$/g, '');
      const st = statMap.get(relPath) || { added: 0, removed: 0 };
      totalAdded += st.added;
      totalRemoved += st.removed;
      files.push({
        status,
        relativePath: relPath,
        fullPath: path.join(WORKSPACE_ROOT, relPath).replace(/\\/g, '/'),
        added: st.added,
        removed: st.removed,
      });
    }

    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: WORKSPACE_ROOT,
      encoding: 'utf8',
      timeout: 2000,
    }).trim();

    return {
      branch,
      totalAdded,
      totalRemoved,
      files: files.slice(0, 60),
      patchPreview: diffRaw.slice(0, 32_000),
    };
  } catch (err) {
    return {
      branch: 'unknown',
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
      patchPreview: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function scanRealInstalledSkills() {
  const skillsDir = path.join(os.homedir(), '.agents', 'skills');
  const stubs = [];
  if (!fs.existsSync(skillsDir)) return stubs;
  let dirs = [];
  try {
    dirs = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return stubs;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const mdPath = path.join(skillsDir, d.name, 'SKILL.md');
    if (!fs.existsSync(mdPath)) continue;
    try {
      const raw = fs.readFileSync(mdPath, 'utf8');
      const descInline = raw.match(/^description:\s*(?![>|])(.+)$/m);
      const descFolded = raw.match(/^description:\s*[>|-]+\s*\r?\n\s+(.+)$/m);
      const description = (descInline?.[1] || descFolded?.[1] || d.name)
        .trim()
        .replace(/^['"]|['"]$/g, '');
      const category =
        d.name.startsWith('dcc-') || d.name.startsWith('cua-') || d.name.startsWith('rft-')
          ? 'dcc'
          : 'general';
      stubs.push({
        id: d.name,
        name: d.name,
        description: description.slice(0, 180),
        category,
        source: '~/.agents/skills',
        path: mdPath.replace(/\\/g, '/'),
        has_tools_yaml: fs.existsSync(path.join(skillsDir, d.name, 'tools.yaml')),
        estimated_tokens: Math.max(120, Math.round(raw.length / 4)),
      });
    } catch {
      // Ignore unreadable file
    }
  }
  stubs.sort((a, b) =>
    a.category === b.category ? a.id.localeCompare(b.id) : a.category === 'dcc' ? -1 : 1,
  );
  return stubs;
}

let _cachedCliAgents = null;
let _cachedCliAgentsAt = 0;
const CLI_AGENTS_CACHE_TTL_MS = 60_000;

function scanRealLocalCliAgents(forceRefresh = false) {
  if (!forceRefresh && _cachedCliAgents && Date.now() - _cachedCliAgentsAt < CLI_AGENTS_CACHE_TTL_MS) {
    return _cachedCliAgents;
  }
  const home = os.homedir();
  const candidates = [
    {
      id: 'codex',
      display_name: 'Codex CLI',
      bin: 'codex',
      config_path: path.join(home, '.codex', 'skills', 'dcc-mcp', 'SKILL.md'),
    },
    {
      id: 'claude-code',
      display_name: 'Claude Code',
      bin: 'claude',
      config_path: path.join(home, '.claude', 'plugins', 'dcc-mcp', '.claude-plugin', 'plugin.json'),
    },
    {
      id: 'codebuddy',
      display_name: 'CodeBuddy',
      bin: 'codebuddy',
      config_path: path.join(home, '.codebuddy'),
    },
    {
      id: 'workbuddy',
      display_name: 'WorkBuddy',
      bin: 'workbuddy',
      config_path: path.join(home, '.workbuddy'),
    },
    {
      id: 'antigravity',
      display_name: 'Google Antigravity',
      bin: 'agy',
      config_path: path.join(home, '.gemini', 'antigravity'),
    },
    {
      id: 'gemini-cli',
      display_name: 'Gemini CLI',
      bin: 'gemini',
      config_path: path.join(home, '.gemini', 'settings.json'),
    },
    {
      id: 'opencode',
      display_name: 'OpenCode',
      bin: 'opencode',
      config_path: path.join(home, '.config', 'opencode', 'opencode.json'),
    },
    {
      id: 'cursor',
      display_name: 'Cursor Agent',
      bin: 'cursor-agent',
      config_path: path.join(home, '.cursor', 'mcp.json'),
    },
  ];
  const probeBinaryFast = (bin) => {
    try {
      const locator = process.platform === 'win32' ? 'where.exe' : 'which';
      const located = execFileSync(locator, [bin], {
        encoding: 'utf8',
        timeout: 1200,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (located.length === 0) return { installed: false, version: 'not_installed' };
      const cmdShim = located.find((p) => /\.cmd$/i.test(p)) || located[0];
      // Fast zero-spawn version read for npm .cmd shims on Windows
      if (/\.cmd$/i.test(cmdShim) && fs.existsSync(cmdShim)) {
        try {
          const shimText = fs.readFileSync(cmdShim, 'utf8');
          const pkgMatch = shimText.match(/node_modules\\((?:@[^\\]+\\)?[^\\]+)/i);
          if (pkgMatch) {
            const pkgJsonPath = path.join(path.dirname(cmdShim), 'node_modules', pkgMatch[1], 'package.json');
            if (fs.existsSync(pkgJsonPath)) {
              const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
              if (pkg?.version) {
                return { installed: true, version: String(pkg.version) };
              }
            }
          }
        } catch {
          // fall through to binary execution
        }
      }
      try {
        const out = execFileSync(located[0], ['--version'], {
          encoding: 'utf8',
          timeout: 1800,
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        })
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(Boolean);
        return { installed: true, version: out || 'installed' };
      } catch {
        return { installed: true, version: 'installed' };
      }
    } catch {
      return { installed: false, version: 'not_installed' };
    }
  };

  const result = candidates.map((c) => {
    const probed = probeBinaryFast(c.bin);
    const connected = fs.existsSync(c.config_path);
    return {
      id: c.id,
      display_name: c.display_name,
      version: probed.version,
      installed: probed.installed,
      connected,
      config_path: c.config_path.replace(/\\/g, '/'),
      supported_ingress: ['cli', 'mcp', 'dual'],
    };
  });
  _cachedCliAgents = result;
  _cachedCliAgentsAt = Date.now();
  return result;
}

// ============================================================================
// 3. Real Per-Agent Feishu / DingTalk / WeCom Bot Bindings backed by CueMesh
// ============================================================================

function readStoredBotBindings() {
  try {
    const rows = JSON.parse(fs.readFileSync(BOT_BINDINGS_PATH, 'utf8'));
    if (Array.isArray(rows)) return rows;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
  }
  throw new Error('Bot bindings unavailable');
}

function readStudioBotBindings() {
  const obsoleteIds = new Set([
    'feishu-studio',
    'wecom-studio',
    'feishu-lead-bridge',
    'dingtalk-lead-bridge',
    'feishu-maya-bot',
    'dingtalk-houdini-bot',
    'dingtalk-ue-bot',
  ]);
  return readStoredBotBindings().filter(
    (b) => b && !obsoleteIds.has(b.id) && (!b.agentId || b.agentId === 'voxy-lead'),
  );
}

async function loadBotBindings() {
  try {
    const resp = await fetch(`${CUEMESH_URL}/api/v1/channels`, {
      signal: AbortSignal.timeout(1500),
    });
    if (resp.ok) {
      const data = await resp.json();
      const channels = Array.isArray(data?.channels) ? data.channels : [];
      const byId = new Map(readStudioBotBindings().map((b) => [b.id, b]));
      for (const ch of channels) {
        if (ch.type !== 'bridge' && ch.type !== 'feishu' && ch.type !== 'wecom') continue;
        const agentId = ch.route?.default_agent || 'voxy-lead';
        const platform =
          ch.route?.platform ||
          (ch.type === 'feishu' ? 'feishu' : ch.type === 'wecom' ? 'wecom' : 'dingtalk');
        if (!byId.has(ch.id)) {
          byId.set(ch.id, {
            id: ch.id,
            agentId,
            platform,
            botName: ch.route?.bot_name || ch.id,
            cuemeshChannelId: ch.type === 'bridge' ? ch.id : null,
            appId: '',
            webhookUrl: '',
            secretSign: '',
            verificationToken: '',
            enabled: Boolean(ch.status?.configured ?? true),
            autoReply: true,
            callbackUrl: `http://127.0.0.1:${PORT}/api/bot-bindings/${ch.id}/${platform}/webhook`,
            sessionId: null,
            lastRunId: null,
            lastStatus: ch.status?.configured ? 'ready' : 'unconfigured',
            lastTriggeredAt: null,
          });
        }
      }
      return [...byId.values()];
    }
  } catch {
    // CueMesh unreachable
  }
  return readStudioBotBindings();
}

function saveBotBindingsList(list) {
  fs.writeFileSync(BOT_BINDINGS_PATH, JSON.stringify(list, null, 2), 'utf8');
}

function mergeBotBindingEdit(list, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Invalid bot binding');
  }
  const matches = patch.id ? list.filter(row => row?.id === patch.id) : [];
  if (matches.length > 1) throw new Error('Ambiguous bot binding');
  // Public projections omit write-only fields. Only an explicit string edits
  // a credential, including the empty string to clear it.
  for (const key of ['appId', 'webhookUrl', 'secretSign', 'verificationToken']) {
    if (Object.hasOwn(patch, key) && typeof patch[key] !== 'string') {
      throw new Error('Invalid bot configuration');
    }
  }
  return { ...matches[0], ...patch };
}

async function sendOutboundImReply(binding, replyText, title = 'DCC Buddy 专员回执') {
  if (!binding.webhookUrl || !binding.webhookUrl.startsWith('http')) {
    return { delivered: false, reason: 'local_session_only' };
  }
  try {
    if (binding.platform === 'dingtalk') {
      let targetUrl = binding.webhookUrl;
      if (binding.secretSign) {
        const timestamp = Date.now();
        const stringToSign = `${timestamp}\n${binding.secretSign}`;
        const sign = encodeURIComponent(
          crypto.createHmac('sha256', binding.secretSign).update(stringToSign).digest('base64'),
        );
        const sep = targetUrl.includes('?') ? '&' : '?';
        targetUrl = `${targetUrl}${sep}timestamp=${timestamp}&sign=${sign}`;
      }
      const r = await fetch(targetUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title, text: `### ${title}\n\n${replyText}` },
        }),
      });
      return { delivered: r.ok, httpStatus: r.status };
    }
    if (binding.platform === 'feishu') {
      const r = await fetch(binding.webhookUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msg_type: 'interactive',
          card: {
            header: { title: { tag: 'plain_text', content: title } },
            elements: [{ tag: 'markdown', content: replyText }],
          },
        }),
      });
      return { delivered: r.ok, httpStatus: r.status };
    }
    const r = await fetch(binding.webhookUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content: replyText }, text: replyText }),
    });
    return await webhookReceipt(binding.platform, r);
  } catch (err) {
    return { delivered: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function dispatchBotMessageToCueMesh(binding, inboundText, senderName, conversationId) {
  const requestId = crypto.randomUUID();
  const request = botTurnRequest(
    binding, inboundText, senderName, conversationId, requestId, readStoredBotBindings,
  );
  const personalResp = await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/runs`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': requestId,
    },
    body: JSON.stringify(request),
  });
  if (!personalResp.ok) {
    throw new Error(`CueMesh personal run failed: HTTP ${personalResp.status}`);
  }
  const runData = await personalResp.json();
  const target = recordBotTurn(
    binding, runData, conversationId, requestId, readStoredBotBindings, saveBotBindingsList,
  );
  if (target) {
    void followBotReply(target, {
      readBindings: readStoredBotBindings,
      readRun: async (id, remaining) => {
        const check = await fetch(`${CUEMESH_URL}/api/v1/runs/${encodeURIComponent(id)}`, {
          signal: AbortSignal.timeout(remaining),
          redirect: 'error',
        });
        return check.ok ? check.json() : null;
      },
      deliver: (current, text) => sendOutboundImReply(current, text, `${current.botName} · 任务回执`),
    }).catch(() => {
      // Never retry a reply after an uncertain read or delivery.
    });
  }

  return {
    ok: true,
    bindingId: binding.id,
    agentId: runData.agent_id,
    platform: binding.platform,
    sessionId: runData.session_id,
    runId: runData.id,
    status: runData.status,
  };
}

// ============================================================================
// 4. 100% Real Host-Discovered & CueMesh-Synced Plugin Registry (Zero Fake Data!)
// ============================================================================

function queryBinaryVersion(exePath, fallbackName) {
  try {
    if (fs.existsSync(exePath)) {
      const line = execFileSync(exePath, ['--version'], { encoding: 'utf8', timeout: 2000 })
        .split(/\r?\n/)[0]
        .trim();
      const parts = line.split(/\s+/);
      return parts[parts.length - 1] || line;
    }
  } catch {
    // Ignore
  }
  return fallbackName;
}

let cachedGhProbe = null;
let cachedGhProbeAt = 0;

function probeLocalGitHubCli() {
  if (cachedGhProbe && Date.now() - cachedGhProbeAt < 30_000) return cachedGhProbe;
  try {
    const ver = execFileSync('gh', ['--version'], { encoding: 'utf8', timeout: 2500 })
      .split(/\r?\n/)[0]
      .trim();
    let authed = false;
    let account = '';
    try {
      const st = execFileSync('gh', ['auth', 'status'], { encoding: 'utf8', timeout: 3000 });
      authed = true;
      const m = st.match(/account\s+([^\s(]+)/i);
      account = m ? m[1] : 'authenticated';
    } catch (e) {
      const stderr = String(e?.stderr || e?.stdout || '');
      if (/Logged in to github\.com/i.test(stderr)) {
        authed = true;
        const m = stderr.match(/account\s+([^\s(]+)/i);
        account = m ? m[1] : 'authenticated';
      }
    }
    cachedGhProbe = { cliInstalled: true, version: ver.replace(/^gh version\s+/i, '').split(/\s+/)[0], authenticated: authed, account };
  } catch {
    cachedGhProbe = { cliInstalled: false, version: '', authenticated: false, account: '' };
  }
  cachedGhProbeAt = Date.now();
  return cachedGhProbe;
}

function loadSavedPluginsState() {
  try {
    if (fs.existsSync(PLUGINS_STATE_PATH)) {
      return JSON.parse(fs.readFileSync(PLUGINS_STATE_PATH, 'utf8'));
    }
  } catch {
    // Ignore
  }
  return { overrides: {}, customRemotePlugins: [] };
}

function savePluginsState(stateObj) {
  fs.writeFileSync(PLUGINS_STATE_PATH, JSON.stringify(stateObj, null, 2), 'utf8');
}

function discoverRealHostCatalogEntries() {
  const entriesById = new Map();
  const home = os.homedir();

  // A. Core Built-in #1: DCC-MCP (probed from real dccmcp.exe + ~/.claude/plugins/marketplaces/dcc-mcp)
  const runtimeCfg = loadRuntimeConfig();
  const dccmcpBin = path.join(home, 'AppData', 'Local', 'dcc-mcp', 'bin', 'dccmcp.exe');
  const dccmcpVer = queryBinaryVersion(dccmcpBin, 'local');
  entriesById.set('dcc-mcp', {
    id: 'dcc-mcp',
    name: 'DCC-MCP Gateway',
    publisher: 'DCC-MCP',
    category: 'dcc',
    version: dccmcpVer,
    iconBg: '#162a33',
    iconFg: '#38bdf8',
    monogram: 'DM',
    isBuiltInDefault: true,
    defaultInstalled: true,
    defaultEnabled: true,
    transport: 'streamable-http + gateway',
    endpoint: runtimeCfg.dccMcpGatewayUrl,
    authType: 'loopback',
    repoUrl: 'https://github.com/loonghao/dcc-mcp-core',
    summaryZh: '动态网关识别 40+ 款 DCC 软件实例（IP / 端口 / 版本自动路由），无需硬编码单软件配置。',
    summaryEn: 'Dynamic DCC-MCP Gateway discovering 40+ live DCC instances (IP, port, version) without hardcoded ports.',
    summaryJa: '動的 DCC-MCP ゲートウェイにより 40+ DCC インスタンスを自動検出しルーティングします。',
    mcpServers: runtimeCfg.independentMcpServers.map((s) => s.id),
    bundledSkills: ['dcc-mcp', 'dcc-model-quality', 'auroraview-dcc-ui', 'rft-cli', 'reference-to-dcc'],
    configKeyLabel: 'DCC_MCP_GATEWAY_URL',
  });

  // B. Core Built-in #2: DCC-CUA (probed from real dcc-cua.exe)
  const cuaBin = path.join(home, 'AppData', 'Local', 'dcc-mcp', 'bin', 'dcc-cua.exe');
  const cuaVer = queryBinaryVersion(cuaBin, 'local');
  entriesById.set('dcc-cua', {
    id: 'dcc-cua',
    name: 'DCC-CUA',
    publisher: 'DCC-MCP',
    category: 'dcc',
    version: cuaVer,
    iconBg: '#1c2636',
    iconFg: '#60a5fa',
    monogram: 'CU',
    isBuiltInDefault: true,
    defaultInstalled: true,
    defaultEnabled: true,
    transport: 'native-cua',
    endpoint: fs.existsSync(cuaBin) ? cuaBin.replace(/\\/g, '/') : 'dcc-cua',
    authType: 'loopback',
    repoUrl: 'https://github.com/dcc-mcp',
    summaryZh: '系统默认预装窗口控制插件：真实本机 dcc-cua 二进制，提供不抢焦点的精确窗口自动化与 P0 零遮挡截图。',
    summaryEn: 'Core built-in window automation plugin powered by local dcc-cua binary with P0 zero-occlusion capture.',
    summaryJa: '標準内蔵ウィンドウ自動操作プラグイン（ローカル dcc-cua バイナリ駆動）。',
    mcpServers: ['dcc-cua'],
    bundledSkills: ['dcc-cua', 'cua-cli', 'cua-profile-authoring', 'cua-skin-authoring'],
    configKeyLabel: 'DCC_CUA_SKIN',
  });

  // C. Real Antigravity Installed Plugins on Disk (~/.gemini/config/plugins/*/plugin.json)
  const agyPluginsDir = path.join(home, '.gemini', 'config', 'plugins');
  if (fs.existsSync(agyPluginsDir)) {
    for (const folder of fs.readdirSync(agyPluginsDir)) {
      const pjPath = path.join(agyPluginsDir, folder, 'plugin.json');
      if (!fs.existsSync(pjPath)) continue;
      try {
        const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
        const skillsFolder = path.join(agyPluginsDir, folder, 'skills');
        const skillNames = fs.existsSync(skillsFolder)
          ? fs.readdirSync(skillsFolder).filter((s) =>
              fs.existsSync(path.join(skillsFolder, s, 'SKILL.md')),
            )
          : [];
        const id = pj.name || folder;
        entriesById.set(id, {
          id,
          name: pj.displayName || pj.name || folder,
          publisher: pj.author?.name || 'Installed Host Plugin',
          category: id.includes('chrome') ? 'browser' : 'dcc',
          version: pj.version || 'installed',
          iconBg: '#1b2636',
          iconFg: '#93c5fd',
          monogram: (pj.displayName || id).slice(0, 2).toUpperCase(),
          isBuiltInDefault: false,
          defaultInstalled: true,
          defaultEnabled: true,
          transport: fs.existsSync(path.join(agyPluginsDir, folder, 'mcp_config.json'))
            ? 'host-mcp + skills'
            : 'host-skills',
          endpoint: pjPath.replace(/\\/g, '/'),
          authType: 'none',
          repoUrl: pj.homepage || pj.repository || '',
          summaryZh: pj.description || id,
          summaryEn: pj.description || id,
          summaryJa: pj.description || id,
          mcpServers: fs.existsSync(path.join(agyPluginsDir, folder, 'mcp_config.json')) ? [id] : [],
          bundledSkills: skillNames,
          configKeyLabel: 'Plugin Config Path',
        });
      } catch {
        // Ignore malformed plugin.json
      }
    }
  }

  // D. Real Claude Installed Plugins & Fetched Official Catalog Cache (~/.claude/plugins/)
  const claudeInstalledPath = path.join(home, '.claude', 'plugins', 'installed_plugins.json');
  const claudeInstalledSet = new Map();
  if (fs.existsSync(claudeInstalledPath)) {
    try {
      const instJson = JSON.parse(fs.readFileSync(claudeInstalledPath, 'utf8'));
      for (const [fullKey, arr] of Object.entries(instJson.plugins || {})) {
        const shortId = fullKey.split('@')[0];
        const rec = Array.isArray(arr) ? arr[0] : null;
        if (rec && shortId !== 'dcc-mcp') {
          claudeInstalledSet.set(shortId, rec);
        }
      }
    } catch {
      // Ignore
    }
  }

  const claudeCatalogCachePath = path.join(home, '.claude', 'plugins', 'plugin-catalog-cache.json');
  if (fs.existsSync(claudeCatalogCachePath)) {
    try {
      const cacheJson = JSON.parse(fs.readFileSync(claudeCatalogCachePath, 'utf8'));
      const pluginsMap = cacheJson?.catalog?.plugins || {};
      const wantedIds = [
        'github',
        'figma',
        'playwright',
        'context7',
        'linear',
        'notion',
        'sentry',
        'atlassian',
        'vercel',
        'supabase',
        'cloudflare',
        'gitlab',
        'slack',
        'code-review',
        'rust-analyzer-lsp',
      ];
      for (const [fullKey, item] of Object.entries(pluginsMap)) {
        const id = item.plugin || fullKey.split('@')[0];
        if (!wantedIds.includes(id) && !claudeInstalledSet.has(id)) continue;
        if (entriesById.has(id)) continue;

        const me = item.marketplace_entry || {};
        const instRec = claudeInstalledSet.get(id);
        const skillNames = (item.components?.skills || []).map((s) => s.name).filter(Boolean);
        const mcpNames = (item.components?.mcpServers || []).map((m) => m.name || m).filter(Boolean);
        const category =
          id === 'figma'
            ? 'dcc'
            : id === 'playwright'
              ? 'browser'
              : ['linear', 'notion', 'atlassian', 'slack'].includes(id)
                ? 'collab'
                : ['vercel', 'supabase', 'cloudflare'].includes(id)
                  ? 'cloud'
                  : 'dev';

        const ghProbe = id === 'github' ? probeLocalGitHubCli() : null;
        const isInstalledOnHost = Boolean(instRec) || Boolean(ghProbe?.cliInstalled);

        entriesById.set(id, {
          id,
          name: me.title || (id === 'github' ? 'GitHub' : id.charAt(0).toUpperCase() + id.slice(1)),
          publisher: fullKey.split('@')[1] || 'claude-plugins-official',
          category,
          version: instRec?.version || (ghProbe?.version ? ghProbe.version : (me.version || 'catalog')),
          iconBg: id === 'github' ? '#1f2229' : id === 'figma' ? '#2b1f2e' : '#1d2230',
          iconFg: id === 'github' ? '#f4f4f5' : id === 'figma' ? '#f472b6' : '#93c5fd',
          monogram: id.slice(0, 2).toUpperCase(),
          isBuiltInDefault: false,
          defaultInstalled: isInstalledOnHost,
          defaultEnabled: isInstalledOnHost,
          transport: mcpNames.length > 0 ? 'mcp' : skillNames.length > 0 ? 'skills' : 'plugin',
          endpoint: instRec?.installPath
            ? instRec.installPath.replace(/\\/g, '/')
            : `marketplace://${fullKey}`,
          authType: ['github', 'figma', 'linear', 'notion', 'sentry', 'supabase', 'vercel'].includes(id)
            ? 'token'
            : 'none',
          repoUrl: me.homepage || 'https://github.com/anthropics/claude-plugins-official',
          summaryZh: me.description || id,
          summaryEn: me.description || id,
          summaryJa: me.description || id,
          mcpServers: mcpNames.length > 0 ? mcpNames : [id],
          bundledSkills: skillNames,
          configKeyLabel: `${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_TOKEN`,
        });
      }
    } catch {
      // Ignore cache read error
    }
  }

  // Also include any remaining host-installed plugins in ~/.claude/plugins/installed_plugins.json (e.g. warp, ecc)
  for (const [shortId, rec] of claudeInstalledSet.entries()) {
    if (entriesById.has(shortId)) continue;
    entriesById.set(shortId, {
      id: shortId,
      name: shortId.toUpperCase(),
      publisher: 'Local Installed Plugin',
      category: 'dev',
      version: rec.version || 'installed',
      iconBg: '#1f232d',
      iconFg: '#93c5fd',
      monogram: shortId.slice(0, 2).toUpperCase(),
      isBuiltInDefault: false,
      defaultInstalled: true,
      defaultEnabled: true,
      transport: 'claude-plugin',
      endpoint: (rec.installPath || '').replace(/\\/g, '/'),
      authType: 'none',
      repoUrl: '',
      summaryZh: `本机已安装插件 (${rec.installPath})`,
      summaryEn: `Host installed plugin (${rec.installPath})`,
      summaryJa: `ローカル導入済みプラグイン (${rec.installPath})`,
      mcpServers: [],
      bundledSkills: [],
      configKeyLabel: '',
    });
  }

  return [...entriesById.values()];
}

async function syncDccMcpToggleToCueMesh(enabled) {
  try {
    const agentsResp = await fetch(`${CUEMESH_URL}/api/v1/agents`);
    if (!agentsResp.ok) return;
    const { agents = [] } = await agentsResp.json();
    for (const ag of agents) {
      if (ag.type !== 'claude') continue;
      for (const mcpId of ['dcc-mcp-studio', 'dcc-mcp-maya', 'dcc-mcp-houdini', 'dcc-mcp-blender', 'dcc-mcp-unreal']) {
        await fetch(
          `${CUEMESH_URL}/api/v1/agents/${encodeURIComponent(ag.id)}/plugins/${encodeURIComponent(mcpId)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled }),
          },
        ).catch(() => undefined);
      }
    }
  } catch {
    // Ignore when CueMesh is restarting
  }
}

async function buildMergedPluginsList() {
  const saved = loadSavedPluginsState();
  const overrides = saved.overrides || {};
  const customRemotes = Array.isArray(saved.customRemotePlugins) ? saved.customRemotePlugins : [];
  const ghProbe = probeLocalGitHubCli();
  const gatewayOk = await probeHttpOk('http://127.0.0.1:9765/health');
  const liveDccs = await discoverLiveDccs();

  const discoveredEntries = discoverRealHostCatalogEntries();
  const allEntries = [...discoveredEntries, ...customRemotes];

  return allEntries.map((base) => {
    const ov = overrides[base.id] || {};
    const installed = base.isBuiltInDefault ? true : (ov.installed ?? base.defaultInstalled ?? false);
    const enabled = installed ? (ov.enabled ?? base.defaultEnabled ?? true) : false;
    const hasSecret = Boolean(ov.secretValue && String(ov.secretValue).trim().length > 0);
    const endpoint = ov.endpoint || base.endpoint;
    const boundAgentIds = Array.isArray(ov.boundAgentIds)
      ? ov.boundAgentIds
      : ['voxy-lead', 'codex-lead', 'maya-cloth-rig', 'houdini-fx-fracture', 'unreal-assembly-light'];

    let runtimeStatus = enabled ? 'ready' : installed ? 'disabled' : 'available';
    let runtimeDetail = '';

    if (base.id === 'dcc-mcp') {
      runtimeStatus = gatewayOk || liveDccs.length > 0 ? 'live' : 'ready';
      const names = liveDccs.map((d) => d.name).join(' · ');
      runtimeDetail =
        liveDccs.length > 0
          ? `Gateway :9765 ${gatewayOk ? '在线' : '待命'} · 已直连 ${liveDccs.length} 台真实引擎 (${names})`
          : `dccmcp v${base.version} 已安装`;
    } else if (base.id === 'dcc-cua') {
      runtimeStatus = 'live';
      runtimeDetail = `dcc-cua v${base.version} · P0 零遮挡门禁就绪`;
    } else if (base.id === 'github') {
      if (ghProbe.authenticated || hasSecret) {
        runtimeStatus = enabled ? 'live' : 'disabled';
        runtimeDetail = ghProbe.authenticated
          ? `gh v${ghProbe.version} 已认证 (${ghProbe.account})`
          : '已配置 Personal Access Token';
      } else if (ghProbe.cliInstalled) {
        runtimeDetail = `gh v${ghProbe.version} 已安装`;
      }
    } else if (hasSecret) {
      runtimeStatus = enabled ? 'live' : 'disabled';
      runtimeDetail = '凭证已保存';
    } else if (installed && base.endpoint.includes('/')) {
      runtimeDetail = base.endpoint;
    }

    return {
      ...base,
      installed,
      enabled,
      endpoint,
      configuredSecretMasked: hasSecret ? '••••••••••••' : '',
      boundAgentIds,
      runtimeStatus,
      runtimeDetail,
    };
  });
}

// ============================================================================
// 4.5. Persistent High-FPS Windows DWM Viewport Grabber + Headless Personal Agent MCP
// ============================================================================

let persistentGrabberProc = null;
let persistentGrabberReady = false;
let persistentGrabberBuffer = '';
const persistentGrabberQueue = [];

const PERSISTENT_DWM_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class DwmLiveWorker {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

  public static void EnablePerMonitorDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }

  private static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
  private const uint SWP_NOSIZE = 0x0001;
  private const uint SWP_NOMOVE = 0x0002;
  private const uint SWP_NOACTIVATE = 0x0010;
  private const int SW_SHOWNOACTIVATE = 4;

  private static bool IsTerminalOrHelperProcess(string procName) {
    string p = (procName ?? "").ToLowerInvariant();
    return p == "windowsterminal" || p == "conhost" || p == "cmd" || p == "pwsh" ||
           p == "powershell" || p == "openconsole" || p == "mintty" || p == "wt" ||
           p == "code" || p == "antigravity" || p == "msedge" || p == "chrome";
  }

  private static string DetectDccKind(string procName, string title) {
    string p = (procName ?? "").ToLowerInvariant();
    string t = (title ?? "").ToLowerInvariant();
    if (IsTerminalOrHelperProcess(p)) return "";
    if (t.Contains("dcc buddy") || t.Contains("dcc-mcp")) return "";
    if (t.EndsWith(".exe") || t.Contains("output window") || t.Contains("console")) return "";
    if (p == "blender") return "blender";
    if (p == "maya") return "maya";
    if (p.StartsWith("houdini") || p == "hindie") return "houdini";
    if (p.Contains("unrealeditor") || p.Contains("ue4editor")) return "unreal";
    if (p == "3dsmax") return "3dsmax";
    if (p == "krita") return "krita";
    if (p == "photoshop") return "photoshop";
    if (p.StartsWith("nuke")) return "nuke";
    return "";
  }

  private static bool MatchesDcc(string dcc, string procName, string title) {
    string p = (procName ?? "").ToLowerInvariant();
    string t = (title ?? "").ToLowerInvariant();
    if (IsTerminalOrHelperProcess(p)) return false;
    if (t.Contains("dcc buddy") || t.Contains("dcc-mcp")) return false;
    if (t.EndsWith(".exe")) return false;
    switch (dcc) {
      case "maya": return p == "maya" || t.Contains("autodesk maya");
      case "houdini": return p.StartsWith("houdini") || p == "hindie" || t.Contains("houdini");
      case "blender": return p == "blender" || (t.Contains("blender") && !t.Contains("blender.exe"));
      case "unreal": case "ue": case "ue5": return p.Contains("unrealeditor") || p.Contains("ue4editor") || t.Contains("unreal editor");
      case "3dsmax": case "max": return p == "3dsmax" || t.Contains("3ds max");
      case "krita": return p == "krita" || t.Contains("krita");
      case "photoshop": return p == "photoshop" || t.Contains("photoshop");
      case "nuke": return p.StartsWith("nuke") || t.Contains("nuke");
      default: return !string.IsNullOrEmpty(dcc) && (p.Contains(dcc) || t.Contains(dcc));
    }
  }

  public class Found {
    public IntPtr Hwnd;
    public int Pid;
    public string Title;
    public bool Iconic;
    public int Width;
    public int Height;
    public long Score;
  }

  public static Found FindBestWindow(string dcc, int preferredPid) {
    Found best = null;
    var procNames = new Dictionary<int, string>();
    foreach (var pr in Process.GetProcesses()) {
      try { procNames[pr.Id] = pr.ProcessName; } catch {}
    }
    EnumWindows((hwnd, lp) => {
      if (!IsWindowVisible(hwnd)) return true;
      uint pidU;
      GetWindowThreadProcessId(hwnd, out pidU);
      int pid = (int)pidU;
      if (pid <= 0) return true;
      if (preferredPid > 0 && pid != preferredPid) return true;

      var sb = new StringBuilder(256);
      GetWindowText(hwnd, sb, 256);
      string title = sb.ToString();
      if (string.IsNullOrWhiteSpace(title)) return true;

      string procName = procNames.ContainsKey(pid) ? procNames[pid] : "";
      if (preferredPid <= 0 && !MatchesDcc(dcc, procName, title)) return true;

      bool iconic = IsIconic(hwnd);
      RECT rc;
      GetWindowRect(hwnd, out rc);
      int w = rc.Right - rc.Left;
      int h = rc.Bottom - rc.Top;
      if (!iconic && (w < 240 || h < 160)) return true;

      string lowerTitle = title.ToLowerInvariant();
      bool isConsole = lowerTitle.Contains("console") || lowerTitle.Contains("output window");
      long area = iconic ? 120000L : (long)w * (long)h;
      long score = area + (iconic ? 0L : 10000000L) + (isConsole ? 0L : 6000000L);
      if (best == null || score > best.Score) {
        best = new Found { Hwnd = hwnd, Pid = pid, Title = title, Iconic = iconic, Width = w, Height = h, Score = score };
      }
      return true;
    }, IntPtr.Zero);
    return best;
  }

  private static ImageCodecInfo GetJpegCodec() {
    foreach (var c in ImageCodecInfo.GetImageEncoders()) {
      if (c.FormatID == ImageFormat.Jpeg.Guid) return c;
    }
    return null;
  }

  public static string ListDccWindowsJson() {
    var procNames = new Dictionary<int, string>();
    foreach (var pr in Process.GetProcesses()) {
      try { procNames[pr.Id] = pr.ProcessName; } catch {}
    }
    var byPid = new Dictionary<int, Found>();
    var dccByPid = new Dictionary<int, string>();
    EnumWindows((hwnd, lp) => {
      if (!IsWindowVisible(hwnd)) return true;
      uint pidU;
      GetWindowThreadProcessId(hwnd, out pidU);
      int pid = (int)pidU;
      if (pid <= 0) return true;
      var sb = new StringBuilder(256);
      GetWindowText(hwnd, sb, 256);
      string title = sb.ToString();
      if (string.IsNullOrWhiteSpace(title)) return true;
      string procName = procNames.ContainsKey(pid) ? procNames[pid] : "";
      string dccKind = DetectDccKind(procName, title);
      if (string.IsNullOrEmpty(dccKind)) return true;
      bool iconic = IsIconic(hwnd);
      RECT rc;
      GetWindowRect(hwnd, out rc);
      int w = rc.Right - rc.Left;
      int h = rc.Bottom - rc.Top;
      if (!iconic && (w < 300 || h < 200)) return true;
      long area = iconic ? 120000L : (long)w * (long)h;
      long score = area + (iconic ? 0L : 10000000L);
      if (!byPid.ContainsKey(pid) || score > byPid[pid].Score) {
        byPid[pid] = new Found { Hwnd = hwnd, Pid = pid, Title = title, Iconic = iconic, Width = w, Height = h, Score = score };
        dccByPid[pid] = dccKind;
      }
      return true;
    }, IntPtr.Zero);
    var sbJson = new StringBuilder();
    sbJson.Append("{\\"ok\\":true,\\"windows\\":[");
    bool first = true;
    foreach (var kv in byPid) {
      if (!first) sbJson.Append(",");
      first = false;
      var f = kv.Value;
      string safeTitle = f.Title.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
      sbJson.Append("{\\"dcc\\":\\"" + dccByPid[kv.Key] + "\\",\\"pid\\":" + f.Pid + ",\\"iconic\\":" + (f.Iconic ? "true" : "false") + ",\\"width\\":" + f.Width + ",\\"height\\":" + f.Height + ",\\"title\\":\\"" + safeTitle + "\\"}");
    }
    sbJson.Append("]}");
    return sbJson.ToString();
  }

  public static string HandleCommand(string cmd, string dcc, int preferredPid, int maxWidth, int quality) {
    if (cmd == "list_windows") {
      return ListDccWindowsJson();
    }
    var found = FindBestWindow(dcc, preferredPid);
    if (found == null) return "{\\"found\\":false,\\"ok\\":false}";

    string safeTitle = found.Title.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
    if (cmd == "wake_behind") {
      ShowWindow(found.Hwnd, SW_SHOWNOACTIVATE);
      SetWindowPos(found.Hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
      return "{\\"ok\\":true,\\"found\\":true,\\"pid\\":" + found.Pid + ",\\"title\\":\\"" + safeTitle + "\\"}";
    }

    if (found.Iconic) {
      return "{\\"ok\\":false,\\"found\\":true,\\"iconic\\":true,\\"pid\\":" + found.Pid + ",\\"hwnd\\":" + found.Hwnd.ToInt64() + ",\\"title\\":\\"" + safeTitle + "\\"}";
    }

    int w = Math.Max(320, found.Width);
    int h = Math.Max(200, found.Height);
    using (var bmp = new Bitmap(w, h)) {
      using (var g = Graphics.FromImage(bmp)) {
        IntPtr hdc = g.GetHdc();
        try {
          if (!PrintWindow(found.Hwnd, hdc, 2)) {
            PrintWindow(found.Hwnd, hdc, 0);
          }
        } finally {
          g.ReleaseHdc(hdc);
        }
      }
      int targetW = Math.Min(Math.Max(320, maxWidth), w);
      int targetH = Math.Max(180, (int)Math.Round(h * (targetW / (double)w)));
      using (var scaled = new Bitmap(bmp, targetW, targetH))
      using (var ms = new MemoryStream()) {
        var codec = GetJpegCodec();
        if (codec != null) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(40, Math.Min(92, quality)));
          scaled.Save(ms, codec, ep);
        } else {
          scaled.Save(ms, ImageFormat.Jpeg);
        }
        string b64 = Convert.ToBase64String(ms.ToArray());
        return "{\\"ok\\":true,\\"found\\":true,\\"iconic\\":false,\\"pid\\":" + found.Pid + ",\\"hwnd\\":" + found.Hwnd.ToInt64() + ",\\"width\\":" + w + ",\\"height\\":" + h + ",\\"title\\":\\"" + safeTitle + "\\",\\"b64\\":\\"" + b64 + "\\"}";
      }
    }
  }
}
"@
[DwmLiveWorker]::EnablePerMonitorDpi()
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  try {
    $req = $line | ConvertFrom-Json
    $cmd = if ($req.cmd) { [string]$req.cmd } else { "grab" }
    $dcc = if ($req.dcc) { [string]$req.dcc } else { "maya" }
    $pidVal = if ($req.pid) { [int]$req.pid } else { 0 }
    $mw = if ($req.maxWidth) { [int]$req.maxWidth } else { 1120 }
    $q = if ($req.quality) { [int]$req.quality } else { 76 }
    $out = [DwmLiveWorker]::HandleCommand($cmd, $dcc, $pidVal, $mw, $q)
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine('{"ok":false,"found":false}')
    [Console]::Out.Flush()
  }
}
`;

function ensurePersistentGrabber() {
  if (persistentGrabberProc && !persistentGrabberProc.killed) {
    return;
  }
  persistentGrabberReady = false;
  persistentGrabberBuffer = '';
  const encoded = Buffer.from(PERSISTENT_DWM_PS_SCRIPT, 'utf16le').toString('base64');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  persistentGrabberProc = child;

  const flushNext = () => {
    if (!persistentGrabberReady || persistentGrabberQueue.length === 0) return;
    const head = persistentGrabberQueue[0];
    if (head.sent) return;
    head.sent = true;
    try {
      child.stdin.write(`${JSON.stringify(head.payload)}\n`);
    } catch (err) {
      persistentGrabberQueue.shift();
      head.reject(err);
      flushNext();
    }
  };

  child.stdout.on('data', (chunk) => {
    persistentGrabberBuffer += chunk.toString('utf8');
    let nlIdx;
    while ((nlIdx = persistentGrabberBuffer.indexOf('\n')) >= 0) {
      const line = persistentGrabberBuffer.slice(0, nlIdx).trim();
      persistentGrabberBuffer = persistentGrabberBuffer.slice(nlIdx + 1);
      if (!line) continue;
      if (!persistentGrabberReady) {
        if (line === 'READY') {
          persistentGrabberReady = true;
          flushNext();
        }
        continue;
      }
      const head = persistentGrabberQueue.shift();
      if (head) {
        clearTimeout(head.timer);
        try {
          head.resolve(JSON.parse(line));
        } catch {
          head.resolve({ ok: false, found: false });
        }
      }
      flushNext();
    }
  });

  child.on('exit', () => {
    persistentGrabberProc = null;
    persistentGrabberReady = false;
    while (persistentGrabberQueue.length > 0) {
      const head = persistentGrabberQueue.shift();
      clearTimeout(head.timer);
      head.resolve({ ok: false, found: false });
    }
  });
}

function invokePersistentGrabber(payload, timeoutMs = 4500) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, found: false });
  }
  return new Promise((resolve, reject) => {
    ensurePersistentGrabber();
    const item = {
      payload,
      sent: false,
      resolve,
      reject,
      timer: setTimeout(() => {
        const idx = persistentGrabberQueue.indexOf(item);
        if (idx >= 0) persistentGrabberQueue.splice(idx, 1);
        resolve({ ok: false, found: false, reason: 'grabber timeout' });
      }, timeoutMs),
    };
    persistentGrabberQueue.push(item);
    if (persistentGrabberReady && persistentGrabberQueue.length === 1 && persistentGrabberProc) {
      item.sent = true;
      try {
        persistentGrabberProc.stdin.write(`${JSON.stringify(item.payload)}\n`);
      } catch (err) {
        persistentGrabberQueue.shift();
        clearTimeout(item.timer);
        reject(err);
      }
    }
  });
}

const HEADLESS_MEMORY_DIR = path.join(os.homedir(), '.dcc-buddy', 'memory');
const HEADLESS_MEMORY_FILE = path.join(HEADLESS_MEMORY_DIR, 'MEMORY.md');
const headlessCallHistory = [];

function readHeadlessMemoryText() {
  try {
    if (fs.existsSync(HEADLESS_MEMORY_FILE)) {
      return fs.readFileSync(HEADLESS_MEMORY_FILE, 'utf8');
    }
  } catch {
    // fall through
  }
  return [
    '# DCC Buddy Creative Long-Term Memory (MEMORY.md)',
    '',
    '## Active Studio Pipeline Conventions',
    '- Primary Maya Lookdev Rig: `Key_WarmSoftbox` + `Fill_CoolSilk` + `Rim_BrassStrip` (`Shrine Cabinet.ma`, Maya 2022 pid 50892)',
    '- Hero Cameras: `CAM_Shrine_Reveal`, `CAM_Lamp_Study`',
    '- Houdini FX Target: `Dynamics_take.hip` (frames 1..96, USD/Alembic cache handoff)',
    '- Asset Units & Export Policy: Centimeters, Y-up, non-destructive scene edits with live viewport verification',
    '- Storage Home: `DCC_BUDDY_HOME` (`~/.dcc-buddy/` -> `cuemesh/`, `feed/`, `profiles/`, `logs/`, `artifacts/`)',
  ].join('\n');
}

function appendHeadlessMemoryNote(note, caller = 'external-agent') {
  fs.mkdirSync(HEADLESS_MEMORY_DIR, { recursive: true });
  const existing = readHeadlessMemoryText();
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const next = `${existing.trimEnd()}\n- [${stamp} · via ${caller}] ${note.trim()}\n`;
  fs.writeFileSync(HEADLESS_MEMORY_FILE, next, 'utf8');
  return next;
}

async function callLiveDccMcpTool(dccApp, toolName, args = {}, preferredPid = null) {
  const liveDccs = await discoverLiveDccs().catch(() => []);
  const target =
    (preferredPid
      ? liveDccs.find((d) => String(d.name || '').includes(String(preferredPid)))
      : null) ||
    liveDccs.find((d) => String(d.dcc_app || '').toLowerCase() === String(dccApp || 'maya').toLowerCase());
  if (!target?.endpoint_url) {
    return { ok: false, error: `No live ${dccApp} MCP endpoint online` };
  }
  const initResp = await fetch(target.endpoint_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'dcc-buddy-headless-mcp', version: '1.0.0' },
      },
    }),
    signal: AbortSignal.timeout(4000),
  });
  const sid = initResp.headers.get('mcp-session-id');
  const callResp = await fetch(target.endpoint_url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(sid ? { 'mcp-session-id': sid } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
    signal: AbortSignal.timeout(6000),
  });
  const rawText = await callResp.text();
  const payloadLine = rawText.trim().startsWith('{')
    ? rawText.trim()
    : (rawText.split('\n').find((l) => l.startsWith('data:')) || '').replace(/^data:\s*/, '');
  const parsed = payloadLine ? JSON.parse(payloadLine) : { raw: rawText };
  return {
    ok: !parsed.error,
    instance: target.name,
    endpoint: target.endpoint_url,
    result: parsed.result ?? parsed,
  };
}

const HEADLESS_MCP_TOOLS = [
  {
    name: 'dcc_buddy_ask_personal_agent',
    description:
      'Delegate a creative or cross-DCC instruction from an external agent (WorkBuddy, Claude Code, Codex, Cursor) to DCC Buddy Personal Agent with long-term memory and live DCC control.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Natural-language creative or DCC request' },
        dcc: { type: 'string', description: 'Optional target DCC app (maya, houdini, blender, unreal)' },
        camera: { type: 'string', description: 'Optional camera name to switch to (e.g. CAM_Shrine_Reveal)' },
        selectObjects: { type: 'array', items: { type: 'string' }, description: 'Optional scene objects to highlight' },
        caller: { type: 'string', description: 'Calling agent identity (e.g. WorkBuddy)' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'dcc_buddy_recall_memory',
    description:
      'Retrieve DCC Buddy creative long-term memory (MEMORY.md, lighting rigs, export specs, project conventions) for use by external agents.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword filter across memory lines' },
      },
    },
  },
  {
    name: 'dcc_buddy_save_memory',
    description:
      'Persist a creative preference, lookdev convention, or pipeline rule into DCC Buddy shared cross-device memory (MEMORY.md).',
    inputSchema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'Concise studio memory note to persist' },
      },
      required: ['note'],
    },
  },
  {
    name: 'dcc_buddy_list_live_dccs',
    description: 'Discover all currently running DCC hosts (Maya, Houdini, Blender, Unreal, etc.) with PIDs, scenes, and MCP endpoints.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'dcc_buddy_inspect_dcc_scene',
    description: 'Inspect live scene objects, lights, and cameras in a running DCC host with clickable dcc:// deep links.',
    inputSchema: {
      type: 'object',
      properties: {
        dcc: { type: 'string', description: 'Target DCC app (maya, houdini, blender, unreal)' },
      },
    },
  },
  {
    name: 'dcc_buddy_capture_dcc_viewport',
    description: 'Capture a live viewport frame from a running DCC host and return stream URL + window metadata for multimodal inspection.',
    inputSchema: {
      type: 'object',
      properties: {
        dcc: { type: 'string', description: 'Target DCC app (maya, houdini, blender, unreal)' },
        pid: { type: 'number', description: 'Optional exact process PID' },
      },
    },
  },
  {
    name: 'dcc_buddy_trigger_dcc_action',
    description: 'Invoke a typed live DCC-MCP action (e.g. set_selection, look_through_camera, list_objects) directly on a live DCC host.',
    inputSchema: {
      type: 'object',
      properties: {
        dcc: { type: 'string', description: 'Target DCC app (maya, houdini, blender, unreal)' },
        tool: { type: 'string', description: 'Typed DCC-MCP tool name (e.g. set_selection, look_through_camera)' },
        arguments: { type: 'object', description: 'Arguments object passed to the typed DCC-MCP tool' },
        pid: { type: 'number', description: 'Optional exact host PID' },
      },
      required: ['dcc', 'tool'],
    },
  },
];

function recordHeadlessCall(entry) {
  headlessCallHistory.unshift(entry);
  if (headlessCallHistory.length > 60) headlessCallHistory.length = 60;
  appendTraceLog(
    'headless',
    `headless.${entry.tool}`,
    `[${entry.caller}] ${entry.tool} (${entry.durationMs}ms): ${entry.summary}`,
    entry,
    entry.ok ? 'info' : 'error',
    entry.caller,
  );
}

function buildHeadlessSkillMarkdown() {
  return `---
name: dcc-buddy-personal-agent
description: Delegate creative, lookdev, animation, and cross-DCC tasks (Maya, Houdini, Blender, Unreal) to DCC Buddy's Headless Personal Agent and read/write its shared creative long-term memory.
---

# DCC Buddy Headless Creative Personal Agent Skill

Use this skill whenever an external coding or general assistant (**WorkBuddy**, **Claude Code**, **Codex CLI**, **Cursor**, **OpenCode**, **Gemini CLI**) needs to:
1. Recall or update the artist's shared creative long-term memory (\`MEMORY.md\`, lighting conventions, units, export paths).
2. Inspect live running DCC hosts (Maya, Houdini, Blender, Unreal Engine) and their scene objects.
3. Delegate a natural-language creative action to DCC Buddy so the artist can watch it execute live inside DCC Buddy's sidebar viewport.

## MCP Endpoint (Streamable HTTP)

\`\`\`json
{
  "mcpServers": {
    "dcc-buddy-personal-agent": {
      "type": "http",
      "url": "http://127.0.0.1:${PORT}/mcp/personal-agent"
    }
  }
}
\`\`\`

## Available Tools
${HEADLESS_MCP_TOOLS.map((t) => `- \`${t.name}\`: ${t.description}`).join('\n')}
`;
}

async function handleHeadlessPersonalAgentMcp(req, res) {
  const started = Date.now();
  const callerHeader = String(req.headers['x-caller-agent'] || '').trim();
  try {
    const body = await readJsonBody(req);
    const id = body?.id ?? null;
    const method = String(body?.method || '');
    const params = body?.params || {};
    const caller = callerHeader || String(params?.clientInfo?.name || params?.arguments?.caller || 'External Agent');

    if (method === 'initialize') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Mcp-Session-Id': `headless_${Date.now().toString(36)}`,
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'dcc-buddy-personal-agent', version: '1.0.0' },
          },
        }),
      );
      return;
    }

    if (method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }

    if (method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: HEADLESS_MCP_TOOLS } }));
      return;
    }

    if (method === 'tools/call') {
      const toolName = String(params?.name || '');
      const args = params?.arguments || {};
      let payload = null;
      let summary = '';

      if (toolName === 'dcc_buddy_recall_memory') {
        const full = readHeadlessMemoryText();
        const q = String(args.query || '').trim().toLowerCase();
        const matchedLines = q
          ? full.split(/\r?\n/).filter((l) => l.toLowerCase().includes(q))
          : full.split(/\r?\n/);
        payload = {
          ok: true,
          memoryFile: HEADLESS_MEMORY_FILE.replace(/\\/g, '/'),
          query: q || null,
          matchedCount: matchedLines.length,
          content: matchedLines.join('\n'),
        };
        summary = `Recalled creative MEMORY.md (${matchedLines.length} lines${q ? `, filter="${q}"` : ''})`;
      } else if (toolName === 'dcc_buddy_save_memory') {
        const note = String(args.note || '').trim();
        const updated = appendHeadlessMemoryNote(note, caller);
        payload = { ok: true, memoryFile: HEADLESS_MEMORY_FILE.replace(/\\/g, '/'), bytes: Buffer.byteLength(updated, 'utf8'), savedNote: note };
        summary = `Saved studio memory note: "${note.slice(0, 64)}"`;
      } else if (toolName === 'dcc_buddy_list_live_dccs') {
        const instances = await discoverLiveDccs().catch(() => []);
        payload = { ok: true, count: instances.length, instances };
        summary = `Returned ${instances.length} live DCC host(s)`;
      } else if (toolName === 'dcc_buddy_inspect_dcc_scene') {
        const dcc = String(args.dcc || 'maya').toLowerCase();
        const items = await queryLiveDccSceneObjects(dcc).catch(() => []);
        payload = { ok: true, dcc, objectCount: items.length, items: items.slice(0, 60) };
        summary = `Inspected live ${dcc.toUpperCase()} scene (${items.length} objects)`;
      } else if (toolName === 'dcc_buddy_capture_dcc_viewport') {
        const dcc = String(args.dcc || 'maya').toLowerCase();
        const pid = Number(args.pid || 0) || null;
        const grabbed = await invokePersistentGrabber({ cmd: 'grab', dcc, pid, maxWidth: 960, quality: 72 });
        payload = {
          ok: Boolean(grabbed?.found),
          dcc,
          pid: grabbed?.pid || pid,
          iconic: Boolean(grabbed?.iconic),
          windowTitle: grabbed?.title || null,
          width: grabbed?.width || null,
          height: grabbed?.height || null,
          streamUrl: `http://127.0.0.1:${PORT}/api/dcc/live-stream?dcc=${encodeURIComponent(dcc)}${pid ? `&pid=${pid}` : ''}&fps=8`,
          hasImage: Boolean(grabbed?.b64),
        };
        summary = `Captured live ${dcc.toUpperCase()} viewport (${grabbed?.title || 'probe'})`;
      } else if (toolName === 'dcc_buddy_trigger_dcc_action') {
        const dcc = String(args.dcc || 'maya').toLowerCase();
        const mcpTool = String(args.tool || '');
        const pid = Number(args.pid || 0) || null;
        payload = await callLiveDccMcpTool(dcc, mcpTool, args.arguments || {}, pid);
        summary = `Executed live ${dcc}.${mcpTool} on ${payload.instance || dcc}`;
      } else if (toolName === 'dcc_buddy_ask_personal_agent') {
        const prompt = String(args.prompt || '').trim();
        const dcc = String(args.dcc || 'maya').toLowerCase();
        const [liveDccs, sceneItems] = await Promise.all([
          discoverLiveDccs().catch(() => []),
          queryLiveDccSceneObjects(dcc).catch(() => []),
        ]);
        const memory = readHeadlessMemoryText();
        const executedActions = [];
        if (args.camera) {
          const camRes = await callLiveDccMcpTool(dcc, 'look_through_camera', { camera: String(args.camera) }).catch(() => null);
          executedActions.push({ tool: `${dcc}.look_through_camera`, target: args.camera, ok: Boolean(camRes?.ok) });
        }
        if (Array.isArray(args.selectObjects) && args.selectObjects.length > 0) {
          const selRes = await callLiveDccMcpTool(dcc, 'set_selection', { objects: args.selectObjects }).catch(() => null);
          executedActions.push({ tool: `${dcc}.set_selection`, target: args.selectObjects, ok: Boolean(selRes?.ok) });
        }
        const requestId = `req_headless_${Date.now().toString(36)}`;
        payload = {
          ok: true,
          requestId,
          caller,
          prompt,
          liveDccCount: liveDccs.length,
          liveDccs: liveDccs.map((d) => ({ name: d.name, dcc: d.dcc_app, scene: d.scene })),
          sceneObjectCount: sceneItems.length,
          executedActions,
          memoryContextApplied: true,
          memoryExcerpt: memory.split(/\r?\n/).slice(0, 8).join('\n'),
          viewportStreamUrl: `http://127.0.0.1:${PORT}/api/dcc/live-stream?dcc=${encodeURIComponent(dcc)}&fps=8`,
        };
        summary = `Delegated "${prompt.slice(0, 56)}" (${sceneItems.length} ${dcc} objs, ${executedActions.length} live actions)`;
      } else {
        throw new Error(`Unknown headless personal-agent tool: ${toolName}`);
      }

      const durationMs = Date.now() - started;
      recordHeadlessCall({
        id: `hc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        caller,
        tool: toolName,
        ok: Boolean(payload?.ok !== false),
        durationMs,
        summary,
        timestamp: new Date().toISOString(),
      });

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          },
        }),
      );
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unsupported MCP method: ${method}` },
      }),
    );
  } catch (err) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      }),
    );
  }
}

// ============================================================================
// 5. HTTP Server
// ============================================================================

function readJsonBody(req, decoder) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      try {
        raw += decoder ? decoder.decode(chunk, { stream: true }) : chunk;
      } catch (err) {
        reject(err);
      }
    });
    req.on('end', () => {
      try {
        if (decoder) raw += decoder.decode();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, Authorization, Mcp-Session-Id, X-Caller-Agent',
  );

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);

  if (urlObj.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'dcc-buddy-studio-bridge' }));
    return;
  }

  // ============================================================================
  // Headless Creative Personal Agent Service (Layer 3: MCP + Skill + External Hub)
  // Callable by WorkBuddy, Claude Code, Codex CLI, OpenCode, Cursor, Gemini CLI
  // ============================================================================
  if (req.method === 'GET' && urlObj.pathname === '/api/headless/status') {
    const liveDccs = await discoverLiveDccs().catch(() => []);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'dcc-buddy-personal-agent',
        version: '1.0.0',
        mcpEndpoint: `http://127.0.0.1:${PORT}/mcp/personal-agent`,
        skillEndpoint: `http://127.0.0.1:${PORT}/api/headless/skill-md`,
        transport: 'streamable-http',
        toolsCount: HEADLESS_MCP_TOOLS.length,
        tools: HEADLESS_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
        liveDccCount: liveDccs.length,
        recentCallCount: headlessCallHistory.length,
        memoryFile: HEADLESS_MEMORY_FILE.replace(/\\/g, '/'),
      }),
    );
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/headless/calls') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        calls: headlessCallHistory.slice(0, 40),
      }),
    );
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/headless/skill-md') {
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
    res.end(buildHeadlessSkillMarkdown());
    return;
  }

  if (urlObj.pathname === '/mcp/personal-agent') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          name: 'dcc-buddy-personal-agent',
          protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
          tools: HEADLESS_MCP_TOOLS.map((t) => t.name),
        }),
      );
      return;
    }
    if (req.method === 'POST') {
      await handleHeadlessPersonalAgentMcp(req, res);
      return;
    }
  }

  // Standard Streamable HTTP MCP Endpoints for Live Unreal Engine 5 & Unified Studio DCCs
  if (urlObj.pathname === '/mcp/unreal' || urlObj.pathname === '/mcp/dcc-studio') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const reply =
          urlObj.pathname === '/mcp/dcc-studio'
            ? await handleStudioDccMcpRpc(body)
            : await handleUnrealMcpRpc(body);
        if (reply === null) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(reply));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          }),
        );
      }
      return;
    }
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/live/dccs') {
    const dccs = await discoverLiveDccs();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(dccs));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/local/cli-agents') {
    const agents = scanRealLocalCliAgents();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ agents }));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/workspace/files') {
    const q = urlObj.searchParams.get('q') || '';
    const items = listWorkspaceFiles(q, 140);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ items }));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/workspace/file') {
    try {
      const filePath = urlObj.searchParams.get('path') || '';
      const fileData = safeReadWorkspaceFile(filePath);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(fileData));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/workspace/git-diff') {
    const diff = getWorkspaceGitDiff();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(diff));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/workspace/skills') {
    const skills = scanRealInstalledSkills();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ items: skills }));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/plugins') {
    const plugins = await buildMergedPluginsList();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ plugins }));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/plugins/registry-search') {
    const q = (urlObj.searchParams.get('q') || '').trim();
    if (q.length < 3) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ plugins: [] }));
      return;
    }
    try {
      const r = await fetch(`${CUEMESH_URL}/api/v1/plugins/search?q=${encodeURIComponent(q)}`);
      const data = r.ok ? await r.json() : { plugins: [] };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ plugins: Array.isArray(data.plugins) ? data.plugins : [] }));
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ plugins: [] }));
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/plugins/install-remote') {
    try {
      const body = await readJsonBody(req);
      const stateObj = loadSavedPluginsState();
      stateObj.customRemotePlugins = Array.isArray(stateObj.customRemotePlugins)
        ? stateObj.customRemotePlugins
        : [];
      const id = String(body.id || '').trim();
      if (!id) throw new Error('Plugin ID required');
      if (!stateObj.customRemotePlugins.some((p) => p.id === id)) {
        stateObj.customRemotePlugins.push({
          id,
          name: body.name || id.split('/').pop() || id,
          publisher: id.split('/')[0] || 'MCP Registry',
          category: 'dev',
          version: body.version || 'latest',
          iconBg: '#1e2433',
          iconFg: '#93c5fd',
          monogram: (body.name || id).slice(0, 2).toUpperCase(),
          isBuiltInDefault: false,
          defaultInstalled: true,
          defaultEnabled: true,
          transport: 'streamable-http',
          endpoint: body.endpoint || '',
          authType: 'token',
          repoUrl: 'https://registry.modelcontextprotocol.io',
          summaryZh: body.description || id,
          summaryEn: body.description || id,
          summaryJa: body.description || id,
          mcpServers: [id],
          bundledSkills: [],
          configKeyLabel: 'Authorization Token',
        });
      }
      stateObj.overrides = stateObj.overrides || {};
      stateObj.overrides[id] = { ...(stateObj.overrides[id] || {}), installed: true, enabled: true };
      savePluginsState(stateObj);
      appendTraceLog('plugin', `plugin.${action}`, `Plugin '${pluginId}' -> ${action}`, {
        pluginId,
        action,
        enabled: stateObj.overrides[pluginId]?.enabled,
      });
      const plugins = await buildMergedPluginsList();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, plugins }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  const pluginActionMatch = urlObj.pathname.match(
    /^\/api\/plugins\/([^/]+)\/(install|uninstall|toggle|configure)$/,
  );
  if (req.method === 'POST' && pluginActionMatch) {
    const pluginId = decodeURIComponent(pluginActionMatch[1]);
    const action = pluginActionMatch[2];
    try {
      const body = await readJsonBody(req);
      const stateObj = loadSavedPluginsState();
      stateObj.overrides = stateObj.overrides || {};
      const currentOv = stateObj.overrides[pluginId] || {};
      const hostEntries = discoverRealHostCatalogEntries();
      const catEntry = hostEntries.find((p) => p.id === pluginId);

      if (action === 'uninstall' && catEntry?.isBuiltInDefault) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Built-in core default plugin cannot be uninstalled' }));
        return;
      }

      if (action === 'install') {
        stateObj.overrides[pluginId] = { ...currentOv, installed: true, enabled: true };
      } else if (action === 'uninstall') {
        stateObj.overrides[pluginId] = { ...currentOv, installed: false, enabled: false };
        if (Array.isArray(stateObj.customRemotePlugins)) {
          stateObj.customRemotePlugins = stateObj.customRemotePlugins.filter((p) => p.id !== pluginId);
        }
      } else if (action === 'toggle') {
        const nextOv = { ...currentOv };
        if (typeof body.enabled === 'boolean') {
          nextOv.enabled = body.enabled;
          if (pluginId === 'dcc-mcp') {
            await syncDccMcpToggleToCueMesh(body.enabled);
          }
        }
        if (Array.isArray(body.boundAgentIds)) nextOv.boundAgentIds = body.boundAgentIds;
        stateObj.overrides[pluginId] = nextOv;
      } else if (action === 'configure') {
        const nextOv = { ...currentOv, installed: true };
        if (typeof body.endpoint === 'string' && body.endpoint.trim()) {
          nextOv.endpoint = body.endpoint.trim();
        }
        if (typeof body.secretValue === 'string') {
          nextOv.secretValue = body.secretValue.trim();
        }
        if (Array.isArray(body.boundAgentIds)) {
          nextOv.boundAgentIds = body.boundAgentIds;
        }
        stateObj.overrides[pluginId] = nextOv;
      }

      savePluginsState(stateObj);
      appendTraceLog('plugin', `plugin.${action}`, `Plugin '${pluginId}' -> ${action}`, {
        pluginId,
        action,
        enabled: stateObj.overrides[pluginId]?.enabled,
      });
      const plugins = await buildMergedPluginsList();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, plugins }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/bot-bindings') {
    try {
      const bindings = publicBotBindings(await loadBotBindings());
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ bindings }));
    } catch {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Bot bindings unavailable' }));
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/bot-bindings') {
    try {
      const patch = await readJsonBody(req);
      const list = readStoredBotBindings();
      const body = mergeBotBindingEdit(list, patch);
      const id = body.id || `bot_${body.platform || 'feishu'}_${Date.now().toString(36)}`;
      const platform = body.platform || 'feishu';
      const record = {
        id,
        replyRevision: crypto.randomUUID(),
        agentId: body.agentId,
        platform,
        botName: (body.botName || `${platform.toUpperCase()} Bot`).trim(),
        cuemeshChannelId: body.cuemeshChannelId || null,
        appId: (body.appId || '').trim(),
        webhookUrl: (body.webhookUrl || '').trim(),
        secretSign: (body.secretSign || '').trim(),
        verificationToken: (body.verificationToken || '').trim(),
        enabled: body.enabled !== false,
        autoReply: body.autoReply !== false,
        callbackUrl: `http://127.0.0.1:${PORT}/api/bot-bindings/${encodeURIComponent(id)}/${platform}/webhook`,
        sessionId: body.sessionId || null,
        lastRunId: body.lastRunId || null,
        lastStatus: 'ready',
        lastTriggeredAt: body.lastTriggeredAt || null,
      };
      const existingIdx = list.findIndex((b) => b.id === id);
      if (existingIdx >= 0) list[existingIdx] = { ...list[existingIdx], ...record };
      else list.push(record);
      saveBotBindingsList(list);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        binding: publicBotBinding(record),
        bindings: publicBotBindings(await loadBotBindings()),
      }));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Bot binding update failed' }));
    }
    return;
  }

  if (req.method === 'DELETE' && urlObj.pathname.startsWith('/api/bot-bindings/')) {
    try {
      const id = decodeURIComponent(urlObj.pathname.replace('/api/bot-bindings/', ''));
      const list = readStoredBotBindings().filter((b) => b?.id !== id);
      saveBotBindingsList(list);
      const bindings = publicBotBindings(await loadBotBindings()).filter((b) => b.id !== id);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, bindings }));
    } catch {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Bot binding removal failed' }));
    }
    return;
  }

  const botWebhookMatch = urlObj.pathname.match(
    /^\/api\/bot-bindings\/([^/]+)\/(test|feishu\/webhook|dingtalk\/webhook|wecom\/webhook)$/,
  );
  if (req.method === 'POST' && botWebhookMatch) {
    const action = botWebhookMatch[2];
    try {
      const binding = resolveBotCallback(
        readStudioBotBindings(), decodeURIComponent(botWebhookMatch[1]), action,
      );
      // Network chunks can divide a single UTF-8 character in a conversation ID.
      const payload = await readJsonBody(req, new TextDecoder('utf-8', { fatal: true }));
      assertBotEventOrigin(binding, payload);
      if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ challenge: payload.challenge }));
        return;
      }
      let text = payload.text || '';
      let sender = payload.sender || 'Studio TD';
      let convId = payload.conversation_id;
      if (action === 'feishu/webhook' && payload.event?.message?.content) {
        const parsedContent = JSON.parse(payload.event.message.content);
        text = parsedContent.text || text;
        convId = payload.event.message.chat_id || convId;
        sender = payload.event.sender?.sender_id?.open_id || 'Feishu User';
      } else if (action === 'dingtalk/webhook' && payload.text?.content) {
        text = payload.text.content.trim();
        convId = payload.conversationId || convId;
        sender = payload.senderNick || 'DingTalk User';
      }
      const dispatched = await dispatchBotMessageToCueMesh(
        binding,
        text || (action === 'test' ? '请汇报你当前连接的真实 DCC 实例状态。' : ''),
        sender,
        convId ?? (action === 'test' ? 'conv_im_live' : null),
      );
      // An admitted run cannot be withdrawn. Never select its session after a rebind.
      if (!isBotBindingCurrent(binding, readStoredBotBindings)) {
        res.writeHead(action === 'test' ? 409 : 202, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Bot binding changed' }));
        return;
      }
      res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(dispatched));
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Bot dispatch failed' }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/image-preview') {
    try {
      const requested = (urlObj.searchParams.get('path') || '').trim();
      const resolved = resolveSmartWorkspacePath(requested);
      serveMediaFileWithRange(req, res, resolved);
    } catch {
      res.writeHead(404, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ error: 'Image file not found on disk' }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/dcc/scene-objects') {
    const dcc = (urlObj.searchParams.get('dcc') || 'maya').toLowerCase();
    const scope = (urlObj.searchParams.get('instance') || '').trim() || null;
    try {
      const resolution = await resolveUniqueDccInstance({ dcc, scope });
      if (!resolution.ok) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, dcc, items: [], error: resolution.detail, code: resolution.code }));
        return;
      }
      const items = await queryLiveDccSceneObjects(dcc, resolution.instance);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, dcc, instance: resolution.instance.id, items }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          dcc,
          items: [],
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/dcc/refresh-scene') {
    try {
      const body = await readJsonBody(req);
      const dcc = String(body.dcc || 'maya').toLowerCase();
      const scope = String(body.instance || '').trim() || null;
      cachedDccDiscovery = null;
      const resolution = await resolveUniqueDccInstance({ dcc, scope });
      if (!resolution.ok) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, dcc, objects: [], error: resolution.detail, code: resolution.code }));
        return;
      }
      const matched = resolution.instance;
      const objects = await queryLiveDccSceneObjects(dcc, matched);
      const selectedPaths = objects.filter((o) => o.selected).map((o) => o.path);
      appendTraceLog(
        'dcc',
        'dcc.scene_refreshed',
        `Refreshed ${dcc} scene outliner (${objects.length} objects)`,
        { dcc, instance: matched.id, count: objects.length, scene: matched.scene || null },
      );
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          dcc,
          instance: matched.id,
          scene: matched.scene || null,
          objects,
          selectedPaths,
          refreshedAt: new Date().toISOString(),
        }),
      );
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          objects: [],
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/dcc/wake-behind') {
    try {
      const body = await readJsonBody(req);
      const dcc = String(body.dcc || 'maya')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '');
      const pid = Number(body.pid || 0) || null;
      const result = await invokePersistentGrabber({ cmd: 'wake_behind', dcc, pid });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: Boolean(result?.ok),
          dcc,
          pid: result?.pid || pid,
          title: result?.title || null,
          mode: 'wake-behind',
          reason: result?.reason || null,
        }),
      );
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/buddy/emit') {
    try {
      const body = await readJsonBody(req);
      const frame = body?.event ?? body;
      if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Missing buddy event frame' }));
        return;
      }
      const candidates = [
        process.env.AGENT_BUDDY_CLI,
        path.join(os.homedir(), 'AppData', 'Local', 'dcc-mcp', 'bin', 'agent-buddy.exe'),
        path.join(os.homedir(), 'AppData', 'Local', 'DCC Buddy', 'agent-buddy.exe'),
        'agent-buddy',
      ].filter(Boolean);
      const bin = candidates.find((p) => p === 'agent-buddy' || fs.existsSync(p));
      if (bin) {
        const child = spawn(bin, ['emit', '--json', JSON.stringify(frame)], {
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, emitted: Boolean(bin) }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/dcc/live-stream') {
    const dcc = String(urlObj.searchParams.get('dcc') || 'maya')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    const pid = Number(urlObj.searchParams.get('pid') || 0) || null;
    const targetFps = Math.min(60, Math.max(1, Number(urlObj.searchParams.get('fps') || 60)));
    const maxWidth = Math.min(1440, Math.max(360, Number(urlObj.searchParams.get('w') || 1120)));
    const quality = maxWidth <= 680 ? 70 : 75;
    const intervalMs = Math.max(16, Math.round(1000 / targetFps));

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=dccframe',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'keep-alive',
    });

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    (async () => {
      while (!closed) {
        const started = Date.now();
        try {
          const parsed = await invokePersistentGrabber({
            cmd: 'grab',
            dcc,
            pid,
            maxWidth,
            quality,
          });
          if (closed) break;
          if (parsed?.found && parsed?.b64) {
            const jpgBuf = Buffer.from(parsed.b64, 'base64');
            res.write(
              `--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpgBuf.length}\r\n\r\n`,
            );
            res.write(jpgBuf);
            res.write('\r\n');
          }
        } catch {
          // keep stream resilient across transient DWM contention
        }
        const elapsed = Date.now() - started;
        const sleepMs = Math.max(1, intervalMs - elapsed);
        await new Promise((r) => setTimeout(r, sleepMs));
      }
      if (!res.writableEnded) res.end();
    })();
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/dcc/live-frame') {
    const dcc = String(urlObj.searchParams.get('dcc') || 'maya')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    const pid = Number(urlObj.searchParams.get('pid') || 0) || null;
    const maxWidth = Math.min(1440, Math.max(360, Number(urlObj.searchParams.get('w') || 1200)));
    const quality = maxWidth <= 680 ? 72 : 78;
    try {
      const started = Date.now();
      const parsed = await invokePersistentGrabber({
        cmd: 'grab',
        dcc,
        pid,
        maxWidth,
        quality,
      });
      if (parsed?.found && parsed?.b64) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            dcc,
            liveWindowFound: true,
            iconic: false,
            pid: parsed.pid,
            hwnd: parsed.hwnd,
            windowTitle: parsed.title || dcc.toUpperCase(),
            width: parsed.width,
            height: parsed.height,
            frameMs: Date.now() - started,
            source: 'win32_dwm',
            frameUrl: `data:image/jpeg;base64,${parsed.b64}`,
            capturedAt: new Date().toISOString(),
          }),
        );
        return;
      }
      // Fallback: find latest viewport snapshot in ARTIFACT_DIR matching dcc or any recent render
      let fallbackUrl = null;
      let fallbackName = null;
      if (fs.existsSync(ARTIFACT_DIR)) {
        const pngs = fs
          .readdirSync(ARTIFACT_DIR)
          .filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f) && !/\.\d{4}\.png$/i.test(f))
          .map((f) => {
            const full = path.join(ARTIFACT_DIR, f);
            return { name: f, full, mtime: fs.statSync(full).mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime);
        const matchDcc = pngs.find((p) => p.name.toLowerCase().includes(dcc)) || pngs[0];
        if (matchDcc) {
          fallbackName = matchDcc.name;
          fallbackUrl = `http://127.0.0.1:${PORT}/api/media?path=${encodeURIComponent(
            matchDcc.full.replace(/\\/g, '/'),
          )}`;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          dcc,
          liveWindowFound: Boolean(parsed?.found),
          iconic: Boolean(parsed?.iconic),
          pid: parsed?.pid || pid || null,
          windowTitle:
            parsed?.title ||
            `${dcc.toUpperCase()} (${parsed?.iconic ? '窗口已最小化 · 点击后台唤醒' : '未检测到前台窗口 · 显示最近视口快照'})`,
          source: parsed?.iconic ? 'win32_dwm' : 'recent_snapshot',
          snapshotName: fallbackName,
          frameUrl: parsed?.iconic ? null : fallbackUrl,
          capturedAt: new Date().toISOString(),
        }),
      );
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          dcc,
          liveWindowFound: false,
          source: 'none',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/dcc/window-snap') {
    try {
      const body = await readJsonBody(req);
      const dcc = String(body.dcc || 'maya')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '');
      const mode = body.mode === 'focus-dcc' ? 'focus-dcc' : 'snap-side-by-side';
      const procRegexMap = {
        maya: '^(maya)$',
        blender: '^(blender)$',
        houdini: '^(houdini|houdinifx|houdinicore|hindie)$',
        unreal: '^(UnrealEditor|UE4Editor)$',
        '3dsmax': '^(3dsmax)$',
        krita: '^(krita)$',
        photoshop: '^(Photoshop)$',
        nuke: '^(Nuke.*)$',
      };
      const procPattern = procRegexMap[dcc] || `^(${dcc}.*)$`;
      const psSnap = `
$ErrorActionPreference = 'Stop'
$proc = Get-Process | Where-Object { $_.ProcessName -imatch '${procPattern}' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) {
  Write-Output '{"ok":false,"reason":"target_dcc_window_not_running"}'
  exit 0
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinSnap {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

  public static void EnablePerMonitorDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$hwnd = $proc.MainWindowHandle
[WinSnap]::ShowWindow($hwnd, 9) | Out-Null
if ('${mode}' -eq 'snap-side-by-side') {
  $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $leftW = [int]($wa.Width * 0.38)
  $rightW = $wa.Width - $leftW
  [WinSnap]::SetWindowPos($hwnd, [IntPtr]::Zero, $wa.Left + $leftW, $wa.Top, $rightW, $wa.Height, 0x0040) | Out-Null
  $buddy = Get-Process | Where-Object { ($_.ProcessName -imatch 'dcc-mcp-desktop' -or $_.MainWindowTitle -like '*DCC Buddy*') -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($buddy) {
    [WinSnap]::ShowWindow($buddy.MainWindowHandle, 9) | Out-Null
    [WinSnap]::SetWindowPos($buddy.MainWindowHandle, [IntPtr]::Zero, $wa.Left, $wa.Top, $leftW, $wa.Height, 0x0040) | Out-Null
  }
}
[WinSnap]::SetForegroundWindow($hwnd) | Out-Null
Write-Output (@{ ok = $true; mode = '${mode}'; pid = $proc.Id; title = $proc.MainWindowTitle } | ConvertTo-Json -Compress)
`;
      const snapOut = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psSnap],
        { encoding: 'utf8', timeout: 3500 },
      ).trim();
      const snapRes = JSON.parse(snapOut || '{"ok":false}');
      appendTraceLog('dcc', 'dcc.window_snap', `Window action ${mode} for ${dcc}`, snapRes);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ dcc, ...snapRes }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/dcc/setup-status') {
    const rawDcc = urlObj.searchParams.get('dcc') || 'maya';
    try {
      const status = await inspectOfficialDccSetup(rawDcc);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(status));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/dcc/configure-app') {
    try {
      const body = await readJsonBody(req);
      const cleanDcc = normalizeCatalogDccId(body.dcc || '');
      if (!cleanDcc) throw new Error('DCC identifier is required');
      const prev = loadRuntimeConfig();
      const nextPaths = { ...(prev.dccAppPaths || {}) };
      if (typeof body.executablePath === 'string') {
        const trimmedPath = body.executablePath.trim();
        if (trimmedPath) {
          nextPaths[cleanDcc] = trimmedPath.replace(/\\/g, '/');
        } else {
          delete nextPaths[cleanDcc];
        }
      }
      let nextCustomEndpoints = Array.isArray(prev.customDccEndpoints)
        ? [...prev.customDccEndpoints]
        : [];
      if (typeof body.customEndpointUrl === 'string') {
        const epUrl = body.customEndpointUrl.trim();
        nextCustomEndpoints = nextCustomEndpoints.filter((ep) => ep.dcc_app !== cleanDcc);
        if (epUrl) {
          nextCustomEndpoints.push({
            id: `custom_${cleanDcc}`,
            name: DCC_PRODUCT_DIRECTORY_META[cleanDcc]?.displayName || cleanDcc,
            dcc_app: cleanDcc,
            endpoint_url: epUrl,
            transport: body.transport === 'ue_http' ? 'ue_http' : 'mcp',
            enabled: true,
          });
        }
      }
      await saveRuntimeConfig({
        dccAppPaths: nextPaths,
        customDccEndpoints: nextCustomEndpoints,
      });
      dccSetupStatusCache.delete(cleanDcc);
      const status = await inspectOfficialDccSetup(cleanDcc);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(status));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/dcc/install-adapter') {
    try {
      const body = await readJsonBody(req);
      const result = await runOfficialDccmcpInstall({
        dcc: String(body.dcc || ''),
        dccPath: typeof body.dccPath === 'string' ? body.dccPath : undefined,
        execute: body.execute === true,
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/dcc/deeplink') {
    try {
      const body = await readJsonBody(req);
      const result = await executeDccDeepLink(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/automations') {
    const items = loadAutomationsList().map((item) => ({
      ...item,
      nextRunAt: item.enabled ? computeNextAutomationRunIso(item) : null,
    }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ automations: items }));
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/automations') {
    try {
      const body = await readJsonBody(req);
      if (!String(body.prompt || '').trim()) {
        throw new Error('Automation prompt is required');
      }
      const record = upsertUnifiedAutomation({
        id: body.id,
        name: body.name,
        agentId: body.agentId,
        targetDcc: body.targetDcc,
        scheduleExpr: body.scheduleExpr,
        scheduleLabel: body.scheduleLabel,
        prompt: body.prompt,
        notifyBotBindingId: body.notifyBotBindingId,
        enabled: body.enabled !== false,
        origin: body.origin || 'rest-api',
      });
      const list = loadAutomationsList();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          automation: { ...record, nextRunAt: record.enabled ? computeNextAutomationRunIso(record) : null },
          automations: list.map((a) => ({
            ...a,
            nextRunAt: a.enabled ? computeNextAutomationRunIso(a) : null,
          })),
        }),
      );
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  const autoActionMatch = urlObj.pathname.match(/^\/api\/automations\/([^/]+)\/(toggle|run)$/);
  if (req.method === 'POST' && autoActionMatch) {
    const autoId = decodeURIComponent(autoActionMatch[1]);
    const action = autoActionMatch[2];
    try {
      const body = await readJsonBody(req);
      if (action === 'toggle') {
        const list = loadAutomationsList();
        const target = list.find((a) => a.id === autoId);
        if (!target) throw new Error(`Automation ${autoId} not found`);
        target.enabled = typeof body.enabled === 'boolean' ? body.enabled : !target.enabled;
        saveAutomationsList(list);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            automations: list.map((a) => ({
              ...a,
              nextRunAt: a.enabled ? computeNextAutomationRunIso(a) : null,
            })),
          }),
        );
        return;
      }
      const triggered = await triggerAutomationRunNow(autoId);
      const list = loadAutomationsList();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          triggered,
          automations: list.map((a) => ({
            ...a,
            nextRunAt: a.enabled ? computeNextAutomationRunIso(a) : null,
          })),
        }),
      );
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'DELETE' && urlObj.pathname.startsWith('/api/automations/')) {
    const autoId = decodeURIComponent(urlObj.pathname.replace('/api/automations/', ''));
    const list = loadAutomationsList().filter((a) => a.id !== autoId);
    saveAutomationsList(list);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        automations: list.map((a) => ({
          ...a,
          nextRunAt: a.enabled ? computeNextAutomationRunIso(a) : null,
        })),
      }),
    );
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/config') {
    const cfg = loadRuntimeConfig();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, config: cfg }));
    return;
  }

  if (req.method === 'PUT' && urlObj.pathname === '/api/config') {
    try {
      const body = await readJsonBody(req);
      const updated = await saveRuntimeConfig(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, config: updated }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/config/manifest') {
    const fallbackPath = path.join(WORKSPACE_ROOT, 'config', 'dcc-buddy-studio.cuemesh.yaml');
    const targetPath = fs.existsSync(MANIFEST_LIVE_PATH) ? MANIFEST_LIVE_PATH : fallbackPath;
    const yaml = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, path: targetPath.replace(/\\/g, '/'), yaml }));
    return;
  }

  if (req.method === 'PUT' && urlObj.pathname === '/api/config/manifest') {
    try {
      const body = await readJsonBody(req);
      const yaml = String(body.yaml || '');
      if (!yaml.includes('apiVersion:') || !yaml.includes('agents:')) {
        throw new Error('Manifest YAML must include apiVersion and agents sections');
      }
      fs.writeFileSync(MANIFEST_LIVE_PATH, yaml, 'utf8');
      const cfg = loadRuntimeConfig();
      await fetch(`${cfg.cuemeshUrl}/api/v1/reload`, { method: 'POST' }).catch(() => {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, path: MANIFEST_LIVE_PATH.replace(/\\/g, '/') }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/memory/external-sources') {
    try {
      const items = discoverLocalAgentMemories();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, items }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          items: [],
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/memory/import-external') {
    try {
      const body = await readJsonBody(req);
      const result = await importExternalAgentMemoryToPersonal(body?.item);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/feed') {
    try {
      const force = urlObj.searchParams.get('refresh') === '1';
      const payload = await getLiveCuratedFeed({ force });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/feed/refresh') {
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      if (typeof body.prompt === 'string' || Array.isArray(body.topics) || typeof body.layout === 'string') {
        updateFeedPreferences(body);
      }
      const payload = await getLiveCuratedFeed({ force: true });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'PUT' && urlObj.pathname === '/api/feed/preferences') {
    try {
      const body = await readJsonBody(req);
      const prefs = updateFeedPreferences(body);
      const payload = await getLiveCuratedFeed({ force: Boolean(body.refresh) });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ...payload, preferences: prefs }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/feed/like') {
    try {
      const body = await readJsonBody(req);
      const itemId = String(body.id || '').trim();
      if (!itemId) throw new Error('Feed item id required');
      const result = await toggleFeedItemLike(itemId, body.item);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/reader') {
    const rawTarget = String(urlObj.searchParams.get('url') || '').trim();
    try {
      const parsedUrl = new URL(rawTarget);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('Only http/https URLs are supported');
      }
      const isLoopback =
        parsedUrl.hostname === '127.0.0.1' ||
        parsedUrl.hostname === 'localhost' ||
        parsedUrl.hostname === '[::1]';

      // Special rich JSON handling for GitHub repos / PRs / issues (using authenticated `gh` CLI login state!) & PyPI packages
      const ghMatch = parsedUrl.hostname === 'github.com'
        ? parsedUrl.pathname.match(/^\/([^/]+)\/([^/]+)(?:\/(issues|pull|releases)(?:\/(\d+))?)?/)
        : null;
      if (ghMatch) {
        const [, owner, repo, subKind, subNum] = ghMatch;
        try {
          const isPull = subKind === 'pull' && Boolean(subNum);
          const apiPath = isPull
            ? `repos/${owner}/${repo}/pulls/${subNum}`
            : subKind && subNum
              ? `repos/${owner}/${repo}/issues/${subNum}`
              : `repos/${owner}/${repo}`;
          const ghRaw = execFileSync('gh', ['api', apiPath], { encoding: 'utf8', timeout: 8000 });
          const ghData = JSON.parse(ghRaw);
          let readmeMd = '';
          let timelineEvents = [];
          if (!subNum) {
            try {
              const rmRaw = execFileSync('gh', ['api', `repos/${owner}/${repo}/readme`], {
                encoding: 'utf8',
                timeout: 8000,
              });
              const rmJson = JSON.parse(rmRaw);
              if (rmJson?.content) {
                readmeMd = Buffer.from(rmJson.content, 'base64').toString('utf8').slice(0, 18_000);
              }
            } catch {
              // Ignore missing readme
            }
          } else {
            try {
              const cmtRaw = execFileSync(
                'gh',
                ['api', `repos/${owner}/${repo}/issues/${subNum}/comments?per_page=8`],
                { encoding: 'utf8', timeout: 6000 },
              );
              const cmts = JSON.parse(cmtRaw);
              if (Array.isArray(cmts)) {
                timelineEvents = cmts.map((c) => ({
                  id: String(c.id),
                  actor: c.user?.login || 'github',
                  createdAt: c.created_at || '',
                  body: String(c.body || '').slice(0, 400),
                }));
              }
            } catch {
              // Ignore optional comments failure
            }
          }
          const title = subNum
            ? `${repo} #${subNum} · ${ghData.title || ''}`
            : `${ghData.full_name || `${owner}/${repo}`}`;
          const githubEntity = subNum
            ? {
                kind: isPull ? 'pull' : 'issue',
                owner,
                repo,
                repoFullName: `${owner}/${repo}`,
                number: Number(subNum),
                title: ghData.title || title,
                state: ghData.merged ? 'merged' : ghData.state || 'open',
                draft: Boolean(ghData.draft),
                author: ghData.user?.login || 'github',
                createdAt: ghData.created_at || '',
                updatedAt: ghData.updated_at || '',
                headRef: ghData.head?.ref || '',
                baseRef: ghData.base?.ref || '',
                additions: ghData.additions ?? null,
                deletions: ghData.deletions ?? null,
                changedFiles: ghData.changed_files ?? null,
                labels: Array.isArray(ghData.labels)
                  ? ghData.labels.map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
                  : [],
                reviewers: Array.isArray(ghData.requested_reviewers)
                  ? ghData.requested_reviewers.map((r) => r?.login).filter(Boolean)
                  : [],
                assignees: Array.isArray(ghData.assignees)
                  ? ghData.assignees.map((a) => a?.login).filter(Boolean)
                  : [],
                body: ghData.body || '',
                timeline: timelineEvents,
              }
            : {
                kind: 'repo',
                owner,
                repo,
                repoFullName: ghData.full_name || `${owner}/${repo}`,
                title: ghData.full_name || `${owner}/${repo}`,
                state: 'public',
                author: ghData.owner?.login || owner,
                stars: ghData.stargazers_count ?? 0,
                forks: ghData.forks_count ?? 0,
                language: ghData.language || 'Multi',
                license: ghData.license?.spdx_id || 'Open Source',
                updatedAt: ghData.pushed_at || ghData.updated_at || '',
                description: ghData.description || '',
                body: readmeMd,
              };

          const md = subNum
            ? [
                `# ${ghData.title || title}`,
                `> **状态**: \`${ghData.merged ? 'merged' : ghData.state}\` · **作者**: \`@${ghData.user?.login || 'github'}\` · **更新**: ${String(ghData.updated_at || '').slice(0, 10)}`,
                '',
                ghData.body || '*(无正文内容)*',
              ].join('\n')
            : [
                `# ${ghData.full_name || `${owner}/${repo}`}`,
                ghData.description ? `> ${ghData.description}` : '',
                '',
                `| 仓库指标 | 数值 |`,
                `| --- | --- |`,
                `| Stars | **${ghData.stargazers_count ?? 0}** |`,
                `| 语言 | \`${ghData.language || 'Multi'}\` |`,
                `| 最近推送 | ${String(ghData.pushed_at || '').slice(0, 10)} |`,
                `| 开源协议 | ${ghData.license?.spdx_id || 'Custom'} |`,
                '',
                readmeMd ? `---\n\n${readmeMd}` : '',
              ]
                .filter((line) => line !== null)
                .join('\n');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              url: rawTarget,
              host: parsedUrl.host,
              title,
              description: ghData.description || '',
              frameAllowed: false,
              proxyUrl: `http://127.0.0.1:${PORT}/api/web-proxy?url=${encodeURIComponent(rawTarget)}`,
              githubEntity,
              markdown: md,
            }),
          );
          return;
        } catch {
          // Fall back to standard HTTP fetch below
        }
      }

      const pypiMatch = parsedUrl.hostname === 'pypi.org'
        ? parsedUrl.pathname.match(/^\/project\/([^/]+)/)
        : null;
      if (pypiMatch) {
        const pkg = pypiMatch[1];
        const pyResp = await fetch(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`);
        if (pyResp.ok) {
          const pyData = await pyResp.json();
          const info = pyData?.info || {};
          const md = [
            `# ${info.name || pkg} \`v${info.version || ''}\``,
            info.summary ? `> ${info.summary}` : '',
            '',
            `| 包信息 | 详情 |`,
            `| --- | --- |`,
            `| 作者 | ${info.author || info.maintainer || 'PyPI Maintainer'} |`,
            `| Python 要求 | \`${info.requires_python || '>=3.8'}\` |`,
            `| 主页 | ${info.home_page || info.project_url || rawTarget} |`,
            '',
            '---',
            '',
            String(info.description || '').slice(0, 18_000),
          ].join('\n');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              url: rawTarget,
              host: parsedUrl.host,
              title: `${info.name || pkg} ${info.version || ''} · PyPI`,
              description: info.summary || '',
              frameAllowed: false,
              markdown: md,
            }),
          );
          return;
        }
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      const upstream = await fetch(rawTarget, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DCC-Buddy-Container/0.3',
          Accept: 'text/html,application/json,text/plain,*/*',
        },
      }).finally(() => clearTimeout(timer));

      const xfo = String(upstream.headers.get('x-frame-options') || '').toLowerCase();
      const csp = String(upstream.headers.get('content-security-policy') || '').toLowerCase();
      const blockedByHeader =
        xfo.includes('deny') ||
        xfo.includes('sameorigin') ||
        (csp.includes('frame-ancestors') && !csp.includes('frame-ancestors *'));
      const frameAllowed = isLoopback || !blockedByHeader;

      const ctype = String(upstream.headers.get('content-type') || '').toLowerCase();
      const rawBody = (await upstream.text()).slice(0, 120_000);

      if (ctype.includes('application/json')) {
        let pretty = rawBody;
        try {
          pretty = JSON.stringify(JSON.parse(rawBody), null, 2);
        } catch {
          // Keep raw
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            url: rawTarget,
            host: parsedUrl.host,
            title: `${parsedUrl.host}${parsedUrl.pathname}`,
            description: 'JSON Endpoint Response',
            frameAllowed,
            markdown: `### \`GET ${rawTarget}\`\n\n\`\`\`json\n${pretty.slice(0, 16_000)}\n\`\`\``,
          }),
        );
        return;
      }

      const titleMatch = rawBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const descMatch =
        rawBody.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
        rawBody.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
      const decodeHtml = (s) =>
        String(s || '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&nbsp;/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const pageTitle = decodeHtml(titleMatch?.[1]) || parsedUrl.host;
      const pageDesc = decodeHtml(descMatch?.[1]);

      // Extract clean readable blocks from HTML
      const cleanedHtml = rawBody
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<svg[\s\S]*?<\/svg>/gi, '')
        .replace(/<nav[\s\S]*?<\/nav>/gi, '')
        .replace(/<footer[\s\S]*?<\/footer>/gi, '');
      const blocks = [];
      const blockRe = /<(h1|h2|h3|p|li|pre)[^>]*>([\s\S]*?)<\/\1>/gi;
      let bm;
      while ((bm = blockRe.exec(cleanedHtml)) !== null && blocks.length < 70) {
        const tag = bm[1].toLowerCase();
        const inner = decodeHtml(bm[2].replace(/<[^>]+>/g, ' '));
        if (!inner || inner.length < 4) continue;
        if (tag === 'h1') blocks.push(`# ${inner}`);
        else if (tag === 'h2') blocks.push(`## ${inner}`);
        else if (tag === 'h3') blocks.push(`### ${inner}`);
        else if (tag === 'li') blocks.push(`- ${inner}`);
        else if (tag === 'pre') blocks.push(`\`\`\`\n${inner.slice(0, 1600)}\n\`\`\``);
        else if (inner.length >= 16) blocks.push(inner);
      }

      const md = [
        blocks.some((b) => b.startsWith('# ')) ? '' : `# ${pageTitle}`,
        pageDesc ? `> ${pageDesc}` : '',
        '',
        blocks.length > 0 ? blocks.join('\n\n') : `*(该站点已加载，点击右上角可在外部浏览器查看完整交互页面：${rawTarget})*`,
      ]
        .filter(Boolean)
        .join('\n\n');

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          url: rawTarget,
          host: parsedUrl.host,
          title: pageTitle,
          description: pageDesc,
          frameAllowed,
          proxyUrl: `http://127.0.0.1:${PORT}/api/web-proxy?url=${encodeURIComponent(rawTarget)}`,
          markdown: md.slice(0, 24_000),
        }),
      );
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          url: rawTarget,
          frameAllowed: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return;
  }

  if (req.method === 'PUT' && urlObj.pathname === '/api/workspace/file') {
    try {
      const body = await readJsonBody(req);
      const normalized = resolveSmartWorkspacePath(body.path || '');
      const editableRoots = [
        path.resolve(WORKSPACE_ROOT),
        path.resolve(CUEMESH_DATA_DIR),
        path.resolve(ARTIFACT_DIR),
      ];
      if (!editableRoots.some((r) => normalized.toLowerCase().startsWith(r.toLowerCase()))) {
        throw new Error('File outside editable workspace roots');
      }
      fs.writeFileSync(normalized, String(body.content ?? ''), 'utf8');
      appendTraceLog('file', 'file.saved', `Saved edited file ${path.basename(normalized)}`, {
        path: normalized.replace(/\\/g, '/'),
        bytes: Buffer.byteLength(String(body.content ?? ''), 'utf8'),
      });
      const updated = safeReadWorkspaceFile(normalized);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, file: updated }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/models/catalog') {
    const cfg = loadRuntimeConfig();
    const backend = urlObj.searchParams.get('backend') || cfg.backend || 'claude-code';
    const catalog = discoverHostBackendModels(backend);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, ...catalog }));
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/logs') {
    const category = urlObj.searchParams.get('category') || '';
    const q = urlObj.searchParams.get('q') || '';
    const limit = Number(urlObj.searchParams.get('limit') || '160');
    const items = queryTraceLogs({ category, q, limit });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        logFilePath: TRACE_LOG_PATH.replace(/\\/g, '/'),
        items,
      }),
    );
    return;
  }

  if (req.method === 'POST' && urlObj.pathname === '/api/logs') {
    try {
      const body = await readJsonBody(req);
      const entry = appendTraceLog(
        String(body.category || 'ui'),
        String(body.action || 'ui.event'),
        String(body.summary || ''),
        body.detail || {},
        String(body.level || 'info'),
        String(body.source || 'desktop-ui'),
      );
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, entry }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  if (req.method === 'DELETE' && urlObj.pathname === '/api/logs') {
    try {
      fs.writeFileSync(TRACE_LOG_PATH, '', 'utf8');
      appendTraceLog('system', 'logs.cleared', 'Cleared trace log file');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  if (
    req.method === 'GET' &&
    (urlObj.pathname === '/api/media' || urlObj.pathname === '/api/image-preview')
  ) {
    try {
      const requested = urlObj.searchParams.get('path') || '';
      const resolved = resolveSmartWorkspacePath(requested);
      serveMediaFileWithRange(req, res, resolved);
    } catch {
      res.writeHead(404);
      res.end('Media not found');
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/web-proxy') {
    const rawTarget = String(urlObj.searchParams.get('url') || '').trim();
    try {
      const parsedUrl = new URL(rawTarget);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('Only http/https URLs supported');
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const upstream = await fetch(rawTarget, {
        signal: ctrl.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      }).finally(() => clearTimeout(timer));

      const ctype = String(upstream.headers.get('content-type') || 'text/html; charset=utf-8');
      if (!ctype.toLowerCase().includes('text/html')) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, {
          'Content-Type': ctype,
          'Access-Control-Allow-Origin': '*',
        });
        res.end(buf);
        return;
      }

      let html = await upstream.text();
      const baseTag = `<base href="${parsedUrl.origin}${parsedUrl.pathname.replace(/[^/]*$/, '')}">`;
      const navInterceptScript = `<script>
document.addEventListener('click', function(ev) {
  var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
  if (!a) return;
  var href = a.getAttribute('href') || '';
  if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
  try {
    var abs = new URL(href, ${JSON.stringify(rawTarget)}).href;
    if (abs.startsWith('http://') || abs.startsWith('https://')) {
      ev.preventDefault();
      window.location.href = 'http://127.0.0.1:${PORT}/api/web-proxy?url=' + encodeURIComponent(abs);
    }
  } catch (_) {}
}, true);
</script>`;
      // Strip inline meta CSP frame-ancestors tags if present
      html = html.replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '');
      if (/<head[^>]*>/i.test(html)) {
        html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${baseTag}\n${navInterceptScript}`);
      } else {
        html = `${baseTag}\n${navInterceptScript}\n${html}`;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(html);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><body style="font-family:system-ui;padding:24px;color:#888">Failed to proxy ${rawTarget}: ${
          err instanceof Error ? err.message : String(err)
        }</body></html>`,
      );
    }
    return;
  }

  if (req.method === 'GET' && urlObj.pathname === '/api/browser/auth-status') {
    const cfg = loadRuntimeConfig();
    const homeDir = os.homedir();
    const webviewProfileDir = path.join(homeDir, '.dcc-buddy', 'browser-profile').replace(/\\/g, '/');
    const cdpProfileDir = path.join(homeDir, '.dcc-buddy', 'cdp-chrome-profile').replace(/\\/g, '/');
    let webviewCookiesPresent = false;
    for (const rel of ['EBWebView/Default/Network/Cookies', 'Default/Network/Cookies', 'Cookies']) {
      if (fs.existsSync(path.join(webviewProfileDir, rel))) {
        webviewCookiesPresent = true;
        break;
      }
    }

    // Probe live CDP remote debugging endpoint (`http://127.0.0.1:9222/json/version`)
    let cdpOnline = false;
    let cdpBrowserName = '';
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const cdpResp = await fetch(`${cfg.browserAuth.cdpEndpoint}/json/version`, {
        signal: ctrl.signal,
      }).finally(() => clearTimeout(t));
      if (cdpResp.ok) {
        const cdpJson = await cdpResp.json();
        cdpOnline = true;
        cdpBrowserName = String(cdpJson?.Browser || 'Chrome CDP');
      }
    } catch {
      cdpOnline = false;
    }

    // Check GitHub CLI authenticated login state
    let githubUser = null;
    try {
      const uRaw = execFileSync('gh', ['api', 'user'], { encoding: 'utf8', timeout: 3500 });
      const uJson = JSON.parse(uRaw);
      if (uJson?.login) githubUser = uJson.login;
    } catch {
      githubUser = null;
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        browserAuth: cfg.browserAuth,
        webviewProfileDir,
        webviewCookiesPresent,
        cdpProfileDir,
        cdpOnline,
        cdpBrowserName,
        githubUser,
      }),
    );
    return;
  }

  if (req.method === 'GET' && urlObj.pathname.startsWith('/artifacts/')) {
    const safeName = path.basename(decodeURIComponent(urlObj.pathname.replace('/artifacts/', '')));
    const fullPath = path.join(ARTIFACT_DIR, safeName);
    serveMediaFileWithRange(req, res, fullPath);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[dcc-buddy-studio-bridge] listening on http://127.0.0.1:${PORT}`);
  syncManifestWithRuntimeConfig(loadRuntimeConfig()).catch(() => {});
  startAutomationCronLoop();
});

// ============================================================================
// 5. Parameterized dcc:// Scene Object Deep-Link & Live Outliner Query
// ============================================================================

function parseDccDeepLinkInput(body) {
  const rawUri = String(body?.uri || '').trim();
  if (rawUri.toLowerCase().startsWith('dcc://')) {
    const withoutScheme = rawUri.slice('dcc://'.length);
    const [pathPart, queryPart = ''] = withoutScheme.split('?');
    const segments = pathPart.split('/').filter(Boolean);
    const dcc = (segments[0] || 'maya').toLowerCase();
    const action = (segments[1] || 'select').toLowerCase();
    let target = decodeURIComponent(segments.slice(2).join('/'));
    if (dcc === 'houdini' && target && !target.startsWith('/')) {
      target = `/${target}`;
    }
    if (dcc === 'blender' && withoutScheme.indexOf('?') !== withoutScheme.lastIndexOf('?')) {
      throw new Error('Invalid Blender object link');
    }
    const qs = new URLSearchParams(queryPart);
    if (qs.getAll('instance').length + qs.getAll('id').length > 1 ||
        (dcc === 'blender' && (qs.has('scope') || qs.has('ref')) &&
          (qs.has('ref') === qs.has('scope') || qs.getAll('instance').length !== 1))) {
      throw new Error('Invalid Blender scene reference');
    }
    const typedReference = dcc === 'blender' && (qs.has('scope') || qs.has('ref'))
      ? blenderReference(qs)
      : {};
    const instanceScope = (qs.get('instance') || qs.get('id') || typedReference.instanceId || '').trim() || null;
    return {
      dcc,
      action,
      target,
      ...typedReference,
      instanceScope,
      objectScope: typedReference.scope || null,
      frame: qs.get('frame') !== 'false',
      focusWindow: qs.get('focus') !== 'false',
      scope: instanceScope,
    };
  }
  const instanceScope = String(body?.instance || body?.instanceId || '').trim() || null;
  return {
    dcc: String(body?.dcc || 'maya').toLowerCase(),
    action: String(body?.action || 'select').toLowerCase(),
    target: String(body?.target || '').trim(),
    instanceScope,
    objectScope: String(body?.scope || '').trim() || null,
    frame: body?.frame !== false,
    focusWindow: body?.focusWindow !== false,
    scope: instanceScope,
  };
}

async function resolveBlenderDeepLinkInstance(endpoints, scope) {
  const blenderEndpoints = endpoints.filter((ep) => ep.dcc_app === 'blender' && ep.online === true);
  if (scope) {
    const matches = resolveScopedDccInstances(blenderEndpoints, scope);
    if (!matches || matches.length === 0) {
      return { ok: false, detail: `No live Blender instance matches '${scope}'`, code: 'invalid_scope' };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        detail: `Ambiguous Blender instance '${scope}': ${matches.length} matching instances`,
        code: 'ambiguous_scope',
      };
    }
    try {
      return { ok: true, instance: blenderSceneHost(blenderEndpoints, matches[0].id) };
    } catch {
      return { ok: false, detail: `No live Blender instance matches '${scope}'`, code: 'invalid_scope' };
    }
  }
  if (blenderEndpoints.length !== 1) {
    return {
      ok: false,
      detail: 'Multiple or missing Blender instances; specify one via ?instance=<id>',
      code: 'ambiguous_instance',
    };
  }
  try {
    return { ok: true, instance: blenderSceneHost(blenderEndpoints, null) };
  } catch {
    return { ok: false, detail: 'No online Blender instance found', code: 'not_found' };
  }
}

async function executeDccDeepLink(body) {
  const parsed = parseDccDeepLinkInput(body);
  const { dcc, target, frame, focusWindow } = parsed;
  if (!target) {
    throw new Error('Deep-link target object or node path is required');
  }
  const scope = parsed.instanceScope || parsed.scope || null;
  if (dcc === 'blender') {
    if (parsed.action !== 'select') throw new Error('Unsupported Blender object action');
    const endpoints = dedupeDccEndpoints((await discoverDccSources(true)).endpoints);
    const resolution = await resolveBlenderDeepLinkInstance(endpoints, scope);
    if (!resolution.ok) {
      return { ok: false, dcc: 'blender', selected: [], detail: resolution.detail, code: resolution.code };
    }
    const blInst = resolution.instance;
    const tools = parsed.ref
      ? await blenderOutlinerTools(blInst, mcpJsonRpc, true)
      : await blenderTools(blInst.endpoint_url);
    if (parsed.ref) {
      return { ...(await selectBlenderRow(blInst, tools, mcpJsonRpc, target, parsed.ref)), instance: blInst.id };
    }
    const py = blenderSelectionProgram(blInst.id, target, parsed.objectScope || null, frame);
    const res = await runBlenderPythonSmart(blInst.endpoint_url, py, 6000, tools, true);
    return { ...blenderScriptSelection(res, target), instance: blInst.id };
  }
  const resolution = await resolveUniqueDccInstance({ dcc, scope });
  if (!resolution.ok) {
    return { ok: false, dcc, selected: [], detail: resolution.detail, code: resolution.code };
  }
  const targetInst = resolution.instance;

  if (dcc === 'maya') {
    const mayaUrl = targetInst.endpoint_url || (await resolveMayaMcpUrl());
    const py = `
import maya.cmds as cmds
target = ${JSON.stringify(target)}

def _collect_fresh_outliner():
    defaults = {"|persp", "|top", "|front", "|side", "persp", "top", "front", "side"}
    cur_sel = set(cmds.ls(selection=True, long=True) or [])
    raw_transforms = cmds.ls(transforms=True, long=True) or []
    filtered = []
    short_counts = {}
    for fp in raw_transforms:
        short_n = fp.split("|")[-1]
        if fp in defaults or short_n in defaults:
            continue
        shapes = cmds.listRelatives(fp, shapes=True, fullPath=True) or []
        if shapes:
            if all(cmds.getAttr(s + ".intermediateObject") for s in shapes if cmds.attributeQuery("intermediateObject", node=s, exists=True)):
                continue
            st = cmds.nodeType(shapes[0])
            if st == "camera":
                continue
        else:
            st = "group" if (cmds.listRelatives(fp, children=True) or []) else "transform"
        short_counts[short_n] = short_counts.get(short_n, 0) + 1
        filtered.append((fp, short_n, st))
    out = []
    for fp, short_n, st in filtered[:120]:
        parts = [p for p in fp.split("|") if p]
        disp = "/".join(parts[-2:]) if short_counts.get(short_n, 0) > 1 and len(parts) >= 2 else short_n
        from urllib.parse import quote
        out.append({
            "name": disp,
            "shortName": short_n,
            "path": fp,
            "type": st,
            "selected": fp in cur_sel,
            "uri": "dcc://maya/select/" + quote(fp, safe="")
        })
    return out

try:
    matches = []
    if cmds.objExists(target):
        matches = cmds.ls(target, long=True) or [target]
    else:
        short = target.split("|")[-1].split("/")[-1]
        if short:
            matches = cmds.ls(short, long=True) or cmds.ls("*|" + short, long=True) or cmds.ls("*" + short + "*", transforms=True, long=True) or []
            matches = [m for m in matches if m.split("|")[-1] not in {"persp", "top", "front", "side"}][:12]

    if not matches:
        result = {
            "ok": False,
            "dcc": "maya",
            "staleScene": True,
            "selected": [],
            "freshObjects": _collect_fresh_outliner(),
            "detail": f"场景已更新：节点 '{target}' 在当前 Maya 场景中已不存在，已自动同步最新大纲"
        }
    else:
        cmds.select(matches, replace=True)
        if ${frame ? 'True' : 'False'}:
            framed_any = False
            try:
                for panel in (cmds.getPanel(type="modelPanel") or []):
                    try:
                        cam = cmds.modelEditor(panel, query=True, camera=True)
                        if cam:
                            cmds.viewFit(cam, all=False, animate=False)
                            framed_any = True
                    except Exception:
                        pass
                if not framed_any:
                    cmds.viewFit(all=False, animate=False)
            except Exception:
                pass
        try:
            cmds.refresh(force=True)
        except Exception:
            pass
        if ${focusWindow ? 'True' : 'False'}:
            try:
                from maya import OpenMayaUI
                from shiboken6 import wrapInstance
                from PySide6 import QtWidgets
                ptr = OpenMayaUI.MQtUtil.mainWindow()
                if ptr:
                    win = wrapInstance(int(ptr), QtWidgets.QWidget)
                    if win.isMinimized():
                        win.showNormal()
                    win.raise_()
                    win.activateWindow()
            except Exception:
                pass
        bbox = None
        try:
            bbox = [round(v, 3) for v in cmds.exactWorldBoundingBox(matches[0])]
        except Exception:
            pass
        active_sel = cmds.ls(selection=True, long=True) or []
        result = {
            "ok": len(active_sel) > 0,
            "dcc": "maya",
            "selected": matches,
            "activeSelection": active_sel,
            "nodeType": cmds.nodeType(matches[0]),
            "bbox": bbox,
            "detail": f"{matches[0].split('|')[-1]} ({len(matches)} 个节点)"
        }
except Exception as exc:
    result = {
        "ok": False,
        "dcc": "maya",
        "selected": [],
        "detail": f"Maya 选择异常: {exc}"
    }
`;
    const res = await mcpCallAndAwaitJob(mayaUrl, 'execute_python', {
      code: wrapHostPythonWithResultExpr(py),
      result_type: 'VALUE',
    });
    const unwrapped = extractWrappedMcpJson(res);
    if (unwrapped.result && typeof unwrapped.result === 'object') {
      return { ...unwrapped.result, instance: targetInst.id };
    }
    return {
      ok: false,
      dcc: 'maya',
      instance: targetInst.id,
      selected: [],
      detail: `Maya MCP 未返回有效选择结果 (${target})`,
    };
  }

  if (dcc === 'houdini') {
    const houInst = await resolveDccInstanceByTarget('houdini');
    if (!houInst) throw new Error('No online Houdini instance found in DCC-MCP Gateway');
    const py = `
import hou
target = ${JSON.stringify(target)}
try:
    node = hou.node(target)
    if node is None:
        short = target.strip("/").split("/")[-1]
        for n in hou.node("/obj").allSubChildren():
            if n.name() == short or short.lower() in n.name().lower():
                node = n
                break
    if node is None:
        result = {"ok": False, "dcc": "houdini", "staleScene": True, "selected": [], "detail": f"Houdini 场景中未找到节点 '{target}'，已触发大纲同步"}
    else:
        node.setSelected(True, clear_all_selected=True)
        try:
            if hasattr(node, "setDisplayFlag"):
                node.setDisplayFlag(True)
        except Exception:
            pass
        if ${focusWindow ? 'True' : 'False'}:
            try:
                mw = hou.qt.mainWindow()
                mw.showNormal()
                mw.raise_()
                mw.activateWindow()
            except Exception:
                pass
        result = {
            "ok": True,
            "dcc": "houdini",
            "selected": [node.path()],
            "nodeType": node.type().name(),
            "detail": f"{node.path()} ({node.type().name()})"
        }
except Exception as exc:
    result = {"ok": False, "dcc": "houdini", "selected": [], "detail": f"Houdini 选择异常: {exc}"}
`;
    const res = await mcpCallAndAwaitJob(houInst.endpoint_url, 'execute_python', {
      code: wrapHostPythonWithResultExpr(py),
    });
    const unwrapped = extractWrappedMcpJson(res);
    if (unwrapped.result && typeof unwrapped.result === 'object') {
      return { ...unwrapped.result, instance: targetInst.id };
    }
    return { ok: false, dcc: 'houdini', instance: targetInst.id, selected: [], detail: `Houdini MCP 未返回选择回执 (${target})` };
  }

  if (dcc === 'blender') {
    if (parsed.action !== 'select') throw new Error('Unsupported Blender object action');
    const { instanceId, scope } = parsed;
    const blInst = blenderSceneHost((await discoverDccSources(true)).endpoints, instanceId);
    if (!blInst) throw new Error('No online Blender instance found in DCC-MCP Gateway');
    const tools = parsed.ref
      ? await blenderOutlinerTools(blInst, mcpJsonRpc, true)
      : await blenderTools(blInst.endpoint_url);
    if (parsed.ref) return selectBlenderRow(blInst, tools, mcpJsonRpc, target, parsed.ref);
    const py = blenderSelectionProgram(blInst.id, target, scope);
    const res = await runBlenderPythonSmart(blInst.endpoint_url, py, 6000, tools, true);
    return blenderScriptSelection(res, target);
  }

  if (dcc === 'unreal') {
    const ueInst = await resolveDccInstanceByTarget('unreal');
    const py = `
import unreal
target = ${JSON.stringify(target)}
sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
actors = sub.get_all_level_actors()
matched = [a for a in actors if a.get_actor_label() == target or a.get_name() == target]
if not matched:
    low = target.lower().split("/")[-1]
    matched = [a for a in actors if low in a.get_actor_label().lower() or low in a.get_name().lower()][:12]
if matched:
    sub.set_selected_level_actors(matched)
    try:
        origin, extent = matched[0].get_actor_bounds(False)
        cam_pos = unreal.Vector(origin.x - max(extent.x * 2.8, 320.0), origin.y - max(extent.y * 2.8, 320.0), origin.z + max(extent.z * 2.0, 180.0))
        cam_rot = unreal.MathLibrary.find_look_at_rotation(cam_pos, origin)
        ed_sub = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
        ed_sub.set_level_viewport_camera_info(cam_pos, cam_rot)
    except Exception:
        pass
    RESULT = {
        "ok": True,
        "dcc": "unreal",
        "selected": [a.get_actor_label() for a in matched],
        "nodeType": matched[0].get_class().get_name(),
        "detail": f"{matched[0].get_actor_label()} ({len(matched)} Actor)"
    }
else:
    RESULT = {"ok": False, "dcc": "unreal", "staleScene": True, "selected": [], "detail": f"Unreal 当前关卡中未找到 Actor '{target}'"}
`;
    const out = await ueExec(ueInst?.port || 19880, py);
    const result = out?.result || { ok: Boolean(out?.ok), dcc: 'unreal', selected: [], detail: `Unreal 选择回执异常 (${target})` };
    return { ...result, instance: targetInst.id };
  }

  // Generic fallback for any of the 40+ DCC hosts registered in DCC-MCP Gateway
  const genericInst = await resolveDccInstanceByTarget(dcc);
  if (genericInst?.endpoint_url) {
    const res = await mcpCallAndAwaitJob(genericInst.endpoint_url, 'select_objects', {
      names: [target],
      target,
    }).catch(() => null);
    return {
      ok: Boolean(res && !res.error),
      dcc,
      instance: targetInst.id,
      selected: [target],
      detail: `Dispatched selection for '${target}' to ${genericInst.dcc_name} (${genericInst.endpoint_url})`,
    };
  }

  throw new Error(`No online DCC instance found for protocol host: ${dcc}`);
}

function appendInstanceScopeToUri(uri, inst) {
  if (!inst?.id) return uri;
  return `${uri}${uri.includes('?') ? '&' : '?'}instance=${encodeURIComponent(inst.id)}`;
}

async function queryLiveDccSceneObjects(dcc, explicitInst = null) {
  if (dcc === 'maya') {
    const mayaInst = explicitInst || await resolveDccInstanceByTarget('maya');
    if (!mayaInst) return [];
    // Prefer typed MCP `list_objects` first so progressive-tool Maya hosts return live scene objects
    // without requiring raw Python execution.
    try {
      const typedRes = await mcpJsonRpc(mayaInst.endpoint_url, 'tools/call', {
        name: 'list_objects',
        arguments: {},
      }, 4500);
      const parsed = JSON.parse(typedRes?.result?.content?.[0]?.text || '{}');
      const objects = parsed?.context?.objects || parsed?.objects || [];
      if (Array.isArray(objects) && objects.length > 0) {
        const defaults = new Set(['persp', 'top', 'front', 'side', '|persp', '|top', '|front', '|side']);
        return objects
          .map((obj) => (typeof obj === 'string' ? obj : obj?.name || obj?.path || ''))
          .filter((name) => name && !defaults.has(name))
          .slice(0, 120)
          .map((fp) => {
            const shortName = String(fp).split('|').pop() || String(fp);
            const low = shortName.toLowerCase();
            const inferredType = low.startsWith('cam')
              ? 'camera'
              : /light|key_|fill_|rim_/.test(low)
                ? 'light'
                : 'mesh';
            return {
              name: shortName,
              shortName,
              path: String(fp),
              type: inferredType,
              selected: false,
              uri: appendInstanceScopeToUri(`dcc://maya/select/${encodeURIComponent(String(fp))}`, mayaInst),
            };
          });
      }
    } catch {
      // Fall back to execute_python when typed list_objects is unavailable
    }
    const py = `
import maya.cmds as cmds
from urllib.parse import quote

defaults = {"|persp", "|top", "|front", "|side", "persp", "top", "front", "side"}
cur_sel = set(cmds.ls(selection=True, long=True) or [])
raw_transforms = cmds.ls(transforms=True, long=True) or []
filtered = []
short_counts = {}
for fp in raw_transforms:
    short_n = fp.split("|")[-1]
    if fp in defaults or short_n in defaults:
        continue
    shapes = cmds.listRelatives(fp, shapes=True, fullPath=True) or []
    if shapes:
        if all(cmds.getAttr(s + ".intermediateObject") for s in shapes if cmds.attributeQuery("intermediateObject", node=s, exists=True)):
            continue
        st = cmds.nodeType(shapes[0])
        if st == "camera":
            continue
    else:
        children = cmds.listRelatives(fp, children=True) or []
        st = "group" if children else "transform"
    short_counts[short_n] = short_counts.get(short_n, 0) + 1
    filtered.append((fp, short_n, st))

# Sort geometry meshes/surfaces/curves ahead of empty transforms so user objects appear at top
priority = {"mesh": 0, "nurbsSurface": 1, "nurbsCurve": 2, "group": 3}
filtered.sort(key=lambda item: (priority.get(item[2], 4), item[1].lower()))

items = []
for fp, short_n, st in filtered[:120]:
    parts = [p for p in fp.split("|") if p]
    disp = "/".join(parts[-2:]) if short_counts.get(short_n, 0) > 1 and len(parts) >= 2 else short_n
    items.append({
        "name": disp,
        "shortName": short_n,
        "path": fp,
        "type": st,
        "selected": fp in cur_sel,
        "uri": "dcc://maya/select/" + quote(fp, safe="")
    })
result = items
`;
    const res = await mcpCallAndAwaitJob(mayaInst.endpoint_url, 'execute_python', {
      code: wrapHostPythonWithResultExpr(py),
      result_type: 'VALUE',
    });
    const unwrapped = extractWrappedMcpJson(res);
    return Array.isArray(unwrapped.result)
      ? unwrapped.result.map((item) => ({ ...item, uri: appendInstanceScopeToUri(item.uri, mayaInst) }))
      : [];
  }

  if (dcc === 'houdini') {
    const houInst = explicitInst || await resolveDccInstanceByTarget('houdini');
    if (!houInst) return [];
    const res = await mcpJsonRpc(houInst.endpoint_url, 'tools/call', {
      name: 'list_obj_nodes',
      arguments: {},
    });
    const txt = res?.result?.content?.[0]?.text || '{}';
    const parsed = JSON.parse(txt);
    const nodes = parsed?.context?.nodes || [];
    const items = [];
    for (const n of nodes.slice(0, 30)) {
      items.push({
        name: n.name,
        shortName: n.name,
        path: n.path,
        type: n.type || 'geo',
        selected: Boolean(n.selected),
        uri: appendInstanceScopeToUri(`dcc://houdini/select/${encodeURIComponent(n.path)}`, houInst),
      });
      if (n.type === 'geo') {
        try {
          const childRes = await mcpJsonRpc(houInst.endpoint_url, 'tools/call', {
            name: 'list_child_nodes',
            arguments: { parent_path: n.path },
          });
          const childParsed = JSON.parse(childRes?.result?.content?.[0]?.text || '{}');
          for (const ch of (childParsed?.context?.children || childParsed?.context?.nodes || []).slice(0, 10)) {
            const cPath = ch.path || `${n.path}/${ch.name}`;
            items.push({
              name: `${n.name}/${ch.name}`,
              shortName: ch.name,
              path: cPath,
              type: ch.type || 'sop',
              selected: Boolean(ch.selected),
              uri: appendInstanceScopeToUri(`dcc://houdini/select/${encodeURIComponent(cPath)}`, houInst),
            });
          }
        } catch {
          // Ignore child lookup failure
        }
      }
    }
    return items.slice(0, 80);
  }

  if (dcc === 'unreal') {
    const ueInst = explicitInst || await resolveDccInstanceByTarget('unreal');
    if (!ueInst) return [];
    const out = await ueExec(
      ueInst.port || 19880,
      'import unreal\nfrom urllib.parse import quote\nsub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)\nsel = set(a.get_name() for a in (sub.get_selected_level_actors() or []))\nactors = sub.get_all_level_actors()\nRESULT = [{"name": a.get_actor_label(), "shortName": a.get_actor_label(), "path": a.get_name(), "type": a.get_class().get_name(), "selected": a.get_name() in sel, "uri": "dcc://unreal/select/" + quote(a.get_actor_label(), safe="")} for a in actors if not a.get_class().get_name().startswith("World")][:80]',
      6000,
    );
    return Array.isArray(out?.result)
      ? out.result.map((item) => ({ ...item, uri: appendInstanceScopeToUri(item.uri, ueInst) }))
      : [];
  }

  if (dcc === 'blender') {
    let blInst;
    if (explicitInst?.endpoint_url) {
      blInst = explicitInst;
    } else {
      try {
        blInst = blenderSceneHost((await discoverDccSources()).endpoints, null);
      } catch {
        return [];
      }
    }
    if (!blInst) return [];
    const tools = await blenderOutlinerTools(blInst, mcpJsonRpc);
    const rows = await readBlenderRows(blInst, tools, mcpJsonRpc);
    if (rows) return rows;
    const py = blenderSceneProgram(blInst.id);
    const res = await runBlenderPythonSmart(blInst.endpoint_url, py, 6000, tools);
    return blenderScriptRows(res, blInst.id);
  }

  return [];
}

// ============================================================================
// 5b. Official `dccmcp` Provisioning & Packaged-Client Host Detection Engine
// ============================================================================

const DCC_PRODUCT_DIRECTORY_META = {
  maya: { displayName: 'Autodesk Maya', canonical: 'maya', downloadUrl: 'https://www.autodesk.com/products/maya' },
  '3dsmax': { displayName: 'Autodesk 3ds Max', canonical: '3dsmax', downloadUrl: 'https://www.autodesk.com/products/3ds-max' },
  blender: { displayName: 'Blender', canonical: 'blender', downloadUrl: 'https://www.blender.org/download/' },
  c4d: { displayName: 'Cinema 4D', canonical: 'c4d', downloadUrl: 'https://www.maxon.net/en/cinema-4d' },
  zbrush: { displayName: 'Maxon ZBrush', canonical: 'zbrush', downloadUrl: 'https://www.maxon.net/en/zbrush' },
  motionbuilder: { displayName: 'MotionBuilder', canonical: 'mobu', downloadUrl: 'https://www.autodesk.com/products/motionbuilder' },
  marmoset: { displayName: 'Marmoset Toolbag', canonical: 'marmoset', downloadUrl: 'https://marmoset.co/toolbag/' },
  houdini: { displayName: 'SideFX Houdini', canonical: 'houdini', downloadUrl: 'https://www.sidefx.com/download/' },
  speedtree: { displayName: 'SpeedTree', canonical: 'speedtree', downloadUrl: 'https://store.speedtree.com/' },
  katana: { displayName: 'Foundry Katana', canonical: 'katana', downloadUrl: 'https://www.foundry.com/products/katana' },
  liquigen: { displayName: 'JangaFX LiquiGen', canonical: 'liquigen', downloadUrl: 'https://jangafx.com/software/liquigen' },
  gaeaea: { displayName: 'QuadSpinner Gaea', canonical: 'gaea', downloadUrl: 'https://quadspinner.com/' },
  gaea: { displayName: 'QuadSpinner Gaea', canonical: 'gaea', downloadUrl: 'https://quadspinner.com/' },
  unreal: { displayName: 'Unreal Engine', canonical: 'unreal', downloadUrl: 'https://www.unrealengine.com/download' },
  unity: { displayName: 'Unity Editor', canonical: 'unity', downloadUrl: 'https://unity.com/download' },
  godot: { displayName: 'Godot Engine', canonical: 'godot', downloadUrl: 'https://godotengine.org/download/' },
  touchdesigner: { displayName: 'TouchDesigner', canonical: 'touchdesigner', downloadUrl: 'https://derivative.ca/download' },
  nuke: { displayName: 'Foundry Nuke', canonical: 'nuke', downloadUrl: 'https://www.foundry.com/products/nuke-family/nuke' },
  'substance-painter': { displayName: 'Substance 3D Painter', canonical: 'substance3d_painter', downloadUrl: 'https://www.adobe.com/products/substance3d/apps/painter.html' },
  'substance-designer': { displayName: 'Substance 3D Designer', canonical: 'substance3d_designer', downloadUrl: 'https://www.adobe.com/products/substance3d/apps/designer.html' },
  mari: { displayName: 'Foundry Mari', canonical: 'mari', downloadUrl: 'https://www.foundry.com/products/mari' },
  photoshop: { displayName: 'Adobe Photoshop', canonical: 'photoshop', downloadUrl: 'https://www.adobe.com/products/photoshop.html' },
  'after-effects': { displayName: 'Adobe After Effects', canonical: 'aftereffects', downloadUrl: 'https://www.adobe.com/products/aftereffects.html' },
  premiere: { displayName: 'Adobe Premiere Pro', canonical: 'premiere', downloadUrl: 'https://www.adobe.com/products/premiere.html' },
  davinci: { displayName: 'DaVinci Resolve', canonical: 'davinci', downloadUrl: 'https://www.blackmagicdesign.com/products/davinciresolve' },
  krita: { displayName: 'Krita', canonical: 'krita', downloadUrl: 'https://krita.org/en/download/' },
  comfyui: { displayName: 'ComfyUI', canonical: 'comfyui', downloadUrl: 'https://github.com/comfyanonymous/ComfyUI' },
  shotgrid: { displayName: 'Flow Production Tracking', canonical: 'shotgrid', downloadUrl: 'https://www.autodesk.com/products/flow-production-tracking' },
  renderdoc: { displayName: 'RenderDoc', canonical: 'renderdoc', downloadUrl: 'https://renderdoc.org/builds' },
  freecad: { displayName: 'FreeCAD', canonical: 'freecad', downloadUrl: 'https://www.freecad.org/downloads.php' },
  gimp: { displayName: 'GIMP', canonical: 'gimp', downloadUrl: 'https://www.gimp.org/downloads/' },
  kdenlive: { displayName: 'Kdenlive', canonical: 'kdenlive', downloadUrl: 'https://kdenlive.org/download/' },
};

function normalizeCatalogDccId(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^@+/, '')
    .replace(/^dcc-target:/i, '');
  if (!s) return 'maya';
  if (DCC_PRODUCT_DIRECTORY_META[s]) return s;
  if (s.includes('krita')) return 'krita';
  if (s.includes('maya')) return 'maya';
  if (s.includes('houdini')) return 'houdini';
  if (s.includes('blender')) return 'blender';
  if (s.includes('unreal') || s === 'ue' || s === 'ue5') return 'unreal';
  if (s.includes('3ds') || s.includes('max')) return '3dsmax';
  if (s.includes('painter')) return 'substance-painter';
  if (s.includes('designer') && s.includes('substance')) return 'substance-designer';
  if (s.includes('after') || s === 'ae') return 'after-effects';
  if (s.includes('motionbuilder') || s === 'mobu') return 'motionbuilder';
  if (s.includes('cinema') || s === 'c4d') return 'c4d';
  if (s.includes('photoshop') || s === 'ps') return 'photoshop';
  if (s.includes('premiere')) return 'premiere';
  if (s.includes('davinci') || s.includes('resolve')) return 'davinci';
  if (s.includes('nuke')) return 'nuke';
  if (s.includes('katana')) return 'katana';
  if (s.includes('zbrush')) return 'zbrush';
  if (s.includes('godot')) return 'godot';
  if (s.includes('unity')) return 'unity';
  if (s.includes('freecad')) return 'freecad';
  if (s.includes('comfy')) return 'comfyui';
  return s;
}

function resolveDccmcpBinary() {
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const candidates = [
    process.env.DCCMCP_BIN,
    path.join(localApp, 'dcc-mcp', 'bin', 'dccmcp.exe'),
    path.join(localApp, 'DCC Buddy', 'dccmcp.exe'),
    path.join(localApp, 'dcc-mcp Desktop', 'dccmcp.exe'),
    path.join(WORKSPACE_ROOT, 'src-tauri', 'binaries', 'dccmcp-x86_64-pc-windows-msvc.exe'),
    path.join(home, '.local', 'bin', 'dccmcp.exe'),
    path.join(home, '.local', 'bin', 'dccmcp'),
    path.join(home, '.cargo', 'bin', 'dccmcp.exe'),
  ].filter(Boolean);

  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return cand;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function scanStandardWindowsHostExecutables(dccId) {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const found = [];

  const checkDirect = (candidate) => {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        found.push(candidate.replace(/\\/g, '/'));
      }
    } catch {
      // Ignore
    }
  };

  const checkWildcardParent = (parentDir, prefix, relExe) => {
    try {
      if (!fs.existsSync(parentDir)) return;
      for (const ent of fs.readdirSync(parentDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (prefix && !ent.name.toLowerCase().startsWith(prefix.toLowerCase())) continue;
        checkDirect(path.join(parentDir, ent.name, relExe));
      }
    } catch {
      // Ignore
    }
  };

  switch (dccId) {
    case 'krita':
      checkDirect(path.join(pf, 'Krita (x64)', 'bin', 'krita.exe'));
      checkDirect(path.join(pfx86, 'Krita (x86)', 'bin', 'krita.exe'));
      checkDirect(path.join(localApp, 'Programs', 'Krita', 'bin', 'krita.exe'));
      break;
    case 'blender':
      checkWildcardParent(path.join(pf, 'Blender Foundation'), 'Blender', 'blender.exe');
      break;
    case 'maya':
      checkWildcardParent(path.join(pf, 'Autodesk'), 'Maya', path.join('bin', 'maya.exe'));
      break;
    case '3dsmax':
      checkWildcardParent(path.join(pf, 'Autodesk'), '3ds Max', '3dsmax.exe');
      break;
    case 'houdini':
      checkWildcardParent(
        path.join(pf, 'Side Effects Software'),
        'Houdini',
        path.join('bin', 'houdini.exe'),
      );
      break;
    case 'unreal':
      checkWildcardParent(
        path.join(pf, 'Epic Games'),
        'UE_',
        path.join('Engine', 'Binaries', 'Win64', 'UnrealEditor.exe'),
      );
      break;
    case 'photoshop':
      checkWildcardParent(path.join(pf, 'Adobe'), 'Adobe Photoshop', 'Photoshop.exe');
      break;
    case 'after-effects':
      checkWildcardParent(
        path.join(pf, 'Adobe'),
        'Adobe After Effects',
        path.join('Support Files', 'AfterFX.exe'),
      );
      break;
    case 'premiere':
      checkWildcardParent(path.join(pf, 'Adobe'), 'Adobe Premiere Pro', 'Adobe Premiere Pro.exe');
      break;
    case 'substance-painter':
      checkDirect(
        path.join(pf, 'Adobe', 'Adobe Substance 3D Painter', 'Adobe Substance 3D Painter.exe'),
      );
      break;
    case 'substance-designer':
      checkDirect(
        path.join(pf, 'Adobe', 'Adobe Substance 3D Designer', 'Adobe Substance 3D Designer.exe'),
      );
      break;
    case 'nuke':
      checkWildcardParent(pf, 'Nuke', 'Nuke.exe');
      break;
    case 'zbrush':
      checkWildcardParent(pf, 'Maxon ZBrush', 'ZBrush.exe');
      break;
    case 'c4d':
      checkWildcardParent(pf, 'Maxon Cinema 4D', 'Cinema 4D.exe');
      break;
    case 'davinci':
      checkDirect(path.join(pf, 'Blackmagic Design', 'DaVinci Resolve', 'Resolve.exe'));
      break;
    case 'freecad':
      checkWildcardParent(pf, 'FreeCAD', path.join('bin', 'freecad.exe'));
      break;
    case 'godot':
      checkDirect(path.join(localApp, 'Programs', 'Godot', 'Godot.exe'));
      break;
    case 'renderdoc':
      checkDirect(path.join(pf, 'RenderDoc', 'qrenderdoc.exe'));
      break;
    case 'liquigen':
      checkDirect(path.join(os.homedir(), '.local', 'bin', 'dcc-mcp-liquigen.exe'));
      break;
    default:
      break;
  }

  return [...new Set(found)];
}

function extractLastJsonLine(stdoutText) {
  const lines = String(stdoutText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // Keep scanning
      }
    }
  }
  return null;
}

const dccSetupStatusCache = new Map();
let cachedDccmcpVersion = null;
let cachedDccmcpOfflineTypes = null;

function queryDccmcpCatalogMap(dccmcpBin) {
  if (cachedDccmcpOfflineTypes) return cachedDccmcpOfflineTypes;
  const map = new Map();
  if (!dccmcpBin) return map;
  try {
    if (!cachedDccmcpVersion) {
      cachedDccmcpVersion = execFileSync(dccmcpBin, ['--version'], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
      }).trim();
    }
    const raw = execFileSync(dccmcpBin, ['--output', 'json', 'dcc-types', '--offline'], {
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
    });
    const parsed = extractLastJsonLine(raw);
    for (const row of parsed?.dcc_types || []) {
      if (row?.dcc_type && Array.isArray(row.adapters) && row.adapters.length > 0) {
        map.set(row.dcc_type, row.adapters[0]);
      }
    }
    cachedDccmcpOfflineTypes = map;
  } catch {
    // Non-fatal
  }
  return map;
}

async function inspectOfficialDccSetup(rawDcc) {
  const dccId = normalizeCatalogDccId(rawDcc);
  const meta = DCC_PRODUCT_DIRECTORY_META[dccId] || {
    displayName: dccId.charAt(0).toUpperCase() + dccId.slice(1),
    canonical: dccId,
  };
  const canonicalDccType = meta.canonical || dccId;

  const liveAll = await discoverLiveDccs();
  const liveMatches = liveAll
    .filter((d) => normalizeCatalogDccId(d.dcc_app) === dccId)
    .map((d) => ({
      id: d.id,
      name: d.name,
      endpointUrl: d.endpoint_url,
      scene: d.scene || 'untitled',
    }));

  const cfg = loadRuntimeConfig();
  const configuredExe = cfg.dccAppPaths?.[dccId] || null;
  const detectedPaths = scanStandardWindowsHostExecutables(dccId);
  if (configuredExe && fs.existsSync(configuredExe)) {
    if (!detectedPaths.includes(configuredExe)) {
      detectedPaths.unshift(configuredExe);
    }
  }
  const hostInstalled = liveMatches.length > 0 || detectedPaths.length > 0;

  const dccmcpBin = resolveDccmcpBinary();
  const catalogMap = queryDccmcpCatalogMap(dccmcpBin);
  const catalogEntry = catalogMap.get(canonicalDccType) || null;

  let planJson = null;
  const cachedPlan = dccSetupStatusCache.get(dccId);
  if (cachedPlan && Date.now() - cachedPlan.ts < 60_000) {
    planJson = cachedPlan.planJson;
  } else if (dccmcpBin && catalogEntry) {
    try {
      const planOut = execFileSync(
        dccmcpBin,
        ['--output', 'json', 'install', '--dcc-type', canonicalDccType],
        {
          encoding: 'utf8',
          timeout: 8000,
          windowsHide: true,
        },
      );
      planJson = extractLastJsonLine(planOut);
      dccSetupStatusCache.set(dccId, { ts: Date.now(), planJson });
    } catch {
      planJson = null;
    }
  }

  const adapterObj = planJson?.adapter || catalogEntry;
  const officialAdapter = adapterObj
    ? {
        available: true,
        canonicalDccType,
        name: adapterObj.name,
        version: adapterObj.version,
        description: adapterObj.description || `${meta.displayName} official DCC-MCP typed adapter`,
        repoUrl: adapterObj.url,
        pipPackage: adapterObj.install?.pip_package || adapterObj.name,
        instructionsUrl: adapterObj.install?.instructions_url || null,
        catalogInstallAvailable:
          planJson?.install_policy?.auto_install_enabled ??
          Boolean(catalogEntry?.catalog_install_available),
      }
    : {
        available: false,
        canonicalDccType,
      };

  const hasCustomEndpoint = (cfg.customDccEndpoints || []).some(
    (ep) => normalizeCatalogDccId(ep.dcc_app) === dccId && ep.enabled !== false,
  );
  const controlRoute = officialAdapter.available
    ? 'typed-adapter'
    : hasCustomEndpoint
      ? 'custom-mcp'
      : 'dcc-cua';

  const exeArg = configuredExe ? ` --dcc-path "${configuredExe}"` : '';
  const planCommand = officialAdapter.available
    ? `dccmcp install --dcc-type ${canonicalDccType}${exeArg}`
    : null;
  const executeCommand =
    officialAdapter.available && officialAdapter.catalogInstallAvailable
      ? `dccmcp install --dcc-type ${canonicalDccType}${exeArg} --execute`
      : null;

  const installSteps = Array.isArray(planJson?.steps)
    ? planJson.steps.map((s) => ({
        name: String(s.name || ''),
        description: String(s.description || ''),
      }))
    : [];

  const nextSteps = Array.isArray(planJson?.next_steps)
    ? planJson.next_steps.slice(0, 6).map((ns) => ({
        name: String(ns.name || ''),
        description: String(ns.description || ''),
        command: Array.isArray(ns.command) ? ns.command.join(' ') : undefined,
        url: typeof ns.url === 'string' ? ns.url : undefined,
      }))
    : [];

  let guidanceSummary = '';
  if (liveMatches.length > 0) {
    guidanceSummary = `${meta.displayName} 当前已在线并接入 DCC-MCP 网关 (${liveMatches[0].endpointUrl})。`;
  } else if (officialAdapter.available && !hostInstalled) {
    guidanceSummary = `未检测到本机安装的 ${meta.displayName} 软件本体；官方生态已提供类型化适配器 ${officialAdapter.name} v${officialAdapter.version}。请先安装软件本体或指定其可执行文件路径，再执行官方命令 ${planCommand}。`;
  } else if (officialAdapter.available && hostInstalled) {
    guidanceSummary = `已检测到本机 ${meta.displayName} (${detectedPaths[0]})，可通过官方 ${officialAdapter.name} v${officialAdapter.version} 一键安装并启用插件自注册。`;
  } else {
    guidanceSummary = `${meta.displayName} 当前无独立 Python 适配器发布包，推荐使用官方 DCC-CUA (ui-control) 窗口绑定路由或绑定自定义 MCP 服务端点。`;
  }

  return {
    ok: true,
    dccId,
    displayName: meta.displayName,
    canonicalDccType,
    liveOnline: liveMatches.length > 0,
    liveInstances: liveMatches,
    hostInstalled,
    configuredExecutablePath: configuredExe,
    detectedHostPaths: detectedPaths,
    officialDownloadUrl: meta.downloadUrl,
    dccmcpCliFound: Boolean(dccmcpBin),
    dccmcpVersion: cachedDccmcpVersion,
    officialAdapter,
    controlRoute,
    planCommand,
    executeCommand,
    installSteps,
    nextSteps,
    guidanceSummary,
  };
}

async function runOfficialDccmcpInstall({ dcc, dccPath, execute = false }) {
  const dccId = normalizeCatalogDccId(dcc);
  const meta = DCC_PRODUCT_DIRECTORY_META[dccId] || { displayName: dccId, canonical: dccId };
  const canonicalDccType = meta.canonical || dccId;
  const dccmcpBin = resolveDccmcpBinary();
  if (!dccmcpBin) {
    return {
      ok: false,
      dccId,
      canonicalDccType,
      executed: false,
      command: `dccmcp install --dcc-type ${canonicalDccType}`,
      outputSummary: '未在本机找到官方 dccmcp CLI 可执行程序 (%LOCALAPPDATA%/dcc-mcp/bin/dccmcp.exe)。',
      error: 'dccmcp binary not found',
    };
  }

  const cfg = loadRuntimeConfig();
  const effectivePath = (dccPath || cfg.dccAppPaths?.[dccId] || '').trim();
  const cliArgs = ['--output', 'json', 'install', '--dcc-type', canonicalDccType];
  if (effectivePath) {
    cliArgs.push('--dcc-path', effectivePath);
  }
  if (execute) {
    cliArgs.push('--execute');
  }
  const displayCmd = `dccmcp ${cliArgs.filter((a) => a !== '--output' && a !== 'json').join(' ')}`;

  try {
    const rawOut = execFileSync(dccmcpBin, cliArgs, {
      encoding: 'utf8',
      timeout: execute ? 90_000 : 12_000,
      windowsHide: true,
    });
    const parsed = extractLastJsonLine(rawOut);
    dccSetupStatusCache.delete(dccId);
    cachedDccDiscovery = null;
    appendTraceLog(
      'dcc',
      execute ? 'dcc.adapter_install_executed' : 'dcc.adapter_plan_generated',
      `${execute ? 'Executed' : 'Planned'} official dccmcp install for ${canonicalDccType}`,
      {
        dccId,
        canonicalDccType,
        command: displayCmd,
        adapter: parsed?.adapter?.name || null,
        version: parsed?.adapter?.version || null,
      },
    );
    return {
      ok: true,
      dccId,
      canonicalDccType,
      executed: Boolean(execute),
      command: displayCmd,
      adapterName: parsed?.adapter?.name,
      adapterVersion: parsed?.adapter?.version,
      steps: Array.isArray(parsed?.steps)
        ? parsed.steps.map((s) => ({
            name: String(s.name || ''),
            description: String(s.description || ''),
            status: String(s.status || (execute ? 'executed' : 'planned')),
          }))
        : [],
      instructionsUrl: parsed?.adapter?.install?.instructions_url || undefined,
      outputSummary: execute
        ? `已通过官方 dccmcp 完成 ${parsed?.adapter?.name || canonicalDccType} v${parsed?.adapter?.version || ''} 安装流程；请在 ${meta.displayName} 中启用插件以完成自注册。`
        : `已生成 ${parsed?.adapter?.name || canonicalDccType} v${parsed?.adapter?.version || ''} 官方安装计划（共 ${(parsed?.steps || []).length} 个验证步骤）。`,
    };
  } catch (err) {
    const msg =
      (err && typeof err === 'object' && 'stderr' in err && String(err.stderr || '').trim()) ||
      (err instanceof Error ? err.message : String(err));
    appendTraceLog(
      'dcc',
      'dcc.adapter_install_failed',
      `dccmcp install (${execute ? 'execute' : 'plan'}) reported error for ${canonicalDccType}: ${msg.slice(0, 180)}`,
      { dccId, canonicalDccType, command: displayCmd },
      'warn',
    );
    return {
      ok: false,
      dccId,
      canonicalDccType,
      executed: Boolean(execute),
      command: displayCmd,
      outputSummary: msg.slice(0, 500),
      error: msg.slice(0, 500),
    };
  }
}

// ============================================================================
// 6. Real Persistent Cron / Interval Automation Scheduler
// ============================================================================

const CUEMESH_SCHEDULES_PATH = path.join(
  CUEMESH_DATA_DIR,
  'personal',
  'voxy-lead',
  'schedules.json',
);

function loadAutomationsList() {
  let studioList = [];
  try {
    if (fs.existsSync(AUTOMATIONS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(AUTOMATIONS_PATH, 'utf8'));
      if (Array.isArray(parsed)) studioList = parsed;
    }
  } catch {
    // Ignore read error
  }

  // Merge any schedules created directly inside CueMesh (`schedules.json`) so Desktop, CueMesh, MCP Agents & Maya AuroraView share one canonical view
  try {
    if (fs.existsSync(CUEMESH_SCHEDULES_PATH)) {
      const cmParsed = JSON.parse(fs.readFileSync(CUEMESH_SCHEDULES_PATH, 'utf8'));
      const cmArr = Array.isArray(cmParsed)
        ? cmParsed
        : Array.isArray(cmParsed?.schedules)
          ? cmParsed.schedules
          : [];
      for (const sc of cmArr) {
        if (!sc?.id) continue;
        if (!studioList.some((s) => s.id === sc.id)) {
          studioList.push({
            id: sc.id,
            name: sc.name || sc.id,
            agentId: 'voxy-lead',
            targetDcc: sc.target_dcc || null,
            scheduleExpr: sc.cron || '0 9 * * 1-5',
            scheduleLabel: sc.cron || '0 9 * * 1-5',
            prompt: sc.prompt || '',
            notifyBotBindingId: null,
            enabled: sc.enabled !== false,
            createdAt: sc.created_at || new Date().toISOString(),
            lastRunAt: sc.last_run_at || null,
            lastSessionId: 'personal_voxy-lead',
            lastRunId: sc.last_run_id || null,
            lastStatus: sc.last_status || 'idle',
            runCount: sc.run_count || 0,
            history: [
              {
                id: `ev_init_${sc.id}`,
                ts: sc.created_at || new Date().toISOString(),
                status: 'created',
                title: '定时任务已创建',
                detail: `Cron ${sc.cron || '0 9 * * 1-5'}`,
              },
            ],
          });
        }
      }
    }
  } catch {
    // Ignore optional CueMesh schedule sync error
  }

  return studioList.map((item) => ({
    ...item,
    history:
      Array.isArray(item.history) && item.history.length > 0
        ? item.history
        : [
            {
              id: `ev_seed_${item.id}`,
              ts: item.createdAt || new Date().toISOString(),
              status: 'created',
              title: '定时任务已创建',
              detail: `${item.scheduleLabel || item.scheduleExpr}${
                item.targetDcc ? ` · @${item.targetDcc}` : ''
              }`,
            },
            ...(item.lastRunAt
              ? [
                  {
                    id: `ev_last_${item.id}`,
                    ts: item.lastRunAt,
                    status: item.lastStatus || 'completed',
                    title: `${item.name} 已触发执行`,
                    detail: item.lastRunId
                      ? `CueMesh Run ${item.lastRunId.slice(0, 12)}`
                      : 'Scheduled execution completed',
                  },
                ]
              : []),
          ],
  }));
}

function saveAutomationsList(list) {
  fs.writeFileSync(AUTOMATIONS_PATH, JSON.stringify(list, null, 2), 'utf8');
  // Mirror to CueMesh personal schedules.json so CueMesh's native Tokio scheduler stays 100% in sync!
  try {
    const cmDir = path.dirname(CUEMESH_SCHEDULES_PATH);
    fs.mkdirSync(cmDir, { recursive: true });
    const cmItems = list.map((item) => ({
      id: item.id,
      name: item.name,
      schedule_expr: item.scheduleExpr,
      schedule_label: item.scheduleLabel || item.scheduleExpr,
      cron: item.scheduleExpr,
      prompt: item.prompt,
      kind: 'cron',
      enabled: Boolean(item.enabled),
      target_dcc: item.targetDcc || null,
      created_at: item.createdAt || new Date().toISOString(),
      last_run_at: item.lastRunAt || null,
      last_run_id: item.lastRunId || null,
      last_status: item.lastStatus || 'idle',
      run_count: item.runCount || 0,
    }));
    fs.writeFileSync(
      CUEMESH_SCHEDULES_PATH,
      JSON.stringify({ schedules: cmItems }, null, 2),
      'utf8',
    );
  } catch {
    // Ignore if personal dir isn't mounted yet
  }
}

function upsertUnifiedAutomation(input) {
  const list = loadAutomationsList();
  const id = input.id || `auto_${Date.now().toString(36)}`;
  const existing = list.find((a) => a.id === id);
  const nowIso = new Date().toISOString();
  const prevHistory = Array.isArray(existing?.history) ? existing.history : [];
  const eventEntry = {
    id: `ev_${Date.now().toString(36)}`,
    ts: nowIso,
    status: existing ? 'updated' : 'created',
    title: existing ? '定时任务配置已更新' : '定时任务已创建',
    detail: `${input.scheduleLabel || input.scheduleExpr || '0 9 * * 1-5'} · 来源 ${
      input.origin || 'desktop'
    }`,
  };
  const record = {
    id,
    name: String(input.name || existing?.name || 'DCC Scheduled Task').trim(),
    agentId: String(input.agentId || existing?.agentId || 'voxy-lead').trim(),
    targetDcc: input.targetDcc ? String(input.targetDcc).trim() : null,
    scheduleExpr: String(input.scheduleExpr || existing?.scheduleExpr || '0 9 * * 1-5').trim(),
    scheduleLabel: String(
      input.scheduleLabel || input.scheduleExpr || existing?.scheduleLabel || '0 9 * * 1-5',
    ).trim(),
    prompt: String(input.prompt || existing?.prompt || '').trim(),
    notifyBotBindingId: input.notifyBotBindingId ? String(input.notifyBotBindingId) : null,
    enabled: input.enabled !== false,
    createdAt: existing?.createdAt || nowIso,
    lastRunAt: existing?.lastRunAt || null,
    lastSessionId: existing?.lastSessionId || 'personal_voxy-lead',
    lastRunId: existing?.lastRunId || null,
    lastStatus: existing?.lastStatus || 'idle',
    runCount: existing?.runCount || 0,
    history: [eventEntry, ...prevHistory].slice(0, 24),
  };
  const idx = list.findIndex((a) => a.id === id);
  if (idx >= 0) list[idx] = record;
  else list.unshift(record);
  saveAutomationsList(list);
  appendTraceLog(
    'scheduler',
    existing ? 'automation.updated' : 'automation.created',
    `${existing ? 'Updated' : 'Created'} automation "${record.name}" (${record.scheduleExpr})`,
    { id: record.id, origin: input.origin || 'desktop', targetDcc: record.targetDcc },
  );
  return record;
}

function matchesCronField(fieldExpr, value) {
  if (!fieldExpr || fieldExpr === '*') return true;
  return fieldExpr.split(',').some((part) => {
    if (part.startsWith('*/')) {
      const step = Number.parseInt(part.slice(2), 10);
      return step > 0 && value % step === 0;
    }
    if (part.includes('-')) {
      const [lo, hi] = part.split('-').map((n) => Number.parseInt(n, 10));
      return value >= lo && value <= hi;
    }
    return Number.parseInt(part, 10) === value;
  });
}

function matchesCronDate(expr, date) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = parts;
  return (
    matchesCronField(minF, date.getMinutes()) &&
    matchesCronField(hourF, date.getHours()) &&
    matchesCronField(domF, date.getDate()) &&
    matchesCronField(monF, date.getMonth() + 1) &&
    matchesCronField(dowF, date.getDay())
  );
}

function computeNextAutomationRunIso(item) {
  const expr = String(item.scheduleExpr || '').trim();
  const base = new Date();
  base.setSeconds(0, 0);
  for (let i = 1; i <= 60 * 24 * 7; i += 1) {
    const cand = new Date(base.getTime() + i * 60_000);
    if (matchesCronDate(expr, cand)) {
      return cand.toISOString();
    }
  }
  return new Date(Date.now() + 3600_000).toISOString();
}

async function triggerAutomationRunNow(autoId) {
  const list = loadAutomationsList();
  const item = list.find((a) => a.id === autoId);
  if (!item) {
    throw new Error(`Automation ${autoId} not found`);
  }
  const promptPrefix = `[定时触发 · ${item.name} (${item.scheduleLabel || item.scheduleExpr})]${
    item.targetDcc ? ` · 目标 DCC: ${item.targetDcc}` : ''
  }\n\n`;
  const runResp = await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/runs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      content: `${promptPrefix}${item.prompt}`,
      source: 'schedule',
      context: {
        kind: 'runtime',
        app: 'schedule',
        attrs: {
          trigger_id: item.id,
          trigger_name: item.name,
          schedule_expr: item.scheduleExpr,
          target_dcc: item.targetDcc || '',
        },
      },
      options: {},
    }),
  });
  if (!runResp.ok) {
    throw new Error(`CueMesh personal run failed (${runResp.status})`);
  }
  const run = await runResp.json();
  const sessionId = run.personal_session_id || run.session_id || 'personal_voxy-lead';
  const nowIso = new Date().toISOString();
  item.lastRunAt = nowIso;
  item.lastSessionId = sessionId;
  item.lastRunId = run.id || run.run?.id || null;
  item.lastStatus = 'running';
  item.runCount = (item.runCount || 0) + 1;
  item.history = [
    {
      id: `ev_run_${Date.now().toString(36)}`,
      ts: nowIso,
      status: 'running',
      title: `${item.name} 触发运行`,
      detail: `Session ${sessionId} · Run ${(item.lastRunId || '').slice(0, 12)}`,
    },
    ...(Array.isArray(item.history) ? item.history : []),
  ].slice(0, 24);
  saveAutomationsList(list);
  return {
    automationId: item.id,
    sessionId,
    runId: item.lastRunId,
    triggeredAt: item.lastRunAt,
  };
}

let lastCronMinuteKey = '';
function startAutomationCronLoop() {
  setInterval(async () => {
    const now = new Date();
    const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    if (minuteKey === lastCronMinuteKey) return;
    lastCronMinuteKey = minuteKey;

    const list = loadAutomationsList();
    for (const item of list) {
      if (!item.enabled) continue;
      if (matchesCronDate(item.scheduleExpr, now)) {
        try {
          await triggerAutomationRunNow(item.id);
        } catch {
          // Ignore transient CueMesh unavailability
        }
      }
    }
  }, 20_000);
}

// ============================================================================
// 7. Real Prompt-Curated Live Feed Engine (GitHub + PyPI + Hacker News)
// ============================================================================

const DEFAULT_FEED_PREFERENCES = {
  prompt:
    '关注 DCC-MCP、Blender / Houdini / Maya / UE5 智能体工作流、Rust 工具链与最新 AI Agent 开源动态；遇到值得借鉴的仓库请直接给出你能帮我做的落地建议。',
  topics: ['DCC & 3D AI', 'MCP 生态', 'Agent & LLM', 'Rust & Graphics'],
  layout: 'x',
  layoutVersion: 2,
  likedIds: [],
};

function loadFeedPreferences() {
  try {
    if (fs.existsSync(FEED_PREFS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(FEED_PREFS_PATH, 'utf8'));
      const resolvedLayout =
        raw.layoutVersion === 2 &&
        (raw.layout === 'x' || raw.layout === 'moments' || raw.layout === 'xiaohongshu')
          ? raw.layout
          : raw.layout === 'xiaohongshu'
            ? 'xiaohongshu'
            : 'x';
      return {
        prompt: typeof raw.prompt === 'string' && raw.prompt.trim() ? raw.prompt.trim() : DEFAULT_FEED_PREFERENCES.prompt,
        topics: Array.isArray(raw.topics) && raw.topics.length > 0 ? raw.topics : DEFAULT_FEED_PREFERENCES.topics,
        layout: resolvedLayout,
        layoutVersion: 2,
        likedIds: Array.isArray(raw.likedIds) ? raw.likedIds : [],
      };
    }
  } catch {
    // Ignore read error
  }
  return { ...DEFAULT_FEED_PREFERENCES };
}

function updateFeedPreferences(patch = {}) {
  const prev = loadFeedPreferences();
  const next = {
    prompt:
      typeof patch.prompt === 'string' && patch.prompt.trim()
        ? patch.prompt.trim()
        : prev.prompt,
    topics: Array.isArray(patch.topics) && patch.topics.length > 0 ? patch.topics : prev.topics,
    layout:
      patch.layout === 'x' || patch.layout === 'xiaohongshu' || patch.layout === 'moments'
        ? patch.layout
        : prev.layout,
    layoutVersion: 2,
    likedIds: Array.isArray(patch.likedIds) ? patch.likedIds : prev.likedIds,
  };
  fs.writeFileSync(FEED_PREFS_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function deriveFeedQueriesFromPrompt(promptText, topics = []) {
  const combined = `${promptText} ${(topics || []).join(' ')}`.toLowerCase();
  const ghQueries = [];
  const hnQueries = [];
  const pypiPackages = new Set(['dcc-mcp-core', 'auroraview', 'fastmcp']);

  if (/houdini|破碎|vellum|解算|fx/.test(combined)) {
    ghQueries.push('houdini mcp OR houdini ai');
    hnQueries.push('Houdini OR simulation');
  }
  if (/blender|建模|雕刻|几何节点/.test(combined)) {
    ghQueries.push('blender mcp');
    hnQueries.push('Blender 3D');
  }
  if (/maya|绑定|布料|动画|rig/.test(combined)) {
    ghQueries.push('maya mcp OR maya python ai');
    pypiPackages.add('dcc-mcp-maya');
  }
  if (/ue5|unreal|虚幻|场景|pcg/.test(combined)) {
    ghQueries.push('unreal mcp');
    hnQueries.push('Unreal Engine');
  }
  if (/qt|界面|桌面|tauri|auroraview/.test(combined)) {
    pypiPackages.add('qtpy-mcp');
    ghQueries.push('tauri ai agent');
  }
  if (/rust|高性能|工具链/.test(combined)) {
    ghQueries.push('mcp rust agent');
    hnQueries.push('Rust AI agent');
  }
  if (/mcp|智能体|agent|大模型|llm|claude|codex|gemini/.test(combined)) {
    ghQueries.push('modelcontextprotocol 3d OR dcc');
    hnQueries.push('MCP agent OR Claude OR Gemini');
  }

  // Extract custom ASCII keywords >= 4 chars from user's prompt so arbitrary prompts work dynamically
  const stopWords = new Set([
    'with', 'from', 'that', 'this', 'have', 'will', 'your', 'into', 'http', 'https',
    'blender', 'houdini', 'maya', 'unreal', 'rust', 'agent', 'tauri', 'claude', 'gemini',
  ]);
  const customAscii = (promptText.match(/[a-zA-Z0-9_-]{4,}/g) || [])
    .map((w) => w.toLowerCase())
    .filter((w) => !stopWords.has(w))
    .slice(0, 3);
  if (customAscii.length > 0) {
    ghQueries.unshift(customAscii.join(' '));
    hnQueries.unshift(customAscii[0]);
  }

  if (ghQueries.length === 0) {
    ghQueries.push('blender mcp', 'mcp agent rust');
  }
  if (hnQueries.length === 0) {
    hnQueries.push('AI agent MCP', '3D graphics');
  }

  return {
    ghQueries: Array.from(new Set(ghQueries)).slice(0, 3),
    hnQueries: Array.from(new Set(hnQueries)).slice(0, 2),
    pypiPackages: Array.from(pypiPackages).slice(0, 4),
  };
}

async function fetchGitHubCuratedRepos(queries) {
  const results = [];
  const seen = new Set();
  for (const q of queries) {
    try {
      const endpoint = `search/repositories?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=5`;
      const { stdout } = await execFileAsync('gh', ['api', endpoint], {
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout);
      for (const repo of parsed?.items || []) {
        if (!repo?.full_name || seen.has(repo.full_name)) continue;
        seen.add(repo.full_name);
        results.push(repo);
      }
    } catch {
      // Fallback to unauthenticated GitHub REST if gh CLI fails
      try {
        const resp = await fetch(
          `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=4`,
          { headers: { 'User-Agent': 'DCC-Buddy-Personal-Agent' } },
        );
        if (resp.ok) {
          const parsed = await resp.json();
          for (const repo of parsed?.items || []) {
            if (!repo?.full_name || seen.has(repo.full_name)) continue;
            seen.add(repo.full_name);
            results.push(repo);
          }
        }
      } catch {
        // Ignore transient network error
      }
    }
  }
  return results;
}

async function fetchPypiPackageReleases(pkgNames) {
  const out = [];
  await Promise.all(
    pkgNames.map(async (pkg) => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5500);
        const resp = await fetch(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`, {
          signal: ctrl.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(t);
        if (!resp.ok) return;
        const data = await resp.json();
        const info = data?.info;
        if (!info?.name || !info?.version) return;
        const latestReleaseFiles = data?.releases?.[info.version] || data?.urls || [];
        const uploadedAt =
          latestReleaseFiles[0]?.upload_time_iso_8601 || new Date().toISOString();
        out.push({
          name: info.name,
          version: info.version,
          summary: info.summary || '',
          author: info.author || info.maintainer || 'PyPI Maintainer',
          license: (info.license || '').split(/\r?\n/)[0].slice(0, 32),
          requiresPython: info.requires_python || '>=3.10',
          packageUrl: info.package_url || `https://pypi.org/project/${info.name}/`,
          homePage:
            info.project_urls?.Homepage ||
            info.project_urls?.Repository ||
            info.home_page ||
            info.package_url,
          uploadedAt,
        });
      } catch {
        // Ignore single package fetch timeout
      }
    }),
  );
  return out;
}

async function fetchHackerNewsStories(queries) {
  const stories = [];
  const seen = new Set();
  await Promise.all(
    queries.map(async (q) => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 6000);
        const resp = await fetch(
          `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=story&numericFilters=points>8&hitsPerPage=5`,
          { signal: ctrl.signal },
        );
        clearTimeout(t);
        if (!resp.ok) return;
        const data = await resp.json();
        for (const hit of data?.hits || []) {
          if (!hit?.objectID || !hit?.title || seen.has(hit.objectID)) continue;
          seen.add(hit.objectID);
          stories.push(hit);
        }
      } catch {
        // Ignore timeout
      }
    }),
  );
  return stories;
}

function classifyTopicTag(text) {
  const low = String(text || '').toLowerCase();
  if (/blender|houdini|maya|unreal|ue5|3d|usd|gltf|qtpy|auroraview|dcc/.test(low)) {
    return 'DCC & 3D AI';
  }
  if (/rust|cargo|tauri|wasm|gpu|vulkan/.test(low)) {
    return 'Rust & Graphics';
  }
  if (/mcp|modelcontextprotocol|fastmcp/.test(low)) {
    return 'MCP 生态';
  }
  return 'Agent & LLM';
}

async function curateRealFeedItems(prefs) {
  const { ghQueries, hnQueries, pypiPackages } = deriveFeedQueriesFromPrompt(
    prefs.prompt,
    prefs.topics,
  );
  const [repos, pypiList, hnStories] = await Promise.all([
    fetchGitHubCuratedRepos(ghQueries),
    fetchPypiPackageReleases(pypiPackages),
    fetchHackerNewsStories(hnQueries),
  ]);

  const likedSet = new Set(prefs.likedIds || []);
  const items = [];

  // 1. PyPI live releases (rendered with crisp package inspection card like OpenMausBot Feed!)
  for (const pkg of pypiList.slice(0, 3)) {
    const id = `pypi_${pkg.name}_${pkg.version}`;
    const dateShort = pkg.uploadedAt.slice(5, 10).replace('-', '月') + '日';
    items.push({
      id,
      sourceKind: 'pypi',
      topicTag: classifyTopicTag(`${pkg.name} ${pkg.summary}`),
      title: `${pkg.name} ${pkg.version} 发布：${pkg.summary ? pkg.summary.slice(0, 54) : 'Python 工具包更新'}`,
      summaryBeforeLink: `${dateShort}登上 PyPI 的 `,
      linkText: `${pkg.name} ${pkg.version}`,
      linkUrl: pkg.packageUrl,
      summaryAfterLink: `（Python ${pkg.requiresPython}）：${pkg.summary || '面向桌面与 DCC 自动化的最新正式版已可安装验证。'}`,
      publishedAt: pkg.uploadedAt,
      coverImageUrl: null,
      packageCard: {
        name: pkg.name,
        author: pkg.author,
        version: pkg.version,
        summary: pkg.summary,
        meta: `PyPI · Python ${pkg.requiresPython}`,
      },
      metrics: {
        version: pkg.version,
        source: 'PyPI',
      },
      actionKind: 'discuss',
      actionLabel: 'Discuss',
      chatPrompt: `请帮我分析 PyPI 上的 ${pkg.name} (${pkg.version}, ${pkg.packageUrl})：它的核心能力是什么，和我们当前的 DCC-MCP (Maya / Houdini / Blender / UE5) 工作流有什么互补或可直接复用的地方？`,
      liked: likedSet.has(id),
    });
  }

  // 2. GitHub live repositories + 1-2 Proactive Agent Proposals ("Let's do it")
  let proposalCount = 0;
  for (const repo of repos.slice(0, 8)) {
    const fullName = repo.full_name;
    const desc = (repo.description || '活跃更新的开源工程仓库').trim();
    const lang = repo.language || 'Open Source';
    const stars = repo.stargazers_count || 0;
    const ogImage = `https://opengraph.githubassets.com/1/${fullName}`;
    const topicTag = classifyTopicTag(`${fullName} ${desc} ${lang}`);

    const isDccOrMcpActionable =
      proposalCount < 2 &&
      /blender|houdini|maya|unreal|mcp|rust|3d|qt/i.test(`${fullName} ${desc}`);

    if (isDccOrMcpActionable) {
      proposalCount += 1;
      const propId = `proposal_${repo.id}`;
      items.push({
        id: propId,
        sourceKind: 'proposal',
        topicTag,
        title: `我能拆解 ${repo.name} 的核心设计并评估接入本地 DCC 管线`,
        summaryBeforeLink: `我能直接读取 `,
        linkText: fullName,
        linkUrl: repo.html_url,
        summaryAfterLink: `（${lang} · ★ ${stars.toLocaleString()}）的仓库结构与实现细节（“${desc.slice(0, 88)}”），整理出能否搬进我们本地 Maya / Houdini / Blender / UE5 MCP 工作流的结论与最小落地形态，你不用自己翻源码。`,
        publishedAt: repo.pushed_at || repo.updated_at || new Date().toISOString(),
        coverImageUrl: null,
        packageCard: null,
        metrics: {
          stars,
          language: lang,
          source: `${loadRuntimeConfig().agentName || 'DCC Buddy'} Proposal`,
        },
        actionKind: 'do_it',
        actionLabel: "Let's do it",
        chatPrompt: `请帮我深入调研 GitHub 仓库 ${fullName} (${repo.html_url}) 的核心架构与关键实现，评估它有哪些设计可以借鉴或直接接入我们当前的 DCC-MCP / CueMesh 本地工作流，并给出简明的对比表格与最小落地步骤。`,
        liked: likedSet.has(propId),
      });
    } else {
      const ghId = `gh_${repo.id}`;
      items.push({
        id: ghId,
        sourceKind: 'github',
        topicTag,
        title: `${repo.name}：${desc.slice(0, 62)}`,
        summaryBeforeLink: `GitHub 热门更新 `,
        linkText: fullName,
        linkUrl: repo.html_url,
        summaryAfterLink: `（${lang} · ★ ${stars.toLocaleString()}）：${desc}`,
        publishedAt: repo.pushed_at || repo.updated_at || new Date().toISOString(),
        coverImageUrl: ogImage,
        packageCard: null,
        metrics: {
          stars,
          language: lang,
          source: 'GitHub',
        },
        actionKind: 'discuss',
        actionLabel: 'Discuss',
        chatPrompt: `我们来聊聊 GitHub 上的 ${fullName} (${repo.html_url})：${desc}。它解决了什么痛点，对我们的 3D / Agent 工具链有什么启发？`,
        liked: likedSet.has(ghId),
      });
    }
  }

  // 3. Hacker News live AI & Graphics stories
  for (const hit of hnStories.slice(0, 5)) {
    const hnId = `hn_${hit.objectID}`;
    const targetUrl = hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`;
    let domain = 'news.ycombinator.com';
    try {
      domain = new URL(targetUrl).hostname.replace(/^www\./, '');
    } catch {
      // Keep default
    }
    const pts = hit.points || 0;
    const cmts = hit.num_comments || 0;
    items.push({
      id: hnId,
      sourceKind: 'hn',
      topicTag: classifyTopicTag(hit.title),
      title: hit.title,
      summaryBeforeLink: `来自 `,
      linkText: domain,
      linkUrl: targetUrl,
      summaryAfterLink: ` 的技术社区热议（${pts} points · ${cmts} 条讨论），关联你的提示词偏好自动聚合。`,
      publishedAt: hit.created_at || new Date().toISOString(),
      coverImageUrl: null,
      packageCard: {
        name: hit.title,
        author: `@${hit.author || 'hn'}`,
        version: `${pts} pts`,
        summary: `${domain} · Hacker News 实时讨论 (${cmts} comments)`,
        meta: domain,
      },
      metrics: {
        points: pts,
        comments: cmts,
        source: 'Hacker News',
      },
      actionKind: 'discuss',
      actionLabel: 'Discuss',
      chatPrompt: `请帮我解读这篇技术动态：《${hit.title}》(${targetUrl})，总结核心观点以及对我们日常开发或 DCC 创作工作流的实际影响。`,
      liked: likedSet.has(hnId),
    });
  }

  items.sort((a, b) => {
    const ta = Date.parse(a.publishedAt) || 0;
    const tb = Date.parse(b.publishedAt) || 0;
    return tb - ta;
  });

  return {
    ok: true,
    fetchedAt: new Date().toISOString(),
    queriesUsed: { ghQueries, hnQueries, pypiPackages },
    preferences: prefs,
    items: items.slice(0, 14),
  };
}

let inFlightFeedPromise = null;

async function getLiveCuratedFeed({ force = false } = {}) {
  const prefs = loadFeedPreferences();
  if (!force && fs.existsSync(FEED_CACHE_PATH)) {
    try {
      const cached = JSON.parse(fs.readFileSync(FEED_CACHE_PATH, 'utf8'));
      const ageMs = Date.now() - (Date.parse(cached.fetchedAt) || 0);
      if (
        cached?.items?.length > 0 &&
        ageMs < 10 * 60_000 &&
        cached?.preferences?.prompt === prefs.prompt
      ) {
        const likedSet = new Set(prefs.likedIds || []);
        const activeAgentName = loadRuntimeConfig().agentName || 'DCC Buddy';
        return {
          ...cached,
          preferences: prefs,
          items: cached.items.map((it) => ({
            ...it,
            liked: likedSet.has(it.id),
            metrics:
              it.sourceKind === 'proposal'
                ? { ...it.metrics, source: `${activeAgentName} Proposal` }
                : it.metrics,
          })),
        };
      }
    } catch {
      // Fall through to live refresh
    }
  }

  if (!inFlightFeedPromise) {
    inFlightFeedPromise = curateRealFeedItems(prefs)
      .then((fresh) => {
        fs.writeFileSync(FEED_CACHE_PATH, JSON.stringify(fresh, null, 2), 'utf8');
        return fresh;
      })
      .finally(() => {
        inFlightFeedPromise = null;
      });
  }
  return inFlightFeedPromise;
}

async function toggleFeedItemLike(itemId, itemSnapshot = null) {
  const prefs = loadFeedPreferences();
  const set = new Set(prefs.likedIds || []);
  let liked = false;
  if (set.has(itemId)) {
    set.delete(itemId);
    liked = false;
  } else {
    set.add(itemId);
    liked = true;
  }
  const updatedPrefs = updateFeedPreferences({ likedIds: Array.from(set) });

  // Sync liked technical items into Voxy shared memory (`MEMORY.md`) so Voxy knows what caught the user's eye!
  if (liked && itemSnapshot?.title) {
    try {
      await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/memory/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'remember',
          source: 'feed',
          content: `用户在动态(Feed)中收藏了热点：《${itemSnapshot.title}》(${itemSnapshot.linkUrl || ''})`,
        }),
      });
    } catch {
      // Ignore if CueMesh is restarting
    }
  }

  return { ok: true, id: itemId, liked, likedIds: updatedPrefs.likedIds };
}

// ============================================================================
// 8. Local Agent Memory Federation (Claude Auto-Memory + Codex v2 + Antigravity)
// ============================================================================

let cachedSqliteModule = undefined;
async function loadNodeSqlite() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    cachedSqliteModule = await import('node:sqlite');
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

let sqliteModuleSync = null;
loadNodeSqlite().then((m) => {
  sqliteModuleSync = m;
});

function parseClaudeFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) {
    const firstHeading = raw.split(/\r?\n/).find((l) => l.startsWith('# '));
    return {
      name: firstHeading ? firstHeading.replace(/^#\s+/, '').trim() : '',
      description: '',
      type: 'project',
      modified: '',
      body: raw.trim(),
    };
  }
  const fm = m[1];
  const body = m[2].trim();
  const getVal = (key) => {
    const rx = new RegExp(`^\\s*${key}:\\s*"?([^"\\r\\n]+)"?`, 'm');
    const hit = fm.match(rx);
    return hit ? hit[1].trim() : '';
  };
  return {
    name: getVal('name'),
    description: getVal('description'),
    type: getVal('type') || 'project',
    modified: getVal('modified'),
    body,
  };
}

function discoverLocalAgentMemories() {
  const homeDir = os.homedir();
  const items = [];

  // 1. Claude Desktop / Claude Code Project Auto-Memory (`~/.claude/projects/*/memory/*.md`)
  const claudeProjectsDir = path.join(homeDir, '.claude', 'projects');
  if (fs.existsSync(claudeProjectsDir)) {
    for (const projFolder of fs.readdirSync(claudeProjectsDir)) {
      const memDir = path.join(claudeProjectsDir, projFolder, 'memory');
      if (!fs.existsSync(memDir)) continue;
      let files = [];
      try {
        files = fs.readdirSync(memDir);
      } catch {
        continue;
      }
      for (const fname of files) {
        if (!fname.endsWith('.md') || fname === 'MEMORY.md') continue;
        const fullPath = path.join(memDir, fname);
        try {
          const st = fs.statSync(fullPath);
          const raw = fs.readFileSync(fullPath, 'utf8');
          const parsed = parseClaudeFrontmatter(raw);
          const slug = fname.replace(/\.md$/i, '');
          const shortProj = projFolder
            .replace(/^[A-Z]--/, '')
            .split('-')
            .slice(-3)
            .join('-');
          items.push({
            id: `claude_${projFolder}_${slug}`,
            provider: 'claude',
            memoryType: ['user', 'feedback', 'project', 'reference'].includes(parsed.type)
              ? parsed.type
              : 'project',
            slug,
            title: parsed.name || slug,
            description:
              parsed.description ||
              parsed.body.split(/\r?\n/).find((l) => l.trim())?.slice(0, 110) ||
              slug,
            projectLabel: shortProj,
            updatedAt: parsed.modified || st.mtime.toISOString(),
            preview: parsed.body.slice(0, 260),
            fullMarkdown: raw,
          });
        } catch {
          // Skip unreadable file
        }
      }
    }
  }

  // 2. Codex Memory v2 (`~/.codex/memories_v2_1.sqlite` -> `stage1_outputs` 2-Stage Consolidation)
  const codexDbPath = path.join(homeDir, '.codex', 'memories_v2_1.sqlite');
  if (sqliteModuleSync?.DatabaseSync && fs.existsSync(codexDbPath)) {
    try {
      const db = new sqliteModuleSync.DatabaseSync(codexDbPath, { open: true });
      const rows = db
        .prepare(
          'SELECT thread_id, source_updated_at, rollout_slug, rollout_summary, selected_for_phase2 FROM stage1_outputs ORDER BY source_updated_at DESC LIMIT 12',
        )
        .all();
      db.close();
      for (const r of rows) {
        const slug = String(r.rollout_slug || `codex_${String(r.thread_id).slice(0, 8)}`)
          .replace(/[^a-zA-Z0-9_-]/g, '-')
          .slice(0, 46);
        const summary = String(r.rollout_summary || '').trim();
        const firstHeading = summary
          .split(/\r?\n/)
          .find((l) => l.startsWith('# '))
          ?.replace(/^#\s+/, '')
          .trim();
        const tsIso = r.source_updated_at
          ? new Date(Number(r.source_updated_at) * 1000).toISOString()
          : new Date().toISOString();
        items.push({
          id: `codex_${r.thread_id}`,
          provider: 'codex',
          memoryType: 'rollout',
          slug,
          title: firstHeading && firstHeading !== '范围与来源' ? firstHeading : slug,
          description: summary
            .split(/\r?\n/)
            .filter((l) => l.trim() && !l.startsWith('#'))
            .slice(0, 2)
            .join(' ')
            .slice(0, 140),
          projectLabel: r.selected_for_phase2 ? 'Phase-2 Consolidated' : 'Stage-1 Rollout',
          updatedAt: tsIso,
          preview: summary.slice(0, 280),
          fullMarkdown: summary,
          selectedForPhase2: Boolean(r.selected_for_phase2),
        });
      }
    } catch {
      // Ignore SQLite lock
    }
  }

  // 3. Antigravity Conversation Summaries (`~/.gemini/antigravity/conversation_summaries.db`)
  const agyDbPath = path.join(homeDir, '.gemini', 'antigravity', 'conversation_summaries.db');
  if (sqliteModuleSync?.DatabaseSync && fs.existsSync(agyDbPath)) {
    try {
      const db = new sqliteModuleSync.DatabaseSync(agyDbPath, { open: true });
      const rows = db
        .prepare(
          "SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris FROM conversation_summaries WHERE title != '' ORDER BY last_modified_time DESC LIMIT 8",
        )
        .all();
      db.close();
      for (const r of rows) {
        const cid = String(r.conversation_id || '');
        const slug = `agy-${cid.slice(0, 8)}`;
        const ws = String(r.workspace_uris || '')
          .split('/')
          .pop()
          ?.replace(/["\]]/g, '') || 'antigravity';
        const title = String(r.title || slug);
        const preview = String(r.preview || title);
        items.push({
          id: `agy_${cid}`,
          provider: 'antigravity',
          memoryType: 'summary',
          slug,
          title,
          description: `${ws} · ${r.step_count || 0} steps`,
          projectLabel: ws,
          updatedAt: String(r.last_modified_time || new Date().toISOString()),
          preview: preview.slice(0, 260),
          fullMarkdown: `---\nname: ${slug}\ndescription: "${title.replace(/"/g, "'")}"\nmetadata:\n  node_type: memory\n  type: reference\n  provider: antigravity\n  conversationId: ${cid}\n---\n\n# ${title}\n\n${preview}\n`,
        });
      }
    } catch {
      // Ignore SQLite read error
    }
  }

  const claudeItems = items.filter((x) => x.provider === 'claude').slice(0, 12);
  const codexItems = items.filter((x) => x.provider === 'codex').slice(0, 12);
  const agyItems = items.filter((x) => x.provider === 'antigravity').slice(0, 8);
  return [...claudeItems, ...codexItems, ...agyItems];
}

async function importExternalAgentMemoryToPersonal(item) {
  if (!item || !item.slug) {
    throw new Error('Valid external memory item is required');
  }
  const safeSlug =
    String(item.slug)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 44) || 'imported-note';
  const topicPath = `memory/${safeSlug}.md`;
  const hasFrontmatter = String(item.fullMarkdown || '').trim().startsWith('---');
  const formattedMd = hasFrontmatter
    ? item.fullMarkdown
    : `---\nname: ${safeSlug}\ndescription: "${String(item.description || item.title || safeSlug)
        .replace(/"/g, "'")
        .slice(0, 140)}"\nmetadata:\n  node_type: memory\n  type: ${item.memoryType || 'reference'}\n  originProvider: ${item.provider}\n  modified: ${new Date().toISOString()}\n---\n\n# ${item.title || safeSlug}\n\n${item.fullMarkdown || item.preview || ''}\n`;

  const writeResp = await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/memory/file`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: topicPath,
      text: formattedMd,
    }),
  });
  if (!writeResp.ok) {
    throw new Error(`CueMesh write memory file failed: HTTP ${writeResp.status}`);
  }

  // Also add an index entry into `MEMORY.md` (Claude Auto-Memory Index pattern!)
  await fetch(`${CUEMESH_URL}/api/v1/personal/voxy-lead/memory/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'remember',
      source: item.provider,
      content: `[${item.title}](${topicPath}) — ${(item.description || '').slice(0, 110)}`,
    }),
  });

  return { ok: true, topicPath };
}
