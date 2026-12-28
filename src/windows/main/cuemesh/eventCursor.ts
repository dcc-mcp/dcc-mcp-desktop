export { assertEventCursor, eventPageLimit, readEventPage } from '../../../lib/cueMeshCursor.ts';

export function isEventCursorError(cause: unknown) {
  return cause instanceof Error && (cause.message === 'CueMesh returned an invalid event cursor'
    || cause.message === 'CueMesh event cursor did not advance');
}
