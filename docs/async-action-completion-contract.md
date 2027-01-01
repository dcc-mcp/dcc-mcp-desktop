# CueMesh asynchronous desktop action completion contract

## Current state

DCC Buddy currently receives desktop actions from
`GET /api/v1/client/actions/stream` and posts receipts to
`POST /api/v1/client/actions/result`.

The CueMesh contract currently has no completion SSE for plugin installation,
automation persistence, or Agent profile/model updates. The desktop therefore
reports `accepted` before the CueMesh HTTP operation and reports `succeeded` or
`failed` when that operation's Promise settles. This is a final HTTP-operation
receipt. It is not a CueMesh completion event.

## Required server contract

CueMesh should expose a reconnectable, client-scoped stream using the same
connection proof as the desktop action stream.

```text
GET /api/v1/client/action-events/stream?after=<cursor>&clientId=<client_id>
Accept: text/event-stream
```

Each event should carry a durable cursor and the original action identity.

```json
{
  "seq": 42,
  "event_type": "client.action.completed",
  "action_id": "action-uuid",
  "action": "install_plugin",
  "status": "succeeded",
  "client_id": "dcc-buddy-client-id",
  "operation_id": "plugin-install-uuid",
  "result": {
    "plugin_id": "github",
    "installed": true
  },
  "created_at": "2027-01-01T00:00:00.000Z"
}
```

Failure uses the same envelope with `status: "failed"` and a bounded safe
error code. Completion events must never contain credentials, raw tokens,
filesystem secrets, or unbounded exception text.

## Client behavior after the server contract exists

1. Send `accepted` once when the action is admitted.
2. Store a pending record keyed by `action_id`, `client_id`, and connection
   generation.
3. Consume only a completion event matching all three values.
4. Emit the final receipt with the completion `result` or safe error.
5. Resume from `after=<cursor>` after reconnect. Unknown or stale events are
   ignored.
6. Mark a pending action as `unknown` after a bounded timeout. Never retry a
   mutation automatically.

## Required server tests

- Completion replay after reconnect using `after` cursor
- Completion and failure with the same `action_id` correlation
- Cross-client completion rejection
- Duplicate completion idempotency
- Stream instance reset and cursor reset
- Bounded result and error payloads
- Plugin, automation, and Agent update operations emitting the event only
  after durable state readback

The desktop-side action result tests currently cover the Promise fallback. They
should gain an SSE completion adapter test after CueMesh publishes this wire
contract.

