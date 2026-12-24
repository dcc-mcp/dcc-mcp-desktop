# ADR 0004: Keep Desktop, Server, and External Console as separate clients

## Status

Accepted

## Context

The desktop application owns local Agent runtimes, DCC-CUA, local skills, and
the lifecycle of the bundled `dcc-mcp-server`. The gateway already exposes the
HTTP, SSE, Admin, and OpenAPI surfaces used by other clients. A second client
is required for browser-based access without moving local Agent process control
or local credentials into a browser.

## Decision

Keep three explicit layers.

1. **Desktop** manages local Agent discovery, ACP process sessions, Stream
   profiles, skills, DCC bridges, CUA, and gateway lifecycle.
2. **Server** remains the single routing and audit authority. It exposes the
   existing `/admin`, `/admin/api/*`, `/v1/*`, `/mcp`, and OpenAPI surfaces.
3. **External Console** is a static React client built as `external.html`. It
   reads Server health, instances, calls, and `/v1/openapi.json` through a
   configurable gateway URL. It never starts local Agent processes or reads
   Desktop profile files.

The Server stays loopback-only by default. Remote access is opt-in through the
core gateway remote listener configuration. External deployment should use a
trusted reverse proxy or private network route with authentication and TLS.

## Consequences

### Positive

- Existing OpenAPI and Admin demos remain available from the real gateway.
- Desktop and browser clients share one routing, registry, audit, and trace
  source.
- Local Agent credentials and process control remain inside Desktop.
- External Console can be deployed independently as a static artifact.

### Negative

- External Console cannot create or launch a local Agent process by design.
- Remote access requires explicit gateway configuration and an authenticated
  network boundary.
- The external client must tolerate gateway versions that expose different
  OpenAPI route sets.

## Alternatives considered

### Duplicate the gateway inside the external client

Rejected because it would split registry state, audit records, DCC locks, and
OpenAPI behavior between two servers.

### Put local Agent management in the external browser client

Rejected because browser code should not receive local executable paths,
credentials, or process-control authority.

### Use only the embedded `/admin` dashboard

Rejected because the product needs a branded external client with a stable
surface that can evolve independently from the gateway's operator dashboard.

## References

- [dcc-mcp-core Admin API guide](https://github.com/dcc-mcp/dcc-mcp-core/blob/main/docs/guide/admin-ui.md)
- [dcc-mcp-core REST API surface](https://github.com/dcc-mcp/dcc-mcp-core/blob/main/docs/guide/rest-api-surface.md)
- [dcc-mcp-core getting started](https://github.com/dcc-mcp/dcc-mcp-core/blob/main/docs/guide/getting-started.md)
