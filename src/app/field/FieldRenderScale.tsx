import { useThree } from '@react-three/fiber'
import { useLayoutEffect, useState } from 'react'

/**
 * Holds the scene at the field's size and pixel ratio while it draws into a
 * smaller view (`fieldRenderBox`). Fiber's native Canvas sets both from the
 * view it is in whenever it renders; this puts them back, so camera framing,
 * hit-testing and every position the scene reports are in the field's own
 * points, as in the browser.
 *
 * As the scene mounts it is not yet subscribed to the size: React subscribes
 * it in a passive effect, and a frame can be drawn before that. A state update
 * from a layout effect has React run those effects, and render the scene at
 * the new size, before any frame. Once subscribed, the scene hears of a new
 * size at once.
 */
export function FieldRenderScale({
  width,
  height,
  ratio
}: {
  width: number
  height: number
  ratio: number
}): null {
  const size = useThree(state => state.size)
  const dpr = useThree(state => state.viewport.dpr)
  const setSize = useThree(state => state.setSize)
  const setDpr = useThree(state => state.setDpr)
  const [, settle] = useState(0)
  useLayoutEffect(() => {
    const resized = size.width !== width || size.height !== height
    if (dpr === ratio && !resized) return
    if (dpr !== ratio) setDpr(ratio)
    if (resized) setSize(width, height, size.top, size.left)
    settle(count => count + 1)
  }, [size, dpr, width, height, ratio, setSize, setDpr])
  return null
}
