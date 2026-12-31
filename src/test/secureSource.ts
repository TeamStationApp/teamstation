type Fill = (piece: Uint8Array) => Uint8Array

/**
 * Runs `action` with `fill` as the platform's `crypto.getRandomValues`, or
 * with no `crypto` at all, and with `Math.random` refusing, so that anything
 * falling back on it fails. Both are put back after. `mathRandom` leaves
 * `Math.random` be, for what else runs in the process and asks it: React
 * Native's list, which samples its own drawing, or the server.
 */
export async function withSecureSource<T>(
  fill: Fill | undefined,
  action: () => T | Promise<T>,
  { mathRandom = false } = {}
): Promise<T> {
  const crypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!
  const random = Math.random
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: fill == null ? undefined : { getRandomValues: fill }
  })
  if (!mathRandom)
    Math.random = () => {
      throw new Error('Math.random was asked')
    }
  try {
    return await action()
  } finally {
    Math.random = random
    Object.defineProperty(globalThis, 'crypto', crypto)
  }
}

/** A generator the system refuses. */
export const refusingSource: Fill = () => {
  throw new Error('The generator is not ready')
}
