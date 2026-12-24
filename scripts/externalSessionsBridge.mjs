import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let sqliteModulePromise = null;
async function getSqliteSync() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import('node:sqlite')
      .then((m) => m.DatabaseSync)
      .catch(() => null);
  }
  return sqliteModulePromise;
}

const PROVIDERS = [
  {
    id: 'codex',
    aliases: ['openai-codex'],
    display_name: 'Codex',
    icon_id: 'Codex',
    data_roots: ['.codex/sessions', '.codex'],
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: true,
      can_fork: true,
      native_resume_mode: 'acp_thread_resume',
    },
  },
  {
    id: 'claude-code',
    aliases: ['claude'],
    display_name: 'Claude Code',
    icon_id: 'ClaudeCode',
    data_roots: ['.claude/projects', '.claude'],
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: true,
      can_fork: true,
      native_resume_mode: 'cli_resume',
    },
  },
  {
    id: 'antigravity',
    aliases: ['agy', '反重力'],
    display_name: '反重力',
    icon_id: 'Antigravity',
    data_roots: ['.gemini/antigravity/brain'],
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'child_conversation',
    },
  },
  {
    id: 'codebuddy',
    aliases: ['codebuddy-code'],
    display_name: 'CodeBuddy',
    icon_id: 'CodeBuddy',
    data_roots: ['.codebuddy/projects', '.codebuddy'],
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: true,
      can_fork: true,
      native_resume_mode: 'cli_resume',
    },
  },
  {
    id: 'workbuddy',
    aliases: ['workbuddy-code'],
    display_name: 'WorkBuddy',
    icon_id: 'WorkBuddy',
    data_roots: ['.workbuddy/projects', '.workbuddy/workbuddy.db'],
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: true,
      can_fork: true,
      native_resume_mode: 'cli_resume',
    },
  },
  {
    id: 'openmausbot',
    aliases: ['mausbot'],
    display_name: 'OpenMausBot',
    icon_id: 'OpenClaw',
    data_roots: ['.openmausbot/registry.db', '.openmausbot'],
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'fork_only',
    },
  },
  {
    id: 'grok-bot',
    aliases: ['grok', 'grokbot'],
    display_name: 'Grok Bot',
    icon_id: 'GrokBot',
    data_roots: ['.grokbot', '.grok'],
    capabilities: {
      can_list: false,
      can_read: false,
      can_search: false,
      can_digest: false,
      can_native_resume: false,
      can_fork: false,
      native_resume_mode: 'fork_only',
    },
  },
  {
    id: 'dsh',
    aliases: ['deepseek-harness'],
    display_name: 'DeepSeek Harness',
    icon_id: 'DeepSeek',
    data_roots: ['.dsh/sessions', '.dsh'],
    capabilities: {
      can_list: false,
      can_read: false,
      can_search: false,
      can_digest: false,
      can_native_resume: false,
      can_fork: false,
      native_resume_mode: 'fork_only',
    },
  },
];

function canonicalSource(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (!k || k === 'all') return 'all';
  for (const p of PROVIDERS) {
    if (p.id === k || p.aliases.some((a) => a.toLowerCase() === k || a === String(raw || '').trim())) {
      return p.id;
    }
  }
  return k;
}

function folderBasename(p) {
  const clean = String(p || '').trim().replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function stripSystemReminders(text) {
  return String(text || '')
    .replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<attached_files[\s\S]*?<\/attached_files>/gi, '')
    .replace(/<system_instruction[\s\S]*?<\/system_instruction>/gi, '')
    .replace(/<ide_opened_file[\s\S]*?<\/ide_opened_file>/gi, '')
    .replace(/<\/?(?:user_query|user_request)>/gi, '')
    .trim();
}

function cleanTitle(raw, maxChars = 56) {
  const single = stripSystemReminders(raw)
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (single.length <= maxChars) return single;
  return `${single.slice(0, maxChars)}…`;
}

function extractUserRequest(content) {
  const str = String(content || '');
  const start = str.indexOf('<USER_REQUEST>');
  if (start >= 0) {
    const after = str.slice(start + '<USER_REQUEST>'.length);
    const end = after.indexOf('</USER_REQUEST>');
    return (end >= 0 ? after.slice(0, end) : after).trim();
  }
  return stripSystemReminders(str);
}

function isBoilerplate(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  return (
    t.startsWith('<app-context>') ||
    t.startsWith('<developer_instructions>') ||
    t.startsWith('<environment_context>') ||
    t.startsWith('<INSTRUCTIONS>') ||
    t.startsWith('# AGENTS.md') ||
    t.startsWith('The following is a <SYSTEM_MESSAGE>') ||
    t.startsWith('<CONTEXT_SUMMARY>')
  );
}

function extractTextFromContent(val) {
  if (typeof val === 'string') return stripSystemReminders(val);
  if (Array.isArray(val)) {
    return val
      .filter((item) => item && ['text', 'input_text', 'output_text'].includes(item.type) && item.text)
      .map((item) => stripSystemReminders(String(item.text)))
      .filter(Boolean)
      .join('\n\n');
  }
  return '';
}

function isSafeImageSrc(src) {
  const s = String(src || '').trim();
  if (!s || s.length > 2_000_000) return false;
  return /^(?:data:image\/|https?:\/\/|file:\/\/)/i.test(s);
}

function extractImagesFromContent(val) {
  if (!Array.isArray(val)) return [];
  const out = [];
  for (const item of val) {
    if (out.length >= 8) break;
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'input_image' || item.type === 'image' || item.type === 'image_url') {
      const direct =
        typeof item.image_url === 'string'
          ? item.image_url
          : item.image_url?.url || item.url || item.source?.url;
      if (direct && isSafeImageSrc(direct)) {
        out.push({ src: String(direct).trim(), alt: item.alt ? String(item.alt) : undefined });
        continue;
      }
      if (
        item.source?.media_type &&
        String(item.source.media_type).startsWith('image/') &&
        typeof item.source.data === 'string' &&
        item.source.data.length <= 1_800_000
      ) {
        out.push({ src: `data:${item.source.media_type};base64,${item.source.data}` });
      }
    }
  }
  return out;
}

function extractToolsFromContent(val) {
  if (!Array.isArray(val)) return [];
  const out = [];
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    if (
      (item.type === 'tool_use' || item.type === 'function_call' || item.type === 'custom_tool_call') &&
      item.name
    ) {
      const clean = String(item.name).trim();
      if (clean && out.length < 24) out.push(clean);
    }
  }
  return out;
}

function isSafePathSegment(segment) {
  return (
    typeof segment === 'string' &&
    segment.length > 0 &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.includes('/') &&
    !segment.includes('\\') &&
    !segment.includes('\0')
  );
}

function collectRecentJsonl(root, maxDepth, canonicalRoot = null, out = []) {
  if (maxDepth <= 0 || !fs.existsSync(root)) return out;
  let rootReal = canonicalRoot;
  if (!rootReal) {
    try {
      rootReal = fs.realpathSync(root);
    } catch {
      return out;
    }
  }
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    // Never traverse symbolic links during discovery to avoid escaping provider roots.
    if (ent.isSymbolicLink()) continue;
    const full = path.join(root, ent.name);
    if (ent.isDirectory()) {
      try {
        const dirReal = fs.realpathSync(full);
        const cmpRoot = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
        const cmpDir = process.platform === 'win32' ? dirReal.toLowerCase() : dirReal;
        const rel = path.relative(cmpRoot, cmpDir);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
        collectRecentJsonl(dirReal, maxDepth - 1, rootReal, out);
      } catch {}
    } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      const confined = resolveConfinedRegularFile(full, rootReal, '.jsonl');
      if (!confined) continue;
      try {
        const st = fs.statSync(confined);
        if (st.isFile() && st.size > 400) out.push({ mtimeMs: st.mtimeMs, path: confined });
      } catch {}
    }
  }
  return out;
}

function makeHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getProviderRoot(home, canon) {
  switch (canon) {
    case 'codex':
      return path.join(home, '.codex', 'sessions');
    case 'claude-code':
      return path.join(home, '.claude', 'projects');
    case 'antigravity':
      return path.join(home, '.gemini', 'antigravity', 'brain');
    case 'codebuddy':
      return path.join(home, '.codebuddy', 'projects');
    case 'workbuddy':
      return path.join(home, '.workbuddy', 'projects');
    case 'openmausbot':
      return path.join(home, '.openmausbot');
    default:
      return null;
  }
}

export function resolveConfinedRegularFile(candidatePath, rootDir, requiredExt = '.jsonl') {
  if (!candidatePath || !rootDir) return null;
  let rootReal;
  let fileReal;
  try {
    rootReal = fs.realpathSync(rootDir);
    fileReal = fs.realpathSync(candidatePath);
  } catch {
    return null;
  }
  const cmpRoot = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
  const cmpFile = process.platform === 'win32' ? fileReal.toLowerCase() : fileReal;
  const rel = path.relative(cmpRoot, cmpFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  try {
    const st = fs.lstatSync(fileReal);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }
  if (requiredExt && !fileReal.toLowerCase().endsWith(requiredExt.toLowerCase())) {
    return null;
  }
  return fileReal;
}

export function openConfinedRegularFile(candidatePath, rootDir, requiredExt = '.jsonl') {
  const fileReal = resolveConfinedRegularFile(candidatePath, rootDir, requiredExt);
  if (!fileReal) return null;
  let preStat;
  try {
    preStat = fs.lstatSync(fileReal);
  } catch {
    return null;
  }
  if (!preStat.isFile()) return null;

  const openFlags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);
  let fd;
  try {
    fd = fs.openSync(fileReal, openFlags);
  } catch {
    return null;
  }
  try {
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile()) {
      fs.closeSync(fd);
      return null;
    }
    if (
      (typeof preStat.dev === 'number' &&
        typeof fdStat.dev === 'number' &&
        preStat.dev !== fdStat.dev) ||
      (typeof preStat.ino === 'number' &&
        typeof fdStat.ino === 'number' &&
        preStat.ino !== 0 &&
        fdStat.ino !== 0 &&
        preStat.ino !== fdStat.ino)
    ) {
      fs.closeSync(fd);
      return null;
    }
    // Re-verify canonical containment after opening the handle.
    if (resolveConfinedRegularFile(fileReal, rootDir, requiredExt) !== fileReal) {
      fs.closeSync(fd);
      return null;
    }
    return { fd, stat: fdStat, realPath: fileReal };
  } catch {
    try {
      fs.closeSync(fd);
    } catch {}
    return null;
  }
}

function readExactBytes(fd, byteCount, position) {
  const buf = Buffer.alloc(byteCount);
  let offset = 0;
  while (offset < byteCount) {
    const n = fs.readSync(fd, buf, offset, byteCount - offset, position + offset);
    if (n <= 0) break;
    offset += n;
  }
  return buf.subarray(0, offset);
}

function readBoundedJsonlFromFd(fd, st, loadMessages = false) {
  if (!st.isFile()) {
    throw makeHttpError(400, 'session transcript must be a regular file');
  }
  const maxWhole = loadMessages ? 3 * 1024 * 1024 : 256 * 1024;
  // Keep detail header window at least as large as listing window (192 KiB).
  const headLen = 192 * 1024;
  const tailLen = loadMessages ? 3 * 1024 * 1024 : 64 * 1024;
  const size = st.size;
  if (size <= maxWhole) {
    const whole = readExactBytes(fd, size, 0);
    return { mtimeMs: st.mtimeMs, raw: whole.toString('utf8') };
  }
  const headBytes = Math.min(headLen, size);
  let headStr = readExactBytes(fd, headBytes, 0).toString('utf8');
  const lastNl = headStr.lastIndexOf('\n');
  if (lastNl > 0) headStr = headStr.slice(0, lastNl);

  const tailOffset = Math.max(0, size - tailLen);
  const tailBytes = Math.min(tailLen, size - tailOffset);
  let tailStr = readExactBytes(fd, tailBytes, tailOffset).toString('utf8');
  const firstNl = tailStr.indexOf('\n');
  if (firstNl >= 0) tailStr = tailStr.slice(firstNl + 1);

  return { mtimeMs: st.mtimeMs, raw: `${headStr}\n${tailStr}` };
}

function readConfinedBoundedJsonl(candidatePath, rootDir, loadMessages = false) {
  const opened = openConfinedRegularFile(candidatePath, rootDir, '.jsonl');
  if (!opened) {
    throw makeHttpError(403, 'external session path outside provider root');
  }
  try {
    const res = readBoundedJsonlFromFd(opened.fd, opened.stat, loadMessages);
    return { ...res, realPath: opened.realPath };
  } finally {
    fs.closeSync(opened.fd);
  }
}

export function readBoundedJsonl(filePath, loadMessages = false) {
  const preStat = fs.statSync(filePath);
  if (!preStat.isFile()) {
    throw makeHttpError(400, 'session transcript must be a regular file');
  }
  const openFlags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);
  const fd = fs.openSync(filePath, openFlags);
  try {
    const st = fs.fstatSync(fd);
    return readBoundedJsonlFromFd(fd, st, loadMessages);
  } finally {
    fs.closeSync(fd);
  }
}

function loadCodexIndex(codexRoot) {
  const map = new Map();
  const idxPath = path.join(codexRoot, 'session_index.jsonl');
  if (!fs.existsSync(idxPath)) return map;
  try {
    for (const line of fs.readFileSync(idxPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object' && !Array.isArray(obj) && obj.id && obj.thread_name) {
          map.set(String(obj.id), String(obj.thread_name).trim());
        }
      } catch {}
    }
  } catch {}
  return map;
}

async function loadWorkbuddyTitleIndex(home) {
  const map = new Map();
  const dbPath = path.join(home, '.workbuddy', 'workbuddy.db');
  if (!fs.existsSync(dbPath)) return map;
  try {
    const DatabaseSync = await getSqliteSync();
    if (!DatabaseSync) return map;
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          "SELECT id, COALESCE(NULLIF(custom_title, ''), title) AS t, cwd FROM sessions WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 600",
        )
        .all();
      for (const r of rows) {
        if (r.id && r.t) map.set(String(r.id), { title: String(r.t).trim(), cwd: r.cwd ? String(r.cwd) : null });
      }
    } finally {
      db.close();
    }
  } catch {}
  return map;
}

async function listOpenMausBotSessions(home, limit) {
  const dbPath = path.join(home, '.openmausbot', 'registry.db');
  if (!fs.existsSync(dbPath)) return [];
  try {
    const DatabaseSync = await getSqliteSync();
    if (!DatabaseSync) return [];
    const mtimeMs = fs.statSync(dbPath).mtimeMs;
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare('SELECT thread_id, owner_kind, record FROM threads ORDER BY rowid DESC LIMIT ?')
        .all(limit);
      const out = [];
      for (const row of rows) {
        let rec;
        try {
          rec = JSON.parse(String(row.record || '{}'));
        } catch {
          continue;
        }
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
        const title = cleanTitle(rec.title || `Bot Thread ${String(row.thread_id).slice(0, 8)}`, 56);
        const rawTs = Number(rec.updatedAt || rec.createdAt || 0);
        const epochSec = rawTs > 10_000_000_000 ? Math.floor(rawTs / 1000) : rawTs > 0 ? rawTs : Math.floor(mtimeMs / 1000);
        out.push({
          id: `ext:openmausbot:${row.thread_id}`,
          source: 'openmausbot',
          icon_id: 'OpenClaw',
          external_id: String(row.thread_id),
          title,
          preview: `${row.owner_kind || 'bot'} · ${title}`,
          project_dir: null,
          space_name: null,
          git_branch: null,
          updated_at: new Date(epochSec * 1000).toISOString(),
          updated_epoch: epochSec,
          message_count: 1,
          file_path: dbPath,
          can_native_resume: false,
          native_resume_mode: 'fork_only',
          resume_command: null,
        });
      }
      return out;
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export function parseClaudeFile(filePath, loadMessages = false, rootDir = null) {
  let raw, mtimeMs;
  let effectivePath = filePath;
  try {
    const res = rootDir
      ? readConfinedBoundedJsonl(filePath, rootDir, loadMessages)
      : readBoundedJsonl(filePath, loadMessages);
    raw = res.raw;
    mtimeMs = res.mtimeMs;
    if (res.realPath) effectivePath = res.realPath;
  } catch {
    return null;
  }
  let sessionId = path.basename(effectivePath, '.jsonl');
  let cwd = null;
  let gitBranch = null;
  let parentSessionId = null;
  let isSubagent = false;
  let title = '';
  let preview = '';
  let msgCount = 0;
  const messages = [];

  for (const [i, line] of raw.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let v;
    try {
      v = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (v.sessionId) sessionId = String(v.sessionId);
    if (!parentSessionId && v.parentSessionId && String(v.parentSessionId) !== sessionId) {
      parentSessionId = String(v.parentSessionId);
      isSubagent = true;
    }
    if (v.isSidechain === true) isSubagent = true;
    if (!cwd) cwd = v.cwd || v?.attachment?.snapshot?.workingDirectory || null;
    if (!gitBranch && v.gitBranch) gitBranch = String(v.gitBranch);

    if (v.type === 'user' || v.type === 'assistant') {
      const contentVal = v?.message?.content;
      const text = extractTextFromContent(contentVal);
      const images = loadMessages ? extractImagesFromContent(contentVal) : [];
      const tools = loadMessages ? extractToolsFromContent(contentVal) : [];
      if (isBoilerplate(text) && images.length === 0) continue;
      msgCount += 1;
      if (v.type === 'user' && !title && text) title = cleanTitle(text, 56);
      if (text) preview = cleanTitle(text, 96);
      if (loadMessages) {
        messages.push({
          id: `claude-${i}`,
          role: v.type,
          text,
          timestamp: v.timestamp || null,
          model: v?.message?.model || null,
          ...(images.length ? { images } : {}),
          ...(tools.length ? { tools } : {}),
        });
      }
    }
  }
  if (!msgCount || !title) return null;
  return {
    session: {
      id: `ext:claude-code:${sessionId}`,
      source: 'claude-code',
      icon_id: 'ClaudeCode',
      external_id: sessionId,
      title,
      preview,
      project_dir: cwd,
      space_name: cwd ? folderBasename(cwd) : null,
      git_branch: gitBranch,
      updated_at: new Date(mtimeMs).toISOString(),
      updated_epoch: Math.floor(mtimeMs / 1000),
      message_count: msgCount,
      file_path: effectivePath,
      can_native_resume: true,
      native_resume_mode: 'cli_resume',
      resume_command: `claude --resume ${sessionId}`,
      ...(parentSessionId ? { parent_session_id: parentSessionId } : {}),
      is_subagent: isSubagent,
    },
    messages,
  };
}

export function parseCodexFile(filePath, indexTitles, loadMessages = false, rootDir = null) {
  let raw, mtimeMs;
  let effectivePath = filePath;
  try {
    const res = rootDir
      ? readConfinedBoundedJsonl(filePath, rootDir, loadMessages)
      : readBoundedJsonl(filePath, loadMessages);
    raw = res.raw;
    mtimeMs = res.mtimeMs;
    if (res.realPath) effectivePath = res.realPath;
  } catch {
    return null;
  }
  let sessionId = path.basename(effectivePath, '.jsonl');
  let cwd = null;
  let gitBranch = null;
  let parentSessionId = null;
  let agentNickname = null;
  let agentRole = null;
  let isSubagent = false;
  let title = '';
  let preview = '';
  let msgCount = 0;
  const messages = [];
  let pendingTools = [];

  for (const [i, line] of raw.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let v;
    try {
      v = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (v.type === 'session_meta') {
      if (v?.payload?.session_id || v?.payload?.id) sessionId = String(v.payload.session_id || v.payload.id);
      if (!cwd && v?.payload?.cwd) cwd = String(v.payload.cwd);
      if (!gitBranch && v?.payload?.git?.branch) gitBranch = String(v.payload.git.branch);
      const spawn = v?.payload?.source?.subagent?.thread_spawn;
      const pid = v?.payload?.parent_thread_id || spawn?.parent_thread_id || v?.payload?.forked_from_id;
      if (!parentSessionId && pid && String(pid) !== sessionId) parentSessionId = String(pid);
      const nick = v?.payload?.agent_nickname || spawn?.agent_nickname;
      if (!agentNickname && nick) agentNickname = String(nick).trim();
      const roleMeta = v?.payload?.agent_role || spawn?.agent_role;
      if (!agentRole && roleMeta) agentRole = String(roleMeta).trim();
      if (parentSessionId || v?.payload?.source?.subagent) isSubagent = true;
    } else if (
      v.type === 'response_item' &&
      (v?.payload?.type === 'function_call' || v?.payload?.type === 'custom_tool_call')
    ) {
      if (loadMessages && v?.payload?.name && pendingTools.length < 24) {
        pendingTools.push(String(v.payload.name).trim());
      }
    } else if (v.type === 'response_item' && v?.payload?.type === 'message') {
      const role = v.payload.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const text = extractTextFromContent(v.payload.content);
      const images = loadMessages ? extractImagesFromContent(v.payload.content) : [];
      if (isBoilerplate(text) && images.length === 0) continue;
      msgCount += 1;
      if (role === 'user' && !title && text) title = cleanTitle(text, 56);
      if (text) preview = cleanTitle(text, 96);
      if (loadMessages) {
        const msgTools = role === 'assistant' ? pendingTools : [];
        pendingTools = [];
        messages.push({
          id: `codex-${i}`,
          role,
          text,
          timestamp: v.timestamp || null,
          model: null,
          ...(images.length ? { images } : {}),
          ...(msgTools.length ? { tools: msgTools } : {}),
        });
      }
    }
  }
  if (indexTitles && indexTitles.has(sessionId)) title = cleanTitle(indexTitles.get(sessionId), 56);
  if (!msgCount || !title) return null;
  return {
    session: {
      id: `ext:codex:${sessionId}`,
      source: 'codex',
      icon_id: 'Codex',
      external_id: sessionId,
      title,
      preview,
      project_dir: cwd,
      space_name: cwd ? folderBasename(cwd) : null,
      git_branch: gitBranch,
      updated_at: new Date(mtimeMs).toISOString(),
      updated_epoch: Math.floor(mtimeMs / 1000),
      message_count: msgCount,
      file_path: effectivePath,
      can_native_resume: true,
      native_resume_mode: 'acp_thread_resume',
      resume_command: `codex resume ${sessionId}`,
      ...(parentSessionId ? { parent_session_id: parentSessionId } : {}),
      ...(agentNickname ? { agent_nickname: agentNickname } : {}),
      ...(agentRole ? { agent_role: agentRole } : {}),
      is_subagent: isSubagent,
    },
    messages,
  };
}

export function parseAntigravityFile(filePath, convId, loadMessages = false, rootDir = null) {
  let raw, mtimeMs;
  let effectivePath = filePath;
  try {
    const res = rootDir
      ? readConfinedBoundedJsonl(filePath, rootDir, loadMessages)
      : readBoundedJsonl(filePath, loadMessages);
    raw = res.raw;
    mtimeMs = res.mtimeMs;
    if (res.realPath) effectivePath = res.realPath;
  } catch {
    return null;
  }
  let title = '';
  let preview = '';
  let msgCount = 0;
  const messages = [];

  for (const [i, line] of raw.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let v;
    try {
      v = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (v.type === 'USER_INPUT') {
      const cleaned = extractUserRequest(v.content);
      if (isBoilerplate(cleaned)) continue;
      msgCount += 1;
      if (!title) title = cleanTitle(cleaned, 56);
      preview = cleanTitle(cleaned, 96);
      if (loadMessages) {
        const imgs = Array.isArray(v.media)
          ? v.media
              .filter((m) => m && isSafeImageSrc(m.uri))
              .map((m) => ({ src: String(m.uri) }))
          : [];
        messages.push({
          id: `agy-${i}`,
          role: 'user',
          text: cleaned,
          timestamp: v.created_at || null,
          model: null,
          ...(imgs.length ? { images: imgs } : {}),
        });
      }
    } else if (v.type === 'PLANNER_RESPONSE' && typeof v.content === 'string' && v.content.trim()) {
      const reply = v.content.trim();
      msgCount += 1;
      preview = cleanTitle(reply, 96);
      if (loadMessages) {
        const tools = Array.isArray(v.tool_calls)
          ? v.tool_calls
              .map((tc) => (tc && tc.name ? String(tc.name).trim() : ''))
              .filter(Boolean)
              .slice(0, 24)
          : [];
        messages.push({
          id: `agy-${i}`,
          role: 'assistant',
          text: reply,
          timestamp: v.created_at || null,
          model: v.model || null,
          ...(tools.length ? { tools } : {}),
        });
      }
    }
  }
  if (!title && preview) title = cleanTitle(preview, 56);
  if (!msgCount || !title) return null;
  return {
    session: {
      id: `ext:antigravity:${convId}`,
      source: 'antigravity',
      icon_id: 'Antigravity',
      external_id: convId,
      title,
      preview,
      project_dir: null,
      space_name: null,
      git_branch: null,
      updated_at: new Date(mtimeMs).toISOString(),
      updated_epoch: Math.floor(mtimeMs / 1000),
      message_count: msgCount,
      file_path: effectivePath,
      can_native_resume: false,
      native_resume_mode: 'child_conversation',
      resume_command: `conversation://${convId}`,
    },
    messages,
  };
}

export function parseBuddyJsonlFile(
  filePath,
  source,
  iconId,
  titleIndex,
  loadMessages = false,
  rootDir = null,
) {
  let raw, mtimeMs;
  let effectivePath = filePath;
  try {
    const res = rootDir
      ? readConfinedBoundedJsonl(filePath, rootDir, loadMessages)
      : readBoundedJsonl(filePath, loadMessages);
    raw = res.raw;
    mtimeMs = res.mtimeMs;
    if (res.realPath) effectivePath = res.realPath;
  } catch {
    return null;
  }
  let sessionId = path.basename(effectivePath, '.jsonl');
  let cwd = null;
  let title = '';
  let preview = '';
  let msgCount = 0;
  const messages = [];

  for (const [i, line] of raw.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let v;
    try {
      v = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (v.type === 'session-meta' && v.sessionId) {
      sessionId = String(v.sessionId);
    } else if (v.type === 'file-history-snapshot' && !cwd && v.cwd) {
      cwd = String(v.cwd);
    } else if (v.type === 'message' && (v.role === 'user' || v.role === 'assistant')) {
      const text = extractTextFromContent(v.content);
      if (isBoilerplate(text)) continue;
      msgCount += 1;
      if (v.role === 'user' && !title) title = cleanTitle(text, 56);
      preview = cleanTitle(text, 96);
      if (loadMessages) {
        const ts = typeof v.timestamp === 'number'
          ? new Date(v.timestamp).toISOString()
          : (v.timestamp || null);
        messages.push({ id: `${source}-${i}`, role: v.role, text, timestamp: ts, model: null });
      }
    }
  }
  if (titleIndex && titleIndex.has(sessionId)) {
    const entry = titleIndex.get(sessionId);
    if (entry.title) title = cleanTitle(entry.title, 56);
    if (!cwd && entry.cwd) cwd = entry.cwd;
  }
  if (!msgCount || !title) return null;
  return {
    session: {
      id: `ext:${source}:${sessionId}`,
      source,
      icon_id: iconId,
      external_id: sessionId,
      title,
      preview,
      project_dir: cwd,
      space_name: cwd ? folderBasename(cwd) : null,
      git_branch: null,
      updated_at: new Date(mtimeMs).toISOString(),
      updated_epoch: Math.floor(mtimeMs / 1000),
      message_count: msgCount,
      file_path: effectivePath,
      can_native_resume: true,
      native_resume_mode: 'cli_resume',
      resume_command: `codebuddy --resume ${sessionId}`,
    },
    messages,
  };
}

export function listExternalProviders() {
  const home = os.homedir();
  return {
    contract_version: 'cuemesh.external-sessions.v1',
    providers: PROVIDERS.map((p) => ({
      ...p,
      available:
        Boolean(p.capabilities.can_list) &&
        p.data_roots.some((rel) => fs.existsSync(path.join(home, rel))),
    })),
  };
}

let cachedAllSessions = null;
let cachedAllAt = 0;

export async function discoverProviderSessions(home, canon, perSource = 12) {
  const collected = [];
  if (canon === 'codex') {
    const codexRoot = path.join(home, '.codex');
    const sessionsRoot = path.join(codexRoot, 'sessions');
    const codexIdx = loadCodexIndex(codexRoot);
    const codexFiles = collectRecentJsonl(sessionsRoot, 4).sort((a, b) => b.mtimeMs - a.mtimeMs);
    let n = 0;
    for (const f of codexFiles.slice(0, perSource * 2)) {
      try {
        const parsed = parseCodexFile(f.path, codexIdx, false, sessionsRoot);
        if (parsed) {
          collected.push(parsed.session);
          if (++n >= perSource) break;
        }
      } catch {}
    }
    return collected;
  }
  if (canon === 'claude-code') {
    const claudeRoot = path.join(home, '.claude', 'projects');
    const claudeFiles = collectRecentJsonl(claudeRoot, 3).sort((a, b) => b.mtimeMs - a.mtimeMs);
    let n = 0;
    for (const f of claudeFiles.slice(0, perSource * 2)) {
      try {
        const parsed = parseClaudeFile(f.path, false, claudeRoot);
        if (parsed) {
          collected.push(parsed.session);
          if (++n >= perSource) break;
        }
      } catch {}
    }
    return collected;
  }
  if (canon === 'antigravity') {
    const agyRoot = path.join(home, '.gemini', 'antigravity', 'brain');
    if (fs.existsSync(agyRoot)) {
      const agyFiles = [];
      try {
        for (const ent of fs.readdirSync(agyRoot, { withFileTypes: true })) {
          if (ent.isSymbolicLink() || !ent.isDirectory() || !isSafePathSegment(ent.name)) continue;
          const t = path.join(agyRoot, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
          const confined = resolveConfinedRegularFile(t, agyRoot, '.jsonl');
          if (!confined) continue;
          try {
            const st = fs.statSync(confined);
            if (st.isFile()) agyFiles.push({ mtimeMs: st.mtimeMs, id: ent.name, path: confined });
          } catch {}
        }
      } catch {}
      agyFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
      let n = 0;
      for (const f of agyFiles.slice(0, perSource * 2)) {
        try {
          const parsed = parseAntigravityFile(f.path, f.id, false, agyRoot);
          if (parsed) {
            collected.push(parsed.session);
            if (++n >= perSource) break;
          }
        } catch {}
      }
    }
    return collected;
  }
  if (canon === 'codebuddy') {
    const cbRoot = path.join(home, '.codebuddy', 'projects');
    const cbFiles = collectRecentJsonl(cbRoot, 3).sort((a, b) => b.mtimeMs - a.mtimeMs);
    let n = 0;
    for (const f of cbFiles.slice(0, perSource * 3)) {
      try {
        const parsed = parseBuddyJsonlFile(f.path, 'codebuddy', 'CodeBuddy', null, false, cbRoot);
        if (parsed) {
          collected.push(parsed.session);
          if (++n >= perSource) break;
        }
      } catch {}
    }
    return collected;
  }
  if (canon === 'workbuddy') {
    const wbRoot = path.join(home, '.workbuddy', 'projects');
    const wbIndex = await loadWorkbuddyTitleIndex(home);
    const wbFiles = collectRecentJsonl(wbRoot, 3).sort((a, b) => b.mtimeMs - a.mtimeMs);
    let n = 0;
    for (const f of wbFiles.slice(0, perSource * 3)) {
      try {
        const parsed = parseBuddyJsonlFile(f.path, 'workbuddy', 'WorkBuddy', wbIndex, false, wbRoot);
        if (parsed) {
          collected.push(parsed.session);
          if (++n >= perSource) break;
        }
      } catch {}
    }
    return collected;
  }
  if (canon === 'openmausbot') {
    return listOpenMausBotSessions(home, Math.min(perSource, 60));
  }
  return collected;
}

async function safeDiscoverProviderSessions(home, canon, perSource) {
  try {
    return await discoverProviderSessions(home, canon, perSource);
  } catch {
    return [];
  }
}

export async function listLiveExternalSessions(opts = 36) {
  const params = typeof opts === 'number' ? { limit: opts } : (opts || {});
  const maxItems = Math.max(6, Math.min(80, Number(params.limit) || 40));
  const sourceFilter = canonicalSource(params.source || 'all');
  const qLow = String(params.q || '').trim().toLowerCase();
  const spaceLow = String(params.space || '').trim().toLowerCase();

  let allSessions;
  if (cachedAllSessions && Date.now() - cachedAllAt < 10_000) {
    allSessions = cachedAllSessions;
  } else {
    const home = os.homedir();
    const perSource = 12;
    const collected = [
      ...(await safeDiscoverProviderSessions(home, 'codex', perSource)),
      ...(await safeDiscoverProviderSessions(home, 'claude-code', perSource)),
      ...(await safeDiscoverProviderSessions(home, 'antigravity', perSource)),
      ...(await safeDiscoverProviderSessions(home, 'codebuddy', perSource)),
      ...(await safeDiscoverProviderSessions(home, 'workbuddy', perSource)),
      ...(await safeDiscoverProviderSessions(home, 'openmausbot', 8)),
    ];

    collected.sort((a, b) => b.updated_epoch - a.updated_epoch);
    cachedAllSessions = collected;
    cachedAllAt = Date.now();
    allSessions = collected;
  }

  let filtered = allSessions;
  if (sourceFilter !== 'all') {
    filtered = filtered.filter((s) => canonicalSource(s.source) === sourceFilter);
  }
  if (qLow) {
    filtered = filtered.filter(
      (s) =>
        s.title.toLowerCase().includes(qLow) ||
        s.preview.toLowerCase().includes(qLow) ||
        (s.space_name || '').toLowerCase().includes(qLow) ||
        s.source.toLowerCase().includes(qLow),
    );
  }
  if (spaceLow) {
    filtered = filtered.filter((s) => (s.space_name || '').toLowerCase().includes(spaceLow));
  }

  const trimmed = filtered.slice(0, maxItems);
  const counts = {};
  for (const s of allSessions) counts[s.source] = (counts[s.source] || 0) + 1;
  return { generated_at: new Date().toISOString(), sessions: trimmed, counts };
}

export async function readLiveExternalSession(source, externalId, _filePath) {
  const canon = canonicalSource(source);
  const cleanId = String(externalId || '').trim();
  if (!cleanId) {
    throw makeHttpError(400, 'missing external_id');
  }
  const provider = PROVIDERS.find((p) => p.id === canon);
  if (!provider || !provider.capabilities.can_read) {
    throw makeHttpError(400, `unsupported source: ${source}`);
  }
  const home = os.homedir();
  if (canon === 'openmausbot') {
    const list = await listOpenMausBotSessions(home, 60);
    const hit = list.find((s) => s.external_id === cleanId);
    if (!hit) throw makeHttpError(404, 'openmausbot session not found');
    return {
      session: hit,
      messages: [
        {
          id: `openmausbot-meta-${cleanId}`,
          role: 'assistant',
          text: `OpenMausBot 线程：**${hit.title}**\n\n（只读索引自本地 \`registry.db\`，支持跨端分叉继续或通过 \`@\` 引用到主对话。）`,
          timestamp: hit.updated_at,
          model: 'openmausbot',
        },
      ],
    };
  }

  if (canon === 'antigravity' && !isSafePathSegment(cleanId)) {
    throw makeHttpError(400, 'invalid external_id');
  }

  const providerRoot = getProviderRoot(home, canon);
  if (!providerRoot || !fs.existsSync(providerRoot)) {
    throw makeHttpError(404, 'external session not found');
  }

  // Strictly resolve against server-side indexed transcripts rather than trusting client file_path.
  let indexed =
    Array.isArray(cachedAllSessions)
      ? cachedAllSessions.find(
          (s) => canonicalSource(s.source) === canon && s.external_id === cleanId,
        )
      : null;

  if (!indexed) {
    const scanned = await discoverProviderSessions(home, canon, 120);
    indexed = scanned.find((s) => s.external_id === cleanId) || null;
  }

  if (!indexed || !indexed.file_path) {
    throw makeHttpError(404, 'external session not found');
  }

  let parsed = null;
  if (canon === 'claude-code') parsed = parseClaudeFile(indexed.file_path, true, providerRoot);
  else if (canon === 'codex') {
    parsed = parseCodexFile(
      indexed.file_path,
      loadCodexIndex(path.join(home, '.codex')),
      true,
      providerRoot,
    );
  } else if (canon === 'antigravity') {
    const expectedPath = path.join(
      providerRoot,
      cleanId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    parsed = parseAntigravityFile(expectedPath, cleanId, true, providerRoot);
  } else if (canon === 'codebuddy') {
    parsed = parseBuddyJsonlFile(indexed.file_path, 'codebuddy', 'CodeBuddy', null, true, providerRoot);
  } else if (canon === 'workbuddy') {
    const wbIndex = await loadWorkbuddyTitleIndex(home);
    parsed = parseBuddyJsonlFile(
      indexed.file_path,
      'workbuddy',
      'WorkBuddy',
      wbIndex,
      true,
      providerRoot,
    );
  }
  if (!parsed || parsed.session.external_id !== cleanId) {
    throw makeHttpError(404, 'unable to parse external session');
  }
  return {
    session: parsed.session,
    messages: parsed.messages.slice(-80),
  };
}

export async function buildExternalSessionDigest(source, externalId, filePath, maxChars = 4200) {
  const detail = await readLiveExternalSession(source, externalId, filePath);
  const s = detail.session;
  const recent = detail.messages.slice(-6).map((m) => ({
    ...m,
    text: cleanTitle(m.text, 320),
  }));
  const headerParts = [`来源: ${s.source}`, `标题: ${s.title}`];
  if (s.space_name) headerParts.push(`空间: ${s.space_name}${s.git_branch ? ` (${s.git_branch})` : ''}`);
  let text = `[跨端会话摘要 · ${headerParts.join(' | ')}]\n`;
  if (s.project_dir) text += `项目路径: ${s.project_dir}\n`;
  for (const m of recent) {
    text += `- ${m.role === 'user' ? '用户' : '助手'}: ${m.text}\n`;
  }
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`;
  return {
    session: s,
    digest: {
      source: s.source,
      icon_id: s.icon_id || 'Codex',
      external_id: s.external_id,
      title: s.title,
      space_name: s.space_name,
      project_dir: s.project_dir,
      git_branch: s.git_branch,
      summary: s.preview || s.title,
      recent_turns: recent,
      prompt_context: text,
      message_count: s.message_count,
      estimated_tokens: Math.max(1, Math.round(text.length / 2)),
    },
  };
}

export function resolveContinuePlan(source, targetBackend, summary) {
  const srcCanon = canonicalSource(source);
  const tgtCanon = canonicalSource(targetBackend || source);
  const prov = PROVIDERS.find((p) => p.id === srcCanon);
  const sameEngine = tgtCanon === srcCanon;
  const canResume = Boolean(prov?.capabilities?.can_native_resume);
  if (sameEngine && canResume) {
    return {
      mode: 'resume',
      bidirectional: true,
      source: srcCanon,
      target_backend: tgtCanon,
      reason: `原线续聊（双向同步回 ${prov.display_name}，切回原端可继续）`,
    };
  }
  return {
    mode: 'fork',
    bidirectional: false,
    source: srcCanon,
    target_backend: tgtCanon,
    reason: sameEngine
      ? `${prov?.display_name || srcCanon} 为只读来源，将在 DCC Buddy 拉出独立分支（Fork）继续`
      : `跨引擎切换，将以分叉（Fork）方式在 DCC Buddy 继续，不修改原端记录`,
  };
}

function readGitBranch(repoPath) {
  try {
    const gitEntry = path.join(repoPath, '.git');
    let headPath;
    if (fs.statSync(gitEntry).isDirectory()) {
      headPath = path.join(gitEntry, 'HEAD');
    } else {
      const txt = fs.readFileSync(gitEntry, 'utf8').trim();
      const rel = txt.replace(/^gitdir:\s*/i, '').trim();
      headPath = path.join(path.isAbsolute(rel) ? rel : path.resolve(repoPath, rel), 'HEAD');
    }
    const head = fs.readFileSync(headPath, 'utf8').trim();
    return head.replace(/^ref:\s*refs\/heads\//, '').slice(0, 40);
  } catch {
    return null;
  }
}

export function resolveWorkspaceContext(projectDir, prompt, recentPaths = []) {
  const text = String(prompt || '').trim();
  if (text.length < 3) return { matched: false };
  const low = text.toLowerCase();

  const roots = [
    path.resolve(projectDir, '..'),
    'f:\\github',
    'G:\\PycharmProjects\\github',
    'P:\\monica\\repos',
  ].filter((r) => fs.existsSync(r));

  const seen = new Set();
  const candidates = [];
  for (const rp of recentPaths || []) {
    if (rp && fs.existsSync(rp)) {
      const name = folderBasename(rp);
      if (!seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        candidates.push({ name, dir: rp });
      }
    }
  }
  for (const r of roots) {
    try {
      for (const ent of fs.readdirSync(r, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const full = path.join(r, ent.name);
        if (fs.existsSync(path.join(full, '.git')) && !seen.has(ent.name.toLowerCase())) {
          seen.add(ent.name.toLowerCase());
          candidates.push({ name: ent.name, dir: full });
        }
      }
    } catch {}
  }

  candidates.sort((a, b) => b.name.length - a.name.length);
  for (const c of candidates) {
    if (c.name.length < 3) continue;
    if (low.includes(c.name.toLowerCase())) {
      return {
        matched: true,
        project_dir: c.dir,
        space_name: c.name,
        git_branch: readGitBranch(c.dir),
        confidence: 0.92,
        reason: `自动识别到空间 ${c.name}`,
      };
    }
  }
  return { matched: false };
}
