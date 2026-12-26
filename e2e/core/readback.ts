import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../src/common/scoring/teamRecord'
import { fetchShowingCause } from './fetchCause'

/**
 * Reads stored state back through the API, so "shown" can be told from "saved". Pass
 * the result to `expect` in a checkpoint's `readBack`.
 */
export async function readJson(
  origin: string,
  path: string,
  init: RequestInit = {}
): Promise<unknown> {
  // It reads as this checkout's app does, naming the scoring records it can
  // read and its protocol: the API refuses a game's newer records to a
  // reader that does not, and a game with override slots to an older app.
  const headers = new Headers(init.headers)
  if (!headers.has(SCORING_FEATURE_HEADER))
    headers.set(SCORING_FEATURE_HEADER, SCORING_FEATURES)
  if (!headers.has(PROTOCOL_HEADER))
    headers.set(PROTOCOL_HEADER, String(GAME_SOCKET_PROTOCOL))
  const response = await fetchShowingCause(new URL(path, origin), {
    ...init,
    headers
  })
  if (!response.ok) {
    // The read-back layer saw the API refuse: a failed check, not a broken
    // test (`isAssertion`). A fetch that got no answer at all still throws
    // as it came, from fetchShowingCause.
    const refused = new Error(
      `Read-back of ${path} answered ${response.status}, not the stored state`
    )
    refused.name = 'AssertionError'
    throw refused
  }
  return await response.json()
}

/** Asks until `check` stops throwing, for state a job or a socket writes shortly. */
export async function eventually(
  check: () => Promise<void>,
  timeoutMs = 10000,
  stepMs = 200
): Promise<void> {
  const end = Date.now() + timeoutMs
  for (;;) {
    try {
      await check()
      return
    } catch (error) {
      if (Date.now() >= end) throw error
    }
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}
