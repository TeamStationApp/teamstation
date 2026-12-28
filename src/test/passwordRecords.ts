import { normalizedParameters } from '../common/passwordProtocol'
import {
  matchingClientHash,
  type PasswordRecord,
  readPasswordRecord
} from '../server/auth/passwords'

/** Whether a stored password holds this client hash; false when unreadable. */
export async function passwordMatches(
  clientHash: string,
  stored: string | null
): Promise<boolean> {
  const record = readPasswordRecord(stored)
  return (
    record != null && (await matchingClientHash([clientHash], record)) != null
  )
}

/**
 * The same record marked canonical (`normalized`), its salts and digest kept:
 * what a sign-in leaves when the canonical hash matched.
 */
export function withNormalizedMark(stored: string): string {
  const record = readPasswordRecord(stored)
  if (record == null) throw new TypeError('Not a password record')
  return JSON.stringify({
    ...record,
    client: normalizedParameters(record.client)
  } satisfies PasswordRecord)
}
