import { isVoxySkin, type VoxySkin } from '../types/workbench';

export const BUDDY_NAME = 'DCC Buddy';

// Only stock captions from previous versions. Never rewrite an ID, a custom
// display name containing one of these words, or any conversation content.
const stockCaption = /^(?:DCC(?:-MCP)? (?:Body|Buddy|Assistant|Desktop)|DCC Buddy Desktop|Agent Buddy|Voxy|光仔)$/i;

export function buddyName(value?: string | null): string {
  const name = value?.trim();
  return name && !stockCaption.test(name) ? name : BUDDY_NAME;
}

export function buddyWindowTitle(name?: string | null): string {
  const display = buddyName(name);
  return display === BUDDY_NAME ? display : `${display} · ${BUDDY_NAME}`;
}

export function profileSkin(value: unknown): VoxySkin | undefined {
  return isVoxySkin(value) ? value : portraitProfile(value);
}

function portraitProfile(value: unknown): VoxySkin | undefined {
  if (typeof value !== 'string') return;
  switch (value.trim().toLowerCase()) {
    case 'classic': case 'voxy.l': case '小l': case 'xiao l': case 'xiaol': case '方糖':
      return 'classic';
    case 'fold': case 'voxy.x': case '小x': case 'xiao x': case 'xiaox': case '折角团': case '团团':
      return 'fold';
    case 'chick': case 'voxy.c': case '小c': case 'xiao c': case 'xiaoc':
      return 'chick';
  }
}

export function agentSkin(
  agent: { id?: string; name?: string | null; profile?: string | null; avatar?: string | null } | undefined,
  fallback: VoxySkin,
): VoxySkin {
  return profileSkin(agent?.profile) ?? profileSkin(agent?.avatar) ?? portraitProfile(agent?.id)
    ?? portraitProfile(agent?.name) ?? fallback;
}
