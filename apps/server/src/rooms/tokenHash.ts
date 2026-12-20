import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const VERIFIER_PREFIX = 'v1:';

/**
 * Computes a one-way cryptographic verifier for a seat reconnect token (spec 018, AC-018-04).
 * Only the verifier is persisted in room state and checkpoints; plaintext tokens never leave RAM
 * except in the immediate `joined` message to the owning socket.
 */
export function hashSessionToken(token: string, key?: string): string {
  const digest = key
    ? createHmac('sha256', key).update(token).digest('hex')
    : createHash('sha256').update(token).digest('hex');
  return `${VERIFIER_PREFIX}${digest}`;
}

/** Constant-time verification of a presented session token against a stored verifier. */
export function verifySessionToken(
  candidate: string,
  storedVerifier: string,
  key?: string,
): boolean {
  if (!candidate || !storedVerifier) return false;
  const derived = storedVerifier.startsWith(VERIFIER_PREFIX)
    ? hashSessionToken(candidate, key)
    : candidate;
  const a = Buffer.from(derived, 'utf8');
  const b = Buffer.from(storedVerifier, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
