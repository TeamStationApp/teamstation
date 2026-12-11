import { captureException } from '@sentry/node'

import { sparingly } from '../middleware/withErrors'

/** How often crash reporting hears that Google Places is unavailable. */
export const GOOGLE_OUTAGE_REPORT_MS = 5 * 60_000

/** Reports that Google Places answered `unavailable`. */
export type GoogleOutageReport = (error: Error) => void

/**
 * A reporter for the Google `unavailable` the event map and the venue and
 * address suggestions answer as an outage, with a 200 no error handler sees.
 * A revoked or unbilled key fails the same way, so it is reported here: one
 * warning line and one crash report at most once in `everyMs`. What is sent
 * is a new error holding only the failure's message, never the original,
 * so neither the key, the query nor the request's address goes with it.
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
  return sparingly(
    error => {
      const reported = new Error(
        `Google Places is unavailable: ${(error as Error).message}`
      )
      warn(reported.message)
      capture(reported)
    },
    options.everyMs ?? GOOGLE_OUTAGE_REPORT_MS,
    options.now
  )
}

/** The server's one reporter, which both routes share. */
export const reportGoogleUnavailable = googleOutageReporter()
