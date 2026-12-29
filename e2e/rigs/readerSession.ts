import { BlockedError } from '../core/result'
import type { WebSession } from '../core/spec'
import { readerPage } from './scoring/scoringPage'

/**
 * `session`, its `page` read through Mason where it has none of its own: a
 * leased Mason browser's `page` is Blocked, and what a spec reads with it
 * (`evaluate`, `waitForFunction`, `$`, …) `readerPage` answers with the same
 * meanings. What Mason cannot answer stays Blocked, naming its gap. A
 * browser with a page of its own keeps it.
 */
export function withReader<Session extends Pick<WebSession, 'page' | 'web'>>(
  session: Session
): Session {
  try {
    if (session.page != null) return session
  } catch (error) {
    if (!(error instanceof BlockedError)) throw error
  }
  // On the session itself: the harness knows its sessions by identity.
  Object.defineProperty(session, 'page', { value: readerPage(session.web) })
  return session
}
