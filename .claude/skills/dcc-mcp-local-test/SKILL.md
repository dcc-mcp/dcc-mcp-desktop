---
name: dcc-mcp-local-test
description: "Validate DCC-MCP adapters, local registrations, and tool contracts against an identified host and package version; includes release user-state regression checklist."
---

# DCC MCP Local Test

## Overview

Run local DCC MCP tests from the real launch environment, then split failures by owner: host package/import, adapter sidecar, gateway/registry, skill metadata, or tool payload contract.

This is internal-only local testing. Do not publish local paths, hostnames, private repo names, or unsanitized logs into public issues or PRs.

## Release user-state regression

For autopilot **DCC MCP 发版用户态回归**, follow [user-state regression checklist](references/user-state-regression-checklist.md) first (PC8 safety gate, matrix, PASS/FAIL/NOT_RUN evidence, public-safe GitHub self-test issues).

## Workflow

1. Capture the requested matrix before running anything (host, adapter/package versions, launch path, expected tools).
2. Prove the host environment first (import adapter/core in the host interpreter).
3. Start or attach only when the safety gate allows; keep spawn-time log tails.
4. Verify gateway/registry separately from adapter sidecar.
5. Prefer `vx mcpcall` (or equivalent): search/list → describe → one cheap read-only call.
6. Use a known-good baseline before blaming the target skill.
7. Classify once: host/package, sidecar, gateway/registry, skill metadata, or payload contract.

## Reporting

Keep results short and evidence-based. Public issues must be English, technical, and stripped of internal origins/paths/secrets.
