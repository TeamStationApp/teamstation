import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Modal as NativeModal, type ModalProps, Platform } from 'react-native'

import {
  type ModalPresence,
  useModalPresence,
  useScreenClaimed
} from './modalPresence'

export interface AppModalProps extends ModalProps {
  /**
   * Claims the screen while on show: every other modal of the app's waits
   * until it has gone, and is not counted meanwhile (`modalPresence`).
   */
  claims?: boolean
  /**
   * Closed, but still drawn for a way out of its own: it lets go of the focus
   * and of the page's presses at once, and counts until it has gone.
   */
  leaving?: boolean
}

/**
 * Where a modal hidden while still drawn says when it has gone
 * (`onDismiss`): iOS, once UIKit has finished dismissing it, and the
 * browser, once its animation out has ended. Android's is unmounted at once.
 */
const REPORTS_DISMISS = Platform.OS !== 'android'

/** What holds a modal mounted until it has gone, from outside its owner. */
export interface ModalHold {
  /** The modal is on show only while this and its own `visible` are on. */
  visible: boolean
  /** Called with the modal's own `onDismiss`. */
  onDismiss: () => void
}

/**
 * Given to the first modal inside it, and to none inside that one
 * (`HeldSheet` in `scoring/useHeldSheet`).
 */
export const ModalHoldContext = createContext<ModalHold | undefined>(undefined)

/**
 * Whether what holds the modal this is read outside of (a sheet's own
 * component, around its `Modal`) keeps it on show: off once it is leaving.
 * On where nothing holds it.
 */
export function useHoldVisible(): boolean {
  return useContext(ModalHoldContext)?.visible !== false
}

const ModalShownContext = createContext(true)

/** Counts a modal over the one it is drawn in; the return lets go of it. */
type HoldModalUnder = () => () => void

/** The modal this one is drawn in, if any. */
const ModalUnder = createContext<HoldModalUnder | undefined>(undefined)

/**
 * Whether the modal this is drawn in is on show: off once it is leaving,
 * while it is still drawn. In a browser its buttons keep the keyboard until
 * it has gone, so a press then is for nothing. On outside any modal.
 */
export function useModalShown(): boolean {
  return useContext(ModalShownContext)
}

/**
 * React Native's `Modal`, counted while on show (`modalPresence`), so the
 * app knows whether any modal is up, whichever screen drew it. Every modal
 * in the app is drawn through this one; lint refuses React Native's own.
 * While another modal claims the screen, this one waits, and shows once it
 * has gone.
 *
 * A modal counts until its dismissal has finished, not only until it is
 * hidden: iOS will not present one view controller while another is still
 * being dismissed from the same one, and drops the presentation, so the
 * next modal shows only after this one's `onDismiss`, or `dismissMs` after
 * it went where nothing reports that.
 *
 * On iOS a modal closed together with one drawn in it goes second, once that
 * one's dismissal has finished: told to dismiss a view controller that is
 * presenting another, UIKit dismisses only the other, and the first stays
 * presented, empty, over the screen, taking every touch.
 */
export function Modal(props: AppModalProps): React.ReactElement {
  const {
    claims = false,
    visible = true,
    leaving = false,
    onDismiss,
    children,
    ...rest
  } = props
  const hold = useContext(ModalHoldContext)
  const presence = useModalPresence()
  const claimed = useScreenClaimed()
  const shown = visible && hold?.visible !== false && (claims || !claimed)
  const holdUnder = useContext(ModalUnder)
  const dismissing = useHeldUntilDismissed(presence, shown, claims, holdUnder)
  const [over, setOver] = useState(0)
  const holdThis = useMemo<HoldModalUnder>(
    () => () => {
      setOver(count => count + 1)
      return () => {
        setOver(count => count - 1)
      }
    },
    []
  )
  const { dialog, handleGone } = useFocusGivenBack(shown && !leaving)
  return (
    <NativeModal
      ref={dialog}
      {...rest}
      visible={shown || (Platform.OS === 'ios' && over > 0)}
      onDismiss={() => {
        handleGone()
        dismissing.current?.()
        onDismiss?.()
        hold?.onDismiss()
      }}
    >
      <ModalHoldContext.Provider value={undefined}>
        <ModalShownContext.Provider value={shown && !leaving}>
          <ModalUnder.Provider value={holdThis}>{children}</ModalUnder.Provider>
        </ModalShownContext.Provider>
      </ModalHoldContext.Provider>
    </NativeModal>
  )
}

/** What modals that leave in this commit are to give the focus back to. */
const owed: Array<HTMLElement | null> = []

/**
 * Gives the focus back, once React hears it move: it is deaf while a commit
 * changes the page, and a field would not know that it has the focus again.
 * Only from what is leaving, or from nothing: something else may have taken it.
 */
function giveBack(): void {
  for (const opener of owed.splice(0)) {
    const now = document.activeElement as HTMLElement | null
    if (now == null || now === document.body || isInert(now))
      opener?.focus({ preventScroll: true })
  }
}

function isInert(node: HTMLElement | null): boolean {
  return node != null && (node.inert || isInert(node.parentElement))
}

/**
 * In a browser, takes the focus into the modal each time it is shown, and
 * gives it back to what had it as the modal starts to leave, without scrolling
 * to it. react-native-web would do so only once the modal has gone, bringing
 * it into view: by then it can be far from what is being pressed, which it
 * would scroll away and take the focus from. Answers the modal's `ref`, and
 * what to call once it has gone.
 */
function useFocusGivenBack(shown: boolean): {
  dialog: React.RefObject<React.ComponentRef<typeof NativeModal> | null>
  handleGone: () => void
} {
  const dialog = useRef<React.ComponentRef<typeof NativeModal>>(null)
  const drawn = useRef<HTMLElement | null>(null)
  // Before the modal's own effects: what has the focus in them is what
  // react-native-web gives it back to, if that is still on the page.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    // First what a modal that leaves in this commit owes, this one or the one
    // this takes the place of: its opener is then this one's.
    giveBack()
    if (!shown) return
    // What it keeps the focus in: the element around the modal.
    const trap = (dialog.current as unknown as HTMLElement).parentElement!
    // Shown again before it has gone, it is no longer leaving.
    const again = drawn.current === trap
    drawn.current = trap
    setInert(trap, false)
    const opener = document.activeElement as HTMLElement | null
    // A field in the modal may have taken the focus already.
    const taken = trap.contains(opener)
    // The stop react-native-web puts before the modal goes from the page with
    // it, and hands the focus on to the modal's first control.
    if (!taken) focusQuietly(trap.previousElementSibling as HTMLElement, again)
    return () => {
      // The trap holds the focus until the modal has gone, but not in what
      // is inert.
      setInert(trap, true)
      if (taken) return
      owed.push(opener)
      // For one taken off the page, which has no effect after this.
      queueMicrotask(giveBack)
    }
  }, [shown])
  return {
    dialog,
    handleGone: () => {
      // Kept, it would hold on to everything that was in the modal.
      drawn.current = null
    }
  }
}

/**
 * Turns off, or on, what keeps the focus in a modal, and its stops around it.
 * Off, the page under the modal takes the presses.
 */
function setInert(trap: HTMLElement, inert: boolean): void {
  for (const node of [
    trap.previousElementSibling,
    trap,
    trap.nextElementSibling
  ])
    (node as HTMLElement).inert = inert
  trap.parentElement!.style.pointerEvents = inert ? 'none' : ''
}

/**
 * Focuses a new modal's stop unseen by the trap of a modal under it, which
 * would take the focus back until the new one has opened. One shown `again`
 * has its own trap at work, which must see it.
 */
function focusQuietly(stop: HTMLElement, again: boolean): void {
  const hide = (event: Event): void => {
    event.stopPropagation()
  }
  if (!again) window.addEventListener('focus', hide, true)
  stop.focus({ preventScroll: true })
  window.removeEventListener('focus', hide, true)
}

/**
 * Holds `presence` (a claim, when `claims`), and the modal this one is drawn
 * in, while `shown`, and lets go once the dismissal after it has finished.
 * Answers what finishes that dismissal, for `onDismiss`.
 */
function useHeldUntilDismissed(
  presence: ModalPresence,
  shown: boolean,
  claims: boolean,
  holdUnder: HoldModalUnder | undefined
): React.RefObject<(() => void) | undefined> {
  const dismissing = useRef<(() => void) | undefined>(undefined)
  // Declared before the hold, so its cleanup runs first at an unmount.
  const unmounted = useRef(false)
  useEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
    }
  }, [])
  useEffect(() => {
    if (!shown) return
    const release = claims ? presence.claim() : presence.show()
    const releaseUnder = holdUnder?.()
    return () => {
      // Still drawn where `onDismiss` comes: it says when. Otherwise, or
      // should it never come, the dismissal is given its time.
      const reported = REPORTS_DISMISS && !unmounted.current
      let finished = false
      const finish = (): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (dismissing.current === finish) dismissing.current = undefined
        release()
        releaseUnder?.()
      }
      const timer = setTimeout(
        finish,
        reported ? presence.dismissMs * 4 : presence.dismissMs
      )
      if (reported) dismissing.current = finish
    }
  }, [shown, claims, presence, holdUnder])
  return dismissing
}
