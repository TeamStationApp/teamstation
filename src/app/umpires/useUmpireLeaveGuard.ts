import { useCallback, useRef } from 'react'

export interface UmpireLeaveGuard {
  /**
   * A screen's leave check, held while it is on show: the umpire schedule's,
   * or Game Rules'. With `holds`, a move goes ahead at once while it says
   * false, and the check is asked only while it says true.
   */
  register: (check: () => Promise<boolean>, holds?: () => boolean) => () => void
  /**
   * Asks the check, or says leaving is fine when none is held; refused while
   * another move's check is deciding.
   */
  check: () => Promise<boolean>
  /** Whether a check is still deciding: a drag's pop waits on it, run out. */
  pending: () => boolean
  /** Whether a move now would wait for the check: one is held, and holds. */
  holds: () => boolean
  /**
   * Holds `move` until the check accepts, then runs it, or calls `rejected`.
   * True when the move is the guard's to settle; false when it may go ahead.
   */
  guard: (move: () => void, rejected?: () => void) => boolean
}

/**
 * The leave check of the screen on show, as the shell asks it before any
 * move: the umpire schedule saves an open note first, Game Rules waits for a
 * save under way, and a save that fails keeps the screen.
 */
export function useUmpireLeaveGuard(): UmpireLeaveGuard {
  const held = useRef<(() => Promise<boolean>) | undefined>(undefined)
  const holding = useRef<(() => boolean) | undefined>(undefined)
  const approved = useRef(false)
  const deciding = useRef(0)
  const register = useCallback(
    (check: () => Promise<boolean>, holds?: () => boolean) => {
      held.current = check
      holding.current = holds
      return () => {
        if (held.current !== check) return
        held.current = undefined
        holding.current = undefined
      }
    },
    []
  )
  const check = useCallback(async () => {
    const asked = held.current
    if (asked == null) return true
    // One decision at a time: the browser's Back while the chevron's move
    // waits (or the other way round) is refused, so only one of them moves.
    if (deciding.current > 0) return false
    deciding.current++
    try {
      return await asked()
    } finally {
      deciding.current--
    }
  }, [])
  const pending = useCallback(() => deciding.current > 0, [])
  const holds = useCallback(
    () => held.current != null && holding.current?.() !== false,
    []
  )
  const guard = useCallback(
    (move: () => void, rejected?: () => void): boolean => {
      const asked = held.current
      if (asked == null || approved.current) return false
      if (holding.current?.() === false && deciding.current === 0) return false
      // A second move while the check is still deciding (Back again, once
      // a drag has sprung back past its wait) is refused: both moving would
      // leave two steps. Its caller hears so, and a history step it rode in
      // on is put back.
      if (deciding.current > 0) {
        rejected?.()
        return true
      }
      deciding.current++
      asked()
        .finally(() => {
          deciding.current--
        })
        .then(accepted => {
          if (!accepted || held.current !== asked) {
            rejected?.()
            return
          }
          approved.current = true
          try {
            move()
          } finally {
            approved.current = false
          }
        })
        .catch(() => rejected?.())
      return true
    },
    []
  )
  return { register, check, pending, holds, guard }
}
