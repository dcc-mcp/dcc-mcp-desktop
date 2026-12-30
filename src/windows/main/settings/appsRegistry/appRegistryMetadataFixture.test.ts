import { describe, expect, it } from 'vitest';
import example from './fixtures/metadata-register-v1.json';
import { buildAppMetadataFixtureEnvelope, type AppMetadataDraft } from './appRegistryMetadataFixture';

const definition: AppMetadataDraft = {
  name: 'Private editor',
  aliases: ['editor'],
  tags: ['studio'],
  kind: 'interactive',
  declared_capabilities: ['scene.inspect'],
  resolver_provider: 'studio.resolve',
};

describe('CueMesh #297 metadata envelope candidate (no transport)', () => {
  it('matches the exact first JSON example from the candidate contract', () => {
    const envelope = buildAppMetadataFixtureEnvelope('register-editor-1', { action: 'register', definition });
    expect(envelope).toStrictEqual(example);
  });

  it('serializes a complete replacement and the caller supplied positive revision', () => {
    const replacement: AppMetadataDraft = { ...definition, name: 'Renamed editor', aliases: ['paint'] };
    const envelope = buildAppMetadataFixtureEnvelope('replace-2', {
      action: 'replace', app_id: 'editor.fixture', expected_revision: 1, definition: replacement,
    });
    expect(envelope).toStrictEqual({
      contract: 'cuemesh.app-registry.v1',
      idempotency_key: 'replace-2',
      action: {
        action: 'replace', app_id: 'editor.fixture', expected_revision: 1, definition: replacement,
      },
    });
  });

  it('serializes unregister as metadata removal only, not stop or uninstall', () => {
    const envelope = buildAppMetadataFixtureEnvelope('unregister-3', {
      action: 'unregister', app_id: 'editor.fixture', expected_revision: 2,
    });
    expect(envelope).toStrictEqual({
      contract: 'cuemesh.app-registry.v1',
      idempotency_key: 'unregister-3',
      action: { action: 'unregister', app_id: 'editor.fixture', expected_revision: 2 },
    });
  });

  it.each([0, -1, 1.2, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])('avoids emitting an invalid JS revision (%s)', expected_revision => {
    expect(() => buildAppMetadataFixtureEnvelope('replace-2', {
      action: 'replace', app_id: 'editor.fixture', expected_revision, definition,
    })).toThrow(/revision/);
    expect(() => buildAppMetadataFixtureEnvelope('unregister-3', {
      action: 'unregister', app_id: 'editor.fixture', expected_revision,
    })).toThrow(/revision/);
  });

  it('projects only candidate metadata keys, never authority, readiness or protected settings', () => {
    // Simulate accidental composition with extra client-side view data.
    const pollutedDefinition = {
      ...definition,
      executable: 'fixture-only-private-value',
      environment: { TOKEN: 'fixture-only-secret' },
      verified_capabilities: ['scene.inspect'],
      grants: ['agent'],
      ready: true,
    };
    const pollutedAction = {
      action: 'register' as const,
      definition: pollutedDefinition,
      node_id: 'fixture-only-node',
      scope: { account_id: 'fixture-only-account' },
      authorized: true,
    };
    expect(buildAppMetadataFixtureEnvelope('register-editor-1', pollutedAction)).toStrictEqual(example);
  });

  it('does not interpret an unknown action as unregister', () => {
    const unknownAction = { action: 'stop', app_id: 'editor.fixture', expected_revision: 1 };
    expect(() => buildAppMetadataFixtureEnvelope('stop-fixture', unknownAction as never)).toThrow(/Unsupported/);
  });

  it('preserves the supplied idempotency key on a deterministic retry, without claiming replay semantics', () => {
    const action = { action: 'register' as const, definition };
    expect(buildAppMetadataFixtureEnvelope('retry-1', action)).toStrictEqual(buildAppMetadataFixtureEnvelope('retry-1', action));
    expect(buildAppMetadataFixtureEnvelope('retry-2', action).idempotency_key).toBe('retry-2');
  });
});
