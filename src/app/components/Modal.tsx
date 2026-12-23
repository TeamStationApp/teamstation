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
 * In a browser, takes the focus into the modal each time it is shown, and
 * gives it back to what had it as the modal starts to leave, without scrolling
 * to it. react-native-web would do so only once the modal has gone, bringing
 * it into view: by then it can be far from what is being pressed, which it
 * would scroll away and take the focus from. Answers the modal's `ref`.
 */
function useFocusGivenBack(
  shown: boolean
): React.RefObject<React.ComponentRef<typeof NativeModal> | null> {
  const dialog = useRef<React.ComponentRef<typeof NativeModal>>(null)
  const drawn = useRef<HTMLElement | null>(null)
  // Before the modal's own effects: what has the focus in them is what
  // react-native-web gives it back to, if that is still on the page.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !shown) return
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
      // is inert. Nor does React then put it back where it was.
      setInert(trap, true)
      if (!taken) opener?.focus({ preventScroll: true })
    }
  }, [shown])
  return dialog
}

/** Turns off, or on, what keeps the focus in a modal, and its stops around it. */
function setInert(trap: HTMLElement, inert: boolean): void {
  for (const node of [
    trap.previousElementSibling,
    trap,
    trap.nextElementSibling
  ])
    (node as HTMLElement).inert = inert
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
