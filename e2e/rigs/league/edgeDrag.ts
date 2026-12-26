import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { HarnessContext, WebSession } from '../../core/spec'
import { recordScreen } from '../../core/video'
import { flatten, type HierarchyNode, label } from '../people/pinnedHeadLogic'
import { literal, script, until, type Web } from '../umpires/web'

/**
 * A drag list that scrolls with its page, as draft setup's Team order and
 * the umpire division priorities do (E7, E10): a swipe on a row scrolls the
 * page, a long press or the grip lifts the row, the page stands still while
 * it is held, and scrolls slowly under it at or past the page's top or
 * bottom edge, the lifted row staying under the finger. Each step's drop is
 * read back from the database.
 */
export interface EdgeList {
  /** What the steps call the rows: "team", "division". */
  noun: string
  /** The ids in their saved order. */
  saved: () => Promise<string[]>
  /** The row of the item at `index`, as the web draws it. */
  rowCss: (index: number) => string
  /** The `testID` of the row of item `id` on the phone. */
  rowId: (id: string) => string
  /** What a screen reader calls the grip of item `id`'s row. */
  gripLabel: (id: string) => string
  /**
   * The page's scroll element on the web, found from the list by a script
   * run on the page (no `?.` or `??`), which leaves it in `page`.
   */
  pageScript: string
  /** The page's own `testID` on the phone, when it has one. */
  pageId?: string
  /** Whether a finger can go past the page's edges, inside the window. */
  past: { top: boolean; bottom: boolean }
  /**
   * For a list whose drop changes only a working order, what saves it and
   * takes the list back to its reordering, after each drop.
   */
  commit?: {
    web: (web: WebSession) => Promise<void>
    phone: (m: Phone) => Promise<void>
  }
}

export type Phone = Awaited<ReturnType<HarnessContext['attach']>>

/**
 * The space between two neighbouring rows, as laid out at rest. Measured, not
 * assumed: the roster drag engine places its drop zones for a 16 dp gap, which
 * gapless lists such as the team-order table do not have (tracked in #686).
 */
function rowGap(rows: Array<{ y: number; height: number }>): number {
  return Math.max(0, rows[1].y - (rows[0].y + rows[0].height))
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

const centre = (b: Box): { x: number; y: number } => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2
})

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** `list` with the item at `from` put at insertion point `to`. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice()
  const [item] = next.splice(from, 1)
  next.splice(Math.max(0, to > from ? to - 1 : to), 0, item)
  return next
}

// ----------------------------------------------------------------- the web

interface PageState {
  scrollTop: number
  max: number
  page: Box
  rows: Box[]
  card: Box | null
}

/** The page's scroll, its box, every row's box and the lifted card's. */
async function state(
  web: Web,
  list: EdgeList,
  count: number
): Promise<PageState> {
  const read = await script(
    web,
    `${list.pageScript}
    const box = n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
    const rows = ${literal(Array.from({ length: count }, (_, i) => list.rowCss(i)))}.map(css => box(document.querySelector(css)))
    const card = document.querySelector('[data-testid="Roster dragged card"]')
    return JSON.stringify({
      scrollTop: page.scrollTop,
      max: page.scrollHeight - page.clientHeight,
      page: box(page),
      rows: rows,
      card: card === null ? null : box(card)
    })`
  )
  return JSON.parse(read) as PageState
}

async function scrollPageTo(
  web: Web,
  list: EdgeList,
  top: number
): Promise<void> {
  await script(
    web,
    `${list.pageScript}
    page.scrollTop = Math.max(0, Math.min(${Math.round(top)}, page.scrollHeight - page.clientHeight))
    return 'ok'`
  )
  await sleep(300)
}

/**
 * Scrolls the page so the list's first row stands just inside its top
 * (`start`), or its last row just inside its bottom (`end`).
 */
async function showList(
  web: Web,
  list: EdgeList,
  count: number,
  end: 'start' | 'end'
): Promise<void> {
  const s = await state(web, list, count)
  const top =
    end === 'start'
      ? s.scrollTop + s.rows[0].y - s.page.y - 8
      : s.scrollTop +
        s.rows[count - 1].y +
        s.rows[count - 1].height -
        (s.page.y + s.page.height) +
        8
  await scrollPageTo(web, list, top)
}

/** Waits, up to 15 s, for the saved order to differ from `was`, and reads it. */
async function changedFrom(list: EdgeList, was: string[]): Promise<string[]> {
  const end = Date.now() + 15000
  for (;;) {
    const now = await list.saved()
    if (JSON.stringify(now) !== JSON.stringify(was) || Date.now() > end)
      return now
    await sleep(250)
  }
}

/** Waits until the saved order is `want`. */
async function savedAs(
  list: EdgeList,
  want: string[],
  what: string
): Promise<void> {
  const end = Date.now() + 15000
  let last: string[] = []
  for (;;) {
    last = await list.saved()
    if (JSON.stringify(last) === JSON.stringify(want)) return
    if (Date.now() > end)
      expect(last, `${what}: the saved order`).deep.equals(want)
    await sleep(250)
  }
}

/**
 * E7's and E10's steps on the web, at phone width with touch, reading the
 * page's `scrollTop` around each. `ids` are the items in their saved order,
 * at least twelve.
 */
export async function webEdgeSteps(
  ctx: HarnessContext,
  web: WebSession,
  list: EdgeList,
  ids: string[]
): Promise<void> {
  const n = ids.length
  const { m } = web
  const touch = { pointerType: 'touch' }
  const down = async (at: { x: number; y: number }): Promise<void> => {
    await m.pointerDown({ x: Math.round(at.x), y: Math.round(at.y), ...touch })
  }
  const move = async (
    at: { x: number; y: number },
    steps = 4
  ): Promise<void> => {
    await m.pointerMove({
      x: Math.round(at.x),
      y: Math.round(at.y),
      steps,
      ...touch
    })
  }
  const up = async (): Promise<void> => {
    await m.pointerUp(touch)
  }
  const lifted = async (): Promise<void> => {
    await until(
      web,
      () =>
        document.querySelector('[data-testid="Roster dragged card"]') !== null
    )
  }
  const settled = async (): Promise<void> => {
    await until(
      web,
      () =>
        document.querySelector('[data-testid="Roster dragged card"]') === null
    )
    await sleep(300)
  }
  // The name's side of a row: right of its grip, clear of its controls.
  const body = (b: Box): { x: number; y: number } => ({
    x: b.x + Math.min(120, b.width / 3),
    y: b.y + b.height / 2
  })
  let order = ids.slice()
  await savedAs(list, order, 'at the start')
  await showList(web, list, n, 'start')
  const start = await state(web, list, n)
  expect(start.max, `the page is long enough to scroll`).greaterThan(100)

  // 1: a swipe that starts on a name scrolls the page, and moves nothing.
  // A finger's swipe: eight moves of 20 px a frame apart, well inside the
  // long press, as a touch screen reports one. Two jumps of 80 px sent
  // back to back with the lift straight after were often over before the
  // browser began its scroll, and left the page where it was.
  await sleep(500)
  const swipeFrom = body(start.rows[2])
  await down(swipeFrom)
  for (let i = 1; i <= 8; i++) {
    await move({ x: swipeFrom.x, y: swipeFrom.y - 20 * i }, 1)
    await sleep(16)
  }
  await up()
  await sleep(700)
  const swiped = await state(web, list, n)
  await ctx.checkpoint(
    'swipe-scrolls',
    {
      readBack: async () => {
        expect(swiped.scrollTop, 'the swipe scrolled the page').greaterThan(40)
        await savedAs(list, order, 'after the swipe')
      }
    },
    m
  )
  await showList(web, list, n, 'start')

  // 2: a long press lifts the third row; held, the page stays still; the
  // drop two rows down saves it there.
  let at = await state(web, list, n)
  const third = body(at.rows[2])
  await down(third)
  await lifted()
  const held = await state(web, list, n)
  // In the engine's frozen geometry the rows below the lifted one have
  // closed its place: its height and the gap between rows (a card gap, or
  // none for rows in one card), as the list draws them.
  const shift = at.rows[2].height + rowGap(at.rows)
  const fifth = at.rows[4]
  const target = { x: third.x, y: fifth.y - shift + fifth.height * 0.75 }
  await move({ x: third.x, y: third.y + 20 }, 2)
  await move(target, 6)
  await sleep(400)
  const hovering = await state(web, list, n)
  await up()
  await settled()
  if (list.commit != null) await list.commit.web(web)
  order = moved(order, 2, 5)
  await ctx.checkpoint(
    'long-press-lifts-and-drops',
    {
      readBack: async () => {
        expect(held.card, 'the held row is lifted').not.equals(null)
        expect(held.scrollTop, 'the page still under the hold').equals(
          at.scrollTop
        )
        expect(hovering.scrollTop, 'the page still under the drag').equals(
          at.scrollTop
        )
        await savedAs(list, order, 'the drop two rows down')
      }
    },
    m
  )

  // 3: the grip lifts a row as the touch lands: a move straight after it
  // drags the row, where on the body it would scroll the page.
  await showList(web, list, n, 'start')
  at = await state(web, list, n)
  const grip = await script(
    web,
    `const row = document.querySelector(${literal(list.rowCss(0))})
    const g = row.querySelector('[data-roster-grip]').getBoundingClientRect()
    return JSON.stringify({ x: g.x + g.width / 2, y: g.y + g.height / 2 })`
  )
  const from = JSON.parse(grip) as { x: number; y: number }
  const second = at.rows[1]
  await down(from)
  await move(
    {
      x: from.x,
      y: second.y - (at.rows[0].height + rowGap(at.rows)) + second.height * 0.75
    },
    4
  )
  const gripHeld = await state(web, list, n)
  await up()
  await settled()
  if (list.commit != null) await list.commit.web(web)
  order = moved(order, 0, 2)
  await ctx.checkpoint(
    'grip-lifts-at-once',
    {
      readBack: async () => {
        expect(gripHeld.card, 'the grip lifted the row').not.equals(null)
        expect(gripHeld.scrollTop, 'the page still').equals(at.scrollTop)
        await savedAs(list, order, 'the grip drop')
      }
    },
    m
  )

  // 4: held more than 12 px inside the bottom edge the page stays still; in
  // the 12 px band it scrolls slowly, and past the edge faster; the lifted
  // row stays under the finger, and drops at a row the page brought into
  // view.
  // Every line, written as it is added, so a failed check leaves them.
  const lines: string[] = []
  const logged = (line: string): void => {
    lines.push(line)
    writeFileSync(
      ctx.artifact(`${list.noun}-edge-scroll-web.log`),
      lines.join('\n') + '\n'
    )
  }
  const toEdge = async (
    edge: 'bottom' | 'top'
  ): Promise<{ index: number; reached: number }> => {
    at = await state(web, list, n)
    const page = at.page
    const inView = at.rows
      .map((r, i) => ({ r, i }))
      .filter(
        ({ r }) => r.y >= page.y && r.y + r.height <= page.y + page.height
      )
      .map(({ i }) => i)
    const pick = inView[Math.floor(inView.length / 2)]
    const grabbed = order[pick]
    const p = body(at.rows[pick])
    const sign = edge === 'bottom' ? 1 : -1
    const edgeY = edge === 'bottom' ? page.y + page.height : page.y
    await down(p)
    await lifted()
    const readAt = async (
      y: number,
      ms: number,
      what: string
    ): Promise<number> => {
      await move({ x: p.x, y }, 3)
      const a = await state(web, list, n)
      const t0 = Date.now()
      await sleep(ms)
      const b = await state(web, list, n)
      const rate = ((b.scrollTop - a.scrollTop) * 1000) / (Date.now() - t0)
      const card = b.card
      const under =
        card != null && y >= card.y - 2 && y <= card.y + card.height + 2
      const inner = await script(web, 'return String(window.innerHeight)')
      logged(
        `${edge} ${what}: finger ${Math.round(y - edgeY)} px from the edge, ${rate.toFixed(1)} px/s (scrollTop ${Math.round(a.scrollTop)}→${Math.round(b.scrollTop)} of ${Math.round(b.max)}), page ${Math.round(b.page.y)}–${Math.round(b.page.y + b.page.height)} in a window ${inner} tall, card ${card == null ? 'none' : `${Math.round(card.y)}–${Math.round(card.y + card.height)}`}${under ? ' under the finger' : ''}`
      )
      expect(under, `${edge} ${what}: the lifted row under the finger`).equals(
        true
      )
      return rate
    }
    const past = edge === 'bottom' ? list.past.bottom : list.past.top
    const inside = await readAt(edgeY - sign * 60, 1000, 'inside')
    // With no going past the edge, longer in the band: two rows' worth.
    const band = await readAt(edgeY - sign * 6, past ? 1500 : 4000, 'band')
    const pastEdge = past
      ? await readAt(edgeY + sign * 30, 1000, 'past')
      : undefined
    // Onto the row the glide brought furthest into view, and dropped there:
    // at the window's edge the finger can be over what follows the list, a
    // tab bar's room or a heading, where nothing takes a drop.
    const glided = await state(web, list, n)
    const whole = glided.rows
      .map((r, i) => ({ r, i }))
      .filter(
        ({ r, i }) =>
          order[i] !== grabbed &&
          r.y >= page.y + 20 &&
          r.y + r.height <= page.y + page.height - 20
      )
    const onto = edge === 'bottom' ? whole[whole.length - 1].r : whole[0].r
    await move(
      { x: p.x, y: onto.y + onto.height * (edge === 'bottom' ? 0.75 : 0.25) },
      4
    )
    await sleep(400)
    await up()
    await settled()
    const shownOrder = await script(
      web,
      `return ${literal(Array.from({ length: n }, (_, i) => list.rowCss(i)))}.map(css => { const r = document.querySelector(css); return r === null ? '?' : r.innerText.split('\\n').filter(l => l.trim() !== '' && l.trim() !== '≡')[0] }).join(', ')`
    )
    logged(`${edge}: the page reads, before saving: ${shownOrder}`)
    if (list.commit != null) await list.commit.web(web)
    // The drop moves the row: wait for the saved order to change.
    const saved = await changedFrom(list, order)
    const index = saved.indexOf(grabbed)
    const reached =
      edge === 'bottom' ? Math.max(...inView) : Math.min(...inView)
    logged(
      `${edge}: ${list.noun} ${pick + 1} dropped at ${index + 1}; ${edge === 'bottom' ? 'last' : 'first'} in view at the lift ${reached + 1}`
    )
    expect(Math.abs(inside), `${edge}: still more than 12 px inside`).lessThan(
      3
    )
    expect(sign * band, `${edge}: slow in the band`).within(15, 70)
    if (pastEdge != null) {
      expect(sign * pastEdge, `${edge}: faster past the edge`).greaterThan(
        sign * band
      )
      expect(sign * pastEdge, `${edge}: at most 150 px/s`).lessThan(190)
    }
    order = saved
    return { index, reached }
  }
  await showList(web, list, n, 'start')
  const bottom = await toEdge('bottom')
  await showList(web, list, n, 'end')
  const top = await toEdge('top')
  await ctx.checkpoint(
    'edge-scrolls',
    {
      readBack: async () => {
        expect(bottom.index, 'dropped below what was in view').greaterThan(
          bottom.reached
        )
        expect(top.index, 'dropped above what was in view').lessThan(
          top.reached
        )
        expect(await list.saved(), 'every drop saved').to.have.members(ids)
      }
    },
    m
  )
}

// --------------------------------------------------------------- the phone

interface Shown {
  rows: Array<{ id: string; box: Box }>
  page: Box
  /** The top of what floats over the page's foot (tab bar, search dock), when anything does. */
  floor?: number
  /** The whole screen: the hierarchy's root. */
  screen: Box
}

async function shown(m: Phone, list: EdgeList, ids: string[]): Promise<Shown> {
  const nodes = flatten((await m.hierarchy()) as HierarchyNode)
  const rows = ids
    .map(id => ({
      id,
      node: nodes.find(
        node =>
          node.id?.endsWith(list.rowId(id)) === true &&
          node.bounds != null &&
          node.bounds.height > 0
      )
    }))
    .filter(row => row.node != null)
    .map(row => ({ id: row.id, box: row.node!.bounds! }))
  const pageNode =
    list.pageId == null
      ? undefined
      : nodes.find(node => node.id?.endsWith(list.pageId!) === true)
  // The largest node: the first can be a sliver such as the status bar,
  // where a stroke would pull the notification shade down.
  const screen = nodes
    .map(node => node.bounds)
    .filter((b): b is Box => b != null)
    .reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
  const page = pageNode?.bounds ?? screen
  // What floats over the page's foot and takes a press there: the tab bar,
  // and a docked search field above it (draft setup's `search-dock`).
  const floats = nodes
    .filter(
      node =>
        (node.id?.endsWith('tab-bar-capsule') === true ||
          node.id?.endsWith('search-dock') === true) &&
        node.bounds != null &&
        node.bounds.height > 0
    )
    .map(node => node.bounds!.y)
  const floor = floats.length > 0 ? Math.min(...floats) : undefined
  return { rows, page, screen, floor }
}

/** The rows wholly inside the page, top to bottom. */
function inPage(s: Shown): Array<{ id: string; box: Box }> {
  return s.rows
    .filter(
      r =>
        r.box.y >= s.page.y &&
        r.box.y + r.box.height <= s.page.y + s.page.height
    )
    .sort((a, b) => a.box.y - b.box.y)
}

/**
 * The path `dragPath` draws through `points` at 1 px/ms, a point's `pause`
 * drawn as the finger sweeping 125 px sideways and back, 250 ms a sweep, for
 * as long: the height the edge speed reads stays put, and the stroke stays a
 * few dozen points. Mason's request for one stroke times out at about
 * 6.5 s (hold included), so a stroke stays near 4.5.
 */
function heldStroke(points: Array<{ x: number; y: number; pause?: number }>): {
  path: Array<{ x: number; y: number }>
  duration: number
} {
  const speed = 1
  let length = 0
  const path: Array<{ x: number; y: number }> = []
  for (const [i, p] of points.entries()) {
    if (i > 0)
      length += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y)
    path.push(p)
    const pause = p.pause ?? 0
    const sweeps = Math.round((pause * speed) / 250)
    for (let t = 0; t < sweeps; t++) {
      path.push({ x: p.x + 125, y: p.y }, { x: p.x, y: p.y })
      length += 250
    }
  }
  return { path, duration: Math.round(length / speed) }
}

const point = (p: { x: number; y: number }): string =>
  `${Math.round(p.x)}, ${Math.round(p.y)}`

/**
 * E7's and E10's steps on the phone app, its screen recorded by Mason around
 * them. Each gesture is one Mason stroke, so the page's stillness and scroll
 * are read from where each drop lands and where the rows stand after it.
 */
export async function phoneEdgeSteps(
  ctx: HarnessContext,
  m: Phone,
  list: EdgeList,
  ids: string[],
  recording: string
): Promise<void> {
  let order = ids.slice()
  await savedAs(list, order, 'at the start')
  const lines: string[] = []
  const rowOf = (s: Shown, id: string): Box => {
    const row = s.rows.find(r => r.id === id)
    if (row == null) throw new Error(`No ${list.noun} row ${id} on screen`)
    return row.box
  }
  /** A slow stroke of the page by `dy` (up when positive): it stops with the finger. */
  const drag = async (s: Shown, dy: number): Promise<void> => {
    const x = s.page.x + s.page.width * 0.85
    // Clear of what floats over the page's foot (a search field, the tab
    // bar), which a stroke started on would not scroll the page.
    const reach = s.page.height * 0.4
    const by = Math.max(-reach, Math.min(reach, dy))
    const from =
      by > 0 ? s.page.y + s.page.height * 0.6 : s.page.y + s.page.height * 0.2
    // Both ends on the screen: a page taller than it starts above its top.
    const lo = s.screen.y + s.screen.height * 0.12
    const hi = s.screen.y + s.screen.height * 0.85
    const on = (y: number): number => Math.max(lo, Math.min(hi, y))
    await m.swipe({
      start: point({ x, y: on(from) }),
      end: point({ x, y: on(from - by) }),
      duration: 1500
    })
    await sleep(700)
  }
  const tallest = new Map<string, number>()
  /**
   * Scrolls until the row of `id` stands whole near the page's top (`top`)
   * or bottom (`bottom`), searching towards it when it is not shown. A row
   * partly past the page's edge is reported cut off there, its centre no
   * longer its grip's, so its place is worked out from its whole height: the
   * tallest it has been seen, as rows of one list can differ.
   */
  const bring = async (id: string, where: 'top' | 'bottom'): Promise<void> => {
    for (let i = 0; i < 12; i++) {
      const s = await shown(m, list, order)
      for (const r of s.rows)
        tallest.set(r.id, Math.max(r.box.height, tallest.get(r.id) ?? 0))
      const row = s.rows.find(r => r.id === id)
      if (row == null) {
        // Towards it: up the page when a row shown comes after it.
        const after = s.rows.some(r => order.indexOf(r.id) > order.indexOf(id))
        await drag(s, (after ? -1 : 1) * s.page.height * 0.4)
        continue
      }
      const whole = tallest.get(id)!
      // How far the whole row stands inside the edge: negative, cut off.
      const inside =
        where === 'top'
          ? row.box.y + row.box.height - whole - s.page.y
          : s.page.y + s.page.height - row.box.y - whole
      if (inside >= 0 && inside < whole * 0.9) return
      await drag(s, (where === 'top' ? 1 : -1) * (inside - whole * 0.5))
    }
    throw new Error(`Could not bring ${list.noun} ${id} to the ${where}`)
  }
  /**
   * The box of the row of `id` with the page scrolled as far as it goes
   * towards `end`: strokes until the row stops moving.
   */
  const atEnd = async (id: string, end: 'top' | 'bottom'): Promise<Box> => {
    let was: Box | undefined
    for (let i = 0; i < 12; i++) {
      const s = await shown(m, list, order)
      const now = s.rows.find(r => r.id === id)?.box
      if (now != null && was != null && Math.abs(now.y - was.y) < 2) return now
      was = now
      await drag(s, (end === 'bottom' ? 1 : -1) * s.page.height * 0.4)
    }
    throw new Error(`The page did not come to its ${end}`)
  }
  const body = (b: Box): { x: number; y: number } => ({
    x: b.x + Math.min(b.width / 3, b.width / 2 - 10),
    y: b.y + b.height / 2
  })
  const commit = async (): Promise<void> => {
    if (list.commit != null) await list.commit.phone(m)
  }
  const log = (): void => {
    writeFileSync(
      ctx.artifact(`${list.noun}-edge-scroll-android.log`),
      lines.join('\n') + '\n'
    )
  }
  await recordScreen(m, ctx.runDir, recording, async () => {
    await bring(order[0], 'top')
    // 1: a swipe that starts on a name scrolls the page; nothing moves.
    let before = await shown(m, list, order)
    const from = body(rowOf(before, order[2]))
    await m.swipe({
      start: point(from),
      end: point({
        x: from.x,
        y: Math.max(
          before.screen.y + before.screen.height * 0.12,
          from.y - before.page.height * 0.35
        )
      }),
      duration: 400
    })
    await sleep(1000)
    let after = await shown(m, list, order)
    const yOf = (s: Shown, id: string): number =>
      s.rows.find(r => r.id === id)?.box.y ?? -Infinity
    lines.push(
      `swipe: row 3 from ${yOf(before, order[2])} to ${yOf(after, order[2])}`
    )
    expect(yOf(after, order[2]), 'the swipe scrolled the page').lessThan(
      yOf(before, order[2]) - 40
    )
    await savedAs(list, order, 'after the swipe')

    // 2: a long press lifts the third row; dropped two rows down, it saves
    // there, and the page did not move.
    await bring(order[0], 'top')
    before = await shown(m, list, order)
    const liftedRow = rowOf(before, order[2])
    const lift = body(liftedRow)
    const fifth = rowOf(before, order[4])
    // The rows below a lifted one close its place: its height and the gap
    // between rows, as the list draws them (a card gap, or none for rows in
    // one card), so the finger ends 0.75 down the fifth row's closed-up place.
    const gap = rowGap([liftedRow, rowOf(before, order[3])])
    await m.dragPath({
      points: [
        point(lift),
        point({ x: lift.x, y: lift.y + 20 }),
        point({
          x: lift.x,
          y: fifth.y - liftedRow.height - gap + fifth.height * 0.75
        })
      ],
      holdDuration: 900,
      duration: 1400
    })
    await sleep(1000)
    after = await shown(m, list, order)
    lines.push(
      `long press: row 1 at ${yOf(before, order[0])}, after the drop ${yOf(after, order[0])}`
    )
    expect(
      Math.abs(yOf(after, order[0]) - yOf(before, order[0])),
      'the page stood still under the held row'
    ).lessThan(4)
    await commit()
    order = moved(order, 2, 5)
    await savedAs(list, order, 'the drop two rows down')

    // 3: the grip lifts the first row at once: a short press then a move
    // drags it below the second. It starts with that row half past the page's
    // top, where a press on what shows of it can miss the grip: `bring` must
    // first show it whole.
    before = await shown(m, list, order)
    const cut = rowOf(before, order[0])
    await drag(before, cut.y + cut.height / 2 - before.page.y)
    after = await shown(m, list, order)
    const left = after.rows.find(r => r.id === order[0])?.box
    lines.push(
      `grip: row 1 cut to ${left?.height ?? 0} of ${cut.height} at the page's top`
    )
    expect(left?.height ?? 0, 'row 1 cut off').lessThan(cut.height * 0.8)
    await bring(order[0], 'top')
    before = await shown(m, list, order)
    const first = rowOf(before, order[0])
    const second = rowOf(before, order[1])
    const grip = await gripOf(m, list.gripLabel(order[0]), first)
    // The second row closes up into the first's place (its height and the
    // gap between rows, as drawn), so the finger ends a quarter row below
    // the grip: past the 6 dp a lifted row must travel to count as dragged,
    // even where the rows sit in one card with no gap between them.
    await m.dragPath({
      points: [
        point(grip),
        point({
          x: grip.x,
          y:
            second.y -
            first.height -
            rowGap([first, second]) +
            second.height * 0.75
        })
      ],
      holdDuration: 80,
      duration: 700
    })
    await sleep(1000)
    await commit()
    order = moved(order, 0, 2)
    await savedAs(list, order, 'the grip drop')

    // 4: held a row's height inside the page's edge, then in its 12 px band,
    // then past it where the window allows, and dropped back inside the
    // band: the row lands below (or above) every row that was in view at
    // the lift. One stroke cannot read where the glide left the page, so the
    // drop must hold for any glide from none to the most the hold gives:
    // the finger lets go 0.6 of a row inside the edge, where it stays over
    // the list for that whole range. Below the lifted row the rows close up
    // by its height and the card gap, so with no glide at all the finger is
    // already past the row partly hidden at the lift; each row of glide
    // carries it one row further. The list is long enough (the spec's
    // seeding) that the most glide still leaves the finger on a row.
    const edge = async (side: 'bottom' | 'top'): Promise<void> => {
      const s = await shown(m, list, order)
      const visible = inPage(s)
      // The row nearest the edge whose centre a finger can press: clear of
      // the glass header and of the floating tab bar, which would take the
      // press. The stroke's way to the edge stays short, and the hold long.
      const pressable = visible.filter(r => {
        const y = r.box.y + r.box.height / 2
        return (
          y > s.screen.y + s.screen.height * 0.13 + 20 &&
          y < (s.floor ?? s.screen.y + s.screen.height * 0.8) - 40
        )
      })
      const among = pressable.length > 0 ? pressable : visible
      const pick =
        side === 'bottom'
          ? among[among.length - 1].id === visible[visible.length - 1].id
            ? among[Math.max(0, among.length - 2)]
            : among[among.length - 1]
          : among[0].id === visible[0].id
            ? among[Math.min(among.length - 1, 1)]
            : among[0]
      const reached =
        side === 'bottom'
          ? order.indexOf(visible[visible.length - 1].id)
          : order.indexOf(visible[0].id)
      const p = body(pick.box)
      const sign = side === 'bottom' ? 1 : -1
      const edgeY = side === 'bottom' ? s.page.y + s.page.height : s.page.y
      const rowH = pick.box.height
      // Past the edge only where the screen goes on beyond it: a page that
      // runs to the screen's foot has nowhere past it to hold a finger.
      const room =
        side === 'bottom'
          ? s.screen.y + s.screen.height - edgeY
          : edgeY - s.screen.y
      const past =
        (side === 'bottom' ? list.past.bottom : list.past.top) &&
        room > rowH * 0.5 + 4
      if (!past) lines.push(`${side}: no room past the page's edge on screen`)
      const dropY = edgeY - sign * rowH * 0.6
      const inside = { x: p.x, y: edgeY - sign * rowH, pause: 250 }
      // The glide under a finger held 3 px inside the screen's edge runs
      // from 38 dp/s, where the page reaches that edge, to about four times
      // that where the page stops short of it (a phone's gesture bar), so
      // the hold is sized to the window each end leaves the drop: towards
      // the end the finger lets go well inside the list, and only a long
      // glide carries it off the last row (2.5 s); towards the start it
      // must glide more than a row before the drop lands above the view
      // (3.5 s). Past the edge, faster, for less. The stroke, hold included,
      // stays under Mason's 6.5 s.
      const hold = past ? 1000 : side === 'bottom' ? 2500 : 3500
      const band = { x: p.x, y: edgeY - sign * 3, pause: hold }
      const beyond = { x: p.x, y: edgeY + sign * rowH * 0.5, pause: 750 }
      const drawn = heldStroke([
        { x: p.x, y: p.y },
        inside,
        band,
        ...(past ? [beyond, { ...band, pause: 200 }] : []),
        { x: p.x, y: dropY, pause: 250 }
      ])
      await m.dragPath({
        points: drawn.path.map(point),
        holdDuration: 900,
        duration: drawn.duration
      })
      await sleep(1000)
      after = await shown(m, list, order)
      await commit()
      const saved = await changedFrom(list, order)
      const index = saved.indexOf(pick.id)
      // How far the page glided, from a row on screen at the lift and
      // after it whose place the drop did not change.
      const glided = s.rows
        .filter(r => r.id !== pick.id)
        .map(r => {
          const now = after.rows.find(a => a.id === r.id)?.box.y
          const same = saved.indexOf(r.id) === order.indexOf(r.id)
          return now == null || !same ? undefined : r.box.y - now
        })
        .find(dy => dy != null)
      lines.push(
        `${side}: held at ${Math.round(edgeY - sign * 3)} for ${band.pause} ms, let go at ${Math.round(dropY)} (stroke ${drawn.duration + 900} ms); the page glided ${glided == null ? 'by an unread amount' : `${Math.round(sign * glided)} px`}`,
        `${side}: ${list.noun} ${order.indexOf(pick.id) + 1} dropped at ${index + 1}; ${side === 'bottom' ? 'last' : 'first'} in view at the lift ${reached + 1}`
      )
      if (side === 'bottom')
        expect(index, 'dropped below what was in view').greaterThan(reached)
      else expect(index, 'dropped above what was in view').lessThan(reached)
      order = saved
    }
    await bring(order[0], 'top')
    await edge('bottom')
    await atEnd(order[order.length - 1], 'bottom')
    await edge('top')
  }).finally(log)
  await ctx.checkpoint(
    'edge-scrolls',
    {
      readBack: async () => {
        expect(await list.saved(), 'every drop saved').to.have.members(ids)
      }
    },
    m
  )
}

/** The centre of the grip a screen reader calls `name`. */
/**
 * The grip called `name`, or, where the row reads as one element and the
 * grip has no node of its own (Android folds it into the row's label), the
 * bars at the row's left: about 26 dp in, 6% of a phone-wide row.
 */
async function gripOf(
  m: Phone,
  name: string,
  row: Box
): Promise<{ x: number; y: number }> {
  const node = flatten((await m.hierarchy()) as HierarchyNode).find(
    n => label(n) === name && n.bounds != null && n.bounds.height > 0
  )
  if (node?.bounds != null) return centre(node.bounds)
  return { x: row.x + row.width * 0.06, y: row.y + row.height / 2 }
}
