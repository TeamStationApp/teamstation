import { expect } from 'chai'
import { PNG } from 'pngjs'

/**
 * What the glass-growth scenarios read of a pinned pill band, or a sticky
 * section, and the header over it, on a page or a phone, and what they
 * expect of it: the header's glass grows 1:1 with the scroll from the
 * header's lower edge down to the band's lower edge over the last
 * band-height before the band pins (`glassGrowth` in
 * `src/app/components/pinnedHead.ts`), and the header hands its glass and
 * its lower line to the band's pane from a band-height before that, where
 * the pane lies exactly over the header (`glassCarried`).
 */

/**
 * Which kind of pinned bar a frame is read from: a `PillBand` (`pill-band`,
 * or the event's `event-pill-band`) and its pane, or a
 * `StickySectionLayout`'s section and its pane.
 */
export type GlassKind = 'band' | 'sticky'

export const GLASS_IDS: Record<GlassKind, { bands: string[]; pane: string }> = {
  band: { bands: ['pill-band', 'event-pill-band'], pane: 'pill-band-glass' },
  sticky: { bands: ['sticky-division-sections'], pane: 'sticky-section-glass' }
}

/** One frame, in the screen's units, top to bottom. */
export interface GlassFrame {
  /** The header's lower edge. */
  headerBottom: number
  /** The band's pane: from the top of the screen to how far it has grown. */
  paneTop: number
  paneBottom: number
  /** The pill band itself. */
  bandTop: number
  bandBottom: number
}

/** How many units a reading may be off: a browser's rounding, or iOS's. */
export const SLACK = 1.5

/**
 * The band's travel to the pin at rest, `pinAt`, as the growth is measured
 * against: how far below the header its top starts.
 */
export function pinAtOf(rest: GlassFrame): number {
  return Math.max(0, rest.bandTop - rest.headerBottom)
}

/** Where the pane's lower edge belongs in `frame`, for a band that starts `pinAt` below the header. */
export function expectedPaneBottom(frame: GlassFrame, pinAt: number): number {
  const band = frame.bandBottom - frame.bandTop
  const reach = Math.max(0, frame.bandTop - frame.headerBottom)
  const travel = Math.min(band, pinAt)
  const progress =
    travel <= 0 ? 0 : Math.min(1, Math.max(0, 1 - reach / travel))
  return frame.headerBottom + progress * band
}

/**
 * Whether the band carries the header's glass in `frame`: within two
 * travels of the pin (`glassCarried`), where the pane, at first the header's
 * height, lies over the header.
 */
export function carriedIn(frame: GlassFrame, pinAt: number): boolean {
  const band = frame.bandBottom - frame.bandTop
  const reach = Math.max(0, frame.bandTop - frame.headerBottom)
  const travel = Math.min(band, pinAt)
  return travel > 0 && reach < 2 * travel - SLACK
}

/**
 * Whether the pane may show in `frame`: within three travels of the pin.
 * Further out it is hidden and held still (`glassGrowth`), wherever it is.
 */
export function placedIn(frame: GlassFrame, pinAt: number): boolean {
  const band = frame.bandBottom - frame.bandTop
  const reach = Math.max(0, frame.bandTop - frame.headerBottom)
  return reach <= 3 * Math.min(band, pinAt) - SLACK
}

/** How far the pane has grown below the header, 0 to 1. */
export function grownOf(frame: GlassFrame): number {
  const band = frame.bandBottom - frame.bandTop
  return band <= 0
    ? 0
    : Math.max(0, Math.min(1, (frame.paneBottom - frame.headerBottom) / band))
}

/**
 * Checks one frame: the pane starts at the top of the screen, its lower edge
 * is where the scroll puts it, and it never leaves a gap under the header.
 * Further out than it may show, it is only held still: not checked.
 */
export function expectFrame(
  frame: GlassFrame,
  pinAt: number,
  what: string,
  slack = SLACK
): void {
  if (!placedIn(frame, pinAt)) return
  expect(Math.abs(frame.paneTop), `${what}: the pane starts at the top`).lte(
    slack
  )
  expect(
    frame.paneBottom,
    `${what}: the pane reaches the header’s lower edge`
  ).gte(frame.headerBottom - slack)
  expect(
    Math.abs(frame.paneBottom - expectedPaneBottom(frame, pinAt)),
    `${what}: the pane’s lower edge follows the scroll (${JSON.stringify(frame)})`
  ).lte(slack)
}

/** Whether the band is pinned under the header in this frame. */
export function pinned(frame: GlassFrame, slack = SLACK): boolean {
  return Math.abs(frame.bandTop - frame.headerBottom) <= slack
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}
export interface Node {
  id?: string
  text?: string
  accessibilityText?: string
  bounds?: Box
  children?: Node[]
}

/**
 * The frame in a phone's hierarchy: the header (`app-header`), and the
 * band on screen (`GLASS_IDS[kind]`) with its pane, the one inside the band
 * the screen shows. Until the header hands its glass over, the pane is
 * hidden by its opacity, and XCUITest leaves a view drawn at alpha 0 out of
 * the hierarchy: a band without its pane reads as not grown, a pane from
 * the top of the screen to the header's lower edge, so a band whose pane
 * should have grown still fails `expectFrame`.
 */
export function glassFrameOf(
  root: Node,
  screenHeight: number,
  kind: GlassKind = 'band'
): GlassFrame | undefined {
  const ids = GLASS_IDS[kind]
  const all: Array<{ node: Node; parent: Node | undefined }> = []
  const walk = (node: Node, parent: Node | undefined): void => {
    all.push({ node, parent })
    for (const child of node.children ?? []) walk(child, node)
  }
  walk(root, undefined)
  const header = all.find(row => row.node.id === 'app-header')?.node.bounds
  if (header == null) return undefined
  const onScreen = (box: Box | undefined): box is Box =>
    box != null && box.height > 0 && box.y < screenHeight && box.x >= 0
  const bands = all.filter(
    row => ids.bands.includes(row.node.id ?? '') && onScreen(row.node.bounds)
  )
  for (const { node: band } of bands) {
    const inside: Node[] = []
    const collect = (node: Node): void => {
      for (const child of node.children ?? []) {
        inside.push(child)
        collect(child)
      }
    }
    collect(band)
    if (band.bounds == null) continue
    const headerBottom = header.y + header.height
    const pane = inside.find(node => node.id === ids.pane)?.bounds ?? {
      x: 0,
      y: 0,
      width: 0,
      height: headerBottom
    }
    return {
      headerBottom,
      paneTop: pane.y,
      paneBottom: pane.y + pane.height,
      bandTop: band.bounds.y,
      bandBottom: band.bounds.y + band.bounds.height
    }
  }
  return undefined
}

/** The bounds of the first element with test id `id`, if any is drawn. */
export function boundsOf(root: Node, id: string): Box | undefined {
  const stack: Node[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (node.id === id && node.bounds != null && node.bounds.height > 0)
      return node.bounds
    stack.push(...(node.children ?? []))
  }
  return undefined
}

/**
 * A screen's band without its pane: Android leaves an empty view out of its
 * hierarchy, so there the pane's lower edge is read from the picture.
 */
export function bandFrameOf(
  root: Node,
  kind: GlassKind
): { headerBottom: number; bandTop: number; bandBottom: number } | undefined {
  const header = boundsOf(root, 'app-header')
  const band = GLASS_IDS[kind].bands
    .map(id => boundsOf(root, id))
    .find(box => box != null)
  if (header == null || band == null) return undefined
  return {
    headerBottom: header.y + header.height,
    bandTop: band.y,
    bandBottom: band.y + band.height
  }
}

/**
 * The thin horizontal lines down one column of a screenshot, above
 * `bottom`, as their centres in its pixels: the header's lower line, or the
 * pane's that took it over, against the surface on either side of it.
 */
export function linesInColumn(
  png: Buffer,
  x: number,
  bottom: number
): number[] {
  const image = PNG.sync.read(png)
  const lum = (y: number): number => {
    const i = (y * image.width + x) * 4
    return (
      0.3 * image.data[i] + 0.59 * image.data[i + 1] + 0.11 * image.data[i + 2]
    )
  }
  const found: number[] = []
  for (let y = 4; y < Math.min(bottom, image.height - 6); y++) {
    for (let run = 1; run <= 4; run++) {
      const above = lum(y - 1)
      const below = lum(y + run)
      let inside = 0
      for (let k = 0; k < run; k++) inside += lum(y + k)
      inside /= run
      if (
        Math.abs(above - below) < 4 &&
        above - inside > 6 &&
        below - inside > 6
      ) {
        found.push(y + run / 2)
        y += run
        break
      }
    }
  }
  return found
}

/** What `stepOnPhone` needs of a maestro-d device. */
export interface StepDevice {
  hierarchy: () => Promise<unknown>
  dragPath: (options: {
    points: string[]
    duration: number
  }) => Promise<unknown>
}

/**
 * The phone's view hierarchy, read again when a read fails: on a long
 * screen (the umpire schedule's table) WebDriverAgent's source read times
 * out or drops now and then, as `rigs/app-shell/longListsPhone` `all` finds.
 */
export async function readHierarchy<T = Node>(
  m: Pick<StepDevice, 'hierarchy'>,
  reads = 8
): Promise<T> {
  for (let read = 1; ; read++) {
    try {
      return (await m.hierarchy()) as T
    } catch (error) {
      if (read >= reads) throw error
    }
  }
}

/** A phone frame, read now. */
export async function phoneFrame(
  m: StepDevice,
  screen: { height: number },
  name: string,
  kind: GlassKind = 'band'
): Promise<GlassFrame> {
  // A screen just opened may not have drawn its band yet.
  const end = Date.now() + 15000
  for (;;) {
    const frame = glassFrameOf(await readHierarchy(m), screen.height, kind)
    if (frame != null) return frame
    if (Date.now() > end) throw new Error(`${name}: no band on screen`)
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

/**
 * 40pt drags on the phone from rest until the band pins, checking the pane
 * and taking the screen after each, then (unless `stayPinned`) back to rest
 * the same way. Returns how many drags it took to pin.
 */
export async function stepOnPhone(
  m: StepDevice,
  screen: { width: number; height: number },
  name: string,
  shot: (name: string) => Promise<void>,
  stayPinned = false,
  /** How far a reading may be off: 2pt on iOS, more pixels on Android. */
  slack = 2,
  kind: GlassKind = 'band'
): Promise<number> {
  const drag = async (dy: number): Promise<void> => {
    // In the page's margin, clear of the cards (a drag held on a map pans
    // it, and one on text selects it), slowly, so the page does not coast
    // on after the finger lifts. Percentages: the path's absolute points
    // are the screen's pixels, the hierarchy's are points.
    const pct = (value: number): string => `${value.toFixed(3)}%`
    const from = 60
    const to = from - (dy / screen.height) * 100
    await m.dragPath({
      points: [`2%, ${pct(from)}`, `2%, ${pct(to)}`],
      duration: 1500
    })
  }
  const read = async (): Promise<GlassFrame> =>
    await phoneFrame(m, screen, name, kind)
  const rest = await read()
  const pinAt = pinAtOf(rest)
  let step = 0
  for (let frame = rest; !pinned(frame, slack) && step < 40; step++) {
    expectFrame(frame, pinAt, `${name} step ${step}`, slack)
    await shot(`${name}-step-${String(step).padStart(2, '0')}`)
    await drag(40)
    frame = await read()
  }
  const top = await read()
  expect(pinned(top, slack), `${name}: pinned`).equals(true)
  expectFrame(top, pinAt, `${name} pinned`, slack)
  await shot(`${name}-pinned`)
  if (stayPinned) return step
  for (let back = 0; back < step + 4; back++) {
    await drag(-40)
    const frame = await read()
    expectFrame(frame, pinAt, `${name} back ${back}`, slack)
  }
  return step
}

/**
 * Whether a drag down has brought the page to its top: the band has come
 * away from the header and stopped moving. A pinned band stays put while
 * the rows scroll under it, so a band that did not move is not yet the top
 * until it sits below the header.
 */
export function atTop(
  before: { headerBottom: number; bandTop: number },
  after: { headerBottom: number; bandTop: number },
  slack = SLACK
): boolean {
  return (
    Math.abs(after.bandTop - before.bandTop) < 1 &&
    after.bandTop - after.headerBottom > slack
  )
}

/** A phone that can also tap a point, for the status bar. */
export interface TopDevice extends StepDevice {
  tapOn: (options: { point: string }) => Promise<unknown>
}

/**
 * Brings the page to its top: a page that opens anchored (the umpire
 * schedule, at its next game) starts pinned, and the steps start from the
 * top. A tap on the status bar scrolls iOS's screen to its top at once;
 * after it, drags in groups of `dragsPerRead` between hierarchy reads,
 * since each read of a long table's source is slow and can time out.
 */
export async function phoneToTop(
  m: TopDevice,
  screen: { width: number; height: number },
  name: string,
  kind: GlassKind = 'band',
  { dragsPerRead = 4, settleMs = 1200 } = {}
): Promise<void> {
  const settle = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, settleMs))
  }
  await m.tapOn({ point: '50%,1%' })
  await settle()
  let last = await phoneFrame(m, screen, name, kind)
  for (let i = 0; i < 12; i++) {
    for (let drag = 0; drag < dragsPerRead; drag++) {
      await m.dragPath({ points: ['2%, 30%', '2%, 85%'], duration: 400 })
    }
    await settle()
    const frame = await phoneFrame(m, screen, name, kind)
    if (atTop(last, frame)) return
    last = frame
  }
  throw new Error(`${name}: the page never came to its top`)
}

/**
 * The point of the pill labelled `label` in the band on screen: the nav bar
 * has a Videos of its own.
 */
export async function tabPoint(
  m: StepDevice,
  screen: { height: number },
  label: string
): Promise<string> {
  const root = await readHierarchy(m)
  const frame = glassFrameOf(root, screen.height)
  if (frame == null) throw new Error('no band on screen')
  const all: Node[] = []
  const walk = (node: Node): void => {
    all.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  const tab = all.find(
    node =>
      (node.accessibilityText ?? node.text) === label &&
      node.bounds != null &&
      node.bounds.y >= frame.bandTop - 1 &&
      node.bounds.y + node.bounds.height <= frame.bandBottom + 1
  )
  if (tab?.bounds == null) throw new Error(`no ${label} pill in the band`)
  const { x, y, width, height } = tab.bounds
  return `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
}
