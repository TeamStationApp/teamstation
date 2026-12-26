import {
  type AppStates,
  inForeground,
  watchForeground
} from '../push/activeConversation'
import type { ModalPresence } from './modalPresence'

/** Whether a screen's notices could be read now, and when that may change. */
export interface NoticeCovers {
  covered: () => boolean
  subscribe: (listener: () => void) => () => void
}

/**
 * What keeps a screen's notices from being read: the app in the background
 * or a browser's tab hidden, and a modal on show. `under` is how many of the
 * modals on show the notices are drawn in front of.
 */
export function noticeCovers(
  modals: Pick<ModalPresence, 'open' | 'claimed' | 'subscribe'>,
  under: () => number = () => 0,
  states?: AppStates
): NoticeCovers {
  return {
    covered: () =>
      !inForeground(states) || modals.claimed() || modals.open() > under(),
    subscribe: listener => {
      const stop = modals.subscribe(listener)
      const unwatch = watchForeground(listener, states)
      return () => {
        stop()
        unwatch()
      }
    }
  }
}
