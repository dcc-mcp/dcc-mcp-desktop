import { mapDccInventory, read, type Connection, type DccInstance } from './client';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const hosts = new Set(['blender', 'maya', 'houdini', '3dsmax', 'unreal']);

export interface SkillTarget {
  id: string;
  app: string;
  label: string;
  host_pid: number;
  gateway_id?: string | null;
}

export interface DccChoice {
  target: SkillTarget;
  name: string;
}

export interface BackendSkill {
  name: string;
  loaded: boolean;
  available: boolean;
  status: 'loaded' | 'discovered' | 'unavailable';
}

export function liveSkillTargets(instances: readonly DccInstance[]): SkillTarget[] {
  const seen = new Map<string, number>();
  for (const instance of instances) seen.set(instance.id, (seen.get(instance.id) ?? 0) + 1);
  return instances.filter((instance): instance is SkillTarget =>
    seen.get(instance.id) === 1 && uuid.test(instance.id) && hosts.has(instance.app)
    && Number.isSafeInteger(instance.host_pid) && Number(instance.host_pid) > 0
    && Number(instance.host_pid) <= 0xffff_ffff);
}

export function sameTarget(a: SkillTarget, b: SkillTarget) {
  return a.id === b.id && a.host_pid === b.host_pid && a.app === b.app && a.gateway_id === b.gateway_id;
}

export function normalizeCatalog(value: unknown, target: SkillTarget): BackendSkill[] {
  const input = value as {instance_id?: unknown; skills?: unknown};
  if (input?.instance_id !== target.id || !Array.isArray(input.skills) || input.skills.length > 1600) {
    throw new Error('技能目录不属于当前实例，请重新选择。');
  }
  const ids = new Set<string>();
  return input.skills.map(row => {
    if (typeof row?.name !== 'string' || !identifier.test(row.name) || ids.has(row.name)) {
      throw new Error('当前实例返回了重复或无效的技能，请刷新。');
    }
    ids.add(row.name);
    const status = row.status === 'loaded' && row.loaded === true ? 'loaded'
      : row.status === 'discovered' && row.loaded === false ? 'discovered' : 'unavailable';
    return {name: row.name, status, loaded: status === 'loaded',
      available: status !== 'unavailable' && row.available === true};
  });
}

export function namedDccSkill(text: string) {
  const match = text.trimStart().match(/^(?:\$dcc:|\$|(?:请)?(?:使用|用|指定)(?:技能)?[\s：:]*|use (?:skill )?)((?:maya|blender|houdini|3dsmax|unreal)-[a-z0-9._-]+?)(?=\.(?:[\s，,:：。]|$)|[\s，,:：。]|$)/i);
  if (match) return match[1].replace(/^(maya|blender|houdini|3dsmax|unreal)-/i, (_, host: string) => `${host.toLowerCase()}-`);
  if (/^\$dcc:/i.test(text.trimStart())) throw new Error('请在 DCC 技能中选择完整的技能名称。');
  return undefined;
}

export function resolveDccChoice(text: string, choice: DccChoice | undefined,
  targets: readonly SkillTarget[], current?: string): DccChoice | undefined {
  const name = namedDccSkill(text);
  if (choice) {
    if (name && choice.name !== name) throw new Error('点名的技能与已选技能不一致，请确认本轮选择。');
    if (current !== choice.target.id || !targets.some(item => sameTarget(item, choice.target))) {
      throw new Error('已选技能的实例已更改，请重新选择或清除技能。');
    }
    return choice;
  }
  if (!name) return undefined;
  const candidates = targets.filter(item => (!current || item.id === current) && name.startsWith(item.app + '-'));
  if (candidates.length !== 1) throw new Error(candidates.length
    ? '同一软件有多个在线实例，请在 DCC 技能中选定目标。' : '当前没有可确认的目标实例，请检查连接和权限。');
  return {name, target: candidates[0]};
}

export async function listDccSkills(connection: Connection, target: SkillTarget) {
  const response = await read<unknown>(connection, {kind: 'dcc_skills', instance_id: target.id});
  return normalizeCatalog(response, target);
}

/** Revalidate after every await. Never retry an ambiguous load or substitute another skill. */
export async function confirmDccSkill(connection: Connection, choice: DccChoice, current: () => void) {
  const {target, name} = choice;
  const verify = async () => {
    current();
    const live = mapDccInventory(await read<unknown>(connection, {kind: 'dcc_instances'}));
    current();
    if (!liveSkillTargets(live).some(item => sameTarget(item, target))) {
      throw new Error('目标实例已离线或重新启动，本轮未发送。');
    }
  };
  await verify();
  const selected = (await listDccSkills(connection, target)).find(row => row.name === name);
  current();
  if (!selected?.available) throw new Error('该技能在本实例暂不可用，请检查依赖或刷新。');
  if (!selected.loaded) {
    await verify();
    current();
    const receipt = await read<{instance_id?: string; name?: string; loaded?: boolean}>(
      connection, {kind: 'load_dcc_skill', instance_id: target.id, name});
    current();
    if (receipt?.instance_id !== target.id || receipt.name !== name || receipt.loaded !== true) {
      throw new Error('技能加载回执与本轮选择不符，本轮未发送。');
    }
    const actual = (await listDccSkills(connection, target)).find(row => row.name === name);
    current();
    if (!actual?.loaded || !actual.available) throw new Error('未确认技能已加载，本轮未发送。');
  }
  await verify();
}
