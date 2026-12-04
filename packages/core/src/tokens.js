/**
 * Token hashing: what the store keeps instead of the bearer token.
 *
 * @module
 */
import { createHash } from 'node:crypto'

/** SHA-256 hex of a bearer token: what the store keeps instead of the token. */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}
