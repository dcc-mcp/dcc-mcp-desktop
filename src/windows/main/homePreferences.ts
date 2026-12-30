import { create } from 'zustand';
import { phases, readPins, type Phase, type SkillPin } from './stageSkills/rules.js';
import { HomeSkillSync, type SkillOwner } from './stageSkills/sync.js';

export const shortcutIds = ['reference', 'inspect', 'plan', 'review'] as const;
export const workflowIds = ['turnaround', 'materials', 'topology'] as const;
export const snowModes = ['off', 'subtle', 'festive'] as const;
export type SnowMode = typeof snowModes[number];
export type HomeGroup = 'shortcuts' | 'gallery';
export type HomeItem = typeof shortcutIds[number] | typeof workflowIds[number];

interface HomeList {
  visible: boolean;
  order: HomeItem[];
  hidden: HomeItem[];
}

export interface HomePreferences {
  shortcuts: HomeList;
  gallery: HomeList;
  skillPhase: Phase;
  skillPins: SkillPin[];
  snow: SnowMode;
}

const storageKey = 'dcc-buddy.home.v1';
const defaults = (): HomePreferences => ({
  shortcuts: { visible: true, order: [...shortcutIds], hidden: ['review'] },
  gallery: { visible: true, order: [...workflowIds], hidden: [] },
  skillPhase: 'general',
  skillPins: [],
  snow: 'subtle',
});

function readList(value: Partial<HomeList> | undefined, fallback: HomeList): HomeList {
  const valid = (ids: HomeItem[] | undefined, initial: HomeItem[]) =>
    Array.isArray(ids) ? ids.filter(id => fallback.order.includes(id)) : initial;
  return {
    visible: typeof value?.visible === 'boolean' ? value.visible : fallback.visible,
    order: [...new Set([...valid(value?.order, []), ...fallback.order])],
    hidden: [...new Set(valid(value?.hidden, fallback.hidden))],
  };
}

/** Local presentation choices only. Skill availability is checked against the live store. */
export function readHomePreferences(): HomePreferences {
  const fallback = defaults();
  try {
    if (localStorage.getItem('dcc-buddy.composer.snow') === 'off') fallback.snow = 'off';
    const raw = localStorage.getItem(storageKey);
    if (!raw || raw.length > 16_384) return fallback;
    const data: Partial<HomePreferences> = JSON.parse(raw);
    return {
      shortcuts: readList(data.shortcuts, fallback.shortcuts),
      gallery: readList(data.gallery, fallback.gallery),
      skillPhase: phases.includes(data.skillPhase) ? data.skillPhase : fallback.skillPhase,
      skillPins: readPins(data.skillPins),
      snow: snowModes.includes(data.snow) ? data.snow : fallback.snow,
    };
  } catch {
    return fallback;
  }
}

export const useHomePreferences = create<HomePreferences>(() => readHomePreferences());

// The legacy disk record never becomes the input to a synced account.
export const homeSkillSync = new HomeSkillSync(value => {
  const { skillPhase, skillPins } = value ?? readHomePreferences();
  useHomePreferences.setState({ skillPhase, skillPins });
});

export function saveHomePreferences(patch: Partial<HomePreferences>, owner?: SkillOwner | null) {
  if (owner !== undefined && owner !== (homeSkillSync.state.getState().owner ?? null)) return;
  const current = useHomePreferences.getState();
  const preferences = { ...current, ...patch };
  if ('skillPins' in patch) preferences.skillPins = readPins(patch.skillPins);
  if (!phases.includes(preferences.skillPhase)) preferences.skillPhase = 'general';
  if (homeSkillSync.state.getState().status === 'local') {
    useHomePreferences.setState(preferences);
  } else {
    if ('skillPins' in patch || 'skillPhase' in patch) homeSkillSync.edit(preferences);
    if (!('shortcuts' in patch || 'gallery' in patch || 'snow' in patch)) return;
    const { shortcuts, gallery, snow } = preferences;
    useHomePreferences.setState({ shortcuts, gallery, snow });
    const local = readHomePreferences();
    preferences.skillPins = local.skillPins;
    preferences.skillPhase = local.skillPhase;
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify(preferences));
  } catch {
    // In private sessions the settings still apply to this window.
  }
}

export function resetHomePreferences() {
  saveHomePreferences(defaults());
}

export function visibleItems(list: HomeList) {
  return list.visible ? list.order.filter(id => !list.hidden.includes(id)) : [];
}

export function changeHomeItem(
  group: HomeGroup, id: HomeItem, action: 'toggle' | 'earlier' | 'later' | 'pin',
) {
  const list = useHomePreferences.getState()[group];
  const order = [...list.order];
  const index = order.indexOf(id);
  if (index < 0) return;
  if (action === 'toggle') {
    const hidden = list.hidden.includes(id) ? list.hidden.filter(item => item !== id) : [...list.hidden, id];
    saveHomePreferences({ [group]: { ...list, hidden } });
    return;
  }
  const target = action === 'pin' ? 0 : index + (action === 'earlier' ? -1 : 1);
  if (target < 0 || target >= order.length || target === index) return;
  order.splice(index, 1);
  order.splice(target, 0, id);
  saveHomePreferences({ [group]: { ...list, order } });
}
