import { BlockedError, HarnessError } from '../../../core/result'
import { type BurnedTime, readBurnedTime, type TileClock } from '../clockReader'
import { type HierarchyNode, readScreen } from './hierarchy'
import { decodePng, type Image, type Rect, regionAdvancing } from './regions'
import {
  DEFAULT_SKIPS,
  LABELS,
  realSleep,
  type Sleep,
  type SoakSurfaceDriver,
  type SurfaceProbe
} from './surface'

/**
 * The Apple TV app, on the TV leased through Mason. Its remote takes steps
 * such as `select`, `left`, `wait:2`, `app:<bundle>` and `dump`, each one a
 * call on the attached device (`masonTvRemote`). What the TV shows is read
 * from its hierarchy, rendered as the one-element-per-line dump
 * `parseTvDump` reads, and from two pictures a moment apart that the HDMI
 * capture card attached to it gives (`cardTvCapture`). Mason's hierarchy of a
 * TV marks no focus, so a button is reached from where the app is known to
 * put it. The remote only clicks, so a slow-motion hold is the
 * transport's rewind and fast-forward.
 */

export type TvRemote = (steps: string[]) => Promise<string>
/** The two pictures of one look, as PNGs a moment apart. */
export type TvPictures = [Uint8Array, Uint8Array]
export type TvCapture = () => Promise<TvPictures>

export interface TvElement {
  type: string
  bounds: Rect | null
  identifier: string | null
  label: string | null
  value: string | null
  focused: boolean
}

const LINE =
  /^[\s→]*([A-Za-z][\w ]*?)(?: \([^)]*\))?, 0x[0-9a-fA-F]+(?:, pid: \d+)?(?:, \{\{(-?[\d.]+), (-?[\d.]+)\}, \{([\d.]+), ([\d.]+)\}\})?(.*)$/

function quoted(rest: string, key: string): string | null {
  const match = new RegExp(`${key}: '((?:[^'\\\\]|\\\\.)*)'`).exec(rest)
  return match == null ? null : match[1].replace(/\\(.)/g, '$1')
}

/** Parses XCUIElement's debug description, one element per line. */
export function parseTvDump(dump: string): TvElement[] {
  const out: TvElement[] = []
  // The helper's log has Windows line ends from xcodebuild's test output.
  for (const line of dump.split(/\r?\n/)) {
    const match = LINE.exec(line)
    if (match == null) continue
    const rest = match[6] ?? ''
    const value = /, value: ([^,]+)/.exec(rest)
    out.push({
      type: match[1].trim(),
      bounds:
        match[2] == null
          ? null
          : {
              x: Number(match[2]),
              y: Number(match[3]),
              width: Number(match[4]),
              height: Number(match[5])
            },
      identifier: quoted(rest, 'identifier'),
      label: quoted(rest, 'label'),
      value: value == null ? null : value[1].trim().replace(/^'|'$/g, ''),
      focused: /\bFocused\b|hasFocus: ?(?:true|1)/.test(rest)
    })
  }
  return out
}

/** A player tile: button `tv-angle-<n>`, labelled `Camera <angle>`, its value the tile's position. */
const TV_TILE = /^Camera (.+)$/

/**
 * The dump as a hierarchy the shared reader understands. A player tile is
 * named `<angle> angle`, as the phones and the web name theirs.
 */
export function tvHierarchy(elements: TvElement[]): HierarchyNode {
  return {
    children: elements
      .filter(element => element.bounds != null)
      .map(element => {
        const tile =
          element.identifier?.startsWith('tv-angle-') === true
            ? TV_TILE.exec(element.label ?? '')
            : null
        return {
          type: element.type,
          id: element.identifier ?? undefined,
          text:
            tile != null
              ? `${tile[1]}${LABELS.tileSuffix}`
              : element.label == null
                ? (element.value ?? undefined)
                : element.value == null
                  ? element.label
                  : `${element.label}, ${element.value}`,
          bounds: element.bounds!
        }
      })
  }
}

/** One tile of a look: the time burned into it in each picture, and what told whether it moves. */
export interface TvLookTile {
  angle: string
  times: [BurnedTime | null, BurnedTime | null]
  by: 'time' | 'pixels' | null
  advancing: boolean | null
  notice: string | null
}

/** What one look at the TV took and read, for the run's record. */
export interface TvLook {
  atMs: number
  hierarchyMs: number
  picturesMs: number
  lookMs: number
  /** Why there were no tiles, or no picture of them. */
  reason?: string
  tiles: TvLookTile[] | null
}

export interface TvOptions {
  remote: TvRemote
  capture: TvCapture
  /** TeamStation TV's bundle id. */
  bundleId: string
  /** The application's name as the dump's Application line gives it. */
  appName: string
  /** From the app's home to the game's multi-camera player, as remote steps. */
  joinSteps: string[]
  /** Refresh the signed-in home before joining a newly published live game. */
  restartForLive?: () => Promise<void>
  sleep?: Sleep
  now?: () => number
  /** Told of every look. */
  onLook?: (look: TvLook) => void
  /** Clicks of the transport across the whole bar. */
  stepsPerBar?: number
  maxMoves?: number
}

/** How long the player may take, from its first tiles, to play and put its opening panels away. */
export const PLAYER_START_MS = 60_000

/** The panels the player opens by itself as it starts. */
const OPENING_PANELS = ['tv-cameras-panel', 'tv-box-panel']
/** What lies over the grid, and takes the remote's presses, while it is up. */
const OVER_GRID = [...OPENING_PANELS, 'tv-scrubber']

/** A focused tile's white border, in points: its video starts that far in. */
const FOCUS_BORDER = 4

const upIn = (elements: TvElement[], identifiers: string[]): string[] =>
  identifiers.filter(id => elements.some(e => e.identifier === id))

/** The player's tiles in a dump, in the app's order of cameras. */
function playerTiles(
  elements: TvElement[]
): Array<TvElement & { bounds: Rect; identifier: string }> {
  return elements
    .filter(
      (e): e is TvElement & { bounds: Rect; identifier: string } =>
        e.bounds != null && /^tv-angle-\d+$/.test(e.identifier ?? '')
    )
    .sort(
      (a, b) =>
        Number(a.identifier.slice('tv-angle-'.length)) -
        Number(b.identifier.slice('tv-angle-'.length))
    )
}

/** Whether a tile covers the screen, and so hides the others. */
function fills(bounds: Rect, screen: Rect | null): boolean {
  return (
    screen != null &&
    bounds.width >= screen.width * 0.9 &&
    bounds.height >= screen.height * 0.9
  )
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** What `work` gave or threw, and how long it took. */
async function timed<T>(
  work: () => Promise<T>,
  now: () => number
): Promise<{ value?: T; error?: unknown; ms: number }> {
  const start = now()
  try {
    return { value: await work(), ms: now() - start }
  } catch (error) {
    return { error, ms: now() - start }
  }
}

function centreOf(rect: Rect): [number, number] {
  return [rect.x + rect.width / 2, rect.y + rect.height / 2]
}

export class TvSurface implements SoakSurfaceDriver {
  readonly name = 'tv'
  private readonly sleep: Sleep
  private readonly now: () => number
  /** The last look's times, for `readClocks`. */
  private clocks: TileClock[] = []

  constructor(private readonly options: TvOptions) {
    this.sleep = options.sleep ?? realSleep
    this.now = options.now ?? Date.now
  }

  /**
   * What the TV shows. The helper's snapshot is empty unless the app was named
   * first in the same call, so every dump names it: in front already, it stays.
   */
  private async dump(steps: string[] = []): Promise<TvElement[]> {
    return parseTvDump(
      await this.options.remote([
        `app:${this.options.bundleId}`,
        ...steps,
        'dump'
      ])
    )
  }

  /** Moves the focus to the element with this label, by the remote's arrows, and selects it. */
  async focusAndSelect(label: string, rowFirst = false): Promise<void> {
    let elements = await this.dump()
    for (let move = 0; move <= (this.options.maxMoves ?? 12); move++) {
      // The control itself first, the angle's tile only when there is no such control.
      const target =
        elements.find(e => e.bounds != null && e.label === label) ??
        elements.find(
          e => e.bounds != null && e.label === `${label}${LABELS.tileSuffix}`
        )
      if (target == null) throw new Error(`tv: no "${label}" on screen`)
      const focused = elements.find(e => e.focused && e.bounds != null)
      if (
        focused === target ||
        (focused?.label != null && focused.label === target.label)
      ) {
        await this.options.remote(['select'])
        return
      }
      let direction = 'down'
      if (focused != null) {
        const [tx, ty] = centreOf(target.bounds!)
        const [fx, fy] = centreOf(focused.bounds!)
        // The home screen's header is a separate focus row. A horizontal
        // press on Watch Game cannot enter it, whatever the distance to it.
        const separateRows =
          Math.abs(ty - fy) >=
          (target.bounds!.height + focused.bounds!.height) / 2
        direction =
          !(rowFirst && separateRows) && Math.abs(tx - fx) >= Math.abs(ty - fy)
            ? tx > fx
              ? 'right'
              : 'left'
            : ty > fy
              ? 'down'
              : 'up'
      }
      elements = await this.dump([direction, 'wait:0.5'])
    }
    throw new Error(`tv: could not reach "${label}"`)
  }

  async join(): Promise<void> {
    if (this.options.restartForLive != null) {
      await this.options.restartForLive()
      // Home may have been cached before any publisher started. Wait for the
      // live button itself; the header's Search button can have initial focus.
      for (let attempt = 0; attempt < 10; attempt++) {
        const elements = await this.dump(['wait:1'])
        const watch = elements.find(
          element =>
            element.identifier === 'tv-watch-game' &&
            element.label?.includes('Watch Live') === true
        )
        if (watch?.label == null) continue
        // Mason marks no focus on a TV. The home opens with it on this
        // button, so there is nowhere to move.
        if (elements.some(element => element.focused))
          await this.focusAndSelect(watch.label, true)
        else await this.options.remote(['select'])
        for (let check = 0; check < 10; check++) {
          const player = await this.dump(['wait:1'])
          if (
            player.some(
              element => element.identifier?.startsWith('tv-angle-') === true
            )
          ) {
            await this.untilPlaying()
            return
          }
        }
        throw new Error('tv: Watch Live did not open any camera tiles')
      }
      throw new Error('tv: refreshed home did not show Watch Live')
    }
    await this.options.remote([
      `app:${this.options.bundleId}`,
      'wait:3',
      ...this.options.joinSteps
    ])
  }

  /**
   * Waits until the player has started and its opening panels have gone. The
   * app draws the tiles before any video has loaded; once every camera has
   * loaded or failed it starts them all and opens the camera panel and the
   * box score for two seconds. So a look first shows the start (a panel, or a
   * tile whose burned-in time moves), and a hierarchy read after that look
   * then shows the grid with neither panel.
   */
  private async untilPlaying(): Promise<void> {
    const deadline = this.now() + PLAYER_START_MS
    let started = false
    for (;;) {
      const { probe, look, elements } = await this.look()
      const panels = upIn(elements, OPENING_PANELS)
      if (started && panels.length === 0 && playerTiles(elements).length > 0) {
        // The panels' slide out of the picture.
        await this.sleep(1000)
        return
      }
      started ||=
        panels.length > 0 ||
        (look.tiles ?? []).some(t => t.by === 'time' && t.advancing === true)
      if (this.now() >= deadline) {
        const limit = `${PLAYER_START_MS / 1000} s`
        if (!started && probe.reason?.includes(TV_PICTURE_GAP) === true) {
          throw new BlockedError(
            `${probe.reason}; whether the player started in ${limit} is unknown`
          )
        }
        const seen = (probe.tiles ?? [])
          .map(
            tile =>
              `${tile.angle} ${tile.advancing === true ? 'moving' : tile.advancing === false ? 'still' : 'unknown'}${tile.notice == null ? '' : ` "${tile.notice}"`}`
          )
          .join(', ')
        throw new Error(
          `tv: ${
            !started
              ? `the player did not start within ${limit}`
              : panels.length > 0
                ? `${panels.join(' and ')} still up after ${limit}`
                : `the player's tiles were gone after ${limit}`
          }: ${seen === '' ? (probe.reason ?? 'no tiles') : seen}`
        )
      }
      // A hierarchy that fails at once is not asked for again at once.
      if (elements.length === 0) await this.sleep(1000)
    }
  }

  /**
   * Makes this camera fill the screen. In the player's grid the app keeps
   * left, right and up for its transport, so only `down` moves the focus:
   * the focused tile, or the one directly below it, can be selected. With no
   * player tiles up, the angle's button in the camera panel is.
   */
  async cut(angle: string): Promise<void> {
    let elements = await this.dump()
    if (playerTiles(elements).length === 0) {
      await this.focusAndSelect(angle)
      return
    }
    for (let check = 1; upIn(elements, OVER_GRID).length > 0; check++) {
      if (check === 10) {
        throw new Error(
          `tv: ${upIn(elements, OVER_GRID).join(' and ')} still over the cameras`
        )
      }
      elements = await this.dump(['wait:1'])
    }
    const tiles = playerTiles(elements)
    const label = `Camera ${angle}`
    const target = tiles.find(tile => tile.label === label)
    if (target == null) throw new Error(`tv: no "${label}" on screen`)
    const { screen: full } = readScreen(tvHierarchy(elements))
    // Where the app puts the focus when none is marked: the camera that
    // fills the screen, else the first.
    const from =
      tiles.find(tile => tile.focused) ??
      tiles.find(tile => fills(tile.bounds, full)) ??
      tiles[0]
    if (target === from) await this.options.remote(['select'])
    else if (target === directlyBelow(from, tiles))
      await this.options.remote(['down', 'wait:0.5', 'select'])
    else {
      throw new BlockedError(
        `${TV_SWIPE_GAP}: ${angle} is not directly below the focused camera, and only a swipe moves the focus any other way`
      )
    }
    for (let check = 0; check < 10; check++) {
      const after = await this.dump(['wait:1'])
      const { screen } = readScreen(tvHierarchy(after))
      const shown = playerTiles(after).find(tile => tile.label === label)
      if (shown != null && fills(shown.bounds, screen)) return
    }
    throw new Error(`tv: "${label}" did not fill the screen`)
  }

  async scrub(fraction: number): Promise<void> {
    const read = readScreen(tvHierarchy(await this.dump()))
    const from = read.bar?.fraction ?? 0.5
    const clicks = Math.min(
      40,
      Math.round(Math.abs(fraction - from) * (this.options.stepsPerBar ?? 20))
    )
    const key = fraction >= from ? 'right' : 'left'
    if (clicks > 0)
      await this.options.remote(Array.from({ length: clicks }, () => key))
  }

  async rapidScrub(fractions: number[], intervalMs = 1000): Promise<void> {
    for (const [index, fraction] of fractions.entries()) {
      if (index > 0) await this.sleep(intervalMs)
      await this.scrub(fraction)
    }
  }

  async skip(steps: number[] = DEFAULT_SKIPS): Promise<void> {
    await this.options.remote(steps.map(step => (step < 0 ? 'left' : 'right')))
  }

  /** Rewind on the transport, the hold, then fast-forward back. */
  async slowMotion(holdMs: number): Promise<void> {
    await this.options.remote(['left', `wait:${holdMs / 1000}`, 'right'])
  }

  /**
   * TeamStation TV has no Jump to present: the end of its transport bar is
   * the live point, so a bar's length of presses to the right reaches it from
   * anywhere on the bar.
   */
  async jumpToPresent(): Promise<void> {
    await this.options.remote(
      Array.from({ length: this.options.stepsPerBar ?? 20 }, () => 'right')
    )
  }

  async exitAndReenter(waitMs = 10000): Promise<void> {
    await this.options.remote(['menu'])
    await this.sleep(waitMs)
    if (this.options.restartForLive != null) await this.join()
    else await this.focusAndSelect(LABELS.openAngles)
  }

  /** Home, then the app again from its icon, then back into the game's player. */
  async relaunch(): Promise<void> {
    await this.options.remote(['home', 'wait:2'])
    await this.join()
  }

  /** The burned-in times of the last look's second picture: the look's motion and moments come from one pair. */
  async readClocks(): Promise<TileClock[]> {
    return this.clocks
  }

  async probe(): Promise<SurfaceProbe> {
    return (await this.look()).probe
  }

  /** One look: the hierarchy and the two pictures, asked for together. */
  private async look(): Promise<{
    probe: SurfaceProbe
    look: TvLook
    elements: TvElement[]
  }> {
    const atMs = this.now()
    this.clocks = []
    const [dumped, pictured] = await Promise.all([
      timed(async () => await this.dump(), this.now),
      timed(this.options.capture, this.now)
    ])
    const elements = dumped.value ?? []
    const noPicture =
      pictured.error == null
        ? undefined
        : `no picture: ${messageOf(pictured.error)}`
    const { probe, tiles } = this.read(
      elements,
      dumped.error,
      pictured.value,
      noPicture
    )
    const look: TvLook = {
      atMs,
      hierarchyMs: dumped.ms,
      picturesMs: pictured.ms,
      lookMs: this.now() - atMs,
      ...(probe.reason == null ? {} : { reason: probe.reason }),
      tiles
    }
    this.options.onLook?.(look)
    return { probe, look, elements }
  }

  /** What a look's hierarchy and pictures show, tile by tile. */
  private read(
    elements: TvElement[],
    failed: unknown,
    pictures: TvPictures | undefined,
    noPicture: string | undefined
  ): { probe: SurfaceProbe; tiles: TvLookTile[] | null } {
    const nothing = (
      foreground: boolean | null,
      why: string
    ): { probe: SurfaceProbe; tiles: null } => ({
      probe: {
        tiles: null,
        bar: null,
        foreground,
        reason: `tv: ${why}${noPicture == null ? '' : `; ${noPicture}`}`
      },
      tiles: null
    })
    if (failed != null) return nothing(null, messageOf(failed))
    const app = elements.find(element => element.type === 'Application')
    const foreground = app == null ? null : app.label === this.options.appName
    const read = readScreen(tvHierarchy(elements))
    const { screen } = read
    if (screen == null) return nothing(foreground, 'empty dump')
    // Without a picture the dump still says which angles are up, their
    // notices and the bar; only whether each one moves is unknown.
    let seen: [Image, Image] | undefined
    let reason = noPicture
    try {
      if (pictures != null)
        seen = [decodePng(pictures[0]), decodePng(pictures[1])]
    } catch {
      reason = `no picture: ${TV_PICTURE_GAP}: the capture card's picture could not be read`
    }
    const whole = read.tiles.find(tile => fills(tile.bounds, screen))
    const tiles = read.tiles.map((tile): TvLookTile => {
      const { angle, bounds, notice } = tile
      // A tile behind the one that fills the screen is not in the picture.
      const motion =
        seen == null || (whole != null && whole !== tile)
          ? { times: NO_TIMES, by: null, advancing: null }
          : motionOf(seen, bounds, screen)
      return { angle, ...motion, notice }
    })
    this.clocks = tiles.map(({ angle, times }) => ({
      angle,
      reading:
        times[1] == null
          ? null
          : { msOfDay: times[1].ms, label: null, confidence: 1 }
    }))
    return {
      probe: {
        tiles: tiles.map(({ angle, advancing, notice }) => ({
          angle,
          advancing,
          notice
        })),
        bar: read.bar?.fraction ?? null,
        foreground,
        ...(reason == null ? {} : { reason: `tv: ${reason}` })
      },
      tiles
    }
  }
}

const NO_TIMES: [null, null] = [null, null]

/**
 * Whether a tile moved between a look's two pictures: by its burned-in time
 * where both read, since a dimmed clock changes too few pixels to tell, and
 * by its pixels otherwise (a white flash, the app's panel over a camera with
 * no video).
 */
function motionOf(
  [a, b]: [Image, Image],
  bounds: Rect,
  screen: Rect
): Pick<TvLookTile, 'times' | 'by' | 'advancing'> {
  const scale = a.width / (screen.x + screen.width)
  const timeIn = (picture: Image): BurnedTime | null =>
    readBurnedTime(
      picture,
      {
        x: bounds.x * scale,
        y: bounds.y * scale,
        w: bounds.width * scale,
        h: bounds.height * scale
      },
      FOCUS_BORDER * scale
    )
  const times: TvLookTile['times'] = [timeIn(a), timeIn(b)]
  if (times[0] != null && times[1] != null)
    return { times, by: 'time', advancing: times[0].ms !== times[1].ms }
  return {
    times,
    by: 'pixels',
    advancing: regionAdvancing(a, b, bounds, scale)
  }
}

/** The tile of the next row whose column this one is in, if any. */
function directlyBelow<T extends { bounds: Rect }>(
  from: T,
  tiles: T[]
): T | undefined {
  const [x] = centreOf(from.bounds)
  const bottom = from.bounds.y + from.bounds.height
  return tiles
    .filter(
      ({ bounds }) =>
        bounds.y >= bottom - 1 && x > bounds.x && x < bounds.x + bounds.width
    )
    .sort((a, b) => a.bounds.y - b.bounds.y)[0]
}

/** The slice of the attached Mason TV the remote uses. */
export interface TvDevice {
  pressKey: (options: { key: string }) => Promise<unknown>
  launchApp: (options: { appId: string; stopApp?: boolean }) => Promise<unknown>
  stopApp: (options: { appId: string }) => Promise<unknown>
  hierarchy: () => Promise<unknown>
}

/** The Siri Remote's buttons a step may name, and the key Mason presses for each. */
export const TV_BUTTONS: ReadonlyMap<string, string> = new Map([
  ['up', 'up'],
  ['down', 'down'],
  ['left', 'left'],
  ['right', 'right'],
  ['select', 'select'],
  ['menu', 'menu'],
  ['playpause', 'playPause'],
  ['home', 'home']
])

/** A node of Mason's hierarchy, with the value a dump line may carry. */
export type TvNode = HierarchyNode & { value?: string }

function dumpWord(text: string): string {
  // Backslashes first, so a quote's escape is never read as an escaped backslash.
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
}

/**
 * Mason's hierarchy as XCUIElement's debug description, one element per
 * line, indented by depth: what `parseTvDump` reads (type, frame,
 * identifier, label, value, focus).
 */
export function tvDumpText(root: unknown): string {
  const lines: string[] = []
  const visit = (node: TvNode, depth: number): void => {
    const named = (node.type ?? '')
      .replace(/[^\w ]/g, '')
      .replace(/^[^A-Za-z]+/, '')
    const type = named === '' ? 'Other' : named
    const parts = [
      `${'  '.repeat(depth)}${type}`,
      `0x${lines.length.toString(16)}`
    ]
    const b = node.bounds
    if (b != null) {
      parts.push(
        `{{${b.x.toFixed(1)}, ${b.y.toFixed(1)}}, {${b.width.toFixed(1)}, ${b.height.toFixed(1)}}}`
      )
    }
    if (node.id != null && node.id !== '')
      parts.push(`identifier: '${dumpWord(node.id)}'`)
    if (node.text != null && node.text !== '')
      parts.push(`label: '${dumpWord(node.text)}'`)
    if (node.value != null && node.value !== '')
      parts.push(`value: ${node.value.replace(/[,\r\n]/g, ' ')}`)
    if (node.focused === true) parts.push('Focused')
    lines.push(parts.join(', '))
    for (const child of node.children ?? []) visit(child, depth + 1)
  }
  if (root != null && typeof root === 'object') visit(root, 0)
  return lines.join('\n')
}

/**
 * The remote as calls on the attached Mason TV, one per step, in order: a
 * button is a remote press, `app:<id>` brings that app to the front (launched
 * if it is not running, never restarted), `wait:<s>` sleeps, and `dump`
 * reads the hierarchy as `tvDumpText`. It answers what its dumps showed.
 * An unknown step is a harness error naming it.
 */
export function masonTvRemote(
  device: TvDevice | Promise<TvDevice>,
  sleep: Sleep = realSleep
): TvRemote {
  return async steps => {
    const m = await device
    const shown: string[] = []
    for (const step of steps) {
      const key = TV_BUTTONS.get(step)
      const wait = /^wait:(\d+(?:\.\d+)?)$/.exec(step)
      if (key != null) await m.pressKey({ key })
      else if (step.startsWith('app:') && step.length > 4)
        await m.launchApp({ appId: step.slice(4), stopApp: false })
      else if (wait != null) await sleep(Number(wait[1]) * 1000)
      else if (step === 'dump') shown.push(tvDumpText(await m.hierarchy()))
      else throw new HarnessError(`tv: no remote step "${step}"`)
    }
    return shown.join('\n')
  }
}

/** The reason's prefix for a camera only a swipe reaches, which Mason cannot make on the TV. */
export const TV_SWIPE_GAP = 'mason-gap:tv-swipe'

/** The reason's prefix for a TV whose capture card gives no picture: the bench's card, not Mason's. */
export const TV_PICTURE_GAP = 'setup-gap:tv-picture'

/** After this many failures in a row the card is left alone for `CARD_PAUSE_MS`. */
const CARD_FAILURES = 3
/**
 * How long a card that keeps failing is left alone. With the try after it,
 * shorter than every window a cut's recovery is judged in, so a card that is
 * back is seen again inside the window.
 */
export const CARD_PAUSE_MS = 60_000

/**
 * The TV's pictures from its capture card, the second saved to `out` in the
 * run directory. No picture is Blocked `setup-gap:tv-picture`, with the
 * card's cause; the probe makes that one look's motion unknown, never the
 * run's. After three failures in a row the last cause is answered at once for
 * a minute, and the card then tried once: a dead card costs a long run little.
 */
export function cardTvCapture(
  read: () => Promise<TvPictures>,
  out: string,
  write: (file: string, data: Uint8Array) => void,
  now: () => number = Date.now
): TvCapture {
  let failures = 0
  let pausedUntil = 0
  let cause = ''
  return async () => {
    let pictures: TvPictures | undefined
    if (failures < CARD_FAILURES || now() >= pausedUntil) {
      try {
        pictures = await read()
        failures = 0
      } catch (error) {
        cause = messageOf(error)
        failures++
        pausedUntil = now() + CARD_PAUSE_MS
      }
    }
    if (pictures != null) {
      write(out, pictures[1])
      return pictures
    }
    throw new BlockedError(
      `${TV_PICTURE_GAP}: the capture card gave no picture of the TV: ${cause}`
    )
  }
}
