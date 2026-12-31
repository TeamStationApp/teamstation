/**
 * What `secureRandom.ts` and its phone twin share: the checks on what the
 * system's secure generator gives, and the ids made of it. There is no other
 * source. When the system's cannot be used, `SecureRandomUnavailable` is
 * thrown, and whoever asked says so.
 */

/** What a person reads when the system gave no secure random bytes. */
export const NO_SECURE_SOURCE_MESSAGE =
  'This device could not make a secure random number. Try again.'

/** The system gave no secure random bytes. `cause` says why. */
export class SecureRandomUnavailable extends Error {
  constructor(cause: unknown) {
    super(NO_SECURE_SOURCE_MESSAGE, {
      cause
    })
    this.name = 'SecureRandomUnavailable'
  }
}

export interface SecureRandom {
  /** `length` bytes from the system's secure generator, drawn at the call. */
  secureRandomBytes: (length: number) => Uint8Array
  /** A random version 4 UUID. */
  secureUuid: () => string
}

/** `SecureRandom` over `draw`, a platform's generator. */
export function secureRandomFrom(
  draw: (length: number) => Uint8Array | undefined
): SecureRandom {
  const secureRandomBytes = (length: number): Uint8Array => {
    if (!Number.isSafeInteger(length) || length < 0)
      throw new RangeError(`Not a length: ${length}`)
    let bytes: Uint8Array | undefined
    try {
      bytes = draw(length)
    } catch (error: unknown) {
      throw new SecureRandomUnavailable(error)
    }
    if (bytes?.length !== length)
      throw new SecureRandomUnavailable(
        new Error(`Asked for ${length} bytes, given ${bytes?.length ?? 'none'}`)
      )
    return bytes
  }
  const secureUuid = (): string => {
    const bytes = Uint8Array.from(secureRandomBytes(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, byte =>
      byte.toString(16).padStart(2, '0')
    ).join('')
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20)
    ].join('-')
  }
  return { secureRandomBytes, secureUuid }
}
