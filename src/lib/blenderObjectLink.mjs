// Shared by the chat store and Studio bridge. Keep the raw path intact:
// normalizing an object name as a URL path would discard dot segments.
export function validBlenderRef(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function blenderReference(params) {
  if (!params.has('instance') && !params.has('scope') && !params.has('ref')) return {};
  const instanceId = params.get('instance');
  const refs = [...params.getAll('scope'), ...params.getAll('ref')];
  if (params.getAll('instance').length !== 1 || refs.length !== 1
      || !instanceId?.trim() || instanceId !== instanceId.trim() || !validBlenderRef(refs[0])) {
    throw new Error('Invalid Blender scene reference');
  }
  return params.has('ref') ? { instanceId, ref: refs[0] } : { instanceId, scope: refs[0] };
}

export function blenderObjectLink(uri) {
  if (typeof uri !== 'string' || uri.length > 4096) return null;
  const match = /^dcc:\/\/blender\/select\/([^/?#]+)\?([^?#]+)$/i.exec(uri);
  if (!match || /[\s\\]/u.test(uri)) return null;
  try {
    const target = decodeURIComponent(match[1]);
    // URLSearchParams silently replaces malformed escapes. Validate UTF-8 first.
    decodeURIComponent(match[2]);
    const query = new URLSearchParams(match[2]);
    const reference = blenderReference(query);
    if (!reference.instanceId || !target.trim() || /[\x00-\x1f\x7f]/u.test(target + reference.instanceId)) return null;
    for (const [key, value] of query) {
      if (key === 'instance' || key === 'ref' || key === 'scope') continue;
      if (!['frame', 'focus'].includes(key) || !['true', 'false'].includes(value)
          || query.getAll(key).length !== 1) return null;
    }
    return { ...reference, target, frame: query.get('frame') !== 'false' };
  } catch {
    return null;
  }
}
