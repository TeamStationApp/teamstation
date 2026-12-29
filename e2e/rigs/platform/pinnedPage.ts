import { writeFileSync } from 'node:fs'

import { PNG } from 'pngjs'

import {
  boundsOf,
  flat,
  headerBottom,
  type Node,
  phoneScreen,
  settle,
  tabBarTop
} from './existingPlayerNative'

/**
 * A scrolled page put on the same pixel on every run, for its golden.
 *
 * `scroll` and `scrollUntilVisible` stop wherever their fling ends, and a
 * phone's tree is not always fine enough to say where that is: an iPhone's
 * bounds are whole points, rounded down, and a point is three pixels. So the
 * page is placed by the tree first, and then, where the picture is finer than
 * the tree, by the picture.
 */

type Bounds = NonNullable<Node['bounds']>

/** Drags by the tree to bring the anchor near its place. */
const TREE_DRAGS = 6
/**
 * Tries by the picture before the page is given up. About one in three ends
 * on the place, so they practically never all miss.
 */
const PICTURE_MOVES = 48
/** Drags in a row that end whole points off, before the page is given up. */
const STUCK_DRAGS = 3
/**
 * The shortest drag, as a part of the screen's height: one of a few points is
 * a tap on what is under the finger.
 */
const RUN = 0.07
/**
 * How far short of its place the page is brought, in shortest drags, and how
 * far from there it may be: never so near that the last drag is a short one.
 */
const SHORT = { by: 1.3, within: 0.25 }
/**
 * Milliseconds a drag takes: `near` for each unit, `exact` for each point. An
 * iPhone's page starts to move at the first step of the finger past ten
 * points, so a quick drag loses a part of a point more, and a slow one a pixel
 * or none. An Android phone's loses a few pixels more or fewer each time.
 */
const PACE = { near: 4, exact: 60 }
/**
 * How far one drag's loss may be from another's, as a part of the screen's
 * width: 3.9 units on an iPhone, where they were measured from 8 to 11.
 */
const UNEVEN = 0.01
/**
 * How long a flick takes: Mason rests the finger before it lifts from 500 ms
 * up, and then nothing flings.
 */
const FLICK_MS = 200
/** Pictures taken of a page that will not stand still. */
const STILL_PICTURES = 6
/** How far inside a box its own edge may be drawn, in the tree's units. */
const EDGE = 2
/** How far apart one colour of two pixels is, for them to be two colours. */
const DIFFERENT = 40

/**
 * The tree's units in a point, to the nearest whole one: an iPhone's tree
 * counts in points, and an Android phone's in pixels. A phone is about 400
 * points wide.
 */
const inPoint = ({ width }: { width: number }): number =>
  Math.max(1, Math.round(width / 400))

/** What `pinToPixel` fails with where a page cannot be put in its place. */
export class OutOfPlace extends Error {}

export interface PixelPlace {
  /**
   * What the header's nodes read; the lowest in the top third counts. The
   * anchor has to be clear of it.
   */
  header: string[]
  /**
   * How far down the screen the anchor's text or icon starts, in the tree's
   * units. It is not counted from the header: a pinned header's own bounds
   * are rounded too, and its bottom comes a unit lower on some reads.
   */
  drawnAt: number
}

/**
 * The first row of `image`, in pixels, where something is drawn inside
 * `box`: where a pixel leaves the colour the search starts on.
 * The box's edges are left out, since the tree rounds them and a border may
 * run along them. Undefined where the box is one flat colour.
 */
export function drawnTop(
  image: { width: number; height: number; data: Uint8Array },
  box: Bounds,
  scale: number
): number | undefined {
  const inset = Math.ceil(EDGE * scale)
  // A pill's round end shows the ground behind it, so only the middle half of
  // the box is looked at.
  const side = Math.max(inset, Math.round((box.width * scale) / 4))
  const x0 = Math.max(0, Math.round(box.x * scale) + side)
  const x1 = Math.min(
    image.width,
    Math.round((box.x + box.width) * scale) - side
  )
  const y0 = Math.max(0, Math.round(box.y * scale) + inset)
  const y1 = Math.min(
    image.height,
    Math.round((box.y + box.height) * scale) - inset
  )
  if (x1 <= x0 || y1 <= y0) return undefined
  const ground = (y0 * image.width + x0) * 4
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const at = (y * image.width + x) * 4
      for (let color = 0; color < 3; color++)
        if (
          Math.abs(image.data[at + color] - image.data[ground + color]) >
          DIFFERENT
        )
          return y
    }
  return undefined
}

interface Place {
  /** The anchor's box. */
  row: Bounds
  /** The tab bar's size: an iPhone's floating one is small or full. */
  bar: string
  /** The header's bottom, and the lowest a finger may go. */
  top: number
  foot: number
  screen: { width: number; height: number }
}

/** One page being put in its place: what is asked, and what drags taught. */
class PinnedPage {
  private readonly pattern: RegExp
  private readonly heads: RegExp[]
  /** What a drag loses before the page moves, until a drag has measured it. */
  private slop?: number
  /** Where the last drag to fall well short rested, and the slop it had. */
  private fell?: { row: number; slop: number }

  constructor(
    private readonly m: any,
    private readonly anchor: string,
    private readonly to: PixelPlace
  ) {
    this.pattern = new RegExp(`^(?:${anchor})$`, 's')
    this.heads = to.header.map(text => new RegExp(`^(?:${text})$`, 's'))
  }

  /** Where the anchor is, or undefined where the tree does not list it. */
  private async look(): Promise<Place | undefined> {
    const root = (await this.m.hierarchy()) as Node
    const nodes = flat(root)
    const row = boundsOf(nodes, this.pattern)
    if (row == null) return undefined
    const screen = phoneScreen(root)
    if (screen == null)
      throw new OutOfPlace(`No screen size to pin ${this.anchor} by`)
    const top = headerBottom(nodes, this.heads, screen)
    if (top === 0)
      throw new OutOfPlace(
        `No header (${this.to.header.join(', ')}) to pin ${this.anchor} under`
      )
    const foot = Math.min(tabBarTop(nodes), screen.height * 0.9)
    const tabs = boundsOf(nodes, /^Tab Bar$/)
    const bar = tabs == null ? 'none' : `${tabs.width} by ${tabs.height}`
    return { row, bar, top, foot, screen }
  }

  private async place(): Promise<Place> {
    const place = await this.look()
    if (place == null)
      throw new OutOfPlace(
        `No ${this.anchor} on screen to pin under the header`
      )
    return place
  }

  /**
   * Moves the page by `far` of the tree's units, up where it is positive, in
   * one drag: that far plus the slop. It rests before it lifts, so it does
   * not fling. Answers the length it dragged.
   */
  private async drag(place: Place, far: number, pace: number): Promise<number> {
    const { top, foot, screen } = place
    const slop = (this.slop ??= Math.round(screen.width * 0.025))
    const margin = Math.round(screen.height * 0.04)
    // Up from just above the tab bar, or down from just under the header.
    const from = Math.round(far > 0 ? foot - margin : top + margin)
    const to = Math.round(
      far > 0
        ? Math.max(top, from - far - slop)
        : Math.min(foot, from - far + slop)
    )
    const length = Math.abs(to - from)
    const x = Math.round(screen.width / 2)
    await this.m.swipe({
      startX: x,
      startY: from,
      endX: x,
      endY: to,
      duration: Math.max(1000, Math.round(length * pace))
    })
    await settle(this.m, 3000)
    return length
  }

  private run(screen: { height: number }): number {
    return Math.round(screen.height * RUN)
  }

  /**
   * The first drag of those that move the page by `far`: all of it, or where
   * that is too short for a drag, enough back up the page that neither it nor
   * the one that follows is.
   */
  private step({ screen }: Place, far: number): number {
    const run = this.run(screen)
    return Math.abs(far) >= run ? far : far - 2 * run
  }

  /** What a drag of `length` that moved the page by `moved` says of the slop. */
  private learn(place: Place, length: number, moved: number): void {
    const cap = Math.round(place.screen.height * 0.05)
    // Moved, but short: what it fell short by, in whole units, is the slop, and
    // the rest is a loss the picture is left to find. Not moved at all:
    // the slop is longer than that drag.
    if (moved > 0 && moved <= length)
      this.slop = Math.min(Math.floor(length - moved), cap)
    else if (moved <= 0) this.slop = Math.min(length + 1, cap)
  }

  /**
   * Whether the page's end stopped the drag that left it `short` units of its
   * place, on the picture's row `row`. The first drag to fall that short does
   * not show it, and teaches a longer slop. Where the longer drag after it
   * rests on the very same row, the end stopped both: what the first taught
   * is taken back, and the second teaches nothing.
   */
  private stopped(place: Place, short: number, row: number): boolean {
    const { fell, slop = 0 } = this
    this.fell = undefined
    if (short < place.screen.width * UNEVEN) return false
    if (fell?.row === row && fell.slop < slop) {
      this.slop = fell.slop
      return true
    }
    this.fell = { row, slop }
    return false
  }

  /**
   * Brings the anchor near its place by the tree, so that all of its box
   * shows. An iPhone's tree lists what is under the fold, so a page still at
   * its top is only ever dragged from there.
   */
  async near(): Promise<void> {
    if ((await this.look()) == null)
      await this.m.scrollUntilVisible({ element: { text: this.anchor } })
    await this.bring(({ row }) => ({
      far: row.y + row.height / 2 - this.to.drawnAt,
      within: row.height / 2
    }))
  }

  /**
   * Brings the page short of its place by the tree, by a little more than the
   * shortest drag. `inset` is how far inside the anchor's box it is drawn.
   */
  private async short(inset: number): Promise<void> {
    await this.bring(({ row, screen }) => {
      const run = this.run(screen)
      return {
        far: row.y + inset - (this.to.drawnAt + SHORT.by * run),
        within: SHORT.within * run
      }
    })
  }

  /** Drags until the page is `within` of where `aim` wants it. */
  private async bring(
    aim: (place: Place) => { far: number; within: number }
  ): Promise<void> {
    let place = await this.place()
    // The nearest it came: a drag back up the page may be the last one.
    let nearest = { off: Infinity, at: '' }
    for (let drag = 0; ; drag++) {
      const { row, top, foot } = place
      const { far, within } = aim(place)
      const off = Math.abs(far)
      const shows = row.y >= top && row.y + row.height <= foot
      if (off <= within && shows) return
      if (off < nearest.off) {
        const hidden = shows ? '' : `, not all of it between ${top} and ${foot}`
        nearest = { off, at: `${row.y}${hidden}` }
      }
      if (drag === TREE_DRAGS)
        throw new OutOfPlace(
          `${this.anchor} came no nearer than ${Math.round(nearest.off)} units to where ${drag} drags were to bring it: it was at ${nearest.at}`
        )
      await this.drag(place, this.step(place, Math.round(far)), PACE.near)
      place = await this.place()
    }
  }

  /**
   * The row the anchor is drawn from, once two pictures in a row agree. One
   * with nothing drawn in the anchor's box agrees with none: a page that
   * moved between the tree and the picture has left the box.
   */
  private async drawn(): Promise<{ place: Place; row: number; scale: number }> {
    let last: number | undefined
    let found = false
    for (let picture = 0; picture < STILL_PICTURES; picture++) {
      const place = await this.place()
      const image = PNG.sync.read(Buffer.from(await this.m.screenshot()))
      // By the heights: a phone's picture can be a pixel narrower than its
      // screen (1178 for 393 points of 3).
      const scale = Math.round(image.height / place.screen.height)
      const row = drawnTop(image, place.row, scale)
      if (row != null && row === last) return { place, row, scale }
      last = row
      found ||= row != null
    }
    if (!found)
      throw new OutOfPlace(
        `Nothing is drawn in ${this.anchor} to pin the page by`
      )
    throw new OutOfPlace(`The page would not stand still to pin ${this.anchor}`)
  }

  /**
   * A flick back up the page and one down it. They leave the page on any
   * pixel, and an iPhone's floating tab bar small. Answers the bar's size.
   */
  private async flick({ screen }: Place): Promise<string> {
    const x = Math.round(screen.width / 2)
    const low = Math.round(screen.height * 0.6)
    const high = Math.round(screen.height * 0.5)
    for (const [startY, endY] of [
      [high, low],
      [low, high]
    ]) {
      await this.m.swipe({
        startX: x,
        startY,
        endX: x,
        endY,
        duration: FLICK_MS
      })
      await settle(this.m, 3000)
    }
    return (await this.place()).bar
  }

  /**
   * Puts the anchor's drawing on its pixel, with the tab bar small. The last
   * move is always a slow drag down the page, the finger going up: one the
   * other way brings the floating tab bar back to its full size. Such a drag
   * falls short by a pixel or by none, and which one cannot be told before,
   * so each try starts on another fraction of a unit, and the picture and the
   * tree say when both are right.
   */
  async exactly(): Promise<void> {
    let now = await this.drawn()
    const inset = now.row / now.scale - now.place.row.y
    const left = (): number => now.row - Math.round(this.to.drawnAt * now.scale)
    // The pixels under a whole unit that a drag here is known to fall short by.
    const losses = new Set([0, 1])
    let stuck = 0
    // Where the last drag to the place ended: a try that is left out parks the
    // page short of it on purpose.
    let ended: string | undefined
    for (let move = 0; ; move++) {
      if (move === PICTURE_MOVES || stuck === STUCK_DRAGS)
        throw new OutOfPlace(
          ended == null
            ? `${this.anchor} was never dragged to its place in ${move} moves: none started on a fraction a drag reaches it from`
            : `${this.anchor} rests ${ended} after ${move} moves`
        )
      const small = await this.flick(now.place)
      await this.short(inset)
      const before = await this.drawn()
      now = before
      const units = Math.ceil(left() / now.scale)
      // Falls on the place only where the drag loses just this.
      if (!losses.has(units * now.scale - left())) continue
      const length = await this.drag(
        now.place,
        units,
        PACE.exact / inPoint(now.place.screen)
      )
      now = await this.drawn()
      if (left() === 0 && now.place.bar === small) return
      ended = `${left()} pixels from its place, the tab bar ${now.place.bar} where ${small} is wanted,`
      const moved = before.row - now.row
      if (!this.stopped(before.place, left() / now.scale, now.row))
        this.learn(before.place, length, moved / now.scale)
      const lost = (units * now.scale - moved) % now.scale
      losses.add((lost + now.scale) % now.scale)
      const point = now.scale * inPoint(now.place.screen)
      stuck = Math.abs(left()) < point ? 0 : stuck + 1
    }
  }
}

/**
 * Puts a scrolled page on the same pixel on every run, by the phone's own
 * picture: the text or icon of the node reading `anchor` (a whole-text
 * pattern, as `tap` takes it) starts `drawnAt` down the screen, clear of the
 * header. A page that cannot be put there is an `OutOfPlace` error that says
 * how far off it is.
 */
export async function pinToPixel(
  m: any,
  anchor: string,
  place: PixelPlace
): Promise<void> {
  const page = new PinnedPage(m, anchor, place)
  await page.near()
  await page.exactly()
}

/**
 * Keeps the phone's screen as it is now, as `<stem>.png` and `<stem>.json`:
 * the picture and the tree, as the harness keeps them of a scenario that
 * failed.
 */
export async function keepScreen(m: any, stem: string): Promise<void> {
  writeFileSync(`${stem}.png`, await m.screenshot())
  writeFileSync(`${stem}.json`, JSON.stringify(await m.hierarchy(), null, 2))
}

/**
 * A picture of a page that has to be in its place, and the steps after it.
 * `compare` runs only once `pin` has put the page there. Where `pin` fails
 * with `OutOfPlace`, no picture is compared: `keep` saves the page as it was
 * left, since the harness's own evidence is of the screen `rest` ends on, and
 * `rest` runs all the same, so the run still says whether what follows works.
 * It then fails with that error, and with the one `rest` failed with too, if
 * it did. A `keep` that fails is only logged. Any other error ends it at once.
 */
export async function pictureInPlace(steps: {
  pin: () => Promise<void>
  compare: () => Promise<void>
  /** Runs only where the page is out of its place. */
  keep: () => Promise<void>
  /** `placed` is false where the page may lie anywhere. */
  rest: (placed: boolean) => Promise<void>
}): Promise<void> {
  let astray: OutOfPlace | undefined
  try {
    await steps.pin()
  } catch (error) {
    if (!(error instanceof OutOfPlace)) throw error
    astray = error
  }
  if (astray == null) {
    await steps.compare()
    await steps.rest(true)
    return
  }
  try {
    await steps.keep()
  } catch (error) {
    console.error(`No evidence of the page out of place: ${String(error)}`)
  }
  try {
    await steps.rest(false)
  } catch (error) {
    const after = error instanceof Error ? error.message : String(error)
    throw new AggregateError(
      [astray, error],
      `${astray.message}. The steps after it failed too: ${after}`
    )
  }
  throw astray
}
