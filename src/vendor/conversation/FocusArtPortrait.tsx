// Copyright (c) 2026 Long Hao. MIT. From dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
// Static public/branding/voxy/fold/idle.svg from DCC Buddy Studio 0.2.0-rc.1.
// dcc-mcp/artwork@29a830a3b32e3745afbcadd706adbb9e85d6ba18 studio/pets/fold/idle.svg
// SHA-256 (LF) a2f1e643b81cf1f86017ad99ce5c23aa2bb7a37ea2fc9e993e44eae482bb5db9

/** The decorative still is independent of the active chat persona and its motion player. */
export function FocusArtPortrait({ size = 24, className }: { size?: number | string; className?: string }) {
  return <svg viewBox="0 0 128 128" width={size} height={size} className={className} fill="none"
    strokeLinejoin="round" strokeLinecap="round" aria-hidden="true" focusable="false">
    <g transform="rotate(0 64 69)">
      <g data-part="body">
        <g transform="translate(0 0) scale(1)">
          <ellipse cx="44" cy="104" rx="8" ry="7" fill="#F6DAC0" stroke="#392735" strokeWidth="2.5" />
          <ellipse cx="76" cy="104" rx="8" ry="7" fill="#F6DAC0" stroke="#392735" strokeWidth="2.5" />
        </g>
        <path d="M20 66C21 42 37 24 62 24C85 24 102 41 104 68C119 92 93 106 62 106S5 92 20 66Z" fill="#FFF6E5" stroke="#392735" strokeWidth="2.6" />
        <path d="M18 82Q31 99 61 99T107 81C105 98 83 105 61 105Q25 105 18 82Z" fill="#F3D6CF" stroke="none" strokeWidth="0" />
        <path d="M37 43Q41 37 51 36" fill="none" stroke="#FFFFFF" strokeWidth="4.4" />
      </g>
      <g data-part="face">
        <g transform="translate(44 68) scale(1)">
          <g transform="translate(0 1) scale(1)">
            <ellipse cx="0" cy="0" rx="8.4" ry="10.6" fill="#392735" stroke="none" strokeWidth="0" />
            <ellipse cx="-1.6" cy="-3" rx="2.1" ry="2.5" fill="#FFFFFF" stroke="none" strokeWidth="0" />
          </g>
          <g transform="translate(0 -8) scale(1)" />
        </g>
        <ellipse cx="33" cy="81" rx="6.2" ry="3.4" fill="#F19D90" stroke="none" strokeWidth="0" />
        <g transform="translate(76 68) scale(1)">
          <g transform="translate(0 1) scale(1)">
            <ellipse cx="0" cy="0" rx="8.4" ry="10.6" fill="#392735" stroke="none" strokeWidth="0" />
            <ellipse cx="-1.6" cy="-3" rx="2.1" ry="2.5" fill="#FFFFFF" stroke="none" strokeWidth="0" />
          </g>
          <g transform="translate(0 -8) scale(1)" />
        </g>
        <ellipse cx="87" cy="81" rx="6.2" ry="3.4" fill="#F19D90" stroke="none" strokeWidth="0" />
        <g transform="translate(58 80) scale(1)">
          <path d="M-4 -1Q0 5 5 -1" fill="none" stroke="#392735" strokeWidth="2.8" />
        </g>
      </g>
      <g data-part="tab.L">
        <g transform="translate(0 0) scale(1)">
          <path d="M87 34L105 26L113 29L96 38L113 43L108 53L90 42Z" fill="#465785" stroke="#392735" strokeWidth="2.6" />
          <path d="M73 33L98 12Q102 9 105 12L113 24Q116 29 107 31L86 48Z" fill="#62C6D2" stroke="#392735" strokeWidth="2.6" />
          <path d="M102 32Q105 22 112 26Q113 28 107 30Z" fill="#465785" stroke="none" strokeWidth="0" />
          <path d="M82 33L90 26L97 34L89 41Z" fill="#E9AD55" stroke="#392735" strokeWidth="1.9" />
        </g>
      </g>
    </g>
    <g data-part="paw.R">
      <g transform="translate(18 101) scale(1)">
        <ellipse cx="0" cy="0" rx="9.6" ry="9.6" fill="#FFFEF8" stroke="#392735" strokeWidth="2.5" />
        <path d="M-4 5Q0 8 5 4" fill="none" stroke="#F1C8B5" strokeWidth="1.8" />
      </g>
    </g>
    <g data-part="paw.L">
      <g transform="translate(109 100) scale(1)">
        <ellipse cx="0" cy="0" rx="9.6" ry="9.6" fill="#FFFEF8" stroke="#392735" strokeWidth="2.5" />
        <path d="M-4 5Q0 8 5 4" fill="none" stroke="#F1C8B5" strokeWidth="1.8" />
      </g>
    </g>
  </svg>;
}
