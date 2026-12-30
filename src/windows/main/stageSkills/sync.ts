import { createStore } from 'zustand/vanilla';
import { homeSkillApi, HomeRequestError, type HomeSkillApi } from '../../../api/homeSkillPreferences.js';
import type { CueMeshClient } from '../../../api/cuemeshClient.js';
import { phases, readPins, type Phase, type SkillPin } from './rules.js';

export interface SkillPreferences { skillPhase: Phase; skillPins: SkillPin[] }
export type SkillOwner = { api: HomeSkillApi; account: string; revision: number };
type SyncState = {
  status: 'local' | 'loading' | 'ready' | 'saving' | 'conflict' | 'error';
  owner?: SkillOwner;
};

export function skillPreferences(value: unknown): SkillPreferences {
  if (value === null) return { skillPhase: 'general', skillPins: [] };
  const input = value as Partial<SkillPreferences>;
  const skillPins = readPins(input?.skillPins);
  if (!phases.includes(input?.skillPhase) || !Array.isArray(input?.skillPins) ||
      skillPins.length !== input.skillPins.length) throw new HomeRequestError('invalid');
  return { skillPhase: input.skillPhase, skillPins };
}

type Client = Pick<CueMeshClient, 'getBaseUrl' | 'getConnectionRevision' | 'getAuthHeaders'>;

interface Session {
  client: Client;
  revision: number;
  users: number;
  controller: AbortController;
  confirmed?: { owner: SkillOwner; etag: string; home: SkillPreferences };
  pending?: SkillPreferences;
  saving?: boolean;
}

/** One account shared by the landing and preferences. Only edit() initiates a write. */
export class HomeSkillSync {
  readonly state = createStore<SyncState>(() => ({ status: 'local' }));
  private session?: Session;

  constructor(private readonly apply: (settings: SkillPreferences | null) => void) {}

  attach(client: Client, revision: number) {
    if (this.session && (this.session.client !== client || this.session.revision !== revision)) this.close();
    const session: Session = this.session ??= { client, revision, users: 0, controller: new AbortController() };
    if (++session.users === 1) {
      window.addEventListener('focus', this.refresh);
      this.refresh();
    } else if (this.state.getState().status === 'error') this.refresh();
    return () => {
      if (--session.users || this.session !== session) return;
      window.removeEventListener('focus', this.refresh);
      // Closing the last dialog should not lose the user's last edit. A changed
      // connection still fails the checks before every request and response.
      if (!session.saving || client.getConnectionRevision() !== revision) this.close();
    };
  }

  private close() {
    window.removeEventListener('focus', this.refresh);
    this.session?.controller.abort();
    this.session = undefined;
    this.state.setState({ status: 'local', owner: undefined });
    this.apply(null);
  }

  readonly refresh = () => {
    if (this.session?.users && !this.session.saving) void this.read(this.session);
  };

  private async read(session: Session, conflict = false) {
    session.controller.abort();
    session.controller = new AbortController();
    session.confirmed = undefined;
    session.pending = undefined;
    const { client, revision, controller } = session;
    const api = homeSkillApi(client, revision, controller.signal);
    this.state.setState({ status: 'loading', owner: undefined });
    this.apply(skillPreferences(null));
    try {
      const account = await api.account();
      const result = await api.settings(account);
      api.check();
      const owner = { account, api, revision };
      if (!result) {
        this.apply(null);
        this.state.setState({ status: 'local', owner });
        return;
      }
      const home = skillPreferences(result.home);
      session.confirmed = { owner, etag: result.etag, home };
      this.apply(home);
      this.state.setState({ status: conflict ? 'conflict' : 'ready', owner });
    } catch {
      if (!controller.signal.aborted) this.state.setState({ status: 'error', owner: undefined });
    }
  }

  edit(next: SkillPreferences) {
    const session = this.session;
    if (!session?.confirmed || !session.users || session.client.getConnectionRevision() !== session.revision) return;
    session.pending = skillPreferences(next);
    this.apply(session.pending);
    if (!session.saving) void this.flush(session, session.confirmed);
  }

  private async flush(session: Session, confirmed: NonNullable<Session['confirmed']>) {
    const { account, api } = confirmed.owner;
    session.saving = true;
    this.state.setState({ status: 'saving' });
    try {
      while (session.pending) {
        const home = session.pending;
        session.pending = undefined;
        if (JSON.stringify(home) === JSON.stringify(confirmed.home)) continue;
        const receipt = await api.settings(account, { etag: confirmed.etag, home });
        api.check();
        if (!receipt) throw new HomeRequestError('invalid');
        const saved = skillPreferences(receipt.home);
        if (JSON.stringify(home) !== JSON.stringify(saved)) throw new HomeRequestError('conflict');
        confirmed.etag = receipt.etag;
        confirmed.home = saved;
      }
      this.state.setState({ status: 'ready' });
    } catch (error) {
      if (this.session !== session || !session.users) return;
      session.confirmed = undefined;
      if (error instanceof HomeRequestError && ['conflict', 'stale'].includes(error.code)) {
        void this.read(session, error.code === 'conflict');
      } else {
        this.apply(skillPreferences(null));
        this.state.setState({ status: 'error', owner: undefined });
      }
    } finally {
      session.saving = false;
      if (!session.users && this.session === session) this.close();
    }
  }
}
