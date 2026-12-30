import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import type { FixtureManifest } from '../../../../src/server/dev/fixtures/accounts'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  encode,
  recordScreen,
  stillFrames,
  videoSeconds,
  videoSize
} from '../../../core/video'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  endLiveStream,
  type LiveCamera,
  liveCamera,
  pause
} from '../../../rigs/media/liveCamera'
import { apiToken } from '../../../rigs/media/recordingSeek'
import {
  stackApi,
  stackControl,
  stackMedia
} from '../../../rigs/media/stackSpace'
import {
  appShown,
  cellsApart,
  cellsOf,
  framesApart,
  gapLine,
  keptMoving,
  movementOf,
  movesAgain,
  onceInPlace,
  playedFrom,
  playedOn,
  readingLine,
  type ReturnPicture,
  SAME_SCREEN,
  SETTLED_BY_MS,
  STANDS_MS,
  stoodAfterReload,
  tilePlayedOn,
  TOGETHER_FRAMES,
  untilGone
} from '../../../rigs/playback/appReturn'
import {
  type CounterReading,
  readCounter
} from '../../../rigs/playback/counter'
import {
  centre,
  findExact,
  flatten,
  type Found,
  type HierarchyNode,
  playerRect,
  pngHeight,
  pngWidth,
  sampleScreens,
  screenshotWidth,
  scrollToFit,
  type Shot,
  toPixels
} from '../../../rigs/playback/device'
import {
  diffSeries,
  type MotionSample,
  type Rect,
  samplesOf
} from '../../../rigs/playback/motion'
import { CARD_SWIPE, scrollForCard } from '../../../rigs/playback/phoneSteps'
import {
  askReturnLimit,
  PLAYING_BLACK_MS,
  RELOADED_BUDGET_MS,
  seenBeforeReload
} from '../../../rigs/playback/returnReload'
import { contentRect, counterBox } from '../../../rigs/playback/testPattern'
import { STEP_RULES } from '../../../rigs/playback/verdict'

/**
 * Leaving the phone app while a picture plays, and coming back: the picture
 * plays on from where it stopped, without a tap, and one the viewer paused
 * stays paused. The pictures are test pattern with the frame number burned
 * in, read off the phone's own screen before leaving and after returning.
 *
 * Every step's readings are recorded before anything is judged, and a
 * failing step does not hide the ones after it: the scenario fails at its
 * end with each step's reasons. A step whose counter could not be read before
 * leaving, or whose return was not filmed, is blocked, not failed; a picture
 * that is black after the return has failed.
 */

const SAMPLE_MS = 400
/** How long after a return the picture is kept as proof. */
const WATCH_MS = 12_000
/** How much longer than its start budget a picture is watched. */
const PLAY_MS = 8000
/** Home may replace its card's player on Android, and open it afresh. */
const HOME_BUDGET_MS = { ios: STEP_RULES.startBudgetMs, android: 8000 }
/** How old a broadcast is when a card opened on it joins on its cushion. */
const CUSHION_AGE_MS = 100_000
/** How long a live game joined early is watched before it is paused. */
const EARLY_WATCH_MS = 50_000
/** How long the return is filmed at least, and once the launch has answered. */
const FILM_MS = 8000
const FILM_AFTER_LAUNCH_MS = 3000
/** How long the picture is filmed playing before the app is left. */
const LEAVE_MS = 1500
/** How long leaving is filmed after Home: its sound says when a loud picture stopped. */
const LEFT_MS = 2500
/** How long a picture that stays black is watched for coming back by itself. */
const BLACK_WATCH_MS = 60_000
/** The longest an iPhone plays on after the Home press. */
const PLAYS_ON_MS = 2500
/** Below the slowest film's own rate, so no picture is cut from it twice. */
const FILM_FPS = 5
/** How long a live angle is sent for: longer than the scenario. */
const LIVE_SECONDS = 1800
/** From the live card's label to its picture, as a share of the picture's width. */
const CARD_PAD = 30 / 327
const SETTINGS = {
  ios: 'com.apple.Preferences',
  android: 'com.android.settings'
}
/**
 * The Android phone's role, its own so that `installs` can name a build for
 * it alone.
 */
const ANDROID_PHONE = 'android-phone'

interface Tile {
  name: string
  rect: Rect
}

/** One tile's readings of the pictures a step took. */
type Readings = Record<string, CounterReading[]>

interface Still {
  file: string
  atMs: number
}

/** An absence: its films, the screenshots after it, and its times. */
interface Absence {
  leaving: Still[]
  shots: Still[]
  /** How many of `shots`, from the first, are the return's film. */
  filmed: number
  homeAskedMs: number
  homeAnsweredMs: number
  awayAtMs: number
  returnedAtMs: number
  answeredMs: number
  /** When the app was on the screen again; null when the film cannot say. */
  shownAtMs: number | null
  /** What was wrong with the launch, not the player. */
  launch: string[]
}

class PhoneApp {
  readonly m: any
  readonly appId: string
  readonly platform: 'ios' | 'android'
  readonly failures: string[] = []
  readonly unread: string[] = []
  private readonly dir: string
  private readonly lines: string[] = []
  private readonly evidence: unknown[] = []
  private screen = { width: 0, height: 0 }
  private batch = 0

  constructor(private readonly ctx: HarnessContext) {
    this.platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
    this.appId = ctx.app(`teamstation-${this.platform}`)
    this.m = ctx.attached(ctx.surface === 'ios-app' ? 'phone' : ANDROID_PHONE)
    this.dir = ctx.artifact('app-return')
    mkdirSync(this.dir, { recursive: true })
  }

  say(line: string): void {
    this.lines.push(line)
    console.log(`[app-return ${this.ctx.surface}] ${line}`)
    writeFileSync(join(this.dir, 'readings.log'), `${this.lines.join('\n')}\n`)
  }

  keep(step: string, evidence: object): void {
    this.evidence.push({ step, ...evidence })
    writeFileSync(
      join(this.dir, 'readings.json'),
      `${JSON.stringify(this.evidence, null, 1)}\n`
    )
  }

  /**
   * When the app can last have played before it was away. Android stops the
   * player with the Home press. iOS lets it play on out of sight for about
   * two seconds, on develop too: until Settings is in front, or `PLAYS_ON_MS`
   * when Settings is opened later than that.
   */
  awayFrom(gone: Absence): number {
    return this.platform === 'android'
      ? gone.homeAnsweredMs
      : Math.min(gone.awayAtMs, gone.homeAskedMs + PLAYS_ON_MS)
  }

  /** A step's reasons: a return that was not filmed has no clock to judge by. */
  reasonsOf(gone: Absence, reasons: readonly string[]): string[] {
    return gone.filmed === 0 ? gone.launch : [...gone.launch, ...reasons]
  }

  /** How long the picture was black after it was first readable, if it was. */
  sayGaps(step: string, after: readonly CounterReading[], gone: Absence): void {
    const gaps = gapLine(after, gone.shownAtMs ?? gone.returnedAtMs)
    if (gaps != null)
      this.say(
        `${step}: unread after its first frame, from the app being on screen: ${gaps}`
      )
  }

  /** A start, counted from the return being asked for and from the app being shown. */
  since(gone: Absence, startMs: number | null): string {
    if (startMs == null) return 'at no time'
    const { returnedAtMs, shownAtMs } = gone
    return shownAtMs == null
      ? `${startMs} ms after the return was asked for`
      : `${startMs + shownAtMs - returnedAtMs} ms after the return was asked for, ${startMs} ms after the app was on screen`
  }

  /** Records a step's verdict; `unread` reasons block rather than fail. */
  judge(step: string, reasons: readonly string[]): void {
    const unread = reasons.filter(one =>
      /^(no counter|only \d+ readable|.*the return was not filmed)/.test(one)
    )
    const failed = reasons.filter(one => !unread.includes(one))
    this.say(
      `${step}: ${reasons.length === 0 ? 'PASS' : `${failed.length > 0 ? 'FAIL' : 'NOT MEASURED'} ${reasons.join('; ')}`}`
    )
    this.failures.push(...failed.map(one => `${step}: ${one}`))
    this.unread.push(...unread.map(one => `${step}: ${one}`))
  }

  finish(): void {
    expect(this.failures).deep.equals([])
    if (this.unread.length > 0)
      throw new BlockedError(`not measured: ${this.unread.join(' | ')}`)
  }

  async look(): Promise<{ root: HierarchyNode; nodes: Found[] }> {
    const root = (await this.m.hierarchy()) as HierarchyNode
    if ((root.bounds?.width ?? 0) > 0 && this.platform === 'ios')
      this.screen = { width: root.bounds!.width, height: root.bounds!.height }
    else if (this.screen.width === 0) {
      // Android's root has no bounds: its points are the screenshot's pixels.
      const shot = (await this.m.screenshot()) as Uint8Array
      this.screen = { width: pngWidth(shot), height: pngHeight(shot) }
    }
    return { root, nodes: flatten(root) }
  }

  async shot(name: string): Promise<void> {
    writeFileSync(this.ctx.artifact(name), await this.m.screenshot())
  }

  /** Asks for what `find` answers until it does, or fails with the screen kept. */
  async wait<T>(
    what: string,
    find: (screen: { root: HierarchyNode; nodes: Found[] }) => T | null,
    timeoutMs = 30_000
  ): Promise<T> {
    const until = Date.now() + timeoutMs
    for (;;) {
      const screen = await this.look()
      const found = find(screen)
      if (found != null) return found
      if (Date.now() > until) {
        await this.shot(`missing-${Date.now()}.png`)
        writeFileSync(
          join(this.dir, 'missing.json'),
          JSON.stringify(screen.root, null, 1)
        )
        throw new Error(`no ${what} on screen`)
      }
      await pause(500)
    }
  }

  async tap(rect: Rect): Promise<void> {
    const at = centre(rect, this.screen)
    await this.m.tapOn({ point: `${at.x},${at.y}`, retryTapIfNoChange: false })
  }

  async swipe(start: string, end: string, duration = 400): Promise<void> {
    await this.m.swipe({ start, end, duration })
  }

  async signIn(): Promise<void> {
    await this.ctx.signIn('viewer', this.m)
    const later = findExact((await this.look()).nodes, 'Not Now')
    if (later.length > 0) await this.tap(later[0].rect)
  }

  async open(path: string): Promise<void> {
    await openInApp(this.m, this.appId, appLink(path))
  }

  /** Screenshots for `ms`, in a directory of their own. */
  async sample(name: string, ms: number): Promise<Shot[]> {
    return await sampleScreens(
      this.m,
      join(
        this.dir,
        'shots',
        `${String(++this.batch).padStart(2, '0')}-${name}`
      ),
      Date.now() + ms,
      SAMPLE_MS
    )
  }

  /** A picture's pixels to a point of the screen, as last looked at. */
  scaleOf(file: string): number {
    return screenshotWidth(readFileSync(file)) / this.screen.width
  }

  /** Each tile's counter in each picture. */
  async read(
    shots: ReadonlyArray<Shot | { file: string; atMs: number }>,
    tiles: readonly Tile[]
  ): Promise<Readings> {
    const out: Readings = {}
    for (const tile of tiles) out[tile.name] = []
    for (const shot of shots) {
      const scale = this.scaleOf(shot.file)
      for (const tile of tiles) {
        const crop = tile.name.replace(/[^A-Za-z0-9]+/g, '-')
        const { file, ...times } = shot as Shot
        out[tile.name].push({
          ...times,
          frame: await readCounter(
            file,
            counterBox(contentRect(toPixels(tile.rect, scale))),
            `${file}.${crop}.counter.png`
          )
        })
      }
    }
    return out
  }

  /**
   * The readings of a return: its film's from where the app is in place, then
   * the rest. From `wholeFromMs`, when the app is long in place, every one is
   * kept, so that a frame shown for one picture is not lost.
   */
  async readReturn(
    gone: Pick<Absence, 'shots' | 'filmed'>,
    tiles: readonly Tile[],
    wholeFromMs = Infinity
  ): Promise<Readings> {
    const film = await this.read(gone.shots.slice(0, gone.filmed), tiles)
    const rest = await this.read(gone.shots.slice(gone.filmed), tiles)
    return Object.fromEntries(
      tiles.map(({ name }) => [
        name,
        [
          ...onceInPlace(film[name].filter(one => one.atMs < wholeFromMs)),
          ...film[name].filter(one => one.atMs >= wholeFromMs),
          ...rest[name]
        ]
      ])
    )
  }

  /**
   * The tiles' readings while they play, sampled just before a step. A
   * picture that stands still is given a tap, the way a person starts it.
   */
  async playing(
    step: string,
    tiles: readonly Tile[],
    /** Whether a tap plays the picture: on the home card it opens the game. */
    taps = true
  ): Promise<Readings> {
    for (let tries = 0; ; tries++) {
      const seen = await this.read(
        await this.sample(`${step}-before`, 2500),
        tiles
      )
      const moves = tiles.every(tile => movementOf(seen[tile.name], 0).moving)
      if (moves) return seen
      if (tries === 4) {
        await this.shot(`not-playing-${step}.png`)
        throw new Error(
          `${step}: the picture was not playing before it: ${JSON.stringify(seen)}`
        )
      }
      // A slow start is waited for once; after that, a tap.
      if (taps && tries > 0) await this.toggle(tiles)
      await pause(3000)
    }
  }

  /** A tap on the middle of the pictures: play or pause. */
  async toggle(tiles: readonly Tile[]): Promise<void> {
    const left = Math.min(...tiles.map(tile => tile.rect.x))
    const top = Math.min(...tiles.map(tile => tile.rect.y))
    const right = Math.max(...tiles.map(tile => tile.rect.x + tile.rect.w))
    const bottom = Math.max(...tiles.map(tile => tile.rect.y + tile.rect.h))
    await this.tap({ x: left, y: top, w: right - left, h: bottom - top })
  }

  /** The screen filmed around `action`, as stills with their times. */
  async film(
    name: string,
    fps: number,
    action: () => Promise<void>
  ): Promise<Still[]> {
    const asked = Date.now()
    let endedMs = 0
    const recorded = await recordScreen(this.m, this.dir, name, async () => {
      await action()
      endedMs = Date.now()
    })
    // Counted back from when it was asked to stop, by its own length: an
    // Android phone's first picture comes most of a second after the
    // recorder has answered.
    const seconds = videoSeconds(recorded.file)
    const startedMs = Math.max(asked, endedMs - seconds * 1000)
    this.say(
      `${name}: filmed ${seconds.toFixed(1)} s at ${videoSize(recorded.file).width} px wide, from ${Math.round(startedMs - asked)} ms after it was asked for`
    )
    return stillFrames(recorded.file, join(this.dir, 'film', name), fps).map(
      still => ({
        file: still.file,
        atMs: Math.round(startedMs + still.atSec * 1000)
      })
    )
  }

  /** Each film picture held to the still screens before and during the absence. */
  held(
    film: readonly Still[],
    awayShot: Uint8Array,
    appShot: Uint8Array,
    tiles: readonly Tile[]
  ): { pictures: ReturnPicture[]; apart: number } {
    const cells = (png: Uint8Array): ReturnType<typeof cellsOf> =>
      cellsOf(PNG.sync.read(Buffer.from(png)))
    const { width, height } = this.screen
    const playing = tiles.map(({ rect }) => ({
      x: rect.x / width,
      y: rect.y / height,
      w: rect.w / width,
      h: rect.h / height
    }))
    const away = cells(awayShot)
    const app = cells(appShot)
    return {
      apart: cellsApart(away, app, playing),
      pictures: film.map(({ file, atMs }) => {
        const shown = cells(readFileSync(file))
        return {
          atMs,
          fromAway: cellsApart(shown, away, playing),
          fromApp: cellsApart(shown, app, playing)
        }
      })
    }
  }

  /**
   * Leaves for Settings, stays away, and comes back, filming both, and
   * samples the rest. `awayAtMs` is when Settings was in front;
   * `returnedAtMs` when the app was asked for.
   */
  async away(
    step: string,
    tiles: readonly Tile[],
    awayMs: number,
    budgetMs: number = STEP_RULES.startBudgetMs
  ): Promise<Absence> {
    const appShot = (await this.m.screenshot()) as Uint8Array
    let homeAskedMs = 0
    let homeAnsweredMs = 0
    const leave = async (): Promise<void> => {
      homeAskedMs = Date.now()
      await this.m.pressKey({ key: 'Home' })
      homeAnsweredMs = Date.now()
    }
    let leaving: Still[] = []
    try {
      leaving = await this.film(`${step}-leave`, FILM_FPS * 2, async () => {
        await pause(LEAVE_MS)
        await leave()
        await pause(LEFT_MS)
      })
    } catch (error) {
      // Mason could not film it: the screenshots before still say where it was.
      if (homeAskedMs === 0) await leave()
      this.say(`${step}: leaving not filmed: ${String(error).slice(0, 300)}`)
    }
    await this.m.launchApp({ appId: SETTINGS[this.platform] })
    const awayAtMs = Date.now()
    await pause(Math.min(1000, awayMs))
    const awayShot = (await this.m.screenshot()) as Uint8Array
    await pause(awayAtMs + awayMs - Date.now())
    let returnedAtMs = 0
    let answeredMs = 0
    const back = async (): Promise<void> => {
      returnedAtMs = Date.now()
      await this.m.launchApp({ appId: this.appId, stopApp: false })
      answeredMs = Date.now()
    }
    let film: Still[] = []
    try {
      film = await this.film(`${step}-return`, FILM_FPS, async () => {
        await pause(500)
        await back()
        await pause(
          Math.max(returnedAtMs + FILM_MS, answeredMs + FILM_AFTER_LAUNCH_MS) -
            Date.now()
        )
      })
    } catch (error) {
      if (returnedAtMs === 0) await back()
      this.say(`${step}: return not filmed: ${String(error).slice(0, 300)}`)
    }
    const shots = await this.sample(
      `${step}-after`,
      Math.max(3000, returnedAtMs + WATCH_MS - Date.now())
    )
    await this.shot(`${this.platform}-${step}-12s.png`)
    const left = this.held(leaving, awayShot, appShot, tiles).pictures.find(
      one => one.atMs >= homeAskedMs && one.fromApp > SAME_SCREEN.app
    )
    this.say(
      `${step}: the app began to leave the screen ${left == null ? 'at no moment the film can tell' : `${left.atMs - homeAskedMs} ms after the Home press`}`
    )
    const { pictures, apart } = this.held(film, awayShot, appShot, tiles)
    const { shownAtMs, reasons: launch } = appShown(
      pictures,
      returnedAtMs,
      apart
    )
    this.say(
      `${step}: the launch answered ${answeredMs - returnedAtMs} ms after the return was asked for; the app was on screen ${shownAtMs == null ? 'at no moment the film can tell' : `at ${shownAtMs - returnedAtMs} ms`}`
    )
    this.keep(`${step}, the app coming up`, { apart, pictures })
    const moreMs = (shownAtMs ?? returnedAtMs) + budgetMs + PLAY_MS - Date.now()
    if (moreMs > 0) shots.push(...(await this.sample(`${step}-later`, moreMs)))
    // Still black, before any tap: whether it comes back by itself.
    const last = await this.read(shots.slice(-3), tiles)
    const backMs = (shownAtMs ?? returnedAtMs) + BLACK_WATCH_MS
    if (tiles.some(({ name }) => last[name].every(one => one.frame == null))) {
      this.say(`${step}: no picture; watched up to ${BLACK_WATCH_MS} ms`)
      if (backMs > Date.now())
        shots.push(...(await this.sample(`${step}-black`, backMs - Date.now())))
    }
    const returned = film.filter(one => one.atMs >= returnedAtMs)
    return {
      leaving,
      shots: [...returned, ...shots],
      filmed: returned.length,
      homeAskedMs,
      homeAnsweredMs,
      awayAtMs,
      returnedAtMs,
      answeredMs,
      shownAtMs,
      launch
    }
  }

  /** How much each picture of `tile` differs from the one before it in its directory. */
  async motionOf(
    shots: ReadonlyArray<{ file: string; atMs: number }>,
    tile: Tile
  ): Promise<MotionSample[]> {
    const samples: MotionSample[] = []
    for (const dir of new Set(shots.map(shot => dirname(shot.file)))) {
      const taken = shots.filter(shot => dirname(shot.file) === dir)
      const diffs = await diffSeries(
        { pattern: join(dir, '%06d.png') },
        toPixels(tile.rect, this.scaleOf(taken[0].file))
      )
      samples.push(
        ...samplesOf(
          taken.map(shot => shot.atMs),
          // The directory may hold film from before the return.
          taken.length > 1 ? diffs.slice(1 - taken.length) : []
        )
      )
    }
    return samples
  }

  /** The step that leaves the home card's preview: it is moving again. */
  async leavePreview(step: string, tile: Tile, awayMs: number): Promise<void> {
    const before = await this.playing(step, [tile], false)
    const budgetMs = HOME_BUDGET_MS[this.platform]
    // Long enough to see it move for ten seconds after the latest start.
    const gone = await this.away(step, [tile], awayMs, budgetMs + 4000)
    const after = await this.readReturn(gone, [tile])
    const samples = await this.motionOf(gone.shots, tile)
    this.keep(step, {
      awayMs,
      before,
      after,
      samples,
      gone: { ...gone, shots: undefined, leaving: undefined }
    })
    const verdict = movesAgain({
      after: after[tile.name],
      samples,
      shownAtMs: gone.shownAtMs ?? gone.returnedAtMs,
      budgetMs
    })
    const moved = movementOf(after[tile.name], gone.returnedAtMs)
    this.say(`${step}: before ${readingLine(before[tile.name], gone.awayAtMs)}`)
    this.say(
      `${step}: after ${readingLine(after[tile.name], gone.returnedAtMs)}`
    )
    this.sayGaps(step, after[tile.name], gone)
    this.say(
      `${step}: moving again ${this.since(gone, verdict.startMs)}; first frame ${moved.first}, last ${moved.last}; longest freeze ${verdict.motion?.longestFreezeMs ?? '-'} ms`
    )
    this.judge(step, this.reasonsOf(gone, verdict.reasons))
  }

  /**
   * The step that leaves a playing picture: each tile plays on. Given
   * `liveVideo`, the stack is asked whether its player loaded that video again
   * after the return (`returnLimit`). On Android a load after an error has the
   * longer limit; on an iPhone the limit stays. A load by the black-picture
   * rule fails the step, unless the picture `mayBeBlack` and was until then.
   */
  async leavePlaying(
    step: string,
    tiles: readonly Tile[],
    awayMs: number,
    budgetMs: number = STEP_RULES.startBudgetMs,
    liveVideo?: string,
    mayBeBlack = false
  ): Promise<void> {
    const longer = liveVideo != null && this.platform === 'android'
    const before = await this.playing(step, tiles)
    const gone = await this.away(
      step,
      tiles,
      awayMs,
      longer ? RELOADED_BUDGET_MS : budgetMs
    )
    const after = await this.readReturn(gone, tiles)
    const leaving = await this.read(gone.leaving, tiles)
    for (const { name } of tiles)
      leaving[name] = untilGone(
        leaving[name].filter(one => one.atMs <= gone.homeAnsweredMs)
      )
    this.keep(step, {
      awayMs,
      before,
      leaving,
      after,
      gone: { ...gone, shots: undefined, leaving: undefined }
    })
    const reasons: string[] = []
    let stopped = false
    for (const { name } of tiles) {
      const moved = movementOf(after[name], gone.returnedAtMs)
      const judged = {
        before: [...before[name], ...leaving[name]],
        after: after[name],
        awayAtMs: this.awayFrom(gone),
        shownAtMs: gone.shownAtMs ?? gone.returnedAtMs,
        budgetMs
      }
      const limit =
        liveVideo == null
          ? null
          : await askReturnLimit(stackControl(this.ctx), {
              videoId: liveVideo,
              shownAtMs: judged.shownAtMs,
              startMs: playedOn(judged).startMs,
              mayBeBlack,
              blackWaitMs: PLAYING_BLACK_MS
            })
      const limitMs = longer ? (limit?.budgetMs ?? budgetMs) : budgetMs
      this.say(
        `${step} ${name}: limit ${limitMs} ms${limit == null ? '' : `; the stack’s events give ${limit.why}`}`
      )
      reasons.push(
        ...[
          ...(limit?.reasons ?? []),
          ...seenBeforeReload(after[name], limit?.blackReloadAtMs ?? null)
        ].map(one => `${name} ${one}`)
      )
      const tile = tiles.length > 1 ? tilePlayedOn(judged) : null
      const verdict =
        tile ??
        playedOn({
          ...judged,
          budgetMs: limitMs,
          blackMs: budgetMs
        })
      this.say(
        `${step} ${name}: before ${readingLine(before[name], gone.awayAtMs)}`
      )
      this.say(
        `${step} ${name}: leaving, from the Home press ${readingLine(leaving[name], gone.homeAskedMs)}; Home answered at ${gone.homeAnsweredMs - gone.homeAskedMs} ms, Settings at ${gone.awayAtMs - gone.homeAskedMs} ms`
      )
      this.say(
        `${step} ${name}: after ${readingLine(after[name], gone.returnedAtMs)}`
      )
      this.sayGaps(`${step} ${name}`, after[name], gone)
      this.say(
        `${step} ${name}: left at ${verdict.leftAt}, back at ${verdict.cameBackAt}, last ${moved.last}; playing ${this.since(gone, verdict.startMs)} at ${verdict.counter?.rate?.toFixed(2) ?? '-'} of real time; moved from ${moved.movedFromMs} ms, last new frame at ${moved.lastNewMs} ms, ${moved.moving ? 'still moving' : 'standing'}`
      )
      if (tile != null)
        this.say(
          `${step} ${name}: crept at ${tile.creepRate?.toFixed(2) ?? '-'} of real time before its run; its largest jump was ${tile.jumpFrames ?? '-'} frames ahead of the time`
        )
      const readable = after[name].find(one => one.frame != null)
      if (verdict.reasons.some(one => one.startsWith('black')))
        this.say(
          `${step} ${name}: ${readable == null ? 'did not come back by itself' : `came back by itself ${readable.atMs - (gone.shownAtMs ?? gone.returnedAtMs)} ms after the app was on screen`}`
        )
      if (!moved.moving) stopped = true
      reasons.push(...verdict.reasons.map(one => `${name} ${one}`))
    }
    if (tiles.length > 1 && !stopped) {
      const apart = framesApart(
        tiles.map(tile => after[tile.name]),
        gone.returnedAtMs + 6000
      )
      this.say(`${step}: the tiles are ${apart} frames apart 6 s on`)
      if (apart == null) reasons.push('no counter read in both tiles at once')
      else if (apart > TOGETHER_FRAMES)
        reasons.push(`the tiles are ${apart} frames apart`)
    }
    encode(
      gone.shots.slice(gone.filmed).map(shot => ({
        image: readFileSync(shot.file),
        at: (shot.atMs - gone.returnedAtMs) / 1000
      })),
      this.ctx.artifact(`${this.platform}-${step}.mp4`),
      join(this.ctx.runDir, 'encode')
    )
    this.judge(
      step,
      this.reasonsOf(gone, reasons).map(one =>
        one.replace(/^\S+ (no counter|only \d+ readable)/, '$1')
      )
    )
    if (stopped) await this.tapPlays(`${step}, then a tap`, tiles)
  }

  /** Whether a tap plays a standing picture on, and, given `paused`, from there. */
  async tapPlays(
    step: string,
    tiles: readonly Tile[],
    paused?: Readings
  ): Promise<void> {
    const slug = step.replace(/[^A-Za-z0-9]+/g, '-')
    let sentMs = 0
    let tappedMs = 0
    const tap = async (): Promise<void> => {
      sentMs = Date.now()
      await this.toggle(tiles)
      tappedMs = Date.now()
    }
    // Where it plays on from is read off a film of the tap: it stands in it
    // before the tap, and the command can answer long after it has moved.
    let film: Readings | null = null
    if (paused == null) await tap()
    else
      film = await this.read(
        await this.film(`${slug}-film`, FILM_FPS * 2, async () => {
          await pause(1500)
          await tap()
          await pause(2000)
        }),
        tiles
      )
    this.say(
      `${step}: the tap answered ${tappedMs - sentMs} ms after it was sent`
    )
    const seen = await this.read(await this.sample(slug, 6000), tiles)
    this.keep(step, { seen, film, sentMs, tappedMs })
    const reasons: string[] = []
    for (const { name } of tiles) {
      if (film != null)
        this.say(
          `${step} ${name}: filmed, from the tap being sent ${readingLine(film[name], sentMs)}`
        )
      this.say(`${step} ${name}: ${readingLine(seen[name], tappedMs)}`)
      const moved = movementOf(seen[name], tappedMs)
      if (moved.first == null)
        reasons.push(`${name} was black or unreadable after the tap`)
      else if (!moved.moving) reasons.push(`${name} did not play after the tap`)
      if (paused != null && film != null)
        reasons.push(
          ...playedFrom(paused[name], film[name], this.platform).map(
            one => `${name} ${one}`
          )
        )
    }
    this.judge(step, reasons)
  }

  /**
   * The step that leaves a picture the viewer paused: it stays, and a tap
   * plays it. Given `liveVideo`, the stack is asked whether its player loaded
   * that video again after the return. A step that `mayReload` is judged once
   * that is over, and on an iPhone its picture may have come back black and
   * been loaded again by the app's rule; in any other the rule fails the step.
   */
  async leavePaused(
    step: string,
    tiles: readonly Tile[],
    awayMs = 4000,
    liveVideo?: string,
    mayReload = false
  ): Promise<void> {
    await this.playing(step, tiles)
    await this.toggle(tiles)
    // The controls the tap shows hide again before the counter is read.
    await pause(3500)
    const paused = await this.read(
      await this.sample(`${step}-paused`, 2000),
      tiles
    )
    const gone = await this.away(
      step,
      tiles,
      awayMs,
      mayReload ? SETTLED_BY_MS + STANDS_MS + 1000 - PLAY_MS : undefined
    )
    const shownAtMs = gone.shownAtMs ?? gone.returnedAtMs
    const reload =
      liveVideo == null
        ? null
        : await askReturnLimit(stackControl(this.ctx), {
            videoId: liveVideo,
            shownAtMs,
            startMs: null,
            mayBeBlack: mayReload && this.platform === 'ios'
          })
    const blackAtMs = reload?.blackReloadAtMs ?? null
    const reloadedAtMs = mayReload ? (reload?.reloadedAtMs ?? blackAtMs) : null
    if (reload != null) this.say(`${step}: reload ${reload.why}`)
    const after = await this.readReturn(gone, tiles, reloadedAtMs ?? undefined)
    this.keep(step, {
      paused,
      reload,
      after,
      gone: { ...gone, shots: undefined, leaving: undefined }
    })
    const reasons: string[] = [...(reload?.reasons ?? [])]
    for (const { name } of tiles) {
      this.say(
        `${step} ${name}: paused ${readingLine(paused[name], gone.awayAtMs)}`
      )
      this.say(
        `${step} ${name}: after ${readingLine(after[name], gone.returnedAtMs)}`
      )
      this.sayGaps(`${step} ${name}`, after[name], gone)
      if (movementOf(paused[name], 0).movedFromMs != null)
        throw new Error(`${step}: the tap did not pause ${name}`)
      const stood = stoodAfterReload(
        paused[name],
        after[name],
        this.platform,
        shownAtMs,
        reloadedAtMs,
        blackAtMs == null ? undefined : STEP_RULES.startBudgetMs
      )
      if (reloadedAtMs != null)
        this.say(
          `${step} ${name}: loaded again ${reloadedAtMs - shownAtMs} ms after the app was on screen, back at the paused frame at ${stood.settledMs ?? '-'} ms; other frames before it: ${stood.wrong.count}, for ${stood.wrong.ms} ms`
        )
      reasons.push(
        ...stood.reasons,
        ...seenBeforeReload(after[name], blackAtMs)
      )
    }
    this.judge(step, this.reasonsOf(gone, reasons))
    // A grid's tiles are put together again as they start.
    await this.tapPlays(
      `${step}, then a tap`,
      tiles,
      tiles.length > 1 ? undefined : paused
    )
  }

  /** Control Center, or the notification shade, over the playing picture for 3 s. */
  async shade(step: string, tiles: readonly Tile[]): Promise<void> {
    const before = await this.playing(step, tiles)
    const ios = this.platform === 'ios'
    await this.swipe(ios ? '92%,0.5%' : '50%,0.5%', ios ? '92%,50%' : '50%,60%')
    const downAtMs = Date.now()
    await this.shot(`${this.platform}-${step}-down.png`)
    await pause(downAtMs + 3000 - Date.now())
    // A tap on Control Center's empty foot closes it: a swipe up from the
    // bottom only turns its page.
    if (ios) await this.m.tapOn({ point: '50%,97%' })
    else await this.m.pressKey({ key: 'Back' })
    const after = await this.read(
      await this.sample(`${step}-after`, 5000),
      tiles
    )
    await this.shot(`${this.platform}-${step}-up.png`)
    this.keep(step, { before, after })
    const reasons: string[] = []
    for (const { name } of tiles) {
      this.say(`${step} ${name}: before ${readingLine(before[name], downAtMs)}`)
      this.say(`${step} ${name}: after ${readingLine(after[name], downAtMs)}`)
      const kept = keptMoving(before[name], after[name])
      if (kept.rate == null) reasons.push('no counter read around it')
      else {
        this.say(
          `${step} ${name}: ${kept.from} to ${kept.to}, ${kept.rate.toFixed(2)} of real time`
        )
        if (!kept.pass || !movementOf(after[name], 0).moving)
          reasons.push(
            `${name} did not keep moving: ${kept.from} to ${kept.to}, ${kept.rate.toFixed(2)} of real time`
          )
      }
    }
    this.judge(step, reasons)
  }

  /** The inline player on the game page. */
  async card(): Promise<Tile[]> {
    const rect = await this.wait('player', ({ root, nodes }) =>
      playerRect(root, findExact(nodes, 'Watch full screen')[0])
    )
    return [{ name: 'card', rect }]
  }
}

/** `body` with one test-pattern camera live on the world's live game, ended after it. */
async function whileLive(
  ctx: HarnessContext,
  world: FixtureManifest,
  body: (camera: LiveCamera, sentAtMs: number) => Promise<void>
): Promise<void> {
  const api = stackApi(ctx)
  const media = stackMedia(stackControl(ctx))
  const token = await apiToken(api, world.accounts.scorer)
  const gameId = world.ids.liveGame
  const camera = await liveCamera(api, token, gameId, 'Primary')
  let sending: string | undefined
  try {
    sending = (
      await media.testPatternLive({
        url: camera.url,
        label: 'Primary',
        seconds: LIVE_SECONDS
      })
    ).id
    const sentAtMs = Date.now()
    // The first segments, so the phone opens a game with something to play.
    await pause(15_000)
    await body(camera, sentAtMs)
  } finally {
    try {
      if (sending != null) await media.broadcastStop(sending)
    } finally {
      await endLiveStream(api, token, gameId, camera)
    }
  }
}

/** The played game's recorded test-pattern angles. */
async function record(
  ctx: HarnessContext,
  world: FixtureManifest,
  labels: string[]
): Promise<string[]> {
  const media = stackMedia(stackControl(ctx))
  const ids: string[] = []
  for (const label of labels) {
    const { videoId } = await media.testPattern({
      gameId: world.ids.playedGame,
      label,
      startAt: world.ids.playedStartAt
    })
    ids.push(videoId)
  }
  return ids
}

async function liveCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('production-shape')
  const app = new PhoneApp(ctx)
  await app.signIn()
  await whileLive(ctx, world, async (camera, sentAtMs) => {
    await app.open(
      `games/${world.ids.liveGame}?tab=watch&video=${camera.videoId}`
    )
    let tiles = await app.card()
    // An Android player's connection may have failed while the app was away,
    // and an iPhone's healthy picture must not be loaded again: the build this
    // scenario installs says so to the stack.
    await app.leavePlaying(
      'live-away-4s',
      tiles,
      4000,
      STEP_RULES.startBudgetMs,
      camera.videoId
    )
    // Only an iPhone's picture comes back black, after a long absence.
    const blackVideo = ctx.surface === 'ios-app' ? camera.videoId : undefined
    // It joined early, its buffer at the playlist's end: the player may fail
    // after a long absence and be loaded again.
    await app.leavePlaying(
      'live-away-90s-early',
      tiles,
      90_000,
      RELOADED_BUDGET_MS,
      blackVideo,
      true
    )
    await pause(sentAtMs + CUSHION_AGE_MS - Date.now())
    await app.m.stopApp({ appId: app.appId })
    await app.open(
      `games/${world.ids.liveGame}?tab=watch&video=${camera.videoId}`
    )
    tiles = await app.card()
    await app.leavePlaying(
      'live-away-90s-late',
      tiles,
      90_000,
      STEP_RULES.startBudgetMs,
      blackVideo,
      true
    )
    await app.shade('live-shade', tiles)
    await app.leavePaused('live-paused', tiles, 4000, camera.videoId)
  })
  // Joined early like the one above, and paused: its player may fail on the
  // return too, and the load that follows has to keep the paused place.
  await whileLive(ctx, world, async camera => {
    await app.m.stopApp({ appId: app.appId })
    await app.open(
      `games/${world.ids.liveGame}?tab=watch&video=${camera.videoId}`
    )
    const openedAtMs = Date.now()
    const tiles = await app.card()
    await app.playing('live-paused-90s-early', tiles)
    // Far enough in that the end of its last playlist is well past the place.
    await pause(openedAtMs + EARLY_WATCH_MS - Date.now())
    await app.leavePaused(
      'live-paused-90s-early',
      tiles,
      90_000,
      camera.videoId,
      true
    )
  })
  app.finish()
}

async function recordedCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('production-shape')
  const [videoId] = await record(ctx, world, ['Primary'])
  const app = new PhoneApp(ctx)
  await app.signIn()
  await app.open(`games/${world.ids.playedGame}?tab=watch&video=${videoId}`)
  const tiles = await app.card()
  await app.leavePlaying('recorded-away-4s', tiles, 4000)
  await app.leavePaused('recorded-paused', tiles)
  app.finish()
}

async function grid(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('production-shape')
  const ids = await record(ctx, world, ['Primary', 'Home'])
  const app = new PhoneApp(ctx)
  await app.signIn()
  await app.open(
    `games/${world.ids.playedGame}?tab=watch&angles=${ids.join(',')}`
  )
  const tiles = await app.wait('two angles', ({ nodes }) => {
    const found = findExact(nodes, / angle$/)
    return found.length === 2
      ? found.map(node => ({
          name: node.text.replace(/ angle$/, ''),
          rect: node.rect
        }))
      : null
  })
  // Android's own "Viewing full screen" card sits over the pictures.
  const card = findExact((await app.look()).nodes, 'Got it')
  if (card.length > 0) await app.tap(card[0].rect)
  await app.leavePlaying('grid-away-20s', tiles, 20_000)
  await app.leavePaused('grid-paused', tiles)
  app.finish()
}

async function homeCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('production-shape')
  const app = new PhoneApp(ctx)
  await app.signIn()
  await whileLive(ctx, world, async () => {
    await app.m.stopApp({ appId: app.appId })
    await app.m.launchApp({ appId: app.appId })
    const label = /^live now$/i
    const button = /(^|\s)Watch live$/
    for (let swipes = 0; ; swipes++) {
      const seen = await app
        .wait(
          'Live now card',
          ({ nodes }) => findExact(nodes, label)[0] ?? null,
          swipes === 0 ? 20_000 : 2000
        )
        .then(
          () => true,
          () => false
        )
      const next = scrollForCard(seen, swipes)
      if (next === 'found') break
      if (next === 'missing') throw new Error('no Live now card on Home')
      await app.m.swipe(CARD_SWIPE)
      await pause(1000)
    }
    const between = async (): Promise<{ top: Rect; end: Rect; high: number }> =>
      await app.wait('Live now card and its button', ({ root, nodes }) => {
        const top = findExact(nodes, label)[0]
        const end = findExact(nodes, button)[0]
        if (top == null || end == null) return null
        return { top: top.rect, end: end.rect, high: root.bounds?.height ?? 0 }
      })
    let found = await between()
    for (let tries = 0; tries < 4; tries++) {
      const high =
        found.high > 0
          ? found.high
          : pngHeight((await app.m.screenshot()) as Uint8Array)
      const swipe = scrollToFit(found.top.y, found.end.y + found.end.h, high)
      if (swipe == null) break
      await app.m.swipe(swipe)
      await pause(1000)
      found = await between()
    }
    await pause(5000)
    // The button is as wide as the picture above it, which is 16:9 and
    // starts the card's own padding below the label.
    const { x, w } = found.end
    const top = found.top.y + found.top.h + CARD_PAD * w
    const tileAt = (shift: number): Tile => ({
      name: 'preview',
      rect: { x, y: top + shift * w, w, h: (w * 9) / 16 }
    })
    // A label's own line height differs by platform, by a few points: the
    // picture is where its counter reads.
    const look = await app.sample('home-find', 1000)
    let tile = tileAt(0)
    for (const shift of [0, 0.015, 0.03, -0.015]) {
      const { preview } = await app.read(look, [tileAt(shift)])
      if (preview.every(one => one.frame == null)) continue
      tile = tileAt(shift)
      break
    }
    await app.leavePreview('home-away-4s', tile, 4000)
  })
  app.finish()
}

export default defineHarness({
  id: 'playback/app-return/phone-app',
  title:
    'A picture playing when the viewer leaves the phone app plays on from where it stopped when they come back, and a paused one stays paused',
  kind: 'e2e',
  covers: [
    'src/app/player/nativeVideoHandle.ts',
    'src/app/player/VideoView.native.tsx',
    'src/app/player/attachHls.native.ts',
    'src/app/player/multiCam/useMultiCam.ts',
    'src/app/screens/GameScreen.tsx',
    'ios/patches/react-native-video-app-return.patch'
  ],
  stack: 'isolated',
  fixtures: ['production-shape'],
  exclusive: false,
  // The phone's own player and the way its system suspends an app are what
  // is measured: never a simulator.
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [
        { role: ANDROID_PHONE, needs: ['android-phone'], simulator: 'never' }
      ]
    }
  },
  services: ['log-collector'],
  apps: ['teamstation-ios', 'teamstation-android'],
  // The same app from the same commit, built to report to the run's stack.
  installs: {
    'live-card': {
      phone: ['teamstation-stack'],
      [ANDROID_PHONE]: ['teamstation-stack']
    }
  },
  secrets: [],
  costUsd: 0,
  minutes: 17,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'live-card': liveCard,
    'recorded-card': recordedCard,
    grid,
    'home-card': homeCard
  }
})
