import { captureException } from '@sentry/node'

import { sparingly } from '../middleware/withErrors'
import { GoogleUnavailable } from './googlePlaces'

/** How often crash reporting hears that Google Places is unavailable. */
export const GOOGLE_OUTAGE_REPORT_MS = 5 * 60_000

/** The lookup whose Google `unavailable` is reported, as each route names it. */
export type GoogleLookup = 'event map' | 'venue and address suggestions'

/** Reports that Google Places answered `lookup` with `unavailable`. */
export type GoogleOutageReport = (lookup: GoogleLookup, error: Error) => void

/**
 * A reporter for the Google `unavailable` the event map and the venue and
 * address suggestions answer as an outage, with a 200 no error handler sees.
 * A revoked or unbilled key fails the same way, so it is reported here: one
 * warning line and one crash report at most once in `everyMs`, the window
 * shared by both lookups. The report names the lookup and the failure's kind
 * (`status 403`, `timeout`, `no answer`, `unreadable reply`, `invalid
 * coordinates`), which tells a key problem from Google being down; `unknown`
 * for an error that carries none. What is sent is a new error holding only
 * that line, never the original, so neither the key, the query nor the
 * request's address goes with it.
 */
export function googleOutageReporter(
  options: {
    capture?: (error: Error) => void
    warn?: (line: string) => void
    now?: () => number
    everyMs?: number
  } = {}
): GoogleOutageReport {
  const capture = options.capture ?? captureException
  const warn = options.warn ?? console.warn
  const report = sparingly(
    line => {
      const reported = new Error(line as string)
      warn(reported.message)
      capture(reported)
    },
    options.everyMs ?? GOOGLE_OUTAGE_REPORT_MS,
    options.now
  )
  return (lookup, error) => {
    const failure =
      error instanceof GoogleUnavailable ? error.failure : 'unknown'
    report(`Google Places unavailable for ${lookup}: ${failure}`)
  }
}

/** The server's one reporter, which both routes share. */
export const reportGoogleUnavailable = googleOutageReporter()
