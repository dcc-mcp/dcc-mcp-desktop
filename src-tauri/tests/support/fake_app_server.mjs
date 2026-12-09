// Stub `codex app-server` used by the Rust integration tests.
// Speaks line-delimited JSON-RPC on stdio and journals everything it sees so a
// test can assert the exact arguments, environment and request payloads.

import fs from "node:fs";
import readline from "node:readline";

const mode = process.env.FAKE_MODE || "happy";
const journalPath = process.env.FAKE_JOURNAL || "";
const THREAD_ID = "thread-fake-1";
const WORKER_THREAD_ID = "thread-fake-worker";
let threadCount = 0;

const ANSWER_SDP = [
  "v=0",
  "o=- 4532919797329211348 1796811107 IN IP4 0.0.0.0",
  "s=-",
  "t=0 0",
  "a=msid-semantic:WMS *",
  "a=fingerprint:sha-256 1E:46:5C:01:28:BD:48:1C:DD:0F:60:18:06:AA:BB:CC:DD",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 0.0.0.0",
  "a=mid:0",
  "a=sendrecv",
  "a=rtpmap:111 opus/48000/2",
  "",
].join("\r\n");

function journal(entry) {
  if (!journalPath) return;
  fs.appendFileSync(journalPath, `${JSON.stringify(entry)}\n`);
}

journal({ kind: "argv", argv: process.argv.slice(2) });
process.on("exit", () => journal({ kind: "exit" }));
journal({
  kind: "env",
  OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null,
  CODEX_API_KEY: process.env.CODEX_API_KEY ?? null,
  CODEX_CHATGPT_TOKEN: process.env.CODEX_CHATGPT_TOKEN ?? null,
});

const send = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`);
const respond = (id, result) => send({ jsonrpc: "2.0", id, result });
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  const { id, method, params } = message;
  journal({ kind: "request", method, params: params ?? null });

  switch (method) {
    case "initialize":
      respond(id, {
        userAgent: "fake-app-server/0.0.0",
        codexHome: process.env.HOME ?? "",
        platformFamily: "windows",
        platformOs: "windows",
      });
      return;

    case "config/read":
      respond(id, {
        config:
          mode === "custom-endpoint"
            ? { experimental_realtime_webrtc_call_base_url: "https://example.test/voice" }
            : {},
      });
      return;

    case "account/read":
      respond(id, {
        account:
          mode === "apikey"
            ? { type: "apikey", email: null }
            : { type: "chatgpt", email: "stub@example.test", planType: "promax" },
        requiresOpenaiAuth: true,
      });
      return;

    case "thread/start":
      threadCount += 1;
      respond(id, {
        thread: { id: threadCount === 1 ? THREAD_ID : WORKER_THREAD_ID },
        sandbox: { type: "readOnly" },
      });
      return;

    case "turn/start": {
      respond(id, {});
      if (params?.threadId !== WORKER_THREAD_ID) return;
      setTimeout(() => {
        notify("turn/started", { threadId: WORKER_THREAD_ID, turn: { id: "turn-1" } });
        notify("item/agentMessage/delta", {
          threadId: WORKER_THREAD_ID,
          turnId: "turn-1",
          itemId: "msg-1",
          delta: "The scene is open. ",
        });
        notify("item/agentMessage/delta", {
          threadId: WORKER_THREAD_ID,
          turnId: "turn-1",
          itemId: "msg-1",
          delta: "Three objects are selected",
        });
        setTimeout(() => {
          notify("turn/completed", {
            threadId: WORKER_THREAD_ID,
            turn: { id: "turn-1", status: "completed" },
          });
        }, 30);
      }, 10);
      return;
    }

    case "thread/realtime/start": {
      if (mode === "slow") return;
      respond(id, {});
      if (mode === "error") {
        notify("thread/realtime/error", {
          threadId: THREAD_ID,
          message: "the live call could not start",
        });
        return;
      }
      if (mode === "closed") {
        notify("thread/realtime/closed", { threadId: THREAD_ID, reason: "remote_hangup" });
        return;
      }
      setTimeout(() => {
        notify("thread/realtime/item/started", {
          threadId: THREAD_ID,
          item: { id: "item-1", type: "realtimeSessionStarted" },
        });
        notify("thread/realtime/started", {
          threadId: THREAD_ID,
          realtimeSessionId: "realtime-fake-1",
          version: "v3",
        });
        notify("thread/realtime/sdp", { threadId: THREAD_ID, sdp: ANSWER_SDP });
        if (mode === "transcript" || mode === "delegation") {
          setTimeout(() => {
            notify("thread/realtime/transcript/delta", {
              threadId: THREAD_ID,
              role: "user",
              delta: "open the scene",
            });
            notify("thread/realtime/transcript/done", {
              threadId: THREAD_ID,
              role: "user",
              text: "open the scene",
            });
          }, 150);
        }
      }, 10);
      return;
    }

    case "thread/realtime/appendSpeech":
      respond(id, {});
      return;

    case "never/answer":
      // Used to measure request timeouts without process-start noise.
      return;

    case "thread/realtime/stop":
      respond(id, {});
      notify("thread/realtime/closed", { threadId: THREAD_ID, reason: "client_hangup" });
      return;

    default:
      respond(id, {});
  }
});

process.stdin.on("end", () => process.exit(0));
