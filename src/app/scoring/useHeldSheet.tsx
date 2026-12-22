import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Platform } from 'react-native'

import { useModalPresence } from '../components/modalPresence'

/** The sheets of one screen that are on their way out. */
interface LeavingSheets {
  /** One more on its way; the return says it has gone, however often called. */
  leave: () => () => void
  any: () => boolean
  subscribe: (listener: () => void) => () => void
}

function createLeavingSheets(): LeavingSheets {
  const leaving = new Set<symbol>()
  const listeners = new Set<() => void>()
  const changed = (): void => {
    for (const listener of [...listeners]) listener()
  }
  return {
    leave: () => {
      const one = Symbol('sheet')
      leaving.add(one)
      changed()
      return () => {
        if (leaving.delete(one)) changed()
      }
    },
    any: () => leaving.size > 0,
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

/** Where no screen gives its sheets one: a sheet waits for no other. */
const alone: LeavingSheets = {
  leave: () => () => undefined,
  any: () => false,
  subscribe: () => () => undefined
}

const LeavingSheetsContext = createContext<LeavingSheets>(alone)

/**
 * The held sheets of one screen, which take turns: one asked to open while
 * another is leaving opens once that one has gone. iOS drops a modal
 * presented while another is being dismissed.
 */
export function HeldSheets(props: {
  children: React.ReactNode
}): React.ReactElement {
  const [sheets] = useState(createLeavingSheets)
  return (
    <LeavingSheetsContext.Provider value={sheets}>
      {props.children}
    </LeavingSheetsContext.Provider>
  )
}

/**
 * Waits for a modal's dismissal. `wait` calls `done` once, at the next
 * `dismissed` (the modal's `onDismiss`) or, should none come, after the time
 * `Modal` itself allows: `dismissMs` on Android, where nothing reports it,
 * and four times that elsewhere. A new wait takes the place of the last, and
 * none outlives the component.
 */
export function useDismissalWait(): {
  wait: (done: () => void) => void
  dismissed: () => void
} {
  const { dismissMs } = useModalPresence()
  const waiting = useRef<{
    done: () => void
    timer: ReturnType<typeof setTimeout>
  }>(undefined)
  const stop = useCallback((): (() => void) | undefined => {
    const current = waiting.current
    waiting.current = undefined
    clearTimeout(current?.timer)
    return current?.done
  }, [])
  const dismissed = useCallback(() => {
    stop()?.()
  }, [stop])
  const wait = useCallback(
    (done: () => void) => {
      stop()
      waiting.current = {
        done,
        timer: setTimeout(
          dismissed,
          Platform.OS === 'android' ? dismissMs : dismissMs * 4
        )
      }
    },
    [dismissMs, dismissed, stop]
  )
  useEffect(
    () => () => {
      stop()
    },
    [stop]
  )
  return { wait, dismissed }
}

export interface HeldSheet<T> {
  /** What to draw: the content given, or, while it leaves, the last one. */
  content: T | null
  /**
   * The modal's own `visible`. Content drawn while this is off takes no taps
   * and answers nothing.
   */
  visible: boolean
  /** The modal's `onDismiss`. */
  onDismiss: () => void
}

/**
 * Keeps a sheet mounted so that it leaves as it came. Content given is on
 * show; taken away (`null`), its last is drawn, not `visible`, until the
 * modal has gone. Content that comes back meanwhile, and content of a sheet
 * asked for while another of the screen's is leaving (`HeldSheets`), comes
 * once that dismissal is over. Content taken away while its sheet is not on
 * show (`shown` off) goes at once, and holds nothing back.
 *
 * With `apart`, content of another `key` does not take the place of the last
 * in the open modal: the last leaves first, and the new one then comes.
 */
export function useHeldSheet<T extends { key: string }>(
  given: T | null,
  { shown = true, apart = false }: { shown?: boolean; apart?: boolean } = {}
): HeldSheet<T> {
  const sheets = useContext(LeavingSheetsContext)
  const waits = useSyncExternalStore(sheets.subscribe, sheets.any)
  const { wait, dismissed } = useDismissalWait()
  /** On show, leaving (still being dismissed), or neither. */
  const [state, setState] = useState<'down' | 'up' | 'leaving'>('down')
  // The content on show, and what a leaving sheet goes on drawing.
  const last = useRef<T | null>(null)
  const wanted = given != null && shown
  const same = !apart || last.current == null || last.current.key === given?.key
  const visible = state === 'up' && wanted && same
  // Leaving because it is hidden, not taken away, it draws what it is given.
  const taken = useRef(false)
  if (state === 'down') taken.current = false
  else if (given == null || !same) taken.current = true
  if (state === 'down' || !taken.current) last.current = given

  const gone = useRef<(() => void) | undefined>(undefined)
  // Before any sheet opens (below), whichever of them is drawn first.
  useLayoutEffect(() => {
    if (state !== 'up' || visible) return
    const release = sheets.leave()
    gone.current = release
    setState('leaving')
    wait(() => {
      gone.current = undefined
      setState('down')
      release()
    })
  }, [state, visible, sheets, wait])
  useEffect(() => {
    // Asked again of the store: another sheet may have left in this commit.
    if (state === 'down' && wanted && !waits && !sheets.any()) setState('up')
  }, [state, wanted, waits, sheets])
  // Unmounted while leaving, it holds back no other.
  useEffect(
    () => () => {
      gone.current?.()
    },
    []
  )
  return { content: last.current, visible, onDismiss: dismissed }
}
