import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'

import {
  FLOATING_SIZE,
  floatingBottom,
  topLift
} from '../../../../src/app/field/fieldSafeArea'
import type { FixtureManifest } from '../../../core/fixtures'
import { masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  eachGrayFrame,
  frameTimes,
  type GrayFrame,
  hasAudio,
  momentaryLoudness,
  recordScreen,
  videoSize
} from '../../../core/video'
import { appLink } from '../../../rigs/app/pointAtStack'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { openEventWeb } from '../../../rigs/eventWeb'

/**
 * The replay and the live view in the app on a phone, recorded by maestro-d
 * with the phone's sound where its recording carries any, against the
 * `replay-games` world, signed in as its scorer.
 *
 * - `replay`: open the final game's replay, turn the sound on, pause and
 *   play, watch to the first home run, scroll the box score to the
 *   pitchers, the X. `replay-<phone>.mp4` is the recording;
 *   `crowd-levels.log` has each sentence the card showed, timed from the
 *   recording's start, beside the recording's loudness each second
 *   (FFmpeg's ebur128), so a cheer can be heard rising over the crowd at
 *   its play. A recording with no sound track blocks, once everything on
 *   the screen has been checked.
 * - The live view, the game in progress while a web scorer throws three
 *   pitches, each on the phone within 2.5 s, is `live-view.e2e.ts` and
 *   `live-view-android.e2e.ts`: they need this machine's browser beside the
 *   phone, which only a web surface is given.
 * - `layout`: the scoring screen of the game in progress, then the final
 *   game's replay paused with its box score scrolled to the end, read from
 *   the hierarchy: the volume button at the upper left of both, its top
 *   half a button into the top inset; the X at the replay's upper right; the
 *   box score's last row above rewind and pause; and the buttons centred on
 *   the bottom safe edge (`floatingBottom`). An iPhone's insets come from its
 *   screen's size (`IPHONE_INSETS`); Android's hierarchy is in pixels, which
 *   only the phone's density turns into the layout's points.
 *
 * Links open the develop build by its own scheme (`appLink`): `teamstation:`
 * is claimed by every TeamStation build on a phone, and Android asks which.
 * The announcer is xAI's speech, which falls back to dictation's key
 * (`speechSettings`): the stack is brought up with `real-dictation`, so the
 * replay's speaker reads it rather than writing "Announcer unavailable"
 * over the card's "Paused".
 */

/**
 * From opening to past the first home run, with room for the pause: the
 * replay waits for each sentence of the announcer.
 */
const REPLAY_SECONDS = 160

/**
 * An iPhone's top and bottom safe-area insets in portrait, in points, by its
 * screen's size in points (the hierarchy's root). Each size here has one
 * inset on every model of it; 375×812 (44 or 50) and 414×896 (44 or 48) do
 * not, so they are left out.
 */
const IPHONE_INSETS: Readonly<Record<string, { top: number; bottom: number }>> =
  {
    // iPhone 12, 12 Pro, 13, 13 Pro, 14, 16e
    '390x844': { top: 47, bottom: 34 },
    // iPhone 12 Pro Max, 13 Pro Max, 14 Plus
    '428x926': { top: 47, bottom: 34 },
    // iPhone 14 Pro, 15, 15 Pro, 16
    '393x852': { top: 59, bottom: 34 },
    // iPhone 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
    '430x932': { top: 59, bottom: 34 },
    // iPhone 16 Pro, 17, 17 Pro
    '402x874': { top: 62, bottom: 34 },
    // iPhone 16 Pro Max, 17 Pro Max
    '440x956': { top: 62, bottom: 34 }
  }

// The phone's maestro-d device, as the app platforms answer it.
type Device = any

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export type PhoneKind = 'teamstation-ios' | 'teamstation-android'

function appKind(ctx: HarnessContext): PhoneKind {
  return ctx.surface === 'android-app'
    ? 'teamstation-android'
    : 'teamstation-ios'
}

/** The phone's name in what a scenario writes. */
const phoneName = (kind: PhoneKind): string =>
  kind === 'teamstation-android' ? 'android' : 'iphone'

/**
 * The app, signed in as the scorer. The runner hands each run the app
 * cleared, pointed at the stack and launched, so it is not cleared again here.
 */
async function openApp(
  ctx: HarnessContext,
  kind: PhoneKind = appKind(ctx)
): Promise<{ m: Device; world: FixtureManifest }> {
  const world = await ctx.fixture('replay-games')
  const appId = ctx.app(kind)
  const m = ctx.attached('device')
  await clearSignInLimits(ctx)
  await m.launchApp({ appId })
  await ctx.signIn('scorer', m)
  return { m, world }
}

const visible = async (
  m: Device,
  text: string,
  timeout = 3000
): Promise<boolean> =>
  await m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )

async function shot(
  ctx: HarnessContext,
  m: Device,
  name: string
): Promise<void> {
  await m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
}

/** A sentence the card showed, seconds into the recording, and how its read went. */
interface Shown {
  at: number
  text: string
  readMs: number
  /** `id`, or `tree` with why the lookup by id did not answer. */
  via: string
}

interface Node {
  id?: string
  text?: string
  accessibilityText?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}
type Bounds = NonNullable<Node['bounds']>
const flatten = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flatten)
]

/** What the phone shows, flattened. iOS reports points. */
async function nodes(m: Device): Promise<Node[]> {
  return flatten((await m.hierarchy()) as Node)
}

/** The card's newest line's test id. */
const LINE_ID = 'replay-play-card-line'

/**
 * The card's newest line: a lookup by its id, which on an iPhone answers in
 * about 3 s, inside a sentence's ten, where a whole hierarchy under the box
 * score can take 10–20 s. The id moves to each new line's element as it
 * arrives, so a lookup that lands on the change is tried once more before
 * the hierarchy is read.
 */
async function newestLine(m: Device): Promise<{ text: string; via: string }> {
  let missed = 'no text'
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data } = await m.copyTextFrom({ id: LINE_ID, timeout: 2000 })
      if (typeof data === 'string' && data !== '' && data !== LINE_ID)
        return { text: data, via: 'id' }
    } catch (error) {
      missed = error instanceof Error ? error.message : String(error)
    }
  }
  const line = (await nodes(m)).find(node => node.id === LINE_ID)
  return {
    text: line?.text ?? line?.accessibilityText ?? '',
    via: `tree (by id: ${missed.slice(0, 80)})`
  }
}

/** Reads the card's newest line once, noting it if new; answers its text. */
async function readLine(
  m: Device,
  recording: number,
  shown: Shown[]
): Promise<string> {
  const asked = Date.now()
  const { text, via } = await newestLine(m)
  if (text !== '' && text !== shown.at(-1)?.text)
    shown.push({
      at: (Date.now() - recording) / 1000,
      text,
      readMs: Date.now() - asked,
      via
    })
  return text
}

/**
 * Reads the card's newest line until `until` holds for it or `ms` pass,
 * noting each new one against the recording's start.
 */
async function watchLines(
  m: Device,
  recording: number,
  shown: Shown[],
  ms: number,
  until: (text: string) => boolean = () => false
): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (until(await readLine(m, recording, shown))) return true
    await wait(300)
  }
  return false
}

/**
 * The recording's loudness beside the sentences: FFmpeg's ebur128 momentary
 * loudness each second, the sentence the card had just shown on its line.
 */
function crowdLevels(video: string, shown: readonly Shown[]): string {
  const { seconds, summary } = momentaryLoudness(video)
  return [
    `$ ffmpeg -nostdin -i ${basename(video)} -vn -af ebur128 -f null -`,
    '# second  momentary LUFS  sentence shown in that second',
    ...[...seconds].map(([second, loudness]) => {
      const said = shown.filter(line => Math.floor(line.at) === second)
      return `${String(second).padStart(6)}s  ${loudness.padStart(7)}  ${said.map(line => line.text).join(' | ')}`
    }),
    summary
  ].join('\n')
}

async function replay(ctx: HarnessContext): Promise<void> {
  const { m, world } = await openApp(ctx)
  const name = phoneName(appKind(ctx))
  await m.openLink({
    link: appLink(`games/${world.ids.finalGame}/replay`)
  })
  await m.assertVisible({ id: 'replay-pause', timeout: 30000 })
  const shown: Shown[] = []
  const recorded = await recordScreen(
    m,
    ctx.runDir,
    `replay-${name}`,
    async () => {
      const started = Date.now()
      await m.tapOn({ id: 'replay-speaker' })
      await m.assertVisible({ text: 'Mute game sounds', timeout: 5000 })
      await shot(ctx, m, `replay-${name}-open`)
      await watchLines(m, started, shown, 25000)
      await m.tapOn({ id: 'replay-pause' })
      await m.assertVisible({ text: 'Paused', timeout: 5000 })
      await shot(ctx, m, `replay-${name}-paused`)
      await wait(5000)
      await m.tapOn({ id: 'replay-pause' })
      // The first home run comes a minute or two in, with the announcer on.
      // Read paused, a step of the replay at a time: a read of this card on
      // an iPhone can take 15–30 s, longer than a sentence is up, but a
      // paused card holds its line, and a step of about 3 s cannot pass over
      // a home run's ten. Bounded by the replay's own length, not the wall.
      let homeRun = false
      for (
        let step = 0;
        !homeRun && step < Math.ceil(REPLAY_SECONDS / 3);
        step++
      ) {
        await wait(2000)
        await m.tapOn({ id: 'replay-pause' })
        homeRun = /home run|grand slam/i.test(await readLine(m, started, shown))
        if (!homeRun) await m.tapOn({ id: 'replay-pause' })
      }
      writeFileSync(
        ctx.artifact(`lines-${name}.log`),
        `# seconds into the recording  read ms  the card's newest line  [read by]\n${shown
          .map(
            line =>
              `${line.at.toFixed(1).padStart(7)}s  ${String(line.readMs).padStart(6)}  ${line.text}  [${line.via}]`
          )
          .join('\n')}\n`
      )
      assert.ok(homeRun, 'no home run')
      await shot(ctx, m, `replay-${name}-home-run`)
      // Scrolls the box score itself, which fills the lower part of the screen.
      for (
        let i = 0;
        i < 8 && !(await visible(m, 'Valley Pines pitching', 1000));
        i++
      )
        await m.swipe({ start: '30%, 90%', end: '30%, 62%' })
      assert.ok(
        await visible(m, 'Valley Pines pitching'),
        'no pitchers in the box score'
      )
      await shot(ctx, m, `replay-${name}-box-pitchers`)
      // The recording runs as long as the camera's did.
      await wait(Math.max(0, REPLAY_SECONDS * 1000 - (Date.now() - started)))
    }
  )
  await m.tapOn({ id: 'replay-exit' })
  assert.ok(await visible(m, 'Box score', 10000), 'the X did not show the game')
  if (!hasAudio(recorded.file)) {
    throw new BlockedError(
      masonGap(
        'recording-audio',
        `maestro-d's recording of the ${name} carries no sound, so the announcer, the idle crowd and its cheers cannot be measured (everything on the screen passed)`
      )
    )
  }
  writeFileSync(
    ctx.artifact('crowd-levels.log'),
    `${crowdLevels(recorded.file, shown)}\n`
  )
}

/** One pitch the scorer threw, its times in ms since 1970. */
interface Pitch {
  control: string
  /** When the scorer's tap was asked for, and when it was answered. */
  asked: number
  tapped: number
  /** The screenshot polls' lag, and when each look was asked and answered. */
  polledMs: number
  polls: Array<[number, number]>
}

/** How far a pixel's gray must move to count, and how many must (a share of the card). */
const CHANGED_LEVEL = 24
const CHANGED_SHARE = 0.005

/**
 * Where the play card is in the recording's pixels: its bounds in the
 * hierarchy (iOS points, Android pixels), scaled by the recording's size
 * over the screen's (the hierarchy's root, or its largest node when the root
 * has no bounds: a scrolling box score runs taller than the screen). The
 * whole picture when the card is not found.
 */
function cardInVideo(
  all: Node[],
  video: { width: number; height: number }
): { x: number; y: number; w: number; h: number; found: boolean } {
  const whole = { x: 0, y: 0, w: video.width, h: video.height, found: false }
  const card = all.find(node => node.id === 'replay-play-card')?.bounds
  const screen =
    all[0]?.bounds ??
    all
      .flatMap(node => (node.bounds == null ? [] : [node.bounds]))
      .reduce<Bounds | undefined>(
        (largest, bounds) =>
          largest == null ||
          bounds.width * bounds.height > largest.width * largest.height
            ? bounds
            : largest,
        undefined
      )
  if (card == null || screen == null || screen.width <= 0) return whole
  const sx = video.width / screen.width
  const sy = video.height / screen.height
  const x = Math.max(0, Math.floor((card.x - screen.x) * sx))
  const y = Math.max(0, Math.floor((card.y - screen.y) * sy))
  const w = Math.min(video.width - x, Math.ceil(card.width * sx))
  const h = Math.min(video.height - y, Math.ceil(card.height * sy))
  return w > 0 && h > 0 ? { x, y, w, h, found: true } : whole
}

/**
 * Each pitch's lag read off the recording: the first frame after its tap
 * was asked for whose card differs from the card in the last frame before
 * it (`CHANGED_SHARE` of its pixels by more than `CHANGED_LEVEL`), its time
 * less the tap's answer, both from `startedAtMs`. maestro-d's recording
 * starts before `startRecording` answers (it joins the capture with the
 * cached frames timed back from that moment), so the recording's start is
 * no later than `startedAtMs`: a lag read this way is never shorter than
 * the real one. Null for a pitch whose card the recording never shows
 * changing before the next tap.
 */
async function recordedLags(
  recorded: { file: string; startedAtMs: number },
  pitches: Pitch[],
  rect: { x: number; y: number; w: number; h: number }
): Promise<Array<number | null>> {
  const times = frameTimes(recorded.file)
  const size = videoSize(recorded.file)
  const from = pitches.map(p => (p.asked - recorded.startedAtMs) / 1000)
  const until = [...from.slice(1), Infinity]
  const area = rect.w * rect.h
  const crop = (frame: GrayFrame, into: Uint8Array): Uint8Array => {
    for (let row = 0; row < rect.h; row++) {
      const start = (rect.y + row) * frame.width + rect.x
      into.set(frame.data.subarray(start, start + rect.w), row * rect.w)
    }
    return into
  }
  const previous = new Uint8Array(area)
  let seen = false
  const current = new Uint8Array(area)
  const refs: Array<Uint8Array | undefined> = pitches.map(() => undefined)
  const changedAt: Array<number | null> = pitches.map(() => null)
  const frames = await eachGrayFrame(recorded.file, size, (frame, n) => {
    const t = times[n] ?? Infinity
    crop(frame, current)
    pitches.forEach((_, i) => {
      if (t <= from[i] || changedAt[i] != null || t >= until[i]) return
      // The card as it was just before the tap was asked for.
      refs[i] ??= (seen ? previous : current).slice()
      const ref = refs[i]
      let changed = 0
      for (let p = 0; p < area; p++)
        if (Math.abs(current[p] - ref[p]) > CHANGED_LEVEL) changed++
      if (changed >= Math.max(1, area * CHANGED_SHARE)) changedAt[i] = t
    })
    previous.set(current)
    seen = true
  })
  assert.equal(
    frames,
    times.length,
    `FFmpeg decoded ${frames} frames of ${times.length}`
  )
  return changedAt.map((at, i) =>
    at == null
      ? null
      : Math.round(at * 1000 - (pitches[i].tapped - recorded.startedAtMs))
  )
}

/**
 * The live view on the phone in `kind`'s app while a web scorer, in this
 * run's browser, throws three pitches (`live-view.e2e.ts` and
 * `live-view-android.e2e.ts` run it, each on a web surface with the phone).
 * Each pitch's lag is read off the phone's recording (`recordedLags`); the
 * screenshot polls that wait for each change are its fallback, when the
 * recording cannot be read, and `live-<phone>.log` says which it is.
 */
export async function liveView(
  ctx: HarnessContext,
  kind: PhoneKind
): Promise<number[]> {
  const { m, world } = await openApp(ctx, kind)
  const name = phoneName(kind)
  const scorerWeb = await openEventWeb(ctx, world.accounts.scorer, {
    width: 402,
    height: 874
  })
  const scorer = scorerWeb.m
  const logFile = ctx.artifact(`live-${name}.log`)
  try {
    await scorerWeb.go(`/games/${world.ids.inProgressGame}/score`)
    await scorer.assertVisible({ text: 'Ball', timeout: 30000 })
    await m.openLink({
      link: appLink(`games/${world.ids.inProgressGame}/replay`)
    })
    await m.assertVisible({ id: 'replay-pause', timeout: 30000 })
    const pitches: Pitch[] = []
    const polled = (pitch: Pitch): string =>
      `the screenshot polls saw the change ${pitch.polledMs} ms after the tap (looks asked/answered at ${pitch.polls.map(([asked, answered]) => `${asked}/${answered}`).join(', ')} ms)`
    const recorded = await recordScreen(
      m,
      ctx.runDir,
      `live-${name}`,
      async () => {
        await wait(4000)
        // Each pitch waits for the phone's screen to change after the
        // scorer's tap. A screenshot is taken at once; a text query on iOS
        // first waits for the app to be idle, which a 3D field never quite is.
        const looks = async (): Promise<string> =>
          createHash('sha1')
            .update(await m.screenshot())
            .digest('hex')
        for (const [control, card] of [
          ['Ball', 'Ball two'],
          ['Called Strike', 'Called strike one'],
          ['Foul Ball', 'Foul ball']
        ]) {
          const still = await looks()
          const asked = Date.now()
          await scorer.tapOn({
            css: `:is(button, [role="button"])[aria-label=${JSON.stringify(control)}]`
          })
          const tapped = Date.now()
          // When each look was asked for and answered, from the tap: a look
          // is one round trip to the phone, which on a phone behind another
          // Mac is about a second of a 1 MB picture.
          const polls: Array<[number, number]> = []
          for (;;) {
            const lookAsked = Date.now() - tapped
            const changed = (await looks()) !== still
            polls.push([lookAsked, Date.now() - tapped])
            if (changed || Date.now() - tapped >= 15000) break
          }
          const pitch = {
            control,
            asked,
            tapped,
            polledMs: Date.now() - tapped,
            polls
          }
          pitches.push(pitch)
          // Written as it goes, so a run that fails here still leaves it.
          writeFileSync(
            logFile,
            `${pitches.map(p => `${p.control}: ${polled(p)}`).join('\n')}\n`
          )
          await m.assertVisible({ text: `${card}.*`, timeout: 15000 })
          await shot(
            ctx,
            m,
            `live-${name}-${control.toLowerCase().replace(' ', '-')}`
          )
          await wait(3000)
        }
      }
    )
    // The card's place, read after the pitches: it is its tallest then.
    const rect = cardInVideo(
      await nodes(m).catch(() => []),
      videoSize(recorded.file)
    )
    let fromVideo: Array<number | null>
    let unread = ''
    try {
      fromVideo = await recordedLags(recorded, pitches, rect)
    } catch (error) {
      fromVideo = pitches.map(() => null)
      unread = error instanceof Error ? error.message : String(error)
    }
    const lags = pitches.map((pitch, i) => fromVideo[i] ?? pitch.polledMs)
    const where = rect.found
      ? `the play card, ${rect.w}x${rect.h} at ${rect.x},${rect.y} of the recording`
      : 'the whole picture (the hierarchy had no play card)'
    writeFileSync(
      logFile,
      [
        `live-${name}.mp4: each lag is the first frame after the tap was asked for whose card changed (${where}), less the tap's answer, timed from the recording's start (no later than startRecording's answer, so never short)`,
        ...(unread === ''
          ? []
          : [
              `the recording could not be read (${unread}), so every lag below is the screenshot polls' fallback`
            ]),
        ...pitches.map((pitch, i) => {
          const tap = `tap asked ${pitch.asked - recorded.startedAtMs} ms, answered ${pitch.tapped - recorded.startedAtMs} ms into the recording`
          const read =
            fromVideo[i] != null
              ? `the recording shows the card change ${fromVideo[i]} ms after the tap`
              : unread === ''
                ? `the recording shows no card change before the next tap, so the lag is the screenshot polls' fallback, ${pitch.polledMs} ms`
                : `the screenshot polls' fallback, ${pitch.polledMs} ms`
          return `${pitch.control}: ${read}; ${tap}; ${polled(pitch)}`
        })
      ].join('\n') + '\n'
    )
    pitches.forEach((pitch, i) => {
      assert.ok(lags[i] < 2500, `${pitch.control} took ${lags[i]} ms`)
    })
    await m.tapOn({ id: 'replay-exit' })
    return lags
  } finally {
    await scorerWeb.session.close()
  }
}

function boundsOf(all: Node[], match: (node: Node) => boolean): Bounds {
  const found = all.find(node => node.bounds != null && match(node))?.bounds
  assert.ok(found != null, 'not on the screen')
  return found
}
const labelled =
  (...labels: string[]) =>
  (node: Node): boolean =>
    labels.some(
      label => node.accessibilityText === label || node.text === label
    )

async function layout(ctx: HarnessContext): Promise<void> {
  if (ctx.surface === 'android-app') {
    throw new BlockedError(
      masonGap(
        'display-density',
        "Android's hierarchy is in pixels, and maestro-d reports no display density to turn them into the layout's points"
      )
    )
  }
  const { m, world } = await openApp(ctx)
  const platform = 'ios'
  const kind = phoneName(appKind(ctx))
  // The hierarchy's root is the screen, in points.
  const root = ((await m.hierarchy()) as Node).bounds
  const size = `${Math.round(root?.width ?? 0)}x${Math.round(root?.height ?? 0)}`
  const insets = IPHONE_INSETS[size]
  if (insets == null) {
    throw new BlockedError(
      `no iPhone with a ${size} point screen has one known safe-area inset (IPHONE_INSETS)`
    )
  }
  const { top, bottom } = insets
  const near = (actual: number, expected: number, what: string): void => {
    assert.ok(
      Math.abs(actual - expected) <= 1,
      `${what}: ${actual}, not ${expected}`
    )
  }
  const sound = labelled('Mute game sounds', 'Unmute game sounds')
  const volumeTop = (button: Bounds, where: string): void => {
    assert.ok(button.x < 60, `the volume button is not at the left ${where}`)
    near(button.width, 48, `the volume button's width ${where}`)
    // Lifted half a button into the inset on an iPhone.
    near(
      button.y,
      Math.max(8, top - topLift(top, platform)),
      `its top ${where}`
    )
  }

  await m.openLink({
    link: appLink(`games/${world.ids.inProgressGame}/score`)
  })
  await m.assertVisible({ text: 'Ball', timeout: 30000 })
  await wait(3000)
  await shot(ctx, m, `scoring-volume-${kind}`)
  const scoring = await nodes(m)
  volumeTop(boundsOf(scoring, sound), 'on the scoring screen')

  await m.openLink({
    link: appLink(`games/${world.ids.finalGame}/replay`)
  })
  await m.assertVisible({ id: 'replay-pause', timeout: 30000 })
  await m.tapOn({ id: 'replay-pause' })
  await m.assertVisible({ text: 'Paused', timeout: 5000 })
  for (let i = 0; i < 12; i++)
    await m.swipe({ start: '50%, 90%', end: '50%, 62%' })
  await wait(1000)
  await shot(ctx, m, `replay-layout-${kind}`)
  const replayed = await nodes(m)
  // The hierarchy's root is the screen. The largest node is only a fallback:
  // a scrolling box score's content runs taller than the screen.
  const screen =
    replayed[0]?.bounds ??
    replayed
      .flatMap(node => (node.bounds == null ? [] : [node.bounds]))
      .reduce<Bounds | undefined>(
        (largest, bounds) =>
          largest == null ||
          bounds.width * bounds.height > largest.width * largest.height
            ? bounds
            : largest,
        undefined
      )
  assert.ok(screen != null, 'the screen has no size')
  const byId = (id: string) => (node: Node) => node.id === id
  const speaker = boundsOf(replayed, byId('replay-speaker'))
  volumeTop(speaker, 'on the replay')
  const exit = boundsOf(replayed, byId('replay-exit'))
  assert.ok(
    exit.x + exit.width > screen.width - 60,
    'the X is not at the right'
  )
  near(exit.y, speaker.y, "the X's top")
  const rewind = boundsOf(replayed, byId('replay-rewind'))
  const pause = boundsOf(replayed, byId('replay-pause'))
  assert.ok(rewind.x < screen.width / 2, 'rewind is not at the left')
  assert.ok(pause.x > screen.width / 2, 'pause is not at the right')
  for (const [name, button] of [
    ['rewind', rewind],
    ['pause', pause]
  ] as const) {
    near(button.height, FLOATING_SIZE, `${name}'s size`)
    assert.ok(
      button.y + button.height <= screen.height,
      `${name} runs off the screen`
    )
    near(
      screen.height - (button.y + button.height),
      floatingBottom(bottom, platform),
      `${name}'s distance from the bottom`
    )
  }
  // The box score's last row: the lowest text inside it, not counting the
  // glyphs of the buttons drawn over it, nor the system's scroll indicators,
  // which iOS 27 lists with a label ("Horizontal scroll bar, 1 page").
  const box = boundsOf(replayed, byId('replay-box-score'))
  const within = (inner: Bounds, outer: Bounds): boolean =>
    inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height
  const scrollBar = /^(vertical|horizontal) scroll bar, \d+ pages?$/i
  const rows = replayed.filter(
    node =>
      node.bounds != null &&
      (node.text ?? '') !== '' &&
      !scrollBar.test(node.text ?? '') &&
      within(node.bounds, box) &&
      !within(node.bounds, rewind) &&
      !within(node.bounds, pause)
  )
  const last = Math.max(
    ...rows.map(node => node.bounds!.y + node.bounds!.height)
  )
  writeFileSync(
    ctx.artifact(`layout-${kind}.log`),
    `layout on ${kind}: volume ${JSON.stringify(speaker)}, X ${JSON.stringify(exit)}, last row ${last}, buttons ${Math.min(rewind.y, pause.y)}\n`
  )
  assert.ok(
    last <= Math.min(rewind.y, pause.y),
    'the box score’s last row runs under the buttons'
  )
}

export default defineHarness({
  id: 'playback/replay-device/phone-replay',
  title:
    'The replay and the live view play on a phone, with sound, laid out on its safe area',
  kind: 'e2e',
  covers: [
    'src/app/replay/**',
    'src/app/field/fieldSafeArea.ts',
    'src/app/scoring/ScoringScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['replay-games'],
  exclusive: false,
  surfaces: {
    // The replay draws in 3D (gpu) and is heard through the phone's own
    // speaker: a physical phone, never a simulator. The live view, which
    // needs a web scorer beside the phone, is `live-view.e2e.ts`.
    'ios-app': {
      devices: [
        { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'device', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  // The announcer reads with dictation's xAI key, which only a stack brought
  // up with `real-dictation` has: a stand-in key answers "Announcer
  // unavailable" in place of the card's "Paused".
  services: ['real-dictation'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    replay,
    layout
  }
})
