// Copyright (c) 2026 Long Hao. MIT. From dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
import type { Motif } from './FocusArt.js';

const ink = 'var(--art-ink)';
const highlight = 'var(--art-light)';
const accent = 'var(--art-accent)';

/** The silhouettes share one 32-unit tile and take color only from a local palette. */
export function MotifTile({ name }: { name: Motif }) {
  switch (name) {
    case 'crystal':
      return <g fill="none" stroke={highlight} strokeWidth="1.45" strokeLinecap="round">
        {[0, 60, 120, 180, 240, 300].map(turn =>
          <path key={turn} transform={'rotate(' + turn + ')'} d="M0 0V-15M-3.5-11L0-8l3.5-3M-2.5-5L0-3l2.5-2" />)}
      </g>;
    case 'lantern':
      return <g strokeWidth="1">
        <path stroke={accent} d="M0-22v8M0 10v9m-2-5v5m4-5v5" />
        <rect x="-6" y="-14" width="12" height="26" rx="2" fill={accent} />
        <rect x="-14" y="-11" width="28" height="20" rx="10" fill={ink} />
        <path d="M-5-11C-12-6-12 5-5 9M5-11C12-6 12 5 5 9M0-11V9" stroke={highlight} fill="none" opacity=".7" />
      </g>;
    case 'blossom':
      return <g fill={ink}>
        {[0, 72, 144, 216, 288].map(turn =>
          <ellipse key={turn} cx="0" cy="-7" rx="5.6" ry="7.5" transform={'rotate(' + turn + ')'} />)}
        <circle r="4" fill={accent} /><circle r="1.9" fill={highlight} />
      </g>;
    case 'star':
      return <path fill={accent} d="M0-15C1-4 4-1 14 0 4 1 1 4 0 15-1 4-4 1-14 0-4-1-1-4 0-15Z" />;
    case 'leaf':
      return <g transform="rotate(36)">
        <path d="M0 15Q-17 1 0-16Q17 1 0 15Z" fill={ink} />
        <path d="M0 15V-6M0 2L5-3" stroke={highlight} strokeWidth="1.5" fill="none" />
      </g>;
    case 'cloud':
      return <path d="M-17 7H12C22 7 20-6 10-4 8-15-8-14-8-4-18-6-21 3-13 3H4Q11 3 7-3"
        fill="none" stroke={accent} strokeWidth="2.2" strokeLinecap="round" />;
    case 'orbit':
      return <g transform="rotate(-24)">
        <circle r="9" fill={ink} /><ellipse rx="17" ry="4" fill="none" stroke={highlight} strokeWidth="1.8" />
        <circle cx="14" cy="-8" r="2.4" fill={accent} />
      </g>;
    case 'ribbon':
      return <path d="M-12-8C11-12-12 12 12 8" fill="none" stroke={accent} strokeWidth="4" strokeLinecap="square" />;
    case 'frame':
      return <g transform="rotate(-12)">
        <rect x="-10" y="-10" width="20" height="20" rx="3" stroke={highlight} strokeWidth="2.5" fill="none" />
        <path d="M-6 5L0-4 3 0 6-2V5Z" fill={ink} />
        <circle cx="-5" cy="-5" r="2" fill={accent} />
      </g>;
  }
}

export function Ornament({ name, x, y, scale = 1, angle = 0 }: {
  name: Motif; x: number; y: number; scale?: number; angle?: number;
}) {
  return <g transform={`translate(${x} ${y}) rotate(${angle}) scale(${scale})`}>
    <MotifTile name={name} />
  </g>;
}
