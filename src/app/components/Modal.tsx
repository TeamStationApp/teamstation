import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
}

/**
 * Where a modal hidden while still drawn says when it has gone
 * (`onDismiss`): iOS, once UIKit has finished dismissing it, and the
 * browser, once its animation out has ended. Android's is unmounted at once.
 */
const reportsDismiss = (): boolean => Platform.OS !== 'android'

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
 */
export function Modal(props: AppModalProps): React.ReactElement {
  const { claims = false, visible = true, onDismiss, children, ...rest } = props
  const hold = useContext(ModalHoldContext)
  const presence = useModalPresence()
  const claimed = useScreenClaimed()
  const shown = visible && hold?.visible !== false && (claims || !claimed)
  const dismissing = useHeldUntilDismissed(presence, shown, claims)
  return (
    <NativeModal
      {...rest}
      visible={shown}
      onDismiss={() => {
        dismissing.current?.()
        onDismiss?.()
        hold?.onDismiss()
      }}
    >
      <ModalHoldContext.Provider value={undefined}>
        <ModalShownContext.Provider value={shown}>
          {children}
        </ModalShownContext.Provider>
      </ModalHoldContext.Provider>
    </NativeModal>
  )
}

/**
 * Holds `presence` (a claim, when `claims`) while `shown`, and lets go once
 * the dismissal after it has finished. Answers what finishes that
 * dismissal, for `onDismiss`.
 */
function useHeldUntilDismissed(
  presence: ModalPresence,
  shown: boolean,
  claims: boolean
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
    return () => {
      // Still drawn where `onDismiss` comes: it says when. Otherwise, or
      // should it never come, the dismissal is given its time.
      const reported = reportsDismiss() && !unmounted.current
      const finish = (): void => {
        clearTimeout(timer)
        if (dismissing.current === finish) dismissing.current = undefined
        release()
      }
      const timer = setTimeout(
        finish,
        reported ? presence.dismissMs * 4 : presence.dismissMs
      )
      if (reported) dismissing.current = finish
    }
  }, [shown, claims, presence])
  return dismissing
}

/** What a modal draws while it is up and until it has gone (`useKeptModal`). */
export interface KeptModal<T> {
  /** What it was opened for; undefined once it has gone. */
  kept: T | undefined
  /** Whether it is up; off, it leaves the way it came. */
  visible: boolean
  onDismiss: () => void
}

/**
 * Keeps what a modal was opened for (`asked`, undefined to close it) until it
 * has gone, so that it is still drawn, hidden, while it leaves. It lets go on
 * the modal's `onDismiss`; on Android, which reports none, as soon as it is
 * hidden, the native dialog playing its own way out. Should `onDismiss` never
 * come, the hidden modal stays drawn until the next opening replaces it.
 */
export function useKeptModal<T>(asked: T | undefined): KeptModal<T> {
  const [kept, setKept] = useState(asked)
  const visible = asked !== undefined
  const next = visible || !reportsDismiss() ? asked : kept
  if (next !== kept) setKept(next)
  const up = useRef(visible)
  up.current = visible
  const onDismiss = useCallback(() => {
    if (!up.current) setKept(undefined)
  }, [])
  return { kept: next, visible, onDismiss }
}
