import { useCallback, useRef } from 'react'

export interface UmpireLeaveGuard {
  /** The screen's leave check, held while it is on show. */
  register: (check: () => Promise<boolean>) => () => void
  /** The same for a check that asks the reader, in a dialog over its screen. */
  registerQuestion: (check: () => Promise<boolean>) => () => void
  /** The check held now, if any. */
  current: () => (() => Promise<boolean>) | undefined
  /** Whether a check is still deciding: a drag's pop waits on it, run out. */
  pending: () => boolean
  /** Whether it is the reader who is deciding, so the screen stays in place. */
  asking: () => boolean
  /**
   * Holds `move` until the check accepts, then runs it, or calls `rejected`.
   * True when the move is the guard's to settle; false when it may go ahead.
   */
  guard: (move: () => void, rejected?: () => void) => boolean
}

/**
 * A screen's leave check, as the shell asks it before any move. The umpire
 * schedule saves an open note first, and a save that fails keeps the schedule;
 * the Add Players screen asks before its unsaved changes are lost, and a
 * practice game before its plays are.
 */
export function useUmpireLeaveGuard(): UmpireLeaveGuard {
  const held = useRef<(() => Promise<boolean>) | undefined>(undefined)
  const question = useRef(false)
  const approved = useRef(false)
  const deciding = useRef(0)
  const hold = useCallback((check: () => Promise<boolean>, asks: boolean) => {
    held.current = check
    question.current = asks
    return () => {
      if (held.current === check) held.current = undefined
    }
  }, [])
  const register = useCallback(
    (check: () => Promise<boolean>) => hold(check, false),
    [hold]
  )
  const registerQuestion = useCallback(
    (check: () => Promise<boolean>) => hold(check, true),
    [hold]
  )
  const current = useCallback(() => held.current, [])
  const pending = useCallback(() => deciding.current > 0, [])
  const asking = useCallback(() => deciding.current > 0 && question.current, [])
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
  return { register, registerQuestion, current, pending, asking, guard }
}
