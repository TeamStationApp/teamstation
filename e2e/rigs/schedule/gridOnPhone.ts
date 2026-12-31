import { type Node, nodesOf } from './divisionStages'

/**
 * Moving the division grid on an iPhone, where its later columns start past
 * the card's right edge: the page scrolled to the grid, and the grid slid
 * sideways until a cell is wholly in view. WebDriverAgent turns a slow drag
 * into a press and a quick one into a fling, so each drag is quick and
 * halves whenever it overshoots.
 */

/** What the drags need of the attached device. */
export interface GridDevice {
  hierarchy: () => Promise<unknown>
  swipe: (options: Record<string, unknown>) => Promise<unknown>
  scrollUntilVisible: (options: Record<string, unknown>) => Promise<unknown>
  waitForAnimationToEnd: () => Promise<unknown>
}

/** Whether a node lies wholly inside another's bounds, give or take a point. */
export function inside(
  node: Node | undefined,
  frame: Node | undefined
): boolean {
  const a = node?.bounds
  const b = frame?.bounds
  if (a == null || b == null || a.width <= 0) return false
  return (
    a.x >= b.x - 1 &&
    a.y >= b.y - 1 &&
    a.x + a.width <= b.x + b.width + 1 &&
    a.y + a.height <= b.y + b.height + 1
  )
}

/**
 * How far, as a fraction of the screen's width, the grid must slide left
 * (positive) or right (negative) to show `from` to `to` wholly; 0 when it
 * does. Also where to drag: the grid's header row, clear of the cells.
 */
export function gridError(
  all: Node[],
  from: Node | undefined,
  to: Node | undefined
): { error: number; line: number } {
  const grid = all.find(node => node.id === 'division-schedule-grid')?.bounds
  const screen = all[0].bounds!
  const line = grid == null ? 0.5 : (grid.y + 18) / screen.height
  if (grid == null || from?.bounds == null || to?.bounds == null)
    return { error: 0.3, line }
  const right = to.bounds.x + to.bounds.width - (grid.x + grid.width)
  const left = from.bounds.x - grid.x
  if (right > 1) return { error: (right + 12) / screen.width, line }
  if (left < -1) return { error: (left - 12) / screen.width, line }
  return { error: 0, line }
}

/**
 * Drags along one axis, at `line` (a fraction across the other axis), until
 * `error` reads 0. A positive error is how far, as a fraction of the screen,
 * the content must move toward the axis's start: left or up.
 */
export async function steer(
  m: GridDevice,
  axis: 'x' | 'y',
  line: number,
  error: () => Promise<number>,
  attempts = 10
): Promise<boolean> {
  let step = 0.3
  let last = 0
  for (let attempt = 0; attempt < attempts; attempt++) {
    const e = await error()
    if (e === 0) return true
    const sign = Math.sign(e)
    if (last !== 0 && sign !== last) step = Math.max(0.04, step / 2)
    last = sign
    const size = Math.min(step, Math.max(0.04, Math.abs(e)))
    const along = (at: number): string =>
      axis === 'x'
        ? `${Math.round(at * 100)}%,${Math.round(line * 100)}%`
        : `${Math.round(line * 100)}%,${Math.round(at * 100)}%`
    await m.swipe({
      start: along(0.5 + (sign * size) / 2),
      end: along(0.5 - (sign * size) / 2),
      duration: 1000
    })
    await m.waitForAnimationToEnd()
  }
  return (await error()) === 0
}

/** The heading of the grid's step, whichever its number. */
const GRID_HEADING = '(?i)step \\d+: select division schedule constraints'

/** The least a header row may be down the screen, clear of the app's top bar. */
const CLEAR_OF_BAR = 0.2

/**
 * Scrolls the Auto-Scheduler, just opened, down to its division grid. Come to
 * from below, the grid counts as in view while the app's top bar still covers
 * its header row, where a drag would not reach it: the page then goes down.
 */
export async function scrollToGrid(m: GridDevice): Promise<void> {
  await m.scrollUntilVisible({
    element: { text: GRID_HEADING },
    timeout: 60000,
    maxScrolls: 30
  })
  await m.scrollUntilVisible({
    element: { id: 'division-schedule-grid' },
    centerElement: true,
    timeout: 20000
  })
  await m.waitForAnimationToEnd()
  const { line } = gridError(await nodesOf(m), undefined, undefined)
  if (line >= CLEAR_OF_BAR) return
  // By the page's edge, beside the grid.
  await m.swipe({ start: '3%,40%', end: '3%,65%', duration: 1000 })
  await m.waitForAnimationToEnd()
}

/**
 * Scrolls the page to the division grid, then the grid sideways until the cell
 * with this id is wholly inside it.
 */
export async function revealCell(m: GridDevice, id: string): Promise<void> {
  await scrollToGrid(m)
  const start = gridError(await nodesOf(m), undefined, undefined)
  const shown = await steer(m, 'x', start.line, async () => {
    const all = await nodesOf(m)
    const cell = all.find(node => node.id === id)
    return gridError(all, cell, cell).error
  })
  if (!shown) throw new Error(`Could not bring ${id} into the grid`)
}
