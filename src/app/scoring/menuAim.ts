/** A point on the screen, in client pixels. */
export interface Point {
  x: number
  y: number
}

/** The side of a submenu a pointer heads for: its x and its vertical span. */
export interface AimEdge {
  x: number
  top: number
  bottom: number
}

/** How long the pointer may rest on another row on its way before that row takes over. */
export const AIM_GRACE_MS = 300

/**
 * Whether `pointer` lies in the triangle from `from`, where it left the row
 * that opened the submenu, to the submenu's near edge. A pointer there is on
 * its way to the submenu, so a row it crosses meanwhile is passed over, not
 * chosen. An edge with no height aims at nothing.
 */
export function aimsAt(from: Point, pointer: Point, edge: AimEdge): boolean {
  if (edge.bottom <= edge.top) return false
  const top = { x: edge.x, y: edge.top }
  const bottom = { x: edge.x, y: edge.bottom }
  const side = (a: Point, b: Point): number =>
    (pointer.x - b.x) * (a.y - b.y) - (a.x - b.x) * (pointer.y - b.y)
  const sides = [side(from, top), side(top, bottom), side(bottom, from)]
  return !(sides.some(value => value < 0) && sides.some(value => value > 0))
}

/**
 * The grace a pointer gets while it crosses other rows inside the aim: each
 * `rest` starts the wait again, and only a pointer that stays still for
 * `AIM_GRACE_MS` lets `close` run. `clear` drops a pending close.
 */
export function aimGrace(
  schedule: (run: () => void, ms: number) => unknown = (run, ms) =>
    setTimeout(run, ms),
  cancel: (id: unknown) => void = id => {
    clearTimeout(id as ReturnType<typeof setTimeout>)
  }
): { rest: (close: () => void) => void; clear: () => void } {
  let pending: unknown
  const clear = (): void => {
    if (pending !== undefined) cancel(pending)
    pending = undefined
  }
  return {
    rest: close => {
      clear()
      pending = schedule(() => {
        pending = undefined
        close()
      }, AIM_GRACE_MS)
    },
    clear
  }
}
