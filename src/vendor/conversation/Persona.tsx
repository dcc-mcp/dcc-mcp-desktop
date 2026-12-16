import { useCallback, useState } from 'react';
import { cellSize, playPersona } from './persona-motion.js';
import './persona.css';

export type PersonaState = 'idle' | 'thinking' | 'searching' | 'executing' | 'waiting' |
  'success' | 'failed' | 'speaking' | 'mcp' | 'cua';

export interface PersonaProps {
  state: PersonaState;
  size: number;
  className?: string;
  portrait: (pose: Exclude<PersonaState, 'mcp' | 'cua'> | 'blink') => string;
  workPet: string;
  /** Trusted local atlas URL for the active avatar only. Omit for static portraits. */
  motion?: (state: PersonaState) => string | undefined;
  /** Default to the OS setting. Only pass 'on' for an explicit user opt-in. */
  motionPreference?: 'system' | 'on' | 'off';
}

/** Decorative only. The host selects the state, owns the artwork and announces status. */
export function Persona({ state, size, className, portrait, workPet, motion, motionPreference = 'system' }: PersonaProps) {
  const source = state === 'mcp' || state === 'cua' ? workPet : portrait(state);
  const [failed, setFailed] = useState('');
  const frame = source && source !== failed ? source : portrait('idle');
  const url = motionPreference === 'off' ? undefined : motion?.(state);
  // React 19 detaches the old ref during commit. Streaming props can change without restarting playback.
  const attach = useCallback((canvas: HTMLCanvasElement | null) => {
    if (canvas && url) return playPersona(canvas, url, state, motionPreference);
  }, [url, state, motionPreference]);
  if (!frame && !url) return null;

  return <span className={className ? 'dc-persona ' + className : 'dc-persona'}
    data-state={state} aria-hidden="true" data-motion-preference={motionPreference} style={{ width: size, height: size }}>
    <span key={state} className="dc-persona-stage">
      {url && <canvas className="dc-persona-motion" width={cellSize} height={cellSize} ref={attach} />}
      {frame && <img key={frame} className="dc-persona-frame" alt="" width={size} height={size} draggable={false}
        src={frame} referrerPolicy="no-referrer" onError={frame === source ? () => setFailed(source) : undefined} />}
    </span>
  </span>;
}
