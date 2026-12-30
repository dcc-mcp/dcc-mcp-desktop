// Copyright (c) 2026 Long Hao. MIT. From dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
import type { ArtScene } from './FocusArt.js';
import { Ornament } from './FocusArtMotif.js';

const ink = 'var(--art-ink)';
const paper = 'var(--art-light)';
const gold = 'var(--art-accent)';
const shade = 'var(--art-shadow)';

function Reel({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`}>
    <circle r="20" fill={ink} stroke={shade} strokeWidth="2" />
    {[0, 72, 144, 216, 288].map(degree =>
      <circle key={degree} cy="-11" r="4" transform={'rotate(' + degree + ')'} fill={shade} />)}
    <circle r="3.5" fill={paper} />
  </g>;
}

function Cinema() {
  return <>
    <path fill={gold} opacity=".15" d="M174 62 376 23V94L174 76Z" />
    <Reel x={107} y={34} /><Reel x={145} y={29} />
    <g stroke={shade} strokeWidth="2.2" strokeLinejoin="round">
      <rect x="91" y="50" width="66" height="37" rx="6" fill={ink} />
      <path d="M157 60h10l12-6v28l-12-6h-10Z" fill={gold} />
      <rect x="101" y="58" width="33" height="20" rx="2" fill={shade} />
      <path d="M108 65h18M108 71h12" stroke={paper} />
      <path d="M115 87l-8 14h37l-9-14" fill={gold} />
    </g>
    <g transform="translate(300 41) rotate(-6 46 26)">
      <path d="M4 0h86v59H4z" fill={shade} stroke={ink} strokeWidth="2" />
      <path d="M9 6h76M9 53h76" stroke={paper} strokeWidth="5" strokeDasharray="6 5" />
      <rect x="13" y="13" width="68" height="33" rx="1" fill={ink} />
      <circle cx="64" cy="23" r="6" fill={paper} />
      <path d="M13 43 36 22 52 38 63 31 81 46H13Z" fill={shade} opacity=".72" />
    </g>
  </>;
}

function Telescope() {
  return <>
    <path d="M96 102 124 64 151 102M124 64V103" stroke={ink} strokeWidth="5" fill="none" />
    <g transform="rotate(-28 126 52)" stroke={shade} strokeWidth="2">
      <path d="M77 46h32v13H77z" fill={paper} />
      <path d="M92 40h38v24H92z" fill={gold} />
      <path d="M117 37h57v30h-57z" fill={ink} />
      <ellipse cx="173" cy="52" rx="5" ry="15" fill={paper} />
      <path d="M134 37v30" />
    </g>
    <Ornament name="orbit" x={338} y={59} scale={3.25} />
    <Ornament name="star" x={367} y={86} scale={.62} />
  </>;
}

function Sound() {
  return <>
    <g transform="translate(122 60) rotate(-12)">
      <circle r="42" fill={shade} stroke={ink} strokeWidth="2" />
      {[36, 30, 24].map(r => <circle key={r} r={r} stroke={paper} strokeWidth="1" fill="none" opacity=".45" />)}
      <circle r="16" fill={gold} /><circle r="4" fill={shade} />
      <path d="M32-34v28l-20 18" fill="none" stroke={paper} strokeWidth="5" strokeLinejoin="round" />
    </g>
    {[18, 35, 53, 28, 64, 46, 24, 40, 29, 20, 12].map((height, index) =>
      <rect key={index} x={300 + index * 9} y={61 - height / 2} width="5" rx="2.5" height={height}
        fill={index % 3 === 0 ? gold : ink} />)}
  </>;
}

function Studio({ computer, sketch }: { computer: boolean; sketch: boolean }) {
  return <>
    <g transform="rotate(-9 120 64)">
      <rect x="79" y="31" width="83" height="60" rx="6" fill={paper} stroke={shade} strokeWidth="2" />
      {computer ? <>
        <rect x="86" y="38" width="69" height="42" rx="3" fill={shade} />
        <path d="m98 48 12 10-12 10m17 0h18" fill="none" stroke={ink} strokeWidth="4" />
        <path d="M75 93H165L176 103H64Z" fill={ink} />
      </> : <>
        <path d="M90 76Q102 43 117 59T150 45" stroke={shade} strokeWidth="3" fill="none" />
        <path d="M92 75 106 43M150 45 132 75" stroke={ink} strokeWidth="1.8" />
        <circle cx="118" cy="60" r="5" fill={gold} />
        <g transform="rotate(46 150 55)" stroke={shade} strokeWidth="2">
          <path fill={gold} d="M143 16h14v57l-7 16-7-16z" /><path d="M143 72h14m-14-47h14" />
        </g>
      </>}
    </g>
    <path d="M297 94 330 34 364 94Z" fill={ink} />
    <circle cx="361" cy="55" r="27" fill={gold} />
    <path d="M350 81h37v20h-37z" fill={paper} />
    {sketch && <path d="M307 42l42 51 44-61" stroke={paper} strokeWidth="2" strokeDasharray="5 5" fill="none" />}
  </>;
}

export function HistoryScene({ scene }: { scene: ArtScene }) {
  switch (scene) {
    case 'cinema': return <Cinema />;
    case 'sky': return <Telescope />;
    case 'sound': return <Sound />;
    case 'design':
    case 'computing':
    case 'studio': return <Studio computer={scene === 'computing'} sketch={scene === 'design'} />;
    default: return null;
  }
}
