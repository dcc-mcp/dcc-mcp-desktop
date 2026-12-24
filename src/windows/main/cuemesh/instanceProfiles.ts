export interface RemoteInstance {
  id: string;
  name: string;
  baseUrl: string;
}

export const localInstanceId = 'local';
export const localDefaultAddress = 'http://127.0.0.1:7474';
const storageKey = 'cuemesh.instances.v1';
const mainAgentKey = (scope: string) => `cuemesh.main-agent.v1.${scope}`;

export function loadMainAgent(scope: string) {
  try { return localStorage.getItem(mainAgentKey(scope)); }
  catch { return null; }
}

export function storeMainAgent(scope: string, id: string) {
  localStorage.setItem(mainAgentKey(scope), id);
}

export function instanceAddress(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入 HTTP(S) 地址，可包含服务路径。地址内不能填写令牌。');
  }
  return url.href.replace(/\/+$/, '');
}

export function loadInstances(): RemoteInstance[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(stored)) return [];
    const ids = new Set([localInstanceId]);
    return stored.flatMap((item): RemoteInstance[] => {
      if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
        typeof item.name !== 'string' || !item.name.trim() || typeof item.baseUrl !== 'string') return [];
      try {
        const baseUrl = instanceAddress(item.baseUrl);
        ids.add(item.id);
        return [{ id: item.id, name: item.name, baseUrl }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

export function storeInstances(instances: RemoteInstance[]) {
  localStorage.setItem(storageKey, JSON.stringify(instances));
}
