import type { SessionEventPage } from './client';

export function isEventCursorError(cause: unknown) {
  return cause instanceof Error && (cause.message === 'CueMesh returned an invalid event cursor'
    || cause.message === 'CueMesh event cursor did not advance');
}

export function assertEventCursor(previous: number, page: SessionEventPage) {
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
