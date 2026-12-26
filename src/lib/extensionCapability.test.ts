import { describe, expect, it } from 'vitest';
import {
  classifyEffectiveCapability,
  hasProvenCallable,
  isValidRuntimeReceiptForScope,
  normalizeExtensionHealthStatus,
  parseEffectiveCapability,
  projectExtensionCapability,
  projectMcpBindingCapabilities,
} from './extensionCapability';
import type { ExtensionCapabilityGates, ExtensionRuntimeReceipt, ExtensionScope } from '../types/extensions';

function gates(
  transportSupported: boolean,
  enabled: boolean,
  connectable: boolean,
  observedCallable: boolean,
): ExtensionCapabilityGates {
  return { transportSupported, enabled, connectable, observedCallable };
}

const baseScope: ExtensionScope = {
  agentId: 'agent-maya',
  pluginId: 'mcp-asset-browser',
  endpoint: 'http://127.0.0.1:4123/mcp',
};

const validReceipt: ExtensionRuntimeReceipt = {
  agentId: 'agent-maya',
  pluginId: 'mcp-asset-browser',
  endpoint: 'http://127.0.0.1:4123/mcp',
  callCount: 2,
  observedAt: '2026-12-26T01:00:00Z',
  source: 'conformance-fixture',
};

describe('parseEffectiveCapability and normalizeExtensionHealthStatus', () => {
  it('accepts only the five canonical lowercase CueMesh states', () => {
    expect(parseEffectiveCapability('declared')).toBe('declared');
    expect(parseEffectiveCapability('unsupported')).toBe('unsupported');
    expect(parseEffectiveCapability('authorized')).toBe('authorized');
    expect(parseEffectiveCapability('callable')).toBe('callable');
    expect(parseEffectiveCapability('disabled')).toBe('disabled');

    expect(parseEffectiveCapability('Callable')).toBeUndefined();
    expect(parseEffectiveCapability('ready')).toBeUndefined();
    expect(parseEffectiveCapability('enabled')).toBeUndefined();
    expect(parseEffectiveCapability(true)).toBeUndefined();
    expect(parseEffectiveCapability(null)).toBeUndefined();
  });

  it('normalizes health_status without promoting non-callable strings', () => {
    expect(normalizeExtensionHealthStatus('callable')).toBe('callable');
    expect(normalizeExtensionHealthStatus('unhealthy')).toBe('unhealthy');
    expect(normalizeExtensionHealthStatus('ready')).toBe('unknown');
    expect(normalizeExtensionHealthStatus('ok')).toBe('unknown');
    expect(normalizeExtensionHealthStatus('enabled')).toBe('unknown');
    expect(normalizeExtensionHealthStatus(undefined)).toBe('unknown');
  });
});

describe('classifyEffectiveCapability', () => {
  it('classifies each of the five states from distinct gates', () => {
    expect(classifyEffectiveCapability(gates(false, true, true, true))).toBe('unsupported');
    expect(classifyEffectiveCapability(gates(true, false, true, true))).toBe('disabled');
    expect(classifyEffectiveCapability(gates(true, true, true, true))).toBe('callable');
    expect(classifyEffectiveCapability(gates(true, true, true, false))).toBe('authorized');
    expect(classifyEffectiveCapability(gates(true, true, false, false))).toBe('declared');
  });

  it('enforces revocation and unsupported precedence over historical observation', () => {
    expect(classifyEffectiveCapability(gates(true, false, true, true))).toBe('disabled');
    expect(classifyEffectiveCapability(gates(false, false, false, false))).toBe('unsupported');
    expect(classifyEffectiveCapability(gates(false, true, false, true))).toBe('unsupported');
  });
});

describe('isValidRuntimeReceiptForScope', () => {
  it('requires exact (agentId, pluginId, endpoint) match and positive evidence', () => {
    expect(isValidRuntimeReceiptForScope(validReceipt, baseScope)).toBe(true);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, callCount: undefined }, baseScope)).toBe(true);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, observedAt: undefined }, baseScope)).toBe(true);

    expect(isValidRuntimeReceiptForScope(null, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, agentId: 'agent-other' }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, pluginId: 'other-plugin' }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, endpoint: 'http://127.0.0.1:9999/mcp' }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, revoked: true }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, callCount: 0 }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, callCount: -1 }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, callCount: 1.5 }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope({ ...validReceipt, callCount: undefined, observedAt: '   ' }, baseScope)).toBe(false);
    expect(isValidRuntimeReceiptForScope(validReceipt, { agentId: 'agent-maya', pluginId: 'mcp-asset-browser' })).toBe(false);
    expect(isValidRuntimeReceiptForScope(validReceipt, { ...baseScope, agentId: '   ' })).toBe(false);
  });
});

describe('projectExtensionCapability', () => {
  it('separates installed, loaded, effective, and provenCallable layers', () => {
    const authorized = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      installed: true,
      loaded: true,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'authorized',
        health_status: 'unknown',
      },
    });
    expect(authorized.layers).toEqual({
      installed: true,
      loaded: true,
      effective: 'authorized',
      provenCallable: false,
    });
    expect(authorized.healthStatus).toBe('unknown');
    expect(authorized.revoked).toBe(false);
    expect(hasProvenCallable(authorized.layers)).toBe(false);
  });

  it('never marks callable as provenCallable without a valid scoped receipt', () => {
    const withoutReceipt = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      installed: true,
      loaded: true,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'callable',
        health_status: 'callable',
      },
    });
    expect(withoutReceipt.layers.effective).toBe('callable');
    expect(withoutReceipt.layers.provenCallable).toBe(false);
    expect(withoutReceipt.invalidReason).toBe('missing_runtime_receipt');
    expect(hasProvenCallable(withoutReceipt.layers)).toBe(false);

    const wrongEndpoint = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'callable',
        health_status: 'callable',
      },
      receipt: { ...validReceipt, endpoint: 'http://127.0.0.1:4999/mcp' },
    });
    expect(wrongEndpoint.layers.effective).toBe('callable');
    expect(wrongEndpoint.layers.provenCallable).toBe(false);
    expect(wrongEndpoint.invalidReason).toBe('endpoint_mismatch');
  });

  it('reports provenCallable only when effective is callable and the scoped receipt matches', () => {
    const proven = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      installed: true,
      loaded: true,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'callable',
        health_status: 'callable',
      },
      receipt: validReceipt,
    });
    expect(proven.layers).toEqual({
      installed: true,
      loaded: true,
      effective: 'callable',
      provenCallable: true,
    });
    expect(proven.healthStatus).toBe('callable');
    expect(proven.capabilitySource).toBe('server_effective_capability');
    expect(proven.receiptProof).toEqual({
      endpoint: 'http://127.0.0.1:4123/mcp',
      callCount: 2,
      observedAt: '2026-12-26T01:00:00Z',
      source: 'conformance-fixture',
    });
    expect(hasProvenCallable(proven.layers)).toBe(true);
  });

  it('revocation overrides stale callable server data, health_status, and receipts', () => {
    const disabledByConnection = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      installed: true,
      loaded: false,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: false,
        effective_capability: 'callable',
        health_status: 'callable',
      },
      receipt: validReceipt,
    });
    expect(disabledByConnection.layers.effective).toBe('disabled');
    expect(disabledByConnection.layers.provenCallable).toBe(false);
    expect(disabledByConnection.healthStatus).toBe('unknown');
    expect(disabledByConnection.revoked).toBe(true);
    expect(disabledByConnection.invalidReason).toBe('revoked_after_observation');
    expect(disabledByConnection.receiptProof).toBeUndefined();

    const disabledByReceipt = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'callable',
        health_status: 'callable',
      },
      receipt: { ...validReceipt, revoked: true },
    });
    expect(disabledByReceipt.layers.effective).toBe('disabled');
    expect(disabledByReceipt.layers.provenCallable).toBe(false);
    expect(disabledByReceipt.revoked).toBe(true);
  });

  it('unsupported gate dominates server callable state and preserves unhealthy health', () => {
    const unsupported = projectExtensionCapability({
      kind: 'plugin',
      id: 'mcp-asset-browser',
      scope: baseScope,
      gates: gates(false, true, true, true),
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'callable',
        health_status: 'callable',
      },
      receipt: validReceipt,
    });
    expect(unsupported.layers.effective).toBe('unsupported');
    expect(unsupported.layers.provenCallable).toBe(false);
    expect(unsupported.healthStatus).toBe('unknown');
    expect(unsupported.capabilitySource).toBe('gates');

    const unhealthy = projectExtensionCapability({
      kind: 'plugin',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'authorized',
        health_status: 'unhealthy',
      },
    });
    expect(unhealthy.healthStatus).toBe('unhealthy');
  });

  it('does not infer callable from enabled or bare health_status without effective_capability', () => {
    const projection = projectExtensionCapability({
      kind: 'skill',
      id: 'mcp-asset-browser',
      scope: baseScope,
      installed: true,
      loaded: true,
      connection: {
        id: 'conn-1',
        kind: 'mcp_binding',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        health_status: 'callable',
      },
      receipt: validReceipt,
    });
    expect(projection.layers.effective).toBe('declared');
    expect(projection.layers.provenCallable).toBe(false);
    expect(projection.healthStatus).toBe('unknown');
    expect(projection.capabilitySource).toBe('unconfirmed');
  });

  it('derives effective state from gates when server omits effective_capability', () => {
    const projection = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      gates: gates(true, true, true, true),
      receipt: validReceipt,
    });
    expect(projection.layers.effective).toBe('callable');
    expect(projection.layers.provenCallable).toBe(true);
    expect(projection.capabilitySource).toBe('gates');

    const disabledByGates = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      gates: gates(true, false, true, true),
      receipt: validReceipt,
    });
    expect(disabledByGates.layers.effective).toBe('disabled');
    expect(disabledByGates.layers.provenCallable).toBe(false);
    expect(disabledByGates.capabilitySource).toBe('gates');
    expect(disabledByGates.invalidReason).toBe('revoked_after_observation');
  });

  it('rejects mismatched or malformed connection records without leaking capability', () => {
    expect(projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: 'not-an-object',
    }).invalidReason).toBe('malformed_record');

    expect(projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: { kind: 'other', id: 'c1', agent_id: 'agent-maya', plugin_id: 'mcp-asset-browser', enabled: true },
    }).invalidReason).toBe('malformed_record');

    expect(projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: { kind: 'mcp_binding', id: 'c1', agent_id: 'other-agent', plugin_id: 'mcp-asset-browser', enabled: true, effective_capability: 'callable' },
      gates: gates(true, true, true, true),
      receipt: validReceipt,
    })).toMatchObject({
      invalidReason: 'agent_mismatch',
      layers: { effective: 'declared', provenCallable: false },
    });

    expect(projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: { kind: 'mcp_binding', id: 'c1', agent_id: 'agent-maya', plugin_id: 'other-plugin', enabled: true, effective_capability: 'callable' },
    }).invalidReason).toBe('plugin_mismatch');

    expect(projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: { kind: 'mcp_binding', id: '..', agent_id: 'agent-maya', plugin_id: 'mcp-asset-browser', enabled: true },
    }).invalidReason).toBe('invalid_connection_id');

    expect(projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: { kind: 'mcp_binding', id: 'c1', agent_id: 'agent-maya', plugin_id: 'mcp-asset-browser', enabled: 'yes' },
    }).invalidReason).toBe('malformed_record');

    const endpointOnlyMismatch = projectExtensionCapability({
      kind: 'mcp',
      id: 'mcp-asset-browser',
      scope: baseScope,
      connection: {
        kind: 'mcp_binding',
        id: 'c1',
        agent_id: 'agent-maya',
        plugin_id: 'mcp-asset-browser',
        enabled: true,
        effective_capability: 'authorized',
      },
      receipt: { ...validReceipt, endpoint: 'http://127.0.0.1:4888/mcp' },
    });
    expect(endpointOnlyMismatch.invalidReason).toBe('endpoint_mismatch');
    expect(endpointOnlyMismatch.layers.provenCallable).toBe(false);
  });
});

describe('projectMcpBindingCapabilities', () => {
  it('fails closed on invalid connection list payloads', () => {
    const result = projectMcpBindingCapabilities({ connections: 'bad' }, 'agent-maya', ['p1']);
    expect(result.error).toBe('CueMesh returned an invalid connection list');
    expect(result.projections).toEqual({});
  });

  it('preserves effective_capability, health_status, revocation, and sibling isolation', () => {
    const payload = {
      connections: [
        'ignore-primitive',
        {
          id: 'conn-callable',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-callable',
          enabled: true,
          effective_capability: 'callable',
          health_status: 'callable',
        },
        {
          id: 'conn-sibling',
          kind: 'mcp_binding',
          agent_id: 'agent-blender',
          plugin_id: 'p-callable',
          enabled: false,
          effective_capability: 'disabled',
          health_status: 'unknown',
        },
        {
          id: 'conn-disabled',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-disabled',
          enabled: false,
          effective_capability: 'disabled',
          health_status: 'unknown',
        },
        {
          id: 'conn-dup-1',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-ambiguous',
          enabled: true,
          effective_capability: 'callable',
          health_status: 'callable',
        },
        {
          id: 'conn-dup-2',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-ambiguous',
          enabled: true,
          effective_capability: 'authorized',
          health_status: 'unknown',
        },
        {
          id: 'conn-bad\n',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-invalid',
          enabled: true,
          effective_capability: 'callable',
          health_status: 'callable',
        },
        {
          id: 'conn-mixed-on',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-mixed',
          enabled: true,
          effective_capability: 'callable',
          health_status: 'callable',
        },
        {
          id: 'conn-mixed-off',
          kind: 'mcp_binding',
          agent_id: 'agent-maya',
          plugin_id: 'p-mixed',
          enabled: false,
          effective_capability: 'disabled',
          health_status: 'unknown',
        },
      ],
    };

    const result = projectMcpBindingCapabilities(
      payload,
      'agent-maya',
      ['p-callable', 'p-disabled', 'p-ambiguous', 'p-invalid', 'p-mixed', 'p-missing'],
      {
        endpointsByPlugin: {
          'p-callable': 'http://127.0.0.1:4123/mcp',
          'p-disabled': 'http://127.0.0.1:4124/mcp',
        },
        receipts: [
          {
            agentId: 'agent-maya',
            pluginId: 'p-callable',
            endpoint: 'http://127.0.0.1:4123/mcp',
            callCount: 1,
            observedAt: '2026-12-26T01:05:00Z',
          },
          {
            agentId: 'agent-maya',
            pluginId: 'p-disabled',
            endpoint: 'http://127.0.0.1:4124/mcp',
            callCount: 3,
            revoked: true,
          },
          {
            agentId: 'agent-maya',
            pluginId: 'p-disabled',
            endpoint: 'http://127.0.0.1:4124/mcp',
            callCount: 2,
          },
        ],
        installedIds: new Set(['p-callable', 'p-disabled', 'p-missing']),
        loadedIds: new Set(['p-callable']),
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.ids).toEqual({ 'p-callable': 'conn-callable' });
    expect(result.ambiguous).toEqual(['p-ambiguous', 'p-mixed']);
    expect(result.invalid).toEqual(['p-invalid']);

    expect(result.projections['p-callable'].layers).toEqual({
      installed: true,
      loaded: true,
      effective: 'callable',
      provenCallable: true,
    });
    expect(result.projections['p-disabled'].layers).toEqual({
      installed: true,
      loaded: false,
      effective: 'disabled',
      provenCallable: false,
    });
    expect(result.projections['p-disabled'].revoked).toBe(true);
    expect(result.projections['p-ambiguous'].invalidReason).toBe('ambiguous_connections');
    expect(result.projections['p-ambiguous'].ambiguousConnectionIds).toEqual(['conn-dup-1', 'conn-dup-2']);
    expect(result.projections['p-ambiguous'].layers.provenCallable).toBe(false);
    expect(result.projections['p-mixed'].layers.provenCallable).toBe(false);
    expect(result.projections['p-invalid'].invalidReason).toBe('invalid_connection_id');
    expect(result.projections['p-invalid'].layers.provenCallable).toBe(false);
    expect(result.projections['p-missing'].layers).toEqual({
      installed: true,
      loaded: false,
      effective: 'declared',
      provenCallable: false,
    });
  });

  it('prefers matching endpoint receipt when multiple receipts exist for a plugin', () => {
    const result = projectMcpBindingCapabilities(
      {
        connections: [
          {
            id: 'conn-1',
            kind: 'mcp_binding',
            agent_id: 'agent-maya',
            plugin_id: 'p-multi',
            enabled: true,
            effective_capability: 'callable',
            health_status: 'callable',
          },
        ],
      },
      'agent-maya',
      ['p-multi'],
      {
        endpointsByPlugin: { 'p-multi': 'http://127.0.0.1:4200/mcp' },
        receipts: [
          {
            agentId: 'agent-maya',
            pluginId: 'p-multi',
            endpoint: 'http://127.0.0.1:4100/mcp',
            callCount: 1,
          },
          {
            agentId: 'agent-maya',
            pluginId: 'p-multi',
            endpoint: 'http://127.0.0.1:4200/mcp',
            callCount: 4,
          },
        ],
      },
    );

    expect(result.projections['p-multi'].layers.provenCallable).toBe(true);
    expect(result.projections['p-multi'].receiptProof?.callCount).toBe(4);
  });
});
