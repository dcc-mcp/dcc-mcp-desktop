#!/usr/bin/env node
// Zero-token DCC-MCP PR/CI watcher for Script Automations.
// Polls open PRs in a GitHub organization with `gh api` (no LLM call) and prints a
// structured JSON document on stdout. With no state change it prints
// {"status":"no_change"}; on transitions it prints {"status":"events","events":[...]}.
// Previous state is cached on disk under DCC_BUDDY_DATA_DIR (or a --state-file override).
//
// Usage:
//   node scripts/dcc-mcp-watch.mjs --org dcc-mcp --interval-note 60s
// Environment:
//   GITHUB_TOKEN / GH_TOKEN are read by `gh` itself; this script never logs tokens.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

function arg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

// The Rust runtime stores its data under DCC_BUDDY_DATA_DIR when set. Honor the
// same directory here so separate configurations do not share a watcher baseline;
// fall back to ~/.dcc-buddy only when the variable is absent.
export function resolveDataDir(env) {
  return env.DCC_BUDDY_DATA_DIR || path.join(os.homedir(), '.dcc-buddy');
}

export function stateFileFor(dataDir, orgName) {
  return path.join(dataDir, `dcc-mcp-watch-${orgName}.json`);
}

const org = arg('org', 'dcc-mcp');
const stateFile = arg('state-file', stateFileFor(resolveDataDir(process.env), org));
const MAX_PR = 100;

// `$org` cannot be interpolated inside a quoted GraphQL string: `$org` would be a
// literal, leaving the declared variable unused (GitHub rejects unused variables).
// Build the search expression in JS and bind it to `$searchQuery` instead.
const QUERY = `
query OrgPullRequests($searchQuery: String!, $cursor: String) {
  search(query: $searchQuery, type: ISSUE, first: 50, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number
        title
        url
        repository { name }
        mergeable
        mergeStateStatus
        commits(last: 1) {
          nodes { commit { statusCheckRollup { state } } }
        }
      }
    }
  }
}`;

// GitHub's `search` field has no `sort` argument (the GraphQL `sort:` argument
// a generic connection expects is a number). `updated-desc` there is rejected with
// `malformed: "-desc"`. Sorting belongs inside the search query string instead.
const MERGED_QUERY = `
query RecentlyMerged($searchQuery: String!, $cursor: String) {
  search(query: $searchQuery, type: ISSUE, first: 50, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number
        title
        url
        repository { name }
      }
    }
  }
}`;

function sleepSync(ms) {
  // execFileSync is synchronous, so use Atomics.wait for a bounded backoff.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function graphql(query, searchQuery, cursor) {
  // `-F` sends typed variables; `-f` would send a JSON string that GitHub rejects
  // for a `String!`. Omit `cursor` on the first page rather than sending null.
  const args = ['api', 'graphql', '-f', `query=${query}`, '-F', `searchQuery=${searchQuery}`];
  if (cursor) args.push('-F', `cursor=${cursor}`);
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const stdout = execFileSync('gh', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
      });
      const payload = JSON.parse(stdout);
      if (payload.errors?.length) {
        throw new Error(payload.errors[0].message || 'GraphQL error');
      }
      return payload.data?.search;
    } catch (error) {
      lastError = error;
      const message = String(error?.message ?? error);
      // Only retry transient server/rate-limit failures, not contract errors.
      if (!/HTTP (429|5\d\d)|rate limit/i.test(message) || attempt === 2) break;
      sleepSync(1000 * (attempt + 1));
    }
  }
  throw lastError;
}

function fetchOpenPullRequests() {
  const prs = [];
  let cursor = null;
  let truncated = false;
  const searchQuery = `org:${org} is:pr is:open`;
  do {
    const search = graphql(QUERY, searchQuery, cursor);
    for (const node of search?.nodes ?? []) {
      if (!node || typeof node.number !== 'number') continue;
      const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? 'UNKNOWN';
      prs.push({
        repo: node.repository?.name ?? '',
        number: node.number,
        title: node.title ?? '',
        url: node.url ?? '',
        mergeable: node.mergeable ?? 'UNKNOWN',
        ci: rollup,
      });
      if (prs.length >= MAX_PR) break;
    }
    cursor = search?.pageInfo?.hasNextPage ? search.pageInfo.endCursor : null;
    if (prs.length >= MAX_PR && cursor) truncated = true;
  } while (cursor && prs.length < MAX_PR);
  // A truncated list cannot be used for closure detection: a tracked PR may have
  // fallen past the cap rather than actually closed.
  return { prs, verified: truncated ? 'truncated' : 'ok' };
}

// A failed merged-PR lookup must never be treated as "no merges": silently
// returning [] can make every previously open PR look closed on the next poll.
// Return an explicit verification status the caller can carry into its output.
//
// `since` is the last *successful* poll boundary persisted in state, not a fixed
// one-hour window. If polling pauses for longer than an hour, a merge in that gap
// is still inside the query range and is reported as `pr.merged` instead of being
// misclassified as `pr.closed` after the fixed window ages out.
function fetchRecentlyMerged(since) {
  // `merged:<=1h` is not a valid GitHub search qualifier and silently matches
  // nothing; use an absolute ISO timestamp instead. Sort inside the query string.
  const searchQuery = `org:${org} is:pr is:merged merged:>=${since} sort:updated-desc`;
  try {
    const prs = [];
    let cursor = null;
    let truncated = false;
    do {
      const search = graphql(MERGED_QUERY, searchQuery, cursor);
      for (const node of search?.nodes ?? []) {
        if (!node || typeof node.number !== 'number') continue;
        prs.push({
          repo: node.repository?.name ?? '',
          number: node.number,
          title: node.title ?? '',
          url: node.url ?? '',
        });
        if (prs.length >= MAX_PR) break;
      }
      cursor = search?.pageInfo?.hasNextPage ? search.pageInfo.endCursor : null;
      if (prs.length >= MAX_PR && cursor) truncated = true;
    } while (cursor && prs.length < MAX_PR);
    return { prs, verified: truncated ? 'truncated' : 'ok' };
  } catch (error) {
    return { prs: [], verified: 'error', error: String(error?.message ?? error) };
  }
}

// Exported for the unit test so transitions can be checked without `gh`.
// `openComplete=false` means the open-PR page was truncated: skip closure
// detection for that round and carry unseen entries forward unchanged, so a
// tracked PR that merely fell past the cap is not misreported as closed.
export function detectTransitions(previous, openPrs, mergedPrs, openComplete = true) {
  const next = {};
  const events = [];
  const signature = (pr) => `${pr.mergeable}|${pr.ci}`;

  for (const pr of openPrs) {
    const key = `${pr.repo}#${pr.number}`;
    next[key] = {
      signature: signature(pr),
      title: pr.title,
      url: pr.url,
      ci: pr.ci,
      mergeable: pr.mergeable,
    };
    const before = previous[key];
    if (!before) {
      // On first sighting, only surface actionable states (avoid boot-time noise).
      if (pr.mergeable === 'CONFLICTING') {
        events.push({ type: 'pr.conflicting', pr: key, title: pr.title, url: pr.url });
      } else if (['FAILURE', 'ERROR', 'TIMED_OUT'].includes(pr.ci)) {
        events.push({ type: 'ci.failed', pr: key, title: pr.title, url: pr.url });
      }
      continue;
    }
    if (before.signature === signature(pr)) continue;
    const beforeFailed = ['FAILURE', 'ERROR', 'TIMED_OUT'].includes(before.ci);
    const afterFailed = ['FAILURE', 'ERROR', 'TIMED_OUT'].includes(pr.ci);
    if (pr.mergeable === 'CONFLICTING' && before.mergeable !== 'CONFLICTING') {
      events.push({ type: 'pr.conflicting', pr: key, title: pr.title, url: pr.url });
    }
    if (afterFailed && !beforeFailed) {
      events.push({ type: 'ci.failed', pr: key, title: pr.title, url: pr.url });
    }
    if (!afterFailed && beforeFailed) {
      events.push({ type: 'ci.recovered', pr: key, title: pr.title, url: pr.url });
    }
  }

  for (const pr of mergedPrs) {
    const key = `${pr.repo}#${pr.number}`;
    const known = previous[key] ?? next[key];
    if (known?.mergeable === 'MERGED') continue;
    if (!known) continue; // First sighting may be an already-merged PR; avoid a false alarm.
    events.push({ type: 'pr.merged', pr: key, title: pr.title, url: pr.url });
    next[key] = {
      signature: 'MERGED|UNKNOWN',
      title: pr.title,
      url: pr.url,
      ci: 'UNKNOWN',
      mergeable: 'MERGED',
    };
  }

  for (const key of Object.keys(previous)) {
    if (key === '__meta') continue; // bookkeeping, not a PR
    if (!(key in next)) {
      // A merged PR is a terminal good state, not a close alarm; it ages out of
      // the merged search window on later polls, so never re-report it as closed.
      if (previous[key].mergeable === 'MERGED') continue;
      // When the open list was truncated we cannot know whether this PR closed or
      // simply fell past the cap. Carry it forward silently and try again later.
      if (!openComplete) {
        next[key] = previous[key];
        continue;
      }
      events.push({
        type: 'pr.closed',
        pr: key,
        title: previous[key].title,
        url: previous[key].url,
      });
    }
  }
  return { next, events };
}

function loadState() {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
}

function saveState(state) {
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state), 'utf8');
}

function main() {
  const previous = loadState();
  let open;
  try {
    open = fetchOpenPullRequests();
  } catch (error) {
    console.log(JSON.stringify({ status: 'error', message: String(error?.message ?? error) }));
    return;
  }
  // Query merges since the last successful poll (not a fixed one-hour window) so a
  // paused/truncated scheduler cannot let a merge age out unnoticed. On the very
  // first run, fall back to a conservative one-hour window.
  const fallbackSince = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const since = previous.__meta?.lastSuccessfulPoll || fallbackSince;
  const merged = fetchRecentlyMerged(since);
  if (merged.verified !== 'ok' || open.verified !== 'ok') {
    // An incomplete open or merged lookup is not evidence that nothing changed.
    // Keep the last known-good state and ask for re-verification on the next poll.
    const reason = merged.verified !== 'ok' ? merged.verified : open.verified;
    console.log(JSON.stringify({
      status: 'needs_verification',
      reason,
      ...(merged.error ? { message: merged.error } : {}),
    }));
    return;
  }
  const hadState = existsSync(stateFile);
  const { next, events } = detectTransitions(previous, open.prs, merged.prs, true);
  // Advance the poll boundary only after a fully verified round.
  next.__meta = { lastSuccessfulPoll: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') };
  saveState(next);
  if (!hadState || events.length === 0) {
    console.log(JSON.stringify({ status: 'no_change', scanned: Object.keys(next).length - 1 }));
    return;
  }
  console.log(JSON.stringify({
    status: 'events',
    scanned: Object.keys(next).length - 1,
    events,
  }));
}

// Run only as a script, never on import (the contract test imports detectTransitions).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
