import { type RefObject, useCallback, useEffect, useRef } from 'react'
import { Platform, type View } from 'react-native'

/**
 * For the box of a confirm button that an `InPlaceFade` swaps for a busy one.
 * In a browser the button pressed takes the keyboard's focus with it, and a
 * busy one can hold none (so `useFocusHandedOn` does not serve). Once the write
 * is refused, the button that asks again has the focus, if nothing else took
 * it. `opening` tells one asking from the next in a sheet that stays mounted:
 * the focus of one is never given to another's button.
 */
export function useFocusAfterRefusal(
  busy: boolean,
  opening = 0
): {
  box: RefObject<React.ComponentRef<typeof View> | null>
  /** Called first in the button's `onPress`. */
  notePress: () => void
} {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  // The opening whose button was pressed with the focus on it.
  const pressedIn = useRef<number>(undefined)
  const notePress = useCallback(() => {
    if (Platform.OS !== 'web') return
    const node = box.current as unknown as HTMLElement | null
    if (node?.contains(document.activeElement) === true)
      pressedIn.current = opening
  }, [opening])
  useEffect(() => {
    if (busy || pressedIn.current == null) return
    const same = pressedIn.current === opening
    pressedIn.current = undefined
    if (!same) return
    const { activeElement, body } = document
    if (activeElement != null && activeElement !== body) return
    // The busy one is still drawn as it leaves, after the one on show. Refused
    // at once, that is the button pressed, back before it had faded out.
    const node = box.current as unknown as HTMLElement | null
    node
      ?.querySelector<HTMLElement>('[role="button"]')
      ?.focus({ preventScroll: true })
  }, [busy, opening])
  return { box, notePress }
}
