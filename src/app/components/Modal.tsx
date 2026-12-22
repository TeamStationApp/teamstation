import React, { useEffect, useLayoutEffect, useRef } from 'react'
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
const REPORTS_DISMISS = Platform.OS !== 'android'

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
  const { claims = false, visible = true, onDismiss, ...rest } = props
  const presence = useModalPresence()
  const claimed = useScreenClaimed()
  const shown = visible && (claims || !claimed)
  const dismissing = useHeldUntilDismissed(presence, shown, claims)
  const dialog = useFocusGivenBack(shown)
  return (
    <NativeModal
      ref={dialog}
      {...rest}
      visible={shown}
      onDismiss={() => {
        dismissing.current?.()
        onDismiss?.()
      }}
    />
  )
}

/**
 * In a browser, gives the focus back to what had it before the modal, once,
 * as the modal starts to leave and without scrolling to it. react-native-web
 * does so only once the modal has gone, bringing it into view: by then it can
 * be far from what is being pressed, which it would scroll away and take the
 * focus from. Answers the modal's `ref`.
 */
function useFocusGivenBack(
  shown: boolean
): React.RefObject<React.ComponentRef<typeof NativeModal> | null> {
  const dialog = useRef<React.ComponentRef<typeof NativeModal>>(null)
  const opener = useRef<HTMLElement | null>(null)
  const keepTheirs = useRef<(() => void) | undefined>(undefined)
  // Before the modal's own effects, which may take the focus into it.
  useLayoutEffect(() => {
    if (Platform.OS === 'web' && shown)
      opener.current = document.activeElement as HTMLElement | null
  }, [shown])
  useEffect(() => {
    if (Platform.OS !== 'web' || !shown) return
    const trap = trapOf(dialog.current)
    // Shown again before it has gone, it is no longer leaving.
    if (trap != null) trap.inert = false
    keepTheirs.current?.()
    // After react-native-web's effect, so this is what it will give the
    // focus to: nothing, when a field in the modal has already taken it.
    const theirs = document.activeElement as HTMLElement | null
    return () => {
      // The trap holds the focus until the modal has gone, but not in what
      // is inert.
      if (trap != null) trap.inert = true
      opener.current?.focus({ preventScroll: true })
      opener.current = null
      if (trap != null && theirs != null && !trap.contains(theirs))
        keepTheirs.current = dropFocusOnceGone(theirs, trap)
    }
  }, [shown])
  return dialog
}

/**
 * Drops the one call of `node.focus` that react-native-web makes as `trap`
 * goes from the page. Any made before that focuses it as ever. Answers what
 * lets that call through after all.
 */
function dropFocusOnceGone(node: HTMLElement, trap: HTMLElement): () => void {
  const keep = (): void => {
    Reflect.deleteProperty(node, 'focus')
  }
  node.focus = options => {
    if (trap.isConnected) HTMLElement.prototype.focus.call(node, options)
    else keep()
  }
  return keep
}

/** What react-native-web keeps the focus in: the element around the modal. */
function trapOf(dialog: unknown): HTMLElement | null {
  return (dialog as HTMLElement | null)?.parentElement ?? null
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
      const reported = REPORTS_DISMISS && !unmounted.current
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
