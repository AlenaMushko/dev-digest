/**
 * Redacts secrets / sensitive fragments from a run error message before it is
 * buffered, streamed or persisted. Pure function: no I/O, no module imports.
 * NOT_IMPLEMENTED (T5).
 */
export function redactRunError(_msg: string): string {
  throw new Error('NOT_IMPLEMENTED');
}
