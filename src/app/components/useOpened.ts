import { useRef, useState } from 'react'

/**
 * For a sheet its host keeps drawn, so that it leaves along the path it came
 * by: what its body draws, and a key for the body. Each opening is a new key,
 * so a body holding a choice or a read starts afresh with it; and while the
 * sheet goes, the body is given what it had when last on show, whatever its
 * host has since read. The body belongs inside the sheet's `Modal`, which
 * draws nothing once it has gone.
 */
export function useOpened<T>(
  visible: boolean,
  props: T
): { key: number; props: T } {
  const [opening, setOpening] = useState({ visible, key: 0 })
  let current = opening
  if (opening.visible !== visible) {
    current = { visible, key: opening.key + (visible ? 1 : 0) }
    setOpening(current)
  }
  const kept = useRef(props)
  if (visible) kept.current = props
  return { key: current.key, props: kept.current }
}
