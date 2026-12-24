import { usePortraitMotion } from '../lib/portraitMotion';
import { memo } from 'react';
import { Persona, type PersonaProps } from '../vendor/conversation/Persona';
import { profileSkin } from '../lib/buddyIdentity';
import { AgentAvatar } from '@auroraview/agent-ui';
import { isVoxySkin, type AssistantAppearance, type VoxySkin } from '../types/workbench';

type PortraitPose = Parameters<PersonaProps['portrait']>[0];

function portrait(skin: VoxySkin, pose: PortraitPose) {
  // All built-in Voxy skins render their crisp five-pose vector mascot artwork.
  const frame = pose === 'success' ? 'happy' : pose === 'failed' ? 'warn'
    : pose === 'idle' || pose === 'blink' ? 'idle' : 'look';
  return `/branding/voxy/${skin}/${frame}.svg`;
}

function motionSource(_skin: VoxySkin): PersonaProps['motion'] {
  // Vector Voxy mascots use GPU-accelerated multi-state CSS motion (dcc-persona-css-motion).
  return undefined;
}

// Only visible live candidates subscribe. History and custom art never mount a player.
function LivePortrait(props: PersonaProps) {
  const preference = usePortraitMotion();
  return <Persona {...props} motionPreference={preference} />;
}

export const AssistantAvatar = memo(function AssistantAvatar({
  skin = 'fold', state = 'idle', avatar, size = 24, className, history = false, animate = false,
}: Partial<AssistantAppearance> & { size?: number; className?: string; history?: boolean; animate?: boolean }) {
  const value = typeof avatar === 'string' ? avatar.trim() : '';
  const profile = profileSkin(value);
  if (value && !profile) {
    return (
      <span style={{ width: size, height: size }}
        className={`inline-grid shrink-0 place-items-center overflow-hidden rounded-full ${className ?? ''}`}>
        <AgentAvatar avatar={value} className="h-full w-full object-contain" />
      </span>
    );
  }
  const selected = profile ?? (isVoxySkin(skin) ? skin : 'fold');
  if (history) {
    return <img src={portrait(selected, state === 'failed' ? 'failed' : 'idle')}
      className={className} width={size} height={size} loading="lazy" alt="" aria-hidden="true" draggable={false} />;
  }
  const motion = animate ? motionSource(selected) : undefined;
  const useCssStateMotion = Boolean(animate && !motion);
  const Portrait = motion || useCssStateMotion ? LivePortrait : Persona;
  const combinedClassName = useCssStateMotion
    ? [className, 'dcc-persona-css-motion'].filter(Boolean).join(' ')
    : className;
  return <Portrait state={state} size={size} className={combinedClassName}
    motion={motion}
    portrait={(pose) => portrait(selected, pose)}
    workPet={`/branding/voxy/${selected}/work.svg`} />;
});
