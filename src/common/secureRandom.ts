import { secureRandomFrom } from './secureRandomSource'

export { SecureRandomUnavailable } from './secureRandomSource'

/** The most `getRandomValues` fills in one call. */
const PIECE = 65536

/**
 * Secure random bytes and ids in the browser, its service worker and Node:
 * Web Crypto's `getRandomValues`, which a page opened over plain http has
 * too. The phones' twin is `secureRandom.native.ts`.
 */
const source = secureRandomFrom(length => {
  const { crypto } = globalThis as {
    crypto?: { getRandomValues?: (piece: Uint8Array) => Uint8Array }
  }
  if (crypto?.getRandomValues == null)
    throw new Error('There is no crypto.getRandomValues')
  const bytes = new Uint8Array(length)
  for (let at = 0; at < length; at += PIECE) {
    const piece = bytes.subarray(at, at + PIECE)
    const filled = crypto.getRandomValues(piece)
    if (filled.length !== piece.length) return filled
  }
  return bytes
})
export const secureRandomBytes = source.secureRandomBytes
export const secureUuid = source.secureUuid
