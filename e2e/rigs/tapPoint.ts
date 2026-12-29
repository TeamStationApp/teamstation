/**
 * A screen point as the device driver's `tapOnPoint` takes it: `{ point:
 * 'x,y' }` in whole pixels. Mason acts on this form and on `{ x, y }`, but
 * checks only this one against the screen (in a browser, the page as it is
 * now; before Mason 2.15.0, the window the session opened at), so a tap off
 * the screen is refused, not sent nowhere.
 */
export function tapPoint(at: { x: number; y: number }): { point: string } {
  return { point: `${Math.round(at.x)},${Math.round(at.y)}` }
}

/** A width and height in CSS pixels. */
export interface Size {
  width: number
  height: number
}

/** Whether `at` lies inside a `size` whose corner is the origin. */
function inside(at: { x: number; y: number }, size: Size): boolean {
  return at.x >= 0 && at.y >= 0 && at.x < size.width && at.y < size.height
}

/**
 * Taps `at` with `tap`, a `tapOnPoint` in a browser window that may have
 * been resized since its session opened at `sizes.opened`. Mason
 * 2.15.0 checks a tap against the page's present size, so the first one lands.
 * An older `mason` on the machine checks a
 * `point` tap against the size the session opened at and refuses one past
 * it ("x coordinate N out of screen bounds"); an `{ x, y }` tap is not
 * checked. So a point inside the page as it stands (`sizes.page`, read only
 * on a refusal when given as a function) but past the opening window is sent
 * again as whole-pixel `{ x, y }`. A caller that does not know the opening
 * size leaves it out: Mason's refusal says the point is past it. A point off
 * the page itself, and any other error, fails the row.
 */
export async function tapResized<T>(
  at: { x: number; y: number },
  sizes: { opened?: Size; page: Size | (() => Promise<Size>) },
  tap: (target: { point: string } | { x: number; y: number }) => Promise<T>
): Promise<T> {
  try {
    return await tap(tapPoint(at))
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error)
    if (!said.includes('out of screen bounds')) throw error
    if (sizes.opened != null && inside(at, sizes.opened)) throw error
    const page =
      typeof sizes.page === 'function' ? await sizes.page() : sizes.page
    if (!inside(at, page)) throw error
    return await tap({ x: Math.round(at.x), y: Math.round(at.y) })
  }
}
