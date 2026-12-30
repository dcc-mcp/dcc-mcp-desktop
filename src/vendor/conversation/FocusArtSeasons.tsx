// Copyright (c) 2026 Long Hao. MIT. From dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
import { Ornament } from './FocusArtMotif.js';

function Fir({ x, y, size }: { x: number; y: number; size: number }) {
  return <g transform={`translate(${x} ${y}) scale(${size})`}>
    <path d="M-2-2h4v14h-4z" fill="var(--art-accent)" />
    <path d="M0-51-17-27h7L-24-9h10L-30 7Q0 15 30 7L14-9h10L10-27h7Z" fill="var(--art-ink)" />
    <path d="M0-51-14-31-4-35 3-31 8-34 14-31ZM-18-16-7-21 0-18 11-22 19-16 13-17 5-12-5-15-13-11Z"
      fill="var(--art-light)" />
  </g>;
}

export function Winter({ skyline = true }: { skyline?: boolean }) {
  return <>
    <path fill="var(--art-ink)" opacity=".17" d="M31 91 116 32 157 68 188 50 254 81 332 29 417 96Z" />
    <path fill="var(--art-light)" opacity=".65" d="M91 50 116 32 140 53 121 46 114 52 109 46ZM309 44 332 29 359 50 334 41 327 46 323 41Z" />
    {skyline && <>
      <Fir x={153} y={84} size={1.12} /><Fir x={107} y={88} size={.69} />
      <Fir x={313} y={87} size={.72} /><Fir x={355} y={87} size={1.07} />
      <Ornament name="star" x={153} y={20} scale={.55} />
    </>}
    <path d="M23 99Q79 73 146 91T243 91Q329 63 439 99 344 112 238 108T23 99Z" fill="var(--art-ink)" opacity=".36" />
    <path d="M56 100Q113 84 167 94T273 94Q327 81 398 103 205 121 56 100Z" fill="var(--art-light)" />
    <path d="M115 96Q154 92 194 104M288 100Q335 90 363 101" fill="none" stroke="var(--art-ink)" strokeWidth="2" opacity=".6" />
  </>;
}

export function Spring() {
  return <>
    <circle cx="230" cy="61" r="50" fill="var(--art-accent)" opacity=".14" />
    <path d="M41 6Q124 46 211 7M252 7Q336 46 423 6" fill="none" stroke="var(--art-accent)" strokeWidth="1.5" />
    <path d="M49 91Q89 63 112 68T175 45M83 71 70 53M99 68 117 88M356 71Q390 52 420 72M378 62 390 41"
      stroke="var(--art-ink)" strokeWidth="3.2" strokeLinecap="round" fill="none" />
    <Ornament name="lantern" x={145} y={52} scale={1.53} />
    <Ornament name="lantern" x={323} y={52} scale={1.45} />
    <Ornament name="lantern" x={372} y={39} scale={.85} />
    <Ornament name="blossom" x={82} y={70} scale={.86} />
    <Ornament name="blossom" x={104} y={65} scale={.5} />
    <Ornament name="blossom" x={61} y={82} scale={.48} />
    <Ornament name="blossom" x={401} y={64} scale={.74} />
    <Ornament name="blossom" x={379} y={70} scale={.46} />
    <g stroke="var(--art-accent)" fill="none" strokeWidth="2" strokeLinecap="round">
      <path d="M102 99H191M273 99H361M149 106H305" />
      <path d="M115 99a8 8 0 1 1 6-13 12 12 0 0 1 23 3h19a5 5 0 0 1 0 10" />
      <path d="M298 99a6 6 0 1 1 0-12h30a13 13 0 0 1 25-3 8 8 0 1 1 6 15" />
    </g>
  </>;
}
