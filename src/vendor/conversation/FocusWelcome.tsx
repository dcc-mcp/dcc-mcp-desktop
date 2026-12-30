// Copyright (c) 2026 Long Hao. MIT. From dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
import type { ReactNode } from 'react';
import { defaultDesign, type FocusArtDesign } from './FocusArt.js';
import { HistoryScene } from './FocusArtHistoryScene.js';
import { Ornament } from './FocusArtMotif.js';
import { FocusArtPortrait } from './FocusArtPortrait.js';
import { Spring, Winter } from './FocusArtSeasons.js';

export type { FocusArtDesign } from './FocusArt.js';

interface IllustrationProps {
  portrait?: ReactNode;
  design?: FocusArtDesign;
  winter?: boolean;
}

export interface FocusWelcomeProps extends IllustrationProps {
  /** Text becomes an h1. A host can instead supply its existing heading and controls. */
  heading: ReactNode;
  detail?: ReactNode;
}

const placements = {
  arc: [[52, 67], [77, 20], [185, 22], [272, 14], [383, 23], [411, 81]],
  pair: [[63, 41], [34, 61], [176, 35], [277, 29], [419, 39], [402, 63]],
  cascade: [[39, 30], [63, 55], [78, 95], [286, 15], [378, 22], [415, 55]],
} as const;

export function FocusIllustration({ portrait = <FocusArtPortrait />, design: supplied,
  winter = !supplied || supplied.scene === 'winter' }: IllustrationProps) {
  const design = supplied ?? defaultDesign;
  return <div className="dcc-home-art" data-scene={design.scene} data-palette={design.palette}
    data-arrangement={design.layout} aria-hidden="true">
    <svg viewBox="0 0 460 120" width="460" height="120" fill="none" focusable="false">
      {winter && <Winter skyline={design.scene === 'winter'} />}
      {design.scene === 'lunar' ? <Spring /> : <HistoryScene scene={design.scene} />}
      {design.accents.length > 0 && placements[design.layout].map(([x, y], index) =>
        <Ornament key={index} name={design.accents[index % design.accents.length]} x={x} y={y}
          scale={[.57, .36, .52, .45, .4, .59][index]} />)}
    </svg>
    <span className="dcc-art-portrait">{portrait}</span>
  </div>;
}

/** Load focus-welcome.css from the host entry. The host owns time, localization and actions. */
export function FocusWelcome({ portrait, heading, detail, design, winter }: FocusWelcomeProps) {
  return <div className="dcc-illustrated-greeting">
    <FocusIllustration portrait={portrait} design={design} winter={winter} />
    {typeof heading === 'string' || typeof heading === 'number'
      ? <h1 className="dcc-welcome-heading">{heading}</h1>
      : heading}
    {typeof detail === 'string' || typeof detail === 'number'
      ? <p className="dc-focus-detail">{detail}</p>
      : detail}
  </div>;
}
