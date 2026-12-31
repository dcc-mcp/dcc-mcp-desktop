#!/usr/bin/env node
/**
 * Deterministic isolated local stdio ACP fixture for real Desktop E2E tests.
 *
 * Implements the minimal ACP JSON-RPC 2.0 surface exercised by CueMesh:
 *   - initialize
 *   - session/new
 *   - session/prompt (normal reply + session continuation, LONG_STREAM, TRIGGER_APPROVAL)
 *   - session/cancel (stops LONG_STREAM deterministically)
 *   - session/request_permission (exercises allow_once / reject_once inline approvals)
 *
 * Zero external network calls, zero user accounts, zero paid models.
 */

import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const LONG_STREAM_INTERVAL_MS = 120;
const LONG_STREAM_MAX_TICKS = 400;
const MAX_TURN_MARKER_LENGTH = 80;
const SYNTHETIC_MARKER_RE = /\bE2E_TURN_MARKER:[A-Za-z0-9._-]{1,64}\b/;
const PATH_LIKE_RE = /(?:[A-Za-z]:\\[^\s"'<>|]+|\/(?:Users|home|private|tmp|var)\/[^\s"'<>|]+)/g;

export function extractPromptText(prompt) {
  if (typeof prompt === 'string') return prompt;
  if (!Array.isArray(prompt)) return '';
  return prompt
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
      return '';
    })
    .filter(Boolean)
    .join(' ');
}

export function extractCurrentPromptLine(prompt) {
  const fullText = extractPromptText(prompt);
  const candidateText =
    Array.isArray(prompt) && prompt.length > 0
      ? (() => {
          const textParts = prompt
            .map((part) => {
              if (typeof part === 'string') return part.trim();
              if (part && typeof part === 'object' && typeof part.text === 'string') return part.text.trim();
              return '';
            })
            .filter(Boolean);
          return textParts.length > 0 ? textParts[textParts.length - 1] : fullText;
        })()
      : fullText;

  const lines = candidateText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(?:<\/?[A-Za-z][\w-]*|\[(?:system|runtime|context|instructions)\b|(?:cwd|workspace|workdir|project_dir)\s*:)/i.test(line));

  return (lines.length > 0 ? lines[lines.length - 1] : '').trim();
}

export function extractBoundedTurnMarker(prompt) {
  const fullText = extractPromptText(prompt);
  const explicitMatch = fullText.match(SYNTHETIC_MARKER_RE);
  if (explicitMatch) {
    return explicitMatch[0].slice(0, MAX_TURN_MARKER_LENGTH);
  }

  return extractCurrentPromptLine(prompt)
    .replace(PATH_LIKE_RE, '[path]')
    .trim()
    .slice(0, MAX_TURN_MARKER_LENGTH);
}

export function createAcpFixtureHandler({
  send,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const sessions = new Map();
  let sessionSeq = 0;
  let permissionSeq = 0;
  let activePrompt = null; // { id, sessionId, timer }
  let pendingPermission = null; // { id, promptId, sessionId }

  const emitChunk = (sessionId, text) => {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        },
      },
    });
  };

  const stopActiveTimer = () => {
    if (activePrompt?.timer) {
      clearIntervalFn(activePrompt.timer);
      activePrompt.timer = null;
    }
  };

  const finishPrompt = (promptId, stopReason = 'end_turn') => {
    stopActiveTimer();
    if (activePrompt?.id === promptId) activePrompt = null;
    if (pendingPermission?.promptId === promptId) pendingPermission = null;
    send({ jsonrpc: '2.0', id: promptId, result: { stopReason } });
  };

  return function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const { id, method, params } = msg;

    if (pendingPermission && id === pendingPermission.id && !method) {
      const { promptId, sessionId } = pendingPermission;
      pendingPermission = null;
      const outcome = msg.result?.outcome;
      const selected = outcome?.outcome === 'selected' ? outcome.optionId : 'cancelled';
      if (selected === 'allow_once') {
        emitChunk(sessionId, 'Tool call approved and completed in Maya 2025.');
      } else if (selected === 'reject_once') {
        emitChunk(sessionId, 'Tool call denied by user.');
      } else {
        emitChunk(sessionId, `Tool call cancelled (${selected}).`);
      }
      finishPrompt(promptId, 'end_turn');
      return;
    }

    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: { protocolVersion: 1, agentCapabilities: {} },
      });
      return;
    }

    if (method === 'session/new') {
      sessionSeq += 1;
      const sessionId = `e2e-acp-session-${sessionSeq}`;
      sessions.set(sessionId, { turns: [] });
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId,
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              name: 'Model',
              currentValue: 'e2e-fixture-model',
              options: [
                {
                  value: 'e2e-fixture-model',
                  name: 'E2E Local Fixture Model',
                },
              ],
            },
          ],
        },
      });
      return;
    }

    if (method === 'session/cancel') {
      if (activePrompt && (!params?.sessionId || activePrompt.sessionId === params.sessionId)) {
        const promptId = activePrompt.id;
        emitChunk(activePrompt.sessionId, ' [cancelled]');
        finishPrompt(promptId, 'cancelled');
      }
      return;
    }

    if (method === 'session/prompt') {
      const sessionId = params?.sessionId || 'e2e-acp-session-1';
      let state = sessions.get(sessionId);
      if (!state) {
        state = { turns: [] };
        sessions.set(sessionId, state);
      }
      // Inspect only the current turn's line so replayed session history containing
      // an earlier LONG_STREAM or TRIGGER_APPROVAL prompt cannot hijack the new turn.
      const text = extractCurrentPromptLine(params?.prompt);
      const turnNumber = state.turns.length + 1;
      const previousPrompt = state.turns.length > 0 ? state.turns[state.turns.length - 1] : null;
      state.turns.push(extractBoundedTurnMarker(params?.prompt));

      activePrompt = { id, sessionId, timer: null };

      if (text.includes('LONG_STREAM')) {
        emitChunk(sessionId, `LONG_STREAM started (turn=${turnNumber}, session=${sessionId}). `);
        let ticks = 0;
        activePrompt.timer = setIntervalFn(() => {
          ticks += 1;
          emitChunk(sessionId, `chunk-${ticks} `);
          if (ticks >= LONG_STREAM_MAX_TICKS) {
            finishPrompt(id, 'end_turn');
          }
        }, LONG_STREAM_INTERVAL_MS);
        return;
      }

      if (text.includes('TRIGGER_APPROVAL')) {
        permissionSeq += 1;
        const permId = `e2e-perm-${permissionSeq}`;
        pendingPermission = { id: permId, promptId: id, sessionId };
        send({
          jsonrpc: '2.0',
          id: permId,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: {
              toolCallId: `tool-${permissionSeq}`,
              kind: 'execute',
              title: 'Run isolated Maya export check',
              rawInput: { command: 'fixture export-check' },
            },
            options: [
              { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
              { optionId: 'reject_once', kind: 'reject_once', name: 'Decline' },
            ],
          },
        });
        return;
      }

      const prevPart = previousPrompt ? `; previous="${previousPrompt}"` : '';
      emitChunk(sessionId, 'Deterministic fixture reply (Maya 2025) ');
      emitChunk(sessionId, `turn=${turnNumber}; session=${sessionId}${prevPart}`);
      finishPrompt(id, 'end_turn');
    }
  };
}

function main() {
  const send = (message) => {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  };
  const handler = createAcpFixtureHandler({ send });
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    handler(msg);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
