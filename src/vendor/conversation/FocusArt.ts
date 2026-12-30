// Copyright (c) 2026 Long Hao. MIT. From dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.

/** Drawing instructions only. Calendar selection and validation of agent input belong to the host. */
export type ArtScene = 'winter' | 'lunar' | 'studio' | 'cinema' | 'sky' | 'design' | 'sound' | 'computing';
export type Motif = 'crystal' | 'lantern' | 'blossom' | 'star' | 'leaf' | 'cloud' | 'orbit' | 'ribbon' | 'frame';

export interface FocusArtDesign {
  readonly scene: ArtScene;
  readonly palette: 'ice' | 'jade' | 'ochre' | 'vermilion';
  readonly layout: 'arc' | 'pair' | 'cascade';
  readonly accents: readonly Motif[];
}

// Desktop's 2026-12-29 computing composition, fixed independently of the local clock.
export const defaultDesign: FocusArtDesign = {
  scene: 'computing',
  palette: 'jade',
  layout: 'cascade',
  accents: ['frame', 'leaf', 'orbit'],
};
