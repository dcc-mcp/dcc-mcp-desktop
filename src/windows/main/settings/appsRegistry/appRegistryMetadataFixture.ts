/**
 * Fixture-only projection of the CueMesh #297 metadata mutation candidate.
 *
 * Based on the documented contract and core Rust parser at
 * 7de9e701ea74dbf7daaf35d3d4307c0bae744f33. Not imported by a production client.
 * This encodes known form inputs; it is not a decoder for untrusted responses
 * or a substitute for CueMesh's authenticated mutation boundary.
 */
export interface AppMetadataDraft {
  name: string;
  aliases: readonly string[];
  tags: readonly string[];
  kind: 'interactive' | 'job' | 'service';
  declared_capabilities: readonly string[];
  resolver_provider: string;
}

type AppMetadataAction =
  | { action: 'register'; definition: AppMetadataDraft }
  | { action: 'replace'; app_id: string; expected_revision: number; definition: AppMetadataDraft }
  | { action: 'unregister'; app_id: string; expected_revision: number };

interface AppMetadataFixtureEnvelope {
  contract: 'cuemesh.app-registry.v1';
  idempotency_key: string;
  action: AppMetadataAction;
}

function projectDefinition(definition: AppMetadataDraft): AppMetadataDraft {
  // Whitelist the portable descriptor; never spread unrelated view state,
  // provider bindings, executable information, or authorization data.
  return {
    name: definition.name,
    aliases: [...definition.aliases],
    tags: [...definition.tags],
    kind: definition.kind,
    declared_capabilities: [...definition.declared_capabilities],
    resolver_provider: definition.resolver_provider,
  };
}

export function buildAppMetadataFixtureEnvelope(
  idempotency_key: string,
  action: AppMetadataAction,
): AppMetadataFixtureEnvelope {
  const contract = 'cuemesh.app-registry.v1' as const;
  if (action.action === 'register') {
    return { contract, idempotency_key, action: { action: 'register', definition: projectDefinition(action.definition) } };
  }

  // The Rust contract accepts positive u64 revisions. Refuse values that the
  // current JavaScript number representation cannot round-trip losslessly.
  // A production boundary must agree on lossless revisions before enabling
  // writes; all authorization, concurrency and labels are validated by CueMesh.
  const { app_id, expected_revision } = action;
  if (!Number.isSafeInteger(expected_revision) || expected_revision <= 0) {
    throw new Error('The expected app revision is not a positive safe integer.');
  }

  if (action.action === 'replace') {
    return { contract, idempotency_key, action: { action: 'replace', app_id, expected_revision, definition: projectDefinition(action.definition) } };
  }
  if (action.action === 'unregister') {
    return { contract, idempotency_key, action: { action: 'unregister', app_id, expected_revision } };
  }
  throw new Error('Unsupported app metadata mutation.');
}
