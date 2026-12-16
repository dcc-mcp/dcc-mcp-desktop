import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildExternalSessionDigest,
  listExternalProviders,
  listLiveExternalSessions,
  readLiveExternalSession,
  resolveContinuePlan,
  resolveWorkspaceContext,
} from './externalSessionsBridge.mjs';

const execFileAsync = promisify(execFile);

function findAssayBin() {
  if (process.env.ASSAY_BIN && fs.existsSync(process.env.ASSAY_BIN)) {
    return process.env.ASSAY_BIN;
  }
  const cargoBin = path.join(
    os.homedir(),
    '.cargo',
    'bin',
    process.platform === 'win32' ? 'assay.exe' : 'assay',
  );
  if (fs.existsSync(cargoBin)) return cargoBin;
  return 'assay';
}

function resolveStateDir(projectDir) {
  if (process.env.ASSAY_STATE_DIR && fs.existsSync(process.env.ASSAY_STATE_DIR)) {
    return process.env.ASSAY_STATE_DIR;
  }
  const candidates = [
    path.resolve(projectDir, 'state'),
    path.resolve(projectDir, '..', 'dcc-mcp-monica', 'state'),
    path.join(os.homedir(), '.cache', 'assay'),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'assay-tokens-cache.json')) ||
      fs.existsSync(path.join(dir, 'hook-audit.jsonl')) ||
      fs.existsSync(path.join(dir, 'tokens-summary.json'))
    ) {
      return dir;
    }
  }
  return null;
}

async function runHidden(bin, args, timeoutMs = 20000) {
  const { stdout } = await execFileAsync(bin, args, {
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

function readHookMode(stateDir) {
  const explicit = process.env.ASSAY_HOOK_MODE_FILE;
  const target = explicit || (stateDir ? path.join(stateDir, 'hook-mode.txt') : null);
  if (target && fs.existsSync(target)) {
    const raw = fs.readFileSync(target, 'utf8').trim().toLowerCase();
    if (raw === 'enforce' || raw === 'observe' || raw === 'disabled') return raw;
  }
  return 'observe';
}

function writeHookMode(stateDir, mode) {
  const normalized = String(mode || '').trim().toLowerCase();
  if (!['enforce', 'observe', 'disabled'].includes(normalized)) {
    throw new Error(`invalid hook mode '${mode}'`);
  }
  const target =
    process.env.ASSAY_HOOK_MODE_FILE ||
    (stateDir ? path.join(stateDir, 'hook-mode.txt') : null);
  if (!target) {
    throw new Error('unable to locate Assay state directory for hook-mode.txt');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${normalized}\n`, 'utf8');
  return { ok: true, hook_mode: normalized, path: target };
}

function loadGuardrailStats(stateDir) {
  const auditPath =
    (process.env.ASSAY_AUDIT_LOG && fs.existsSync(process.env.ASSAY_AUDIT_LOG)
      ? process.env.ASSAY_AUDIT_LOG
      : null) ||
    (stateDir && fs.existsSync(path.join(stateDir, 'hook-audit.jsonl'))
      ? path.join(stateDir, 'hook-audit.jsonl')
      : null);

  if (!auditPath) {
    return {
      total_calls: 0,
      allowed: 0,
      denied: 0,
      enforced_denies: 0,
      p50_ms: 0,
      p95_ms: 0,
      self_correction_pct: 100,
      est_tokens_saved: 0,
      top_rules: [],
      recent_events: [],
    };
  }

  const lines = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/);
  let totalCalls = 0;
  let allowed = 0;
  let denied = 0;
  let enforcedDenies = 0;
  const latencies = [];
  const ruleCounts = new Map();
  const deniesRecent = [];
  const allRecent = [];
  const sessionLastDenied = new Map();
  let correctionOpportunities = 0;
  let oneTurnCorrections = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let v;
    try {
      v = JSON.parse(trimmed);
    } catch {
      continue;
    }
    totalCalls += 1;
    const isAllow = v.allow !== false;
    const isEnforced = Boolean(v.enforced);
    const latency = Number(v.latency_ms) || 0;
    latencies.push(latency);
    const sessionKey = String(v.session_id || 'default');

    if (isAllow) {
      allowed += 1;
      if (sessionLastDenied.get(sessionKey)) {
        oneTurnCorrections += 1;
        sessionLastDenied.delete(sessionKey);
      }
    } else {
      denied += 1;
      if (isEnforced) enforcedDenies += 1;
      if (!sessionLastDenied.get(sessionKey)) {
        correctionOpportunities += 1;
        sessionLastDenied.set(sessionKey, true);
      }
    }

    let ruleIds = Array.isArray(v.rule_ids) ? v.rule_ids.map(String) : [];
    if (ruleIds.length === 0) {
      if (typeof v.rule_id === 'string' && v.rule_id) {
        ruleIds = [v.rule_id];
      } else if (Array.isArray(v.findings)) {
        ruleIds = v.findings.map((f) => f?.rule_id).filter(Boolean).map(String);
      }
    }
    if (!isAllow) {
      for (const r of ruleIds) {
        ruleCounts.set(r, (ruleCounts.get(r) || 0) + 1);
      }
    }

    const ev = {
      ts: String(v.ts || ''),
      runtime: String(v.runtime || 'agent'),
      mode: String(v.mode || 'enforce'),
      rule_id: ruleIds[0] || null,
      rule_ids: ruleIds,
      allow: isAllow,
      enforced: isEnforced,
      latency_ms: latency,
      tool_name: String(v.tool_name || 'Bash'),
      command_head: String(v.command_head || ''),
      command_preview: String(v.command_preview || '').slice(0, 160),
      findings_count: Number(v.findings_count) || 0,
      message: v.message || v.reason ? String(v.message || v.reason).slice(0, 180) : null,
    };

    if (!isAllow) {
      deniesRecent.push(ev);
      if (deniesRecent.length > 24) deniesRecent.shift();
    }
    allRecent.push(ev);
    if (allRecent.length > 18) allRecent.shift();
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies.length ? latencies[Math.floor(latencies.length / 2)] : 0;
  const p95 = latencies.length
    ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]
    : 0;
  const selfCorrectionPct =
    correctionOpportunities > 0
      ? Math.round((oneTurnCorrections / correctionOpportunities) * 1000) / 10
      : 100;

  const topRules = [...ruleCounts.entries()]
    .map(([rule_id, count]) => ({ rule_id, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const recentEvents = [...deniesRecent, ...allRecent.filter((e) => e.allow).slice(-6)]
    .sort((a, b) => b.ts.localeCompare(a.ts))
    .slice(0, 20);

  return {
    total_calls: totalCalls,
    allowed,
    denied,
    enforced_denies: enforcedDenies,
    p50_ms: p50,
    p95_ms: p95,
    self_correction_pct: selfCorrectionPct,
    est_tokens_saved: enforcedDenies * 12500,
    top_rules: topRules,
    recent_events: recentEvents,
  };
}

function classifyPrNode(node) {
  const rawState = String(node.state || 'OPEN').toUpperCase();
  const isDraft = Boolean(node.isDraft);
  const mergeable = String(node.mergeable || 'UNKNOWN');

  let checksTotal = 0;
  let checksPassed = 0;
  let checksFailed = 0;
  let checksPending = 0;
  const checks = [];

  const contexts =
    node?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes || [];
  for (const ctx of contexts) {
    checksTotal += 1;
    const name = String(ctx.name || ctx.context || 'check');
    const detailsUrl = String(ctx.detailsUrl || ctx.targetUrl || '');
    const conclusion = String(ctx.conclusion || ctx.state || '').toUpperCase();
    const status = String(ctx.status || '').toUpperCase();
    let bucket = 'passed';
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) {
      checksPassed += 1;
      bucket = 'passed';
    } else if (
      ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(conclusion)
    ) {
      checksFailed += 1;
      bucket = 'failed';
    } else if (
      ['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING'].includes(status) ||
      ['PENDING', 'EXPECTED', ''].includes(conclusion)
    ) {
      checksPending += 1;
      bucket = 'pending';
    } else {
      checksPassed += 1;
      bucket = 'passed';
    }
    checks.push({ name, bucket, status, conclusion, details_url: detailsUrl });
  }

  const reviewers = [];
  const seenReviewers = new Set();
  for (const rev of node?.latestReviews?.nodes || []) {
    const login = rev?.author?.login;
    if (login && !seenReviewers.has(login)) {
      seenReviewers.add(login);
      reviewers.push({ login, state: String(rev.state || 'COMMENTED') });
    }
  }
  for (const req of node?.reviewRequests?.nodes || []) {
    const login = req?.requestedReviewer?.login || req?.requestedReviewer?.name;
    if (login && !seenReviewers.has(login)) {
      seenReviewers.add(login);
      reviewers.push({ login, state: 'PENDING' });
    }
  }

  const files = (node?.files?.nodes || []).map((f) => ({
    path: String(f.path || ''),
    additions: Number(f.additions) || 0,
    deletions: Number(f.deletions) || 0,
    change_type: String(f.changeType || 'MODIFIED'),
  }));

  const unresolvedThreads = (node?.reviewThreads?.nodes || []).filter(
    (t) => t && t.isResolved === false,
  ).length;

  let normalizedState = 'open_ready';
  if (rawState === 'MERGED') normalizedState = 'merged';
  else if (rawState === 'CLOSED') normalizedState = 'closed';
  else if (isDraft) normalizedState = 'draft';
  else if (mergeable === 'CONFLICTING') normalizedState = 'conflicting';
  else if (checksFailed > 0) normalizedState = 'ci_failed';
  else if (unresolvedThreads > 0) normalizedState = 'needs_thread_fix';
  else if (checksPending > 0) normalizedState = 'ci_running';

  const repo = node?.repository?.nameWithOwner || 'unknown/repo';
  const org = repo.split('/')[0] || 'org';
  const number = Number(node.number) || 0;
  let ciSummary = 'No CI checks reported';
  if (rawState === 'MERGED') {
    ciSummary =
      checksTotal > 0 ? `${checksPassed}/${checksTotal} passed · merged` : 'Merged to default branch';
  } else if (checksFailed > 0) {
    ciSummary = `${checksFailed} failed / ${checksTotal} checks`;
  } else if (checksPending > 0) {
    ciSummary = `${checksPending} running / ${checksTotal} checks`;
  } else if (checksTotal > 0) {
    ciSummary = `${checksPassed}/${checksTotal} checks green`;
  }

  return {
    id: `${repo}#${number}`,
    repo,
    org,
    number,
    title: String(node.title || ''),
    url: String(node.url || ''),
    author: String(node?.author?.login || 'bot'),
    head_ref: String(node.headRefName || ''),
    base_ref: String(node.baseRefName || 'main'),
    body: String(node.body || '').slice(0, 6000),
    state: normalizedState,
    raw_state: rawState,
    is_draft: isDraft,
    checks_passed: checksPassed,
    checks_total: checksTotal,
    checks_failed: checksFailed,
    checks_pending: checksPending,
    checks,
    reviewers,
    files,
    changed_files: Number(node.changedFiles) || files.length,
    unresolved_threads: unresolvedThreads,
    mergeable,
    updated_at: String(node.updatedAt || ''),
    merged_at: node.mergedAt || null,
    additions: Number(node.additions) || 0,
    deletions: Number(node.deletions) || 0,
    ci_summary: ciSummary,
  };
}

let localScanCache = null;
let prCache = null;

async function fetchLivePrs(forceRefresh = false) {
  if (!forceRefresh && prCache && Date.now() - prCache.ts < 45000) {
    return prCache.data;
  }
  const orgs = (process.env.ASSAY_PR_ORGS || 'dcc-mcp,try-auroraview,vx-org')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const orgQuery = orgs.map((o) => `org:${o}`).join(' ');
  const openQ = `is:pr is:open archived:false ${orgQuery} sort:updated-desc`;
  const mergedQ = `is:pr is:merged archived:false ${orgQuery} sort:updated-desc`;

  const query = `
query($openQ: String!, $mergedQ: String!) {
  openPrs: search(query: $openQ, type: ISSUE, first: 14) {
    nodes {
      ... on PullRequest {
        number title body url state isDraft mergeable headRefName baseRefName updatedAt mergedAt additions deletions changedFiles
        author { login }
        repository { nameWithOwner }
        latestReviews(first: 8) { nodes { state author { login } } }
        reviewRequests(first: 6) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
        files(first: 25) { nodes { path additions deletions changeType } }
        reviewThreads(first: 20) { nodes { isResolved } }
        commits(last: 1) {
          nodes { commit { statusCheckRollup { contexts(first: 30) { nodes {
            ... on CheckRun { name conclusion status detailsUrl }
            ... on StatusContext { context state targetUrl }
          } } } } }
        }
      }
    }
  }
  mergedPrs: search(query: $mergedQ, type: ISSUE, first: 10) {
    nodes {
      ... on PullRequest {
        number title body url state isDraft mergeable headRefName baseRefName updatedAt mergedAt additions deletions changedFiles
        author { login }
        repository { nameWithOwner }
        latestReviews(first: 8) { nodes { state author { login } } }
        reviewRequests(first: 6) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
        files(first: 25) { nodes { path additions deletions changeType } }
        reviewThreads(first: 10) { nodes { isResolved } }
        commits(last: 1) {
          nodes { commit { statusCheckRollup { contexts(first: 20) { nodes {
            ... on CheckRun { name conclusion status detailsUrl }
            ... on StatusContext { context state targetUrl }
          } } } } }
        }
      }
    }
  }
}`;

  const raw = await runHidden('gh', [
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    '-f',
    `openQ=${openQ}`,
    '-f',
    `mergedQ=${mergedQ}`,
  ]);
  const parsed = JSON.parse(raw);
  const openNodes = parsed?.data?.openPrs?.nodes || [];
  const mergedNodes = parsed?.data?.mergedPrs?.nodes || [];
  const items = [...openNodes, ...mergedNodes]
    .filter((n) => n && typeof n.number === 'number')
    .map(classifyPrNode)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const data = {
    generated_at: new Date().toISOString(),
    source: 'github-live',
    orgs,
    items,
  };
  prCache = { ts: Date.now(), data };
  return data;
}

async function buildSnapshot(projectDir, includeLocal = true, forceRefresh = false) {
  const assayBin = findAssayBin();
  const stateDir = resolveStateDir(projectDir);
  let assayVersion = null;
  try {
    assayVersion = (await runHidden(assayBin, ['--version'], 5000)).trim();
  } catch {
    assayVersion = null;
  }

  let platformTokens = null;
  if (stateDir) {
    const cacheFile = path.join(stateDir, 'assay-tokens-cache.json');
    if (fs.existsSync(cacheFile) && assayVersion) {
      try {
        const raw = await runHidden(assayBin, [
          'tokens',
          'summary',
          '--cache',
          cacheFile,
          '--format',
          'json',
        ]);
        platformTokens = JSON.parse(raw);
      } catch {
        platformTokens = null;
      }
    }
    if (!platformTokens) {
      const summaryFile = path.join(stateDir, 'tokens-summary.json');
      if (fs.existsSync(summaryFile)) {
        try {
          platformTokens = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
        } catch {
          platformTokens = null;
        }
      }
    }
  }

  let localTokens = null;
  if (includeLocal && assayVersion) {
    if (!forceRefresh && localScanCache && Date.now() - localScanCache.ts < 45000) {
      localTokens = localScanCache.data;
    } else {
      try {
        const raw = await runHidden(
          assayBin,
          ['tokens', 'scan', '--since', '48h', '--format', 'json'],
          25000,
        );
        localTokens = JSON.parse(raw);
        localScanCache = { ts: Date.now(), data: localTokens };
      } catch {
        localTokens = null;
      }
    }
  }

  let watch = null;
  if (stateDir) {
    const watchPath = path.join(stateDir, 'latest-watch.json');
    if (fs.existsSync(watchPath)) {
      try {
        watch = JSON.parse(fs.readFileSync(watchPath, 'utf8'));
      } catch {
        watch = null;
      }
    }
  }

  return {
    generated_at: new Date().toISOString(),
    assay_cli_available: Boolean(assayVersion),
    assay_version: assayVersion,
    hook_mode: readHookMode(stateDir),
    state_dir: stateDir,
    platform_tokens: platformTokens,
    local_tokens: localTokens,
    guardrails: loadGuardrailStats(stateDir),
    watch,
  };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function installAssayMiddleware(middlewares, projectDir) {
  middlewares.use(async (req, res, next) => {
    const urlStr = req.url || '';
    if (!urlStr.startsWith('/__assay/') && !urlStr.startsWith('/__external/')) {
      next();
      return;
    }
    const url = new URL(urlStr, 'http://127.0.0.1');
    try {
      if (url.pathname === '/__external/providers' && req.method === 'GET') {
        sendJson(res, 200, listExternalProviders());
        return;
      }
      if (url.pathname === '/__external/sessions' && req.method === 'GET') {
        const limit = Number(url.searchParams.get('limit')) || 40;
        const source = url.searchParams.get('source') || 'all';
        const q = url.searchParams.get('q') || '';
        const space = url.searchParams.get('space') || '';
        sendJson(res, 200, await listLiveExternalSessions({ limit, source, q, space }));
        return;
      }
      if (url.pathname === '/__external/session' && req.method === 'GET') {
        const source = url.searchParams.get('source') || '';
        const externalId = url.searchParams.get('external_id') || '';
        const filePath = url.searchParams.get('file_path') || '';
        sendJson(res, 200, await readLiveExternalSession(source, externalId, filePath));
        return;
      }
      if (url.pathname === '/__external/digest' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const parsed = body ? JSON.parse(body) : {};
        sendJson(
          res,
          200,
          await buildExternalSessionDigest(
            parsed.source || '',
            parsed.external_id || '',
            parsed.file_path || '',
            Number(parsed.max_chars) || 4200,
          ),
        );
        return;
      }
      if (url.pathname === '/__external/continue' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const parsed = body ? JSON.parse(body) : {};
        const digestPayload = await buildExternalSessionDigest(
          parsed.source || '',
          parsed.external_id || '',
          parsed.file_path || '',
          4200,
        );
        const plan = resolveContinuePlan(
          parsed.source || '',
          parsed.target_backend || parsed.source || '',
          digestPayload.session,
        );
        sendJson(res, 200, { plan, ...digestPayload });
        return;
      }
      if (url.pathname === '/__external/resolve-context' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const parsed = body ? JSON.parse(body) : {};
        sendJson(
          res,
          200,
          resolveWorkspaceContext(projectDir, parsed.prompt || '', parsed.recentPaths || []),
        );
        return;
      }
      if (url.pathname === '/__assay/snapshot' && req.method === 'GET') {
        const includeLocal = url.searchParams.get('local') !== '0';
        const force = url.searchParams.get('force') === '1';
        const payload = await buildSnapshot(projectDir, includeLocal, force);
        sendJson(res, 200, payload);
        return;
      }
      if (url.pathname === '/__assay/prs' && req.method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const payload = await fetchLivePrs(force);
        sendJson(res, 200, payload);
        return;
      }
      if (url.pathname === '/__assay/hook-mode' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const parsed = body ? JSON.parse(body) : {};
        const stateDir = resolveStateDir(projectDir);
        const result = writeHookMode(stateDir, parsed.mode);
        sendJson(res, 200, result);
        return;
      }
      sendJson(res, 404, { error: 'unknown assay endpoint' });
    } catch (err) {
      sendJson(res, 500, { error: String(err?.message || err) });
    }
  });
}

export function assayDevBridgePlugin(projectDir) {
  return {
    name: 'dcc-buddy-assay-bridge',
    configureServer(server) {
      installAssayMiddleware(server.middlewares, projectDir);
    },
    configurePreviewServer(server) {
      installAssayMiddleware(server.middlewares, projectDir);
    },
  };
}
