import { create } from 'zustand';
import { createComposition, readArtRequest, type Composition } from '../../../lib/homeArt';
import { useHomePreferences } from '../homePreferences';
import { calendarDay, localDay } from './calendar';
import { history } from './history';

interface AuthoredArt {
  revision: number;
  agent: string;
  design: Composition;
}

// Art is local to one connected window. Never persist an agent response as a user preference.
const useArtwork = create<{ current: AuthoredArt | undefined }>(() => ({ current: undefined }));

function todayScene(date: string) {
  const season = calendarDay(date);
  const event = history.find(row => row.day === date.slice(5) && row.year < Number(date.slice(0, 4)));
  const scene = season === 'lunar' || date.endsWith('-01-01') ? season : event?.scene ?? season;
  return { scene, event, season };
}

function describe(date: string, agent: string, revision: number | undefined, art?: AuthoredArt) {
  const { scene, event, season } = todayScene(date);
  const selected = art && art.revision === revision && art.agent === agent &&
    art.design.date === date && art.design.scene === scene ? art.design : undefined;
  return { event, season, design: selected ?? createComposition(date, scene), authored: !!selected };
}

export function useTodayArt(date: string, agent: string, revision?: number) {
  return describe(date, agent, revision, useArtwork(state => state.current));
}

/** Exposed only after the dispatcher verifies this client's live agent, session and grants. */
export function composeHomeArt(params: unknown, agent: string, revision: number | undefined) {
  if (!agent || revision === undefined) return { ok: false, error: 'denied' };
  if (useHomePreferences.getState().snow === 'off') return { ok: false, error: 'disabled' };
  const request = readArtRequest(params);
  if (!request) return { ok: false, error: 'invalid_params' };
  const date = localDay(new Date());
  if (request.operation === 'compose') {
    if (request.date !== date || request.scene !== todayScene(date).scene) return { ok: false, error: 'stale' };
    const { date: key, scene, palette, layout, accents } = request;
    useArtwork.setState({ current: { revision, agent, design: { date: key, scene, palette, layout, accents } } });
  }
  const { design, authored } = describe(date, agent, revision, useArtwork.getState().current);
  return { ok: true, result: { status: 'ok', ...design, accents: [...design.accents], authored } };
}
