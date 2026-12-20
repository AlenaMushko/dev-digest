import { redactText } from './redact.js';

/** Header / token values that the shared secret patterns do not know. */
const HEADER_VALUE_RES: readonly RegExp[] = [
  /(\bauthorization\s*:\s*)(?:[a-z]+\s+)?[^\s;,]+/gi,
  /(\bbearer\s+)[^\s;,]+/gi,
  /(\bx-api-key\s*:\s*)[^\s;,]+/gi,
];

/**
 * Redacts secrets / sensitive fragments from a run error message before it is
 * buffered, streamed or persisted. Pure function: no I/O.
 */
export function redactRunError(msg: string): string {
  let out = redactText(msg).text;
  for (const re of HEADER_VALUE_RES) out = out.replace(re, '$1[REDACTED]');
  return out;
}
