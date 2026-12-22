import { type RefObject, useLayoutEffect, useRef } from 'react'
import { Platform, type View } from 'react-native'

/**
 * For a box whose button is drawn anew under each `id` (an `InPlaceFade`'s): on
 * the web, one that had the focus hands it to the one that takes its place.
 */
export function useFocusHandedOn(
  id: string
): RefObject<React.ComponentRef<typeof View> | null> {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    const node = box.current as unknown as HTMLElement | null
    // The old button is still drawn in this commit, after the new one.
    if (node?.contains(document.activeElement) === true)
      node.querySelector<HTMLElement>('[role="button"]')?.focus()
  }, [id])
  return box
}
