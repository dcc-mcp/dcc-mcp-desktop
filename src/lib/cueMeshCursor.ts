export const eventPageLimit = 128;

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
