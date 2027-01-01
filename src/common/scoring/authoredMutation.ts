import { secureRandomBytes } from '../secureRandom'
import type { ScoringMutation } from './scoringMutation'

/**
 * The identity of a new scoring change, made at `at`. Throws
 * `SecureRandomUnavailable` when the device gives no secure bytes. It stands
 * apart from `scoringMutation.ts`, which the Apple TV app loads as well: the
 * phones' source of those bytes is a native module that app does not have.
 */
let serial = 0
export function authoredScoringMutation(at: number): ScoringMutation {
  const random = Array.from(secureRandomBytes(16), byte =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  return {
    at,
    id: `${String(++serial).padStart(16, '0')}-${random}`,
    revision: 0,
    frontier: 0
  }
}
