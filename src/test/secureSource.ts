import { NO_SECURE_SOURCE_MESSAGE } from '../common/secureRandomSource'

/** What a person reads when the system gave no secure random bytes. */
export { NO_SECURE_SOURCE_MESSAGE }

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

/** The system's generator for the next `draws` asks, and refused after. */
export function sourceFor(draws: number): Fill {
  const { crypto } = globalThis
  let left = draws
  return piece => {
    if (left-- <= 0) throw new Error('The generator is not ready')
    return crypto.getRandomValues(piece)
  }
}

/**
 * The errors `action` leaves uncaught in an event handler, which a page
 * reports to its window: a tap that throws answers nobody.
 */
export async function reportedErrors(
  action: () => Promise<void>
): Promise<unknown[]> {
  const errors: unknown[] = []
  const report = (event: ErrorEvent): void => {
    event.preventDefault()
    errors.push(event.error)
  }
  window.addEventListener('error', report)
  try {
    await action()
  } finally {
    window.removeEventListener('error', report)
  }
  return errors
}

/** An id of `prefix` and a random UUID. */
export const uuidAfter = (prefix: string): RegExp =>
  new RegExp(
    `^${prefix}[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
  )
