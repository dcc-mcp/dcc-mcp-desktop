import { AgentAvatar } from '@auroraview/agent-ui';
import { getExample, validateAvatar, type AvatarDefinition } from 'open-bot-avatar';
import { mountAvatar } from 'open-bot-avatar/dom';
import { useEffect, useMemo, useRef } from 'react';
import DccMcpBrand from '../../../components/DccMcpBrand';

export { avatarPresets, validAvatar } from '@auroraview/agent-ui';

function animatedDefinition(avatar?: string | null): AvatarDefinition | undefined {
  const value = avatar?.trim() ?? '';
  if (!value) return getExample('chat') ?? undefined;
  if (value.startsWith('open-bot-avatar:')) return getExample(value.slice('open-bot-avatar:'.length)) ?? undefined;
  if (!value.startsWith('{') || new TextEncoder().encode(value).length > 4096) return undefined;
  try {
    const parsed = validateAvatar(JSON.parse(value));
    return parsed.ok ? parsed.value : undefined;
  } catch { return undefined; }
}

function AnimatedAvatar({ definition, working }: { definition: AvatarDefinition; working: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  const mounted = useRef<ReturnType<typeof mountAvatar> | null>(null);
  useEffect(() => {
    if (!host.current) return;
    const instance = mountAvatar(host.current, { definition, color: '#a8c784', depth: 0, label: '', reducedMotion: 'system' });
    mounted.current = instance;
    return () => { mounted.current = null; instance.destroy(); };
  }, [definition]);
  useEffect(() => { mounted.current?.update({ state: working ? 'working' : 'idle' }); }, [definition, working]);
  return <span className="cm-avatar-live" ref={host} />;
}

export default function CueMeshAvatar({ avatar, desktopMarkSize, working = false }: {
  avatar?: string | null;
  desktopMarkSize?: number;
  working?: boolean;
}) {
  const definition = useMemo(() => desktopMarkSize && !avatar?.trim() ? undefined : animatedDefinition(avatar), [avatar, desktopMarkSize]);
  return <span className="cm-avatar-motion" data-working={working || undefined} data-native={!!definition || undefined} aria-hidden="true">
    <span className="cm-avatar-art">
      {desktopMarkSize && !avatar?.trim()
        ? <DccMcpBrand size={desktopMarkSize} showLabel={false} />
        : definition ? <AnimatedAvatar definition={definition} working={working} /> : <AgentAvatar avatar={avatar} className="cm-agent-avatar" />}
    </span>
    {working && <span className="cm-avatar-working" />}
  </span>;
}
