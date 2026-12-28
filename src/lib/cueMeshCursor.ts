export const eventPageLimit = 128;

/** EventRecord positions are per session, independent of message sequence numbers. */
export interface SessionEventPosition {
  id?: string;
  session_id?: string;
  seq: number;
}

/** Ignore identified retransmissions, never equal text. Validate before publishing. */
export function readEventPage<T extends SessionEventPosition>(
  previous: number,
  page: { events: T[]; next_after: number; session_id?: string },
  sessionId?: string,
  consecutiveReplays = 0,
) {
  if (!Number.isSafeInteger(previous) || previous < -1 || !Array.isArray(page?.events)) {
    throw new Error('CueMesh returned an invalid event cursor');
  }
  if (sessionId && page.session_id !== undefined && page.session_id !== sessionId) {
    throw new Error('CueMesh returned a different session');
  }
  const events: T[] = [];
  for (const event of page.events) {
    if (sessionId && event.session_id && event.session_id !== sessionId) {
      throw new Error('CueMesh returned a different session');
    }
    if (sessionId && event.session_id === sessionId && typeof event.id === 'string' &&
        event.id.trim() && Number.isSafeInteger(event.seq) && event.seq >= 0) {
      if (event.seq <= previous) continue;
      const last = events.at(-1);
      if (last?.seq === event.seq && last.id === event.id) continue;
    }
    events.push(event);
  }
  // A delayed response may echo either its last record or the requested
  // cursor. Neither proves that the current stream has been drained.
  const replay = page.events.length > 0 && !events.length;
  if (replay && (page.events.length >= eventPageLimit || consecutiveReplays >= 5)) {
    throw new Error('CueMesh event cursor did not advance');
  }
  const next_after = replay && page.next_after === page.events.at(-1)?.seq ? previous : page.next_after;
  assertEventCursor(previous, { events, next_after });
  return { events, next_after, replay };
}

export function assertEventCursor(previous: number, page: { events: readonly { seq: number }[]; next_after: number }) {
  if (!Number.isSafeInteger(page.next_after) || page.next_after < previous) {
    throw new Error('CueMesh returned an invalid event cursor');
  }
  if (page.events.length > 0 && page.next_after === previous) {
    throw new Error('CueMesh event cursor did not advance');
  }
  let last = previous;
  for (const event of page.events) {
    if (!Number.isSafeInteger(event.seq) || event.seq <= last) {
      throw new Error('CueMesh returned an invalid event cursor');
    }
    last = event.seq;
  }
  if (page.next_after !== last) {
    throw new Error('CueMesh returned an invalid event cursor');
  }
}
