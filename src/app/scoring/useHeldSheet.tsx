import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Platform } from 'react-native'

import { ModalHoldContext } from '../components/Modal'
import { useModalPresence } from '../components/modalPresence'
import { usePresence } from '../components/stateMotion'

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

/**
 * For a modal that goes by a motion of its own, `exitMs` long, before its
 * dismissal. The held sheets of its screen wait from the moment it is closed
 * until its dismissal is over, as they do for each other (`HeldSheets`); on
 * Android, which drops no modal presented meanwhile, until its motion is.
 */
export function useLeavingModal(
  open: boolean,
  exitMs: number
): {
  /** Whether to draw it at all. */
  drawn: boolean
  /** The modal's own `visible`. */
  visible: boolean
  /** The modal's `onDismiss`. */
  onDismiss: () => void
} {
  const sheets = useContext(LeavingSheetsContext)
  const { wait, dismissed } = useDismissalWait()
  const visible = usePresence(open, exitMs)
  const [up, setUp] = useState(open)
  const gone = useRef<(() => void) | undefined>(undefined)
  // In the commit that closes it, before a sheet asked for with it opens.
  useLayoutEffect(() => {
    if (open) {
      gone.current?.()
      gone.current = undefined
      setUp(true)
    } else if (up) gone.current ??= sheets.leave()
  }, [open, up, sheets])
  useLayoutEffect(() => {
    if (visible || !up) return
    const finish = (): void => {
      setUp(false)
      gone.current?.()
      gone.current = undefined
    }
    if (Platform.OS === 'android') finish()
    else wait(finish)
  }, [visible, up, wait])
  // Unmounted while it is leaving, it holds back no other.
  useEffect(
    () => () => {
      gone.current?.()
    },
    []
  )
  return { drawn: open || up, visible, onDismiss: dismissed }
}

/** The held sheets drawn inside another's content. */
export interface InnerSheets {
  /** One more on show; the return says it has gone, however often called. */
  enter: () => () => void
  /** Whether any is on show, or still going. */
  any: () => boolean
  /** Tells them to go (their outer sheet is leaving), or that they may come. */
  tell: (leave: boolean) => void
  told: () => boolean
  subscribe: (listener: () => void) => () => void
}

export function createInnerSheets(): InnerSheets {
  const { leave, any, subscribe } = createLeavingSheets()
  const listeners = new Set<() => void>()
  let told = false
  return {
    enter: leave,
    any,
    tell: leaving => {
      if (told === leaving) return
      told = leaving
      for (const listener of [...listeners]) listener()
    },
    told: () => told,
    subscribe: listener => {
      const stop = subscribe(listener)
      listeners.add(listener)
      return () => {
        stop()
        listeners.delete(listener)
      }
    }
  }
}

/** Outside any held sheet: nothing tells a sheet to go but its own owner. */
const outermost: InnerSheets = {
  enter: () => () => undefined,
  any: () => false,
  tell: () => undefined,
  told: () => false,
  subscribe: () => () => undefined
}

const InnerSheetsContext = createContext<InnerSheets>(outermost)

export interface HeldContent<T> {
  /** What to draw: the content given, or, while it leaves, the last one. */
  content: T | null
  /**
   * The modal's own `visible`. Content drawn while this is off takes no taps
   * and answers nothing. It stays on while a sheet inside this one goes.
   */
  visible: boolean
  /** The modal's `onDismiss`. */
  onDismiss: () => void
  /**
   * Counts the contents that have gone: the content's React `key`, so that
   * what is asked for again after it went, or while it was going, starts
   * afresh rather than as it was left.
   */
  opening: number
  /** For `InsideHeldSheet`, around a content that opens sheets of its own. */
  inside: InnerSheets
}

/**
 * Around the content of a held sheet: the held sheets inside it go before it
 * does (`useHeldSheet`).
 */
export function InsideHeldSheet(props: {
  inside: InnerSheets
  children: React.ReactNode
}): React.ReactElement {
  return (
    <InnerSheetsContext.Provider value={props.inside}>
      {props.children}
    </InnerSheetsContext.Provider>
  )
}

/**
 * Keeps a sheet mounted so that it leaves as it came. Content given is on
 * show; taken away (`null`), its last is drawn, not `visible`, until the
 * modal has gone. Content that comes back meanwhile, and content of a sheet
 * asked for while another of the screen's is leaving (`HeldSheets`), comes
 * once that dismissal is over. Content taken away while its sheet is not on
 * show (`shown` off) goes at once, and holds nothing back.
 *
 * The held sheets inside its content (`InsideHeldSheet`) go first, the
 * innermost before the rest, and it stays until they have.
 *
 * With `apart`, content of another `key` does not take the place of the last
 * in the open modal: the last leaves first, and the new one then comes.
 */
export function useHeldSheet<T extends { key: string }>(
  given: T | null,
  { shown = true, apart = false }: { shown?: boolean; apart?: boolean } = {}
): HeldContent<T> {
  const sheets = useContext(LeavingSheetsContext)
  const waits = useSyncExternalStore(sheets.subscribe, sheets.any)
  const outer = useContext(InnerSheetsContext)
  const told = useSyncExternalStore(outer.subscribe, outer.told)
  const [inside] = useState(createInnerSheets)
  const covered = useSyncExternalStore(inside.subscribe, inside.any)
  const { wait, dismissed } = useDismissalWait()
  /** On show, leaving (its inner sheets first, then itself), or neither. */
  const [state, setState] = useState<'down' | 'up' | 'leaving'>('down')
  const [opening, setOpening] = useState(0)
  // The content on show, and what a leaving sheet goes on drawing.
  const last = useRef<T | null>(null)
  const wanted = given != null && shown && !told
  const same = !apart || last.current == null || last.current.key === given?.key
  const stays = state === 'up' && wanted && same
  // Leaving because it is hidden, not taken away, it draws what it is given.
  const taken = useRef(false)
  if (state === 'down') taken.current = false
  else if (given == null || !same) taken.current = true
  if (state === 'down' || !taken.current) last.current = given
  // Its own dismissal starts once the sheets inside it have gone.
  const going = useRef(false)
  if (state !== 'leaving') going.current = false
  else if (!covered) going.current = true
  const visible = stays || (state !== 'down' && covered && !going.current)

  const gone = useRef<(() => void) | undefined>(undefined)
  const left = useRef<(() => void) | undefined>(undefined)
  // Before any sheet opens (below), whichever of them is drawn first.
  useLayoutEffect(() => {
    if (state !== 'up' || stays) return
    gone.current = sheets.leave()
    inside.tell(true)
    setState('leaving')
  }, [state, stays, sheets, inside])
  useLayoutEffect(() => {
    if (state !== 'leaving' || visible) return
    wait(() => {
      if (taken.current) setOpening(count => count + 1)
      setState('down')
      left.current?.()
      gone.current?.()
      left.current = gone.current = undefined
    })
  }, [state, visible, wait])
  useEffect(() => {
    // Asked again of the store: another sheet may have left in this commit.
    if (state !== 'down' || !wanted || waits || sheets.any()) return
    inside.tell(false)
    left.current = outer.enter()
    setState('up')
  }, [state, wanted, waits, sheets, inside, outer])
  // Unmounted while on show or leaving, it holds back no other.
  useEffect(
    () => () => {
      left.current?.()
      gone.current?.()
    },
    []
  )
  return {
    content: last.current,
    visible,
    onDismiss: dismissed,
    opening,
    inside
  }
}

/**
 * Holds the sheet, dialog or confirmation it is given, so that it leaves as
 * it came: `{open && <SomeSheet />}` inside it slides back down where, by
 * itself, it would go in one frame. The first `Modal` inside takes its
 * `visible` and `onDismiss` from it, so the sheet needs no such props. A
 * child of another `key` comes after the last has gone.
 */
export function HeldSheet({
  shown = true,
  onDrawnChange,
  children
}: {
  /**
   * Off while something else covers the screen: the sheet goes, and comes
   * back with the content it is given then.
   */
  shown?: boolean
  /** Whether it draws anything, its slide out included, as that changes. */
  onDrawnChange?: (drawn: boolean) => void
  children: React.ReactElement | false | null | undefined
}): React.ReactElement | null {
  const { content, visible, onDismiss, opening, inside } = useHeldSheet(
    children == null || children === false
      ? null
      : { key: children.key ?? '', sheet: children },
    { shown, apart: true }
  )
  const drawn = content != null
  const report = useRef(onDrawnChange)
  report.current = onDrawnChange
  useLayoutEffect(() => {
    if (!drawn) return
    report.current?.(true)
    return () => report.current?.(false)
  }, [drawn])
  const hold = useMemo(() => ({ visible, onDismiss }), [visible, onDismiss])
  if (content == null) return null
  return (
    <InsideHeldSheet inside={inside}>
      <ModalHoldContext.Provider value={hold} key={opening}>
        {content.sheet}
      </ModalHoldContext.Provider>
    </InsideHeldSheet>
  )
}
