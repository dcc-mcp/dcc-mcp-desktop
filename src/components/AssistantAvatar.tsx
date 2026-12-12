import assets from '../lib/portraitAssets.json';
import { usePortraitMotion } from '../lib/portraitMotion';
import { memo } from 'react';
import { Persona, type PersonaProps } from '../vendor/conversation/Persona';
import { profileSkin } from '../lib/buddyIdentity';
import { AgentAvatar } from '@auroraview/agent-ui';
import { isVoxySkin, type AssistantAppearance, type VoxySkin } from '../types/workbench';

type PortraitPose = Parameters<PersonaProps['portrait']>[0];

function portrait(skin: VoxySkin, pose: PortraitPose) {
  if (skin === 'classic' || skin === 'fold' || skin === 'chick') {
    const suffix = pose === 'idle' ? '' : `-${pose}`;
    return `/branding/portraits/${skin}${suffix}.webp`;
  }
  // Explicit specialist picks have five SVG poses and no blink frames.
  const frame = pose === 'success' ? 'happy' : pose === 'failed' ? 'warn'
    : pose === 'idle' || pose === 'blink' ? 'idle' : 'look';
  return `/branding/voxy/${skin}/${frame}.svg`;
}

function motionSource(skin: VoxySkin): PersonaProps['motion'] {
  if (!assets.motion || (skin !== 'classic' && skin !== 'fold' && skin !== 'chick')) return;
  return state => {
    const path = `motion/${skin}/${state}.webp`;
    return Object.hasOwn(assets.sha256, path) ? '/branding/portraits/' + path : undefined;
  };
}

// Only visible live candidates subscribe. History and custom art never mount a player.
function LivePortrait(props: PersonaProps) {
  const preference = usePortraitMotion();
  return <Persona {...props} motionPreference={preference} />;
}

export const AssistantAvatar = memo(function AssistantAvatar({
  skin = 'classic', state = 'idle', avatar, size = 24, className, history = false, animate = false,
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
  const selected = profile ?? (isVoxySkin(skin) ? skin : 'classic');
  if (history) {
    return <img src={portrait(selected, state === 'failed' ? 'failed' : 'idle')}
      className={className} width={size} height={size} loading="lazy" alt="" aria-hidden="true" draggable={false} />;
  }
  const motion = animate ? motionSource(selected) : undefined;
  const Portrait = motion ? LivePortrait : Persona;
  return <Portrait state={state} size={size} className={className}
    motion={motion}
    portrait={(pose) => portrait(selected, pose)}
    workPet={`/branding/voxy/${selected}/work.svg`} />;
});
