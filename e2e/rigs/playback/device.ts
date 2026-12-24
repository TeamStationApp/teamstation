import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Rect } from './motion'
import { readoutEnd } from './readout'

/** The slice of maestro-d's `MaestroDevice` the suite drives a phone with. */
export interface DeviceDriver {
  openLink: (args: Record<string, unknown>) => Promise<unknown>
  launchApp: (args?: Record<string, unknown>) => Promise<unknown>
  stopApp: (args?: Record<string, unknown>) => Promise<unknown>
  tapOn: (args: Record<string, unknown>) => Promise<unknown>
  swipe: (args: Record<string, unknown>) => Promise<unknown>
  inputText: (args: Record<string, unknown>) => Promise<unknown>
  hideKeyboard: () => Promise<unknown>
  screenshot: () => Promise<Uint8Array>
  hierarchy: () => Promise<HierarchyNode>
}

/** maestro-d's normalized tree, the same on every platform. */
export interface HierarchyNode {
  type?: string
  id?: string
  text?: string
  focused?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  children?: HierarchyNode[]
}

export interface Found {
  type: string
  text: string
  rect: Rect
  /** Inside the angle chips' strip, by its accessibility label. */
  inStrip?: boolean
}

/** The accessibility label of the game page's angle chip strip. */
export const CHIP_STRIP_LABEL = 'Camera angles'

/**
 * Every node with text and bounds, depth first. A node under the angle chip
 * strip is marked `inStrip`, so a chip is told by where it sits in the tree
 * rather than by its shape.
 */
export function flatten(
  node: HierarchyNode,
  into: Found[] = [],
  inStrip = false
): Found[] {
  const text = node.text ?? ''
  if (node.bounds != null && text !== '') {
    into.push({
      type: node.type ?? '',
      text,
      rect: {
        x: node.bounds.x,
        y: node.bounds.y,
        w: node.bounds.width,
        h: node.bounds.height
      },
      ...(inStrip ? { inStrip } : {})
    })
  }
  const under = inStrip || text === CHIP_STRIP_LABEL
  for (const child of node.children ?? []) flatten(child, into, under)
  return into
}

/**
 * Nodes whose text is exactly `text` — never a substring, which is what made
 * a tap on "Sign in" land on "Sign in to TeamStation" — optionally of a type,
 * and only those with some size on the screen.
 */
export function findExact(
  nodes: Found[],
  text: string | RegExp,
  type?: string
): Found[] {
  return nodes.filter(
    node =>
      (typeof text === 'string' ? node.text === text : text.test(node.text)) &&
      (type == null || node.type === type) &&
      node.rect.w > 0 &&
      node.rect.h > 0
  )
}

/**
 * The text field that has the keyboard, if the platform says: Android marks
 * it `focused`. iOS does not, but names a password field's type
 * `SecureTextField`. Before typing a secret the suite asks this, and refuses
 * to type unless the answer is a field under the password label — so a
 * password never lands in the e-mail field, on the screen and in its pictures.
 */
export function passwordField(root: HierarchyNode, label: Rect): Rect | null {
  const fields: Array<{ node: HierarchyNode; rect: Rect }> = []
  const walk = (node: HierarchyNode): void => {
    if (node.bounds != null && /EditText|TextField/.test(node.type ?? '')) {
      const b = node.bounds
      fields.push({ node, rect: { x: b.x, y: b.y, w: b.width, h: b.height } })
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  const below = fields.filter(
    field =>
      field.rect.y >= label.y + label.h && field.rect.y <= label.y + label.h * 6
  )
  const secure = below.find(field => field.node.type === 'SecureTextField')
  if (secure != null) return secure.rect
  const focused = below.find(field => field.node.focused === true)
  return focused?.rect ?? null
}

/**
 * Where the chips' row was: its centre and its height, in screen points, and
 * the strip's left and right edges when the strip itself was found.
 */
export interface ChipRow {
  rowY: number
  rowH: number
  left?: number
  right?: number
}

/** The narrowest cut chip still tapped where it shows, in screen points. */
const MIN_CHIP_TAP = 24

/**
 * The angle chips' row, from the first of `labels` on the screen as a chip
 * (a pill, wider than tall). The glass tab strip keeps the selected chip in
 * view, but `Primary` itself can be scrolled off it, so any angle anchors it.
 */
export function chipRowOf(
  nodes: Found[],
  labels: readonly string[] = ['Primary']
): ChipRow | null {
  // The strip, by its accessibility label: its edges are where chips are
  // cut, which is inset from the screen's.
  const strip = nodes.find(
    node => node.text === CHIP_STRIP_LABEL && node.rect.w > 0 && node.rect.h > 0
  )
  if (strip != null) {
    return {
      rowY: strip.rect.y + strip.rect.h / 2,
      rowH: strip.rect.h,
      left: strip.rect.x,
      right: strip.rect.x + strip.rect.w
    }
  }
  for (const label of labels) {
    const chip = nodes.find(
      node =>
        node.text === label && node.rect.h > 0 && node.rect.w > node.rect.h
    )
    if (chip != null) {
      return { rowY: chip.rect.y + chip.rect.h / 2, rowH: chip.rect.h }
    }
  }
  return null
}

/**
 * Which ends of the chip row run off the screen: a chip of `labels` in the
 * row that touches the left or the right edge is cut by it, so more of the
 * row lies that way. A cut chip can be a sliver narrower than it is tall,
 * so the pill shape is not asked for here: the row's height alone keeps
 * the floating navigation's Home out.
 */
export function chipRowClip(
  nodes: Found[],
  row: ChipRow,
  labels: readonly string[],
  screenWidth: number
): { left: boolean; right: boolean } {
  const inRow = nodes.filter(
    node =>
      labels.includes(node.text) &&
      Math.abs(node.rect.y + node.rect.h / 2 - row.rowY) <= row.rowH / 2
  )
  const left = row.left ?? 0
  const right = row.right ?? screenWidth
  return {
    left: inRow.some(node => node.rect.x <= left + 2),
    right: inRow.some(node => node.rect.x + node.rect.w >= right - 2)
  }
}

/**
 * An angle chip on the game page: the node with this exact text under the
 * `Camera angles` strip, or, where the tree does not nest it there, in the
 * same row as the `Primary` chip — never the navigation bar's `Home` — and
 * the largest of them, which is the control rather than its label.
 *
 * With `row` given, the row recorded before a sideways swipe is used instead
 * of looking for `Primary`: the swipe can carry `Primary` off the screen,
 * and Android's tree drops what is off the screen.
 */
export function chipFor(
  nodes: Found[],
  label: string,
  row?: ChipRow
): Found | null {
  const at = row ?? chipRowOf(nodes)
  if (at == null) return null
  const level = nodes.filter(
    node =>
      node.text === label &&
      Math.abs(node.rect.y + node.rect.h / 2 - at.rowY) <= at.rowH / 2
  )
  // Under the strip in the tree, any shape is a chip: a short label makes a
  // square one, and one the strip's edge cuts is a sliver, tapped where it
  // shows unless too thin to hit. Only the part inside the strip's edges
  // counts and is tapped: Android's tree trims a cut node to what shows, but
  // iOS's and Safari's keep a scrolled-off chip's whole frame. Elsewhere a
  // chip is a pill, wider than tall: the floating navigation's square Home
  // button can sit level with the chips, and is not one.
  const strip = level.filter(node => node.inStrip === true)
  const inRow =
    strip.length > 0
      ? strip
          .map(node => shownIn(node, at))
          .filter(node => node.rect.w >= MIN_CHIP_TAP && node.rect.h > 0)
      : level.filter(node => node.rect.w > node.rect.h)
  return (
    inRow.sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)[0] ?? null
  )
}

/** A node cut to the strip's left and right edges, where the row has them. */
function shownIn(node: Found, row: ChipRow): Found {
  const left = Math.max(node.rect.x, row.left ?? -Infinity)
  const right = Math.min(node.rect.x + node.rect.w, row.right ?? Infinity)
  return {
    ...node,
    rect: { ...node.rect, x: left, w: Math.max(0, right - left) }
  }
}

/** The rig's rectangle for a tree node's bounds. */
function rectOf(bounds: NonNullable<HierarchyNode['bounds']>): Rect {
  return { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height }
}

/**
 * The inline player's picture layer (`gameVideoZones`), where the tree has
 * it: the app's tree on either phone does; Safari's need not.
 */
export function playerZones(root: HierarchyNode): Rect | null {
  if (
    root.id === 'gameVideoZones' &&
    root.bounds != null &&
    root.bounds.width > 0 &&
    root.bounds.height > 0
  ) {
    return rectOf(root.bounds)
  }
  for (const child of root.children ?? []) {
    const found = playerZones(child)
    if (found != null) return found
  }
  return null
}

/**
 * The inline player's picture. The node named "Watch full screen" is the
 * player's corner button (`gameVideoOpen`), its top-right quarter, so the
 * picture is never that node: it is the `gameVideoZones` layer in the raw
 * tree, or, where the tree has no such layer (Safari) or there is no raw
 * tree (Chrome's page), four times the button, leftwards and down. Null with
 * neither.
 */
export function playerRect(
  root: HierarchyNode | undefined,
  button: Found | undefined
): Rect | null {
  const zones = root == null ? null : playerZones(root)
  if (zones != null) return zones
  if (button == null) return null
  const b = button.rect
  return { x: b.x - 3 * b.w, y: b.y, w: 4 * b.w, h: 4 * b.h }
}

/**
 * The least scroll that shows the player and its chips together: the chips'
 * row lifted to 70 % of the screen, clear of the floating navigation, without
 * pushing the player's top above 8 % — scrolled further, the player sticks to
 * the top and Android's Chrome drops it from its accessibility tree. Null when
 * both already show. A quick drag: on an iPhone a slower one starts as a
 * press and the page does not move at all. The page carries on a little past
 * the point, which the next look corrects.
 *
 * The drag never starts on the player (`playerBottom` given): a drag across
 * the pictures is the player's own, a scrub, and the page does not move. It
 * starts just above the player, or just below it when there is no room, and
 * near the right edge: a slow drag that starts on a button (the game page's
 * Videos, Box score and Info sit just above the player) is a press there.
 */
export function scrollToFit(
  playerTop: number,
  chipsBottom: number,
  screenHeight: number,
  playerBottom?: number
): Record<string, unknown> | null {
  if (chipsBottom <= screenHeight * 0.75 && playerTop >= screenHeight * 0.08)
    return null
  // The player above its limit is brought back down by itself; otherwise the
  // chips are lifted, but never so far that the player passes its limit.
  const by =
    playerTop < screenHeight * 0.08
      ? playerTop - screenHeight * 0.08
      : Math.min(
          chipsBottom - screenHeight * 0.7,
          playerTop - screenHeight * 0.08
        )
  if (Math.abs(by) < screenHeight * 0.02) return null
  let from = by > 0 ? 0.6 : 0.3
  if (playerBottom != null) {
    const top = playerTop / screenHeight
    const bottom = playerBottom / screenHeight
    if (from >= top && from <= bottom) {
      const fits = (start: number): boolean =>
        start >= 0.05 &&
        start <= 0.9 &&
        start - by / screenHeight >= 0.05 &&
        start - by / screenHeight <= 0.95
      from = [top - 0.03, bottom + 0.03].find(fits) ?? (by > 0 ? 0.6 : 0.3)
    }
  }
  const to = from - by / screenHeight
  return {
    start: `92%,${Math.round(from * 100)}%`,
    end: `92%,${Math.round(to * 100)}%`,
    duration: 300
  }
}

/**
 * Where to tap a node: its middle, or with a screen given, the middle of the
 * part of it on the screen — a chip row scrolls sideways, and the last chip's
 * own middle can be off the glass, where a tap does nothing.
 */
export function centre(
  rect: Rect,
  screen?: { width: number; height: number }
): { x: number; y: number } {
  const left = screen == null ? rect.x : Math.max(0, rect.x)
  const right =
    screen == null ? rect.x + rect.w : Math.min(screen.width, rect.x + rect.w)
  const top = screen == null ? rect.y : Math.max(0, rect.y)
  const bottom =
    screen == null ? rect.y + rect.h : Math.min(screen.height, rect.y + rect.h)
  return {
    x: Math.round((left + right) / 2),
    y: Math.round((top + bottom) / 2)
  }
}

/** The screen's points to the screenshot's pixels, from the screenshot's own width. */
export function toPixels(rect: Rect, scale: number): Rect {
  return {
    x: rect.x * scale,
    y: rect.y * scale,
    w: rect.w * scale,
    h: rect.h * scale
  }
}

/** A PNG's width, from its header. */
export function pngWidth(png: Uint8Array): number {
  if (
    png.length < 24 ||
    png[1] !== 0x50 ||
    png[2] !== 0x4e ||
    png[3] !== 0x47
  ) {
    throw new Error('not a PNG')
  }
  return ((png[16] << 24) | (png[17] << 16) | (png[18] << 8) | png[19]) >>> 0
}

/**
 * A screenshot's width, from its header: a PNG's IHDR, or a JPEG's frame
 * (SOF) marker, since the Android RPC backend can answer JPEG.
 */
export function screenshotWidth(image: Uint8Array): number {
  if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8)
    return pngWidth(image)
  let i = 2
  while (i + 3 < image.length) {
    if (image[i] !== 0xff) break
    const marker = image[i + 1]
    if (marker === 0xff) {
      i++
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2
      continue
    }
    const length = (image[i + 2] << 8) | image[i + 3]
    const frame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (frame) {
      if (i + 8 >= image.length) break
      return (image[i + 7] << 8) | image[i + 8]
    }
    i += 2 + length
  }
  throw new Error('not a PNG or a JPEG with a frame header')
}

export interface Shot {
  /** The best guess at when the glass was read. */
  atMs: number
  file: string
  /** When the screenshot was asked for and came back: the glass was read in between. */
  askedMs?: number
  returnedMs?: number
  /** When the driver says the picture was captured, if it says. */
  capturedMs?: number
}

/** A screenshot a driver returns with its own capture time. */
export interface TimedScreenshot {
  png: Uint8Array
  capturedAtMs: number
}

/**
 * Screenshots into `dir` as a numbered sequence, each stamped with its
 * capture window (asked for, came back) and its middle, until `untilMs` on
 * this machine's clock; a driver that reports when it captured the picture
 * (`TimedScreenshot`) is taken at its word. Spaced at least `everyMs` apart;
 * a phone that is slower to answer simply gives fewer.
 */
export async function sampleScreens(
  device: { screenshot: () => Promise<Uint8Array | TimedScreenshot> },
  dir: string,
  untilMs: number,
  everyMs: number,
  /** The number the first file takes, so batches into one directory continue it. */
  first = 1,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
): Promise<Shot[]> {
  mkdirSync(dir, { recursive: true })
  const shots: Shot[] = []
  while (now() < untilMs) {
    const asked = now()
    const answer = await device.screenshot()
    const returned = now()
    const timed = answer instanceof Uint8Array ? null : answer
    const file = join(
      dir,
      `${String(first + shots.length).padStart(6, '0')}.png`
    )
    writeFileSync(file, timed?.png ?? (answer as Uint8Array))
    shots.push(
      timed == null
        ? {
            // Halfway through the call is the best guess at when the glass was read.
            atMs: Math.round((asked + returned) / 2),
            file,
            askedMs: asked,
            returnedMs: returned
          }
        : {
            atMs: timed.capturedAtMs,
            file,
            askedMs: asked,
            returnedMs: returned,
            capturedMs: timed.capturedAtMs
          }
    )
    const wait = everyMs - (now() - asked)
    if (wait > 0) await sleep(wait)
  }
  return shots
}

/** `1:33:50` or `3:07` as seconds; null for anything else. */
export function clockSeconds(text: string): number | null {
  if (!/^\d+(:\d\d){1,2}$/.test(text)) return null
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

/**
 * Where the scrub bar's knob is, as a fraction of its track: the time beside
 * the track's left end over the total beside its right end.
 */
export function knobFraction(nodes: Found[], track: Rect): number | null {
  const beside = nodes.filter(
    node =>
      clockSeconds(node.text) != null &&
      node.rect.y < track.y + track.h &&
      node.rect.y + node.rect.h > track.y
  )
  const left = beside.filter(node => node.rect.x + node.rect.w <= track.x + 1)
  const right = beside.filter(node => node.rect.x >= track.x + track.w - 1)
  if (left.length === 0 || right.length === 0) return null
  const at = clockSeconds(left[left.length - 1].text) ?? 0
  const total = clockSeconds(right[0].text) ?? 0
  return total > 0 ? Math.min(1, at / total) : null
}

/**
 * The take's length, from the clock beside the scrub bar's right end, in
 * seconds. A reason instead when there is no such clock or it reads 0 (the
 * player has not loaded the length yet): never a stand-in 0, which would
 * judge every scrub against the start.
 */
export function barTotal(
  nodes: Found[],
  track: Rect
): { seconds: number } | { reason: string } {
  const right = nodes.filter(
    node =>
      clockSeconds(node.text) != null &&
      node.rect.x >= track.x + track.w - 1 &&
      node.rect.y < track.y + track.h &&
      node.rect.y + node.rect.h > track.y
  )
  if (right.length === 0)
    return { reason: "no clock beside the scrub bar's right end" }
  const seconds = clockSeconds(right[0].text)
  if (seconds == null || seconds <= 0)
    return { reason: `the scrub bar's length reads ${right[0].text}` }
  return { seconds }
}

/**
 * The take's length for judging a scrub: the scrub bar's own clock, else the
 * player's readout when the bar shows none or 0:00 (Safari's bar can keep
 * 0:00 in its tree while the take plays). A reason naming both when neither
 * gives one: never a stand-in length.
 */
export function takeLength(
  nodes: Found[],
  track: Rect
): { seconds: number; from: 'bar' | 'readout' } | { reason: string } {
  const bar = barTotal(nodes, track)
  if (!('reason' in bar)) return { seconds: bar.seconds, from: 'bar' }
  const end = readoutEnd(nodes.map(node => node.text))
  if (end != null) return { seconds: end, from: 'readout' }
  return { reason: `${bar.reason}, and no player readout gives an end` }
}

/**
 * A finger dragged along a track from one fraction of it to another, held
 * long enough to be a drag rather than a flick. The track is in the screen's
 * points; the swipe is given as percentages of the screen, because maestro-d
 * reads a swipe's bare numbers as percentages too — `181,2264` went off the
 * screen, and not one scrub happened.
 */
export function dragAlong(
  track: Rect,
  from: number,
  to: number,
  screen: { width: number; height: number },
  durationMs = 600
): Record<string, unknown> {
  const y = track.y + track.h / 2
  const x = (fraction: number): number =>
    track.x + track.w * Math.min(1, Math.max(0, fraction))
  // Mason refuses a point off the screen; a track beyond the screen means
  // the screen's size is stale (Safari's full screen turns the phone's
  // page to landscape), so it is refused here with both sizes named.
  const percent = (value: number, of: number): string => {
    const share = (value / of) * 100
    if (!(of > 0) || share < 0 || share > 100)
      throw new Error(
        `drag point ${Math.round(value)} is off a screen ${screen.width}x${screen.height} (track ${JSON.stringify(track)})`
      )
    return `${share.toFixed(2)}%`
  }
  return {
    start: `${percent(x(from), screen.width)},${percent(y, screen.height)}`,
    end: `${percent(x(to), screen.width)},${percent(y, screen.height)}`,
    duration: durationMs
  }
}

/** A PNG's height, from its header. */
export function pngHeight(png: Uint8Array): number {
  pngWidth(png)
  return ((png[20] << 24) | (png[21] << 16) | (png[22] << 8) | png[23]) >>> 0
}

/** Chrome's web content in the system tree. */
export function findWebView(
  node: HierarchyNode
): HierarchyNode['bounds'] | null {
  // Chrome 158 names its page's view by its label, on a FrameLayout.
  if (
    (node.type === 'WebView' || node.text === 'Web View') &&
    node.bounds != null
  )
    return node.bounds
  for (const child of node.children ?? []) {
    const found = findWebView(child)
    if (found != null) return found
  }
  return null
}

/**
 * Where Chrome's page ends on an Android phone, from the system tree: the
 * bottom of its web view, or the top of Chrome's bottom toolbar when that
 * toolbar is drawn over the web view (Chrome 158 on a Pixel 10). Null when
 * the tree has no web view.
 */
export function chromePageBottom(root: HierarchyNode): number | null {
  const web = findWebView(root)
  if (web == null) return null
  const bottom = web.y + web.height
  const bar = findById(root, /^com\.android\.chrome:id\/bottom_container_slot$/)
  return bar != null && bar.y > web.y && bar.y < bottom ? bar.y : bottom
}

function findById(
  node: HierarchyNode,
  id: RegExp
): HierarchyNode['bounds'] | null {
  if (id.test(node.id ?? '') && node.bounds != null && node.bounds.height > 0)
    return node.bounds
  for (const child of node.children ?? []) {
    const found = findById(child, id)
    if (found != null) return found
  }
  return null
}

/**
 * The bottom of Android's status bar, where the tree has it (System UI's
 * `status_bar` or `status_bar_container`): the highest a browser page can
 * start when its toolbar is hidden. Zero when the tree does not say.
 */
export function statusBarBottomOf(node: HierarchyNode): number {
  if (
    /(^|[:/])status_bar(_container)?$/.test(node.id ?? '') &&
    node.bounds != null
  ) {
    return node.bounds.y + node.bounds.height
  }
  for (const child of node.children ?? []) {
    const found = statusBarBottomOf(child)
    if (found > 0) return found
  }
  return 0
}
