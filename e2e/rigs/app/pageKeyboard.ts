import { eachGrayFrame, frameTimes, videoSize } from '../../core/video'
import { screenBox } from '../app-shell/screenBox'
import { type Box, boxOf, flatten, type Node } from './keyboardDock'

/**
 * Where a phone's keyboard is, what stands clear of it, its action key, and
 * what a page did in a recording of the screen. Android's accessibility tree
 * holds no keyboard: Mason's `keyboardVisible` answers its frame, in the
 * screen's pixels. An iPhone's tree holds it.
 */

/** What the rig asks of the attached phone. */
export interface KeyboardDevice {
  keyboardVisible: () => Promise<unknown>
  hierarchy: () => Promise<unknown>
  screenshot: () => Promise<Uint8Array>
}

/** A PNG's size, from its header. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** `frame`, in a picture's pixels, in the units of the hierarchy whose screen is `screen`. */
export function scaledFrame(
  frame: Box,
  picture: { width: number; height: number },
  screen: Box
): Box {
  const across = screen.width / picture.width
  const down = screen.height / picture.height
  return {
    x: screen.x + frame.x * across,
    y: screen.y + frame.y * down,
    width: frame.width * across,
    height: frame.height * down
  }
}

/** The frame in a `keyboardVisible` answer, once the keyboard has come to rest. */
export function shownFrame(answer: unknown): Box | undefined {
  const outer = answer as { data?: unknown } | null | undefined
  const said: { state?: unknown; frame?: Partial<Box> } | null | undefined =
    outer?.data ?? outer
  const { x, y, width, height } = said?.frame ?? {}
  if (said?.state !== 'shown') return undefined
  if (x == null || y == null || width == null || height == null)
    return undefined
  return { x, y, width, height }
}

/** The screen, in the hierarchy's units, as `screenBox` finds it. */
export function screenBoxOf(nodes: Node[]): Box {
  const screen = screenBox(
    nodes.map(node => ({ type: node.type, bounds: boxOf(node) }))
  )
  if (screen == null) throw new Error('the hierarchy has no boxes')
  return screen
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The keyboard's frame in the hierarchy's units, once it is up and still. A
 * driver that answers no frame fails here, so no check passes for want of a
 * keyboard to compare with.
 */
export async function keyboardFrame(
  device: KeyboardDevice,
  timeoutMs = 8000
): Promise<Box> {
  const until = Date.now() + timeoutMs
  let last: Box | undefined
  for (;;) {
    const now = shownFrame(await device.keyboardVisible())
    if (now != null && last?.y === now.y && last.height === now.height) {
      const nodes = flatten((await device.hierarchy()) as Node)
      const picture = pngSize(await device.screenshot())
      return scaledFrame(now, picture, screenBoxOf(nodes))
    }
    last = now
    if (Date.now() > until)
      throw new Error('keyboardVisible answered no frame of a keyboard shown')
    await pause(250)
  }
}

/** Waits until Mason says the keyboard has gone. */
export async function keyboardGone(
  device: KeyboardDevice,
  timeoutMs = 8000
): Promise<void> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const answer = (await device.keyboardVisible()) as {
      visible?: unknown
      data?: { visible?: unknown }
    }
    if ((answer.data ?? answer).visible === false) return
    if (Date.now() > until) throw new Error('the keyboard stayed up')
    await pause(250)
  }
}

/**
 * Where the action key (Next, Done) of an Android phone's keyboard is, as the
 * `x%,y%` of a tap. Gboard has it at the right end of its lowest row, whose
 * distance from the keyboard's foot goes with the keyboard's width.
 */
export function actionKeyPoint(keyboard: Box, screen: Box): string {
  const x = keyboard.x + keyboard.width * 0.92
  const y = keyboard.y + keyboard.height - keyboard.width * 0.223
  const across = ((x - screen.x) / screen.width) * 100
  const down = ((y - screen.y) / screen.height) * 100
  return `${across.toFixed(1)}%,${down.toFixed(1)}%`
}

/**
 * Presses the action key on an Android phone's keyboard, as a person does.
 * `pressKey` sends the Enter of a keyboard plugged in, on which React Native
 * puts the screen's keyboard away.
 */
export async function pressActionKey(
  device: KeyboardDevice & {
    tapOn: (options: {
      point: string
      retryTapIfNoChange: boolean
    }) => Promise<unknown>
  }
): Promise<void> {
  const keyboard = await keyboardFrame(device)
  const screen = screenBoxOf(flatten((await device.hierarchy()) as Node))
  await device.tapOn({
    point: actionKeyPoint(keyboard, screen),
    retryTapIfNoChange: false
  })
}

/**
 * The top of an iPhone's keyboard, from its tree: the `inputView`'s, which is
 * the keyboard's whole frame. The `Keyboard` node is its keys alone, which
 * start some points lower, and serves only where there is no `inputView`. A
 * closed keyboard's nodes can stay in the tree, parked below the window. With
 * none on the screen it fails, so no check passes for want of a keyboard.
 */
export function iphoneKeyboardTop(nodes: Node[]): number {
  const screen = boxOf(nodes[0])
  const bottom = screen == null ? Infinity : screen.y + screen.height
  const topOf = (name: string): number | undefined =>
    nodes
      .filter(node => node.type === name || node.id === name)
      .map(boxOf)
      .find(box => box != null && box.height > 0 && box.y < bottom)?.y
  const top = topOf('inputView') ?? topOf('Keyboard')
  if (top == null)
    throw new Error('no inputView and no Keyboard on the iPhone’s screen')
  return top
}

/** Whether `box`, and `gap` under it, stands above the keyboard's top. */
export function clearOf(box: Box, keyboard: Box, gap = 0): boolean {
  // A pixel of rounding is not a cover.
  return box.y + box.height + gap <= keyboard.y + 1
}

/** The text fields on screen, from the top down. */
export function fieldsOf(nodes: Node[]): Box[] {
  return nodes
    .filter(node => /EditText|TextField/.test(node.type ?? ''))
    .map(boxOf)
    .filter(box => box != null && box.height > 0)
    .map(box => box!)
    .sort((a, b) => a.y - b.y)
}

/** The first node reading `text`, by its text or its spoken label. */
export function named(nodes: Node[], text: string): Box | undefined {
  return boxOf(
    nodes.find(
      node =>
        (node.text === text || node.accessibilityText === text) &&
        boxOf(node) != null
    )
  )
}

/** A stretch of the picture's rows. */
export interface Rows {
  top: number
  bottom: number
}

/** One frame of a recording: columns of its picture, and when it was drawn. */
export interface Picture {
  /** Seconds into the recording. */
  at: number
  columns: Uint8Array[]
}

/** The columns kept of each frame, as shares of the picture's width. */
export const COLUMNS = [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]

/** Every frame of a recording, as its `COLUMNS`, each a few pixels wide. */
export async function picturesOf(
  file: string,
  shares: number[] = COLUMNS
): Promise<{ pictures: Picture[]; width: number; height: number }> {
  const size = videoSize(file)
  const times = frameTimes(file)
  const pictures: Picture[] = []
  await eachGrayFrame(file, size, (frame, n) => {
    pictures.push({
      at: times[Math.min(n, times.length - 1)],
      columns: shares.map(share => columnOf(frame, share))
    })
  })
  return { pictures, ...size }
}

/** A column of a frame, the mean of the pixels about it, row by row. */
export function columnOf(
  frame: { width: number; height: number; data: Uint8Array },
  share: number,
  half = 2
): Uint8Array {
  const middle = Math.min(
    Math.max(Math.round(frame.width * share), half),
    frame.width - half - 1
  )
  const column = new Uint8Array(frame.height)
  for (let y = 0; y < frame.height; y++) {
    let sum = 0
    for (let x = middle - half; x <= middle + half; x++)
      sum += frame.data[y * frame.width + x]
    column[y] = Math.round(sum / (half * 2 + 1))
  }
  return column
}

/** How unlike two frames are over `rows`, `b` read `by` rows higher, per pixel. */
export function unlike(a: Picture, b: Picture, rows: Rows, by = 0): number {
  const from = Math.max(rows.top, rows.top + by)
  const to = Math.min(rows.bottom, rows.bottom + by)
  let sum = 0
  a.columns.forEach((column, i) => {
    const other = b.columns[i]
    for (let y = from; y < to; y++) sum += Math.abs(column[y] - other[y - by])
  })
  return sum / Math.max(1, (to - from) * a.columns.length)
}

/**
 * How far up what `rows` show went from `a` to `b`, in rows: where the two
 * are most alike, and 0 unless a move is plainly the better answer.
 */
export function shiftBetween(
  a: Picture,
  b: Picture,
  rows: Rows,
  reach: number
): number {
  const still = unlike(a, b, rows)
  if (still < 0.3) return 0
  let best = 0
  let least = still * 0.8
  for (let by = -reach; by <= reach; by++) {
    const now = unlike(a, b, rows, by)
    if (now < least) {
      least = now
      best = by
    }
  }
  return best
}

/** Where the page is in each frame, in rows up from where it was in the first. */
export function pathOf(
  pictures: Picture[],
  rows: Rows,
  reach = Math.round((rows.bottom - rows.top) / 5)
): number[] {
  let at = 0
  return pictures.map((picture, n) => {
    if (n > 0) at += shiftBetween(pictures[n - 1], picture, rows, reach)
    return at
  })
}

/**
 * How far each frame's page still had to go to where the last one shows it, in
 * rows up, for the frames that do show it: a path adds up steps between frames,
 * and is lost where what the page shows changes with one, or a step is long.
 */
export function leftToGo(pictures: Picture[], rows: Rows): number[] {
  const last = pictures[pictures.length - 1]
  const reach = Math.round((rows.bottom - rows.top) * 0.6)
  const left: number[] = []
  for (const picture of pictures) {
    let best = 0
    let least = Infinity
    for (let by = -reach; by <= reach; by++) {
      const now = unlike(picture, last, rows, by)
      if (now >= least) continue
      least = now
      best = by
    }
    // The same rows read under 2 in recordings, and any others over 12.
    if (least < 6) left.push(best)
  }
  return left
}

/** The distinct places a path takes strictly between its first and its last. */
export function placesBetween(path: number[], slack = 2): number[] {
  const first = path[0]
  const last = path[path.length - 1]
  const low = Math.min(first, last) + slack
  const high = Math.max(first, last) - slack
  return [...new Set(path.filter(at => at > low && at < high))]
}

/** How far a path ever goes back against `direction` (1 up, -1 down). */
export function wentBack(path: number[], direction: 1 | -1): number {
  let furthest = -Infinity
  let back = 0
  for (const at of path) {
    const now = at * direction
    furthest = Math.max(furthest, now)
    back = Math.max(back, furthest - now)
  }
  return back
}

/** The pictures drawn between two times of a recording, in seconds. */
export function between(
  pictures: Picture[],
  from: number,
  to: number
): Picture[] {
  return pictures.filter(({ at }) => at >= from && at <= to)
}
