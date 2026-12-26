import { useSyncExternalStore } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'

/**
 * Whether a screen reader is on, kept by one subscription while anything on a
 * phone asks, so nobody has to wait to ask, or render when it changes.
 */
let on = false
let stop: (() => void) | undefined
const watchers = new Set<{ changed?: () => void }>()

const set = (now: boolean): void => {
  if (now === on) return
  on = now
  for (const { changed } of [...watchers]) changed?.()
}

export function screenReaderOn(): boolean {
  return on
}

/** Keeps `screenReaderOn` true to the phone until the function given back is called. */
export function watchScreenReader(changed?: () => void): () => void {
  if (Platform.OS === 'web') return () => undefined
  const watcher = { changed }
  watchers.add(watcher)
  if (stop == null) {
    let watching = true
    AccessibilityInfo.isScreenReaderEnabled()
      .then(now => {
        if (watching) set(now)
      })
      .catch(() => undefined)
    const heard = AccessibilityInfo.addEventListener('screenReaderChanged', set)
    stop = () => {
      watching = false
      heard.remove()
      on = false
    }
  }
  return () => {
    if (!watchers.delete(watcher) || watchers.size > 0) return
    stop?.()
    stop = undefined
  }
}

/** `screenReaderOn`, for a component that draws by it; never on in a browser. */
export function useScreenReader(): boolean {
  return useSyncExternalStore(watchScreenReader, screenReaderOn, () => false)
}
