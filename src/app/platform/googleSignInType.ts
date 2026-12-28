import { asJSON, asMaybe, asObject, asOptional, asString } from 'cleaners'

import type { GoogleSignInHealth, TeamStationClient } from '../../common/api'

/** How asking Google ended. */
export type GoogleStartOutcome =
  /** The page is on its way to Google, and comes back at its own address. */
  | { status: 'left' }
  | { status: 'returned'; request: string; code: string }
  | { status: 'cancelled' }
  | { status: 'failed'; error: unknown }

/**
 * An attempt Google has been asked about, waiting for its answer. Whether it
 * is still in time is the server's to say: this device's clock may be wrong.
 */
export interface GoogleAttempt {
  requestId: string
  /** With the return's code, what finishes it. */
  clientSecret: string
  /** The page the sign-in was for, for the form to keep if Google says no. */
  next?: string
}

/** Signing in with Google, as this platform does it. */
export interface GoogleSignIn {
  /** Whether the server offers it here. */
  offered: (health: GoogleSignInHealth | undefined) => boolean
  start: (
    client: TeamStationClient,
    health: GoogleSignInHealth | undefined,
    next: string | undefined
  ) => Promise<GoogleStartOutcome>
  /** The attempt last started here. */
  waiting: () => Promise<GoogleAttempt | undefined>
  /** Forgets it: it is finished, refused or given up. */
  forget: () => Promise<void>
  /**
   * Calls back when the person is on the form again with no answer from
   * Google, whose page they left. Returns the way to stop listening.
   */
  whenLeft: (back: () => void) => () => void
}

/** Where an attempt is kept: this tab's storage, or this phone's. */
export interface AttemptStorage {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
}

const KEY = 'tsGoogleSignIn'

const asAttempt = asMaybe(
  asJSON(
    asObject({
      requestId: asString,
      clientSecret: asString,
      next: asOptional(asString)
    })
  )
)

/** The one attempt that waits; a new one takes its place. */
export function attemptStore(storage: AttemptStorage): {
  keep: (attempt: GoogleAttempt) => Promise<void>
  waiting: () => Promise<GoogleAttempt | undefined>
  forget: () => Promise<void>
} {
  return {
    keep: async attempt => {
      await storage.setItem(KEY, JSON.stringify(attempt))
    },
    waiting: async () => asAttempt(await storage.getItem(KEY)),
    forget: async () => {
      await storage.removeItem(KEY)
    }
  }
}
