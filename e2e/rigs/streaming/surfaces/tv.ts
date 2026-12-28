import { BlockedError, HarnessError } from '../../../core/result'
import { readClock, type TileClock } from '../clockReader'
import { type HierarchyNode, readScreen } from './hierarchy'
import { decodePng, type Rect, regionAdvancing } from './regions'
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
 * `parseTvDump` reads, and from two of its pictures a moment apart
 * (`masonTvCapture`). The remote only clicks, so a slow-motion hold is the
 * transport's rewind and fast-forward.
 */

export type TvRemote = (steps: string[]) => Promise<string>
export type TvCapture = () => Promise<Uint8Array>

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

/**
 * Each tile's burned-in clock, from a picture of the TV and the dump that
 * places the tiles in it. One picture holds every tile, so their clocks were
 * showing at the same moment.
 */
export function tvClocks(dump: string, png: Uint8Array): TileClock[] {
  const { screen, tiles } = readScreen(tvHierarchy(parseTvDump(dump)))
  if (screen == null) return []
  const picture = decodePng(png)
  const scale = picture.width / (screen.x + screen.width)
  return tiles.map(({ angle, bounds }) => ({
    angle,
    reading: readClock(picture, {
      x: bounds.x * scale,
      y: bounds.y * scale,
      w: bounds.width * scale,
      h: bounds.height * scale
    })
  }))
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
  frameGapMs?: number
  /** Clicks of the transport across the whole bar. */
  stepsPerBar?: number
  maxMoves?: number
}

function centreOf(rect: Rect): [number, number] {
  return [rect.x + rect.width / 2, rect.y + rect.height / 2]
}

export class TvSurface implements SoakSurfaceDriver {
  readonly name = 'tv'
  private readonly sleep: Sleep

  constructor(private readonly options: TvOptions) {
    this.sleep = options.sleep ?? realSleep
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
        // A hierarchy may mark no focus at all (Mason's of a TV does not).
        // The home opens with it on this button, so there is nowhere to move.
        if (elements.some(element => element.focused))
          await this.focusAndSelect(watch.label, true)
        else await this.options.remote(['select'])
        for (let check = 0; check < 10; check++) {
          const player = await this.dump(['wait:1'])
          if (
            player.some(
              element => element.identifier?.startsWith('tv-angle-') === true
            )
          )
            return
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

  /** The camera panel's selection: the angle's button, then back to the picture. */
  async cut(angle: string): Promise<void> {
    await this.focusAndSelect(angle)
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

  async probe(): Promise<SurfaceProbe> {
    let elements: TvElement[]
    try {
      elements = await this.dump()
    } catch (error) {
      return {
        tiles: null,
        bar: null,
        foreground: null,
        reason: `tv: ${(error as Error).message}`
      }
    }
    const app = elements.find(element => element.type === 'Application')
    const foreground = app == null ? null : app.label === this.options.appName
    const read = readScreen(tvHierarchy(elements))
    if (read.screen == null) {
      return { tiles: null, bar: null, foreground, reason: 'tv: empty dump' }
    }
    const bar = read.bar?.fraction ?? null
    // Without a picture the dump still says which angles are up, their
    // notices and the bar; only whether each one moves is unknown.
    let a: ReturnType<typeof decodePng>
    let b: ReturnType<typeof decodePng>
    try {
      const first = await this.options.capture()
      await this.sleep(this.options.frameGapMs ?? 2000)
      const second = await this.options.capture()
      a = decodePng(first)
      b = decodePng(second)
    } catch (error) {
      return {
        tiles: read.tiles.map(tile => ({
          angle: tile.angle,
          advancing: null,
          notice: tile.notice
        })),
        bar,
        foreground,
        reason: `tv: no picture: ${(error as Error).message}`
      }
    }
    const scale = a.width / (read.screen.x + read.screen.width)
    return {
      tiles: read.tiles.map(tile => ({
        angle: tile.angle,
        advancing: regionAdvancing(a, b, tile.bounds, scale),
        notice: tile.notice
      })),
      bar,
      foreground
    }
  }
}

/** The slice of the attached Mason TV the remote and the capture use. */
export interface TvDevice {
  pressKey: (options: { key: string }) => Promise<unknown>
  launchApp: (options: { appId: string; stopApp?: boolean }) => Promise<unknown>
  stopApp: (options: { appId: string }) => Promise<unknown>
  hierarchy: () => Promise<unknown>
  screenshot: () => Promise<Uint8Array>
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

/** The reason's prefix for a TV whose picture Mason does not give. */
export const TV_PICTURE_GAP = 'mason-gap:tv-picture'

/**
 * The TV's picture through Mason, saved to `out` in the run directory. No
 * picture is Blocked `mason-gap:tv-picture`; the probe makes that one look's
 * motion unknown, never the run's.
 */
export function masonTvCapture(
  device: TvDevice | Promise<TvDevice>,
  out: string,
  write: (file: string, data: Uint8Array) => void
): TvCapture {
  return async () => {
    const picture = await (await device).screenshot()
    if (picture == null || picture.length === 0) {
      throw new BlockedError(
        `${TV_PICTURE_GAP}: Mason gave no picture of the TV`
      )
    }
    write(out, picture)
    return picture
  }
}
