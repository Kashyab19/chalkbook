import { createHash, timingSafeEqual } from 'node:crypto';

export const disabledLogMessage =
  'Chat logging is disabled because CHALKBOOK_LOG_TOKEN is not set.';

export function configuredLogToken(
  token: string | undefined,
): { ok: true; token: string } | { ok: false; error: string } {
  if (typeof token !== 'string' || token.length === 0) {
    return { ok: false, error: disabledLogMessage };
  }
  return { ok: true, token };
}

/** SHA-256 both sides so a length mismatch cannot shorten the comparison. */
export function bearerMatches(
  authorization: string | undefined,
  expected: string,
): boolean {
  const presented = authorization?.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : '';
  if (!authorization?.startsWith('Bearer ') || presented.length === 0) {
    return false;
  }
  const actual = createHash('sha256').update(presented).digest();
  const wanted = createHash('sha256').update(expected).digest();
  return timingSafeEqual(actual, wanted);
}
