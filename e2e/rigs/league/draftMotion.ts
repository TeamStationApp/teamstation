import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import { pageFor, REQUEST_HOLD_GAP } from '../../core/masonGap'
import {
  checkMotion,
  type MotionReport,
  type MotionSamples,
  seriesOf
} from '../../core/motion'
import type { HarnessContext, WebSession } from '../../core/spec'
import { NARROW, signedIn } from '../umpires/session'
import { api, element, until } from '../umpires/web'
import { seedAgeRoom } from './leagueAgeDraft'

/** One mode's run of a motion scenario: its browser and the shared log. */
export interface MotionRun {
  ctx: HarnessContext
  web: WebSession
  reduced: boolean
  /** Lines of the scenario's proving log, written after every check. */
  log: string[]
  /** The log's file in the run's artifacts. */
  file: string
  /** Whether the style that hides the your-turn card's sweep is on. */
  sweep: true | null
}

/** The your-turn card's sweep, which runs for as long as the card shows. */
const SWEEP = '[data-testid="draft-your-turn-sweep"]'

/** The style that hides the sweep while the page is checked. */
const HIDE_SWEEP = `${SWEEP} { display: none !important; }`

/** The log of a scenario's checks, begun with the command that runs it. */
function motionLog(
  ctx: HarnessContext,
  spec: string,
  scenario: string,
  logName: string
): { log: string[]; file: string } {
  const file = ctx.artifact(logName + '-motion.log')
  const log = [
    `$ npm run -s e2e -- run ${spec} --scenario ${scenario} --surface web-chromium`
  ]
  writeFileSync(file, log.join('\n') + '\n')
  return { log, file }
}

/** Runs `scenario` with motion on, its log as `bothModes` keeps it. */
export async function motionOn(
  ctx: HarnessContext,
  spec: string,
  scenario: string,
  logName: string,
  run: (log: string[], file: string) => Promise<void>
): Promise<void> {
  const { log, file } = motionLog(ctx, spec, scenario, logName)
  log.push('# motion on')
  await run(log, file)
}

/**
 * Runs `scenario` once with motion on and once in a browser that asks for
 * Reduce Motion, each checking its changes with `eased`, and keeps one log,
 * `<name>-motion.log`, under the e2e-run command's `$` line.
 */
export async function bothModes(
  ctx: HarnessContext,
  spec: string,
  scenario: string,
  logName: string,
  run: (reduced: boolean, log: string[], file: string) => Promise<void>
): Promise<void> {
  const { log, file } = motionLog(ctx, spec, scenario, logName)
  for (const reduced of [false, true]) {
    log.push(reduced ? '# Reduce Motion' : '# motion on')
    await run(reduced, log, file)
  }
}

/**
 * What a check accepts that this branch did not make, each scoped to the
 * elements it names.
 */
export interface EaseOptions {
  /**
   * Elements of shared components older than this branch whose own motion
   * is known and tracked in #686 (a dialog or sheet closing in one frame on
   * the web, a button swapping its label for its spinner, the search
   * field's Clear button): their flags are dropped (`ignore`).
   */
  ignore?: Array<string | RegExp>
  /**
   * Under Reduce Motion, the `Expanding`s (CSS) whose app-wide 120 ms height
   * ease moves what sits below them: a sibling's `reduced-slide` by as far as
   * their height changed (with the column's gap) is that inherited ease
   * (tracked in #686), and is dropped. Every other flag stands.
   */
  pushedBy?: string[]
  /**
   * A scroller (its label in the samples) that the check's own eased push
   * moves while what it holds stays where it is on the page: its edge
   * passes over its rows, and a row's text no taller than one frame's step
   * goes from shown to clipped (or back) between two frames. A `pop-out` or
   * `pop-in` whose every element is such a row (its box still within a
   * pixel, its clip share all or nothing, the scroller's top or bottom
   * edge moved over it in that frame) is that edge's motion, which the jump
   * checks judge on the scroller, and is dropped. Every other flag stands.
   */
  clippedBy?: string
  /**
   * A sideways scroller (its test id) that starts or stops overflowing with
   * the change, in a browser whose scrollbars take room: its bar comes or
   * goes in one frame, and its bottom edge with it. One `snap` of that edge
   * alone, by the bar's own height and the way the bar went, is dropped. Any
   * other distance, edge or element stands, and so does a second one.
   */
  scrollbarOf?: string
  /**
   * One flag that must come, by its kind, its edge and its one element: a
   * fault older than this branch, not fixed here. The check fails without
   * it, and on a second one.
   */
  known?: { kind: MotionFlag['kind']; edge: string; element: string }
}

/** How high the scrollbar under the scroller `id` is, 0 when it has none. */
async function scrollbarHeight(run: MotionRun, id: string): Promise<number> {
  return await run.web.web.evaluate((testID: string) => {
    const node = document.querySelector<HTMLElement>(
      `[data-testid="${testID}"]`
    )
    return node === null ? 0 : node.offsetHeight - node.clientHeight
  }, id)
}

/** The height of each element `css` names now, 0 when none is drawn. */
async function heightsOf(run: MotionRun, css: string[]): Promise<number[]> {
  return await run.web.web.evaluate(
    (selectors: string[]) =>
      selectors.map(selector => {
        const node = document.querySelector(selector)
        return node === null ? 0 : node.getBoundingClientRect().height
      }),
    css
  )
}

/**
 * The heights `heightsOf` reads once two reads 50 ms apart agree: a step
 * just before the check (a tap that swaps a button's label for its
 * spinner, say) may have left one of them easing, and a height read
 * part-way would understate how far the check's own change moves it.
 * Gives the last read after 2 s.
 */
async function steadyHeightsOf(
  run: MotionRun,
  css: string[]
): Promise<number[]> {
  let last = await heightsOf(run, css)
  for (let waited = 0; waited < 2000; waited += 50) {
    await new Promise(resolve => setTimeout(resolve, 50))
    const now = await heightsOf(run, css)
    if (now.every((h, i) => Math.abs(h - last[i]) < 0.5)) return now
    last = now
  }
  return last
}

/**
 * Whether flag `f` (a pop-out or pop-in between two frames) names only
 * elements that stayed in place while the edge of `scroller` moved over
 * them: each has a track drawn in both frames at the same box (within a
 * pixel), shown wholly in one and clipped wholly in the other, and the
 * scroller's top or bottom edge crossed that box's top or bottom between
 * the two frames.
 */
function sweptByEdge(
  samples: MotionSamples,
  f: { frames: number[]; elements: string[] },
  scroller: string
): boolean {
  const [i, j] = f.frames
  if (i === undefined || j === undefined) return false
  const series = seriesOf(samples)
  const ids = (label: string): string[] =>
    Object.entries(samples.tracks)
      .filter(([, t]) => t.label === label)
      .map(([id]) => id)
  const edges = ids(scroller).flatMap((id): Array<[number, number]> => {
    const a = series.get(id)?.[i]
    const b = series.get(id)?.[j]
    return a === undefined || b === undefined
      ? []
      : [
          [a[1], b[1]],
          [a[1] + a[3], b[1] + b[3]]
        ]
  })
  const crossed = (y: number): boolean =>
    edges.some(
      ([from, to]) => Math.min(from, to) <= y && y <= Math.max(from, to)
    )
  return f.elements.every(label =>
    ids(label).some(id => {
      const a = series.get(id)?.[i]
      const b = series.get(id)?.[j]
      if (a === undefined || b === undefined) return false
      const still = a.slice(0, 4).every((v, k) => Math.abs(v - b[k]) <= 1)
      const flipped =
        (a[5] >= 0.99 && b[5] === 0) || (a[5] === 0 && b[5] >= 0.99)
      return still && flipped && (crossed(a[1]) || crossed(a[1] + a[3]))
    })
  )
}

/**
 * Samples `run.web`'s page around `act` (`checkMotion`, at the session's
 * size), writes the report into the run directory's `motion/` and a line
 * to the scenario's log, and checks the change was sampled and nothing was
 * flagged, but what `options` accepts (logged apart). Returns the report for
 * any closer reading.
 */
export async function eased(
  run: MotionRun,
  label: string,
  act: () => Promise<unknown>,
  options: EaseOptions = {}
): Promise<MotionReport> {
  const name = label + (run.reduced ? ' (reduced motion)' : '')
  const pushers = run.reduced ? (options.pushedBy ?? []) : []
  const before = await steadyHeightsOf(run, pushers)
  const { clippedBy, scrollbarOf } = options
  const bar = async (): Promise<number> =>
    scrollbarOf === undefined ? 0 : await scrollbarHeight(run, scrollbarOf)
  const barBefore = await bar()
  const report = await checkMotion(run.web.page, name, act, {
    dir: join(run.ctx.runDir, 'motion'),
    reducedMotion: run.reduced,
    ignore: options.ignore
  })
  const after = await steadyHeightsOf(run, pushers)
  const barGrew = (await bar()) - barBefore
  const deltas = after.map((h, i) => Math.abs(h - before[i]))
  if (deltas.length > 1)
    deltas.push(Math.abs(after.reduce((a, h, i) => a + h - before[i], 0)))
  // A sibling moved by the inherited ease goes at most as far as the height
  // changed and a column gap further; less when it is tracked only part of
  // the way, crossing the viewport's edge or as a scrolled page clamps.
  const pushed = (px: number | undefined): boolean =>
    px !== undefined && deltas.some(d => d > 0 && px > 0 && px <= d + 20)
  const accepted = report.flags.filter(
    f => f.kind === 'reduced-slide' && pushed(f.px)
  )
  const barred = report.flags.find(
    f =>
      barGrew !== 0 &&
      f.kind === 'snap' &&
      f.edge === 'bottom' &&
      f.elements.length === 1 &&
      f.elements[0] === scrollbarOf &&
      f.from !== undefined &&
      f.to !== undefined &&
      Math.abs(f.to - f.from - barGrew) <= 0.5
  )
  const swept =
    clippedBy === undefined
      ? []
      : report.flags.filter(
          f =>
            (f.kind === 'pop-out' || f.kind === 'pop-in') &&
            !accepted.includes(f) &&
            sweptByEdge(samplesOf(report), f, clippedBy)
        )
  const { known } = options
  const older = report.flags.find(
    f =>
      known !== undefined &&
      f.kind === known.kind &&
      f.edge === known.edge &&
      f.elements.length === 1 &&
      f.elements[0] === known.element
  )
  const flags = report.flags.filter(
    f =>
      !accepted.includes(f) && !swept.includes(f) && f !== barred && f !== older
  )
  run.log.push(
    `${name}: changed ${String(report.changed)}, frames ${report.frames}, ` +
      `frame ms median ${report.frameMs.median} max ${report.frameMs.max}, ` +
      `settled ${String(report.settled.before)}/${String(report.settled.after)}, ` +
      `flags ${flags.length}${flags.map(f => `\n  ${f.kind}: ${f.detail}`).join('')}` +
      (pushers.length === 0
        ? ''
        : `\n  pushers' heights: ${before.map(h => h.toFixed(1)).join(', ')} → ${after.map(h => h.toFixed(1)).join(', ')}`) +
      (accepted.length === 0
        ? ''
        : `\n  accepted, the inherited Expanding ease (${pushers.join(', ')}): ${accepted.length}`) +
      (swept.length === 0
        ? ''
        : `\n  accepted, rows clipped in place by ${clippedBy}'s moving edge: ${swept.map(f => f.elements.join(', ')).join('; ')}`) +
      (barred === undefined
        ? ''
        : `\n  accepted, the scrollbar of ${scrollbarOf} ${barGrew > 0 ? 'coming' : 'going'} (${Math.abs(barGrew)} px): ${barred.detail}`) +
      (older === undefined ? '' : `\n  known, older: ${older.detail}`) +
      (options.ignore === undefined
        ? ''
        : `\n  ignored, older shared components: ${options.ignore.map(String).join(', ')}`) +
      `\n  report ${report.report}`
  )
  writeFileSync(run.file, run.log.join('\n') + '\n')
  expect(report.changed, `${name}: the change was sampled`).eq(true)
  if (known !== undefined)
    expect(older, `${name}: the known ${known.element} flag`).not.eq(undefined)
  expect(
    flags.map(f => `${f.kind}: ${f.detail}`),
    `${name}: flags (${report.report})`
  ).deep.eq([])
  return report
}

/**
 * The shared confirm dialog and sheet (`PickerDialog`, `DragSheet`) close in
 * one frame on the web, and a busy `Button` swaps its label for a spinner:
 * both older than this branch, tracked in #686. Their elements, with the
 * dialog's confirm label and `words`, the title and the text of the one
 * dialog that closes in the check, which go with it in that frame.
 */
export function dialogClosing(
  confirm: string,
  words: Array<string | RegExp> = []
): Array<string | RegExp> {
  return ['[dialog]', '[progressbar]', confirm, ...words]
}

/** A report's samples, as `checkMotion` wrote them. */
export function samplesOf(report: MotionReport): MotionSamples {
  return (
    JSON.parse(readFileSync(report.report, 'utf8')) as {
      samples: MotionSamples
    }
  ).samples
}

/** Each frame's boxes of the tracks whose label `match` takes, by track. */
export function tracksLabelled(
  samples: MotionSamples,
  match: (label: string) => boolean
): Map<
  string,
  Array<[number, number, number, number, number, number] | undefined>
> {
  const series = seriesOf(samples)
  const out = new Map<
    string,
    Array<[number, number, number, number, number, number] | undefined>
  >()
  for (const [id, track] of Object.entries(samples.tracks))
    if (match(track.label)) out.set(id, series.get(id) ?? [])
  return out
}

/**
 * Pool rows that shrank while drawn: a row whose height fell between two
 * frames it was drawn in, so it collapsed rather than fading with its body.
 */
export function collapsedRows(samples: MotionSamples): string[] {
  const shrank: string[] = []
  for (const [id, boxes] of tracksLabelled(samples, label =>
    label.startsWith('draft-pool-row-')
  )) {
    for (let at = 1; at < boxes.length; at++) {
      const was = boxes[at - 1]
      const now = boxes[at]
      if (was === undefined || now === undefined) continue
      if (was[4] > 0.02 && now[4] > 0.02 && now[3] < was[3] - 1) {
        shrank.push(samples.tracks[id].label)
        break
      }
    }
  }
  return shrank
}

/**
 * Starts counting, on the page, the most views at once that run a CSS
 * enter or exit animation and hold a pool row: one keyed body fading in,
 * and the one fading out, whatever the rows. Read it with `animatedBodies`.
 */
export async function countAnimatedBodies(web: WebSession): Promise<void> {
  await web.web.evaluate(() => {
    const w = window as unknown as { __bodies: number; __bodiesOn: boolean }
    w.__bodies = 0
    w.__bodiesOn = true
    const frame = (): void => {
      if (!w.__bodiesOn) return
      const targets = new Set<Element>()
      for (const animation of document.getAnimations()) {
        const effect = animation.effect as KeyframeEffect | null
        const target = effect === null ? null : effect.target
        if (
          target instanceof Element &&
          target.querySelector('[data-testid^="draft-pool-row-"]') !== null
        )
          targets.add(target)
      }
      if (targets.size > w.__bodies) w.__bodies = targets.size
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
}

/** The most pool-row views that animated at once since `countAnimatedBodies`. */
export async function animatedBodies(web: WebSession): Promise<number> {
  return await web.web.evaluate(() => {
    const w = window as unknown as { __bodies: number; __bodiesOn: boolean }
    w.__bodiesOn = false
    return w.__bodies
  })
}

/**
 * Hides the your-turn card's sweep. It never rests while the card shows, so
 * a page holding it would never settle for a check: every check runs with
 * it hidden, and `sweepRuns` looks at it on its own.
 */
export async function holdSweep(run: MotionRun): Promise<void> {
  await run.web.page.addStyleTag({ content: HIDE_SWEEP })
  run.sweep = true
}

/**
 * With the card shown: the sweep moves with motion on, and is not drawn
 * under Reduce Motion. It is hidden again after.
 */
export async function sweepRuns(run: MotionRun): Promise<void> {
  await element(run.web, '[data-testid="draft-your-turn"]')
  if (run.sweep === true) {
    await run.web.web.evaluate((css: string) => {
      for (const style of document.querySelectorAll('style')) {
        if (style.textContent === css) style.remove()
      }
    }, HIDE_SWEEP)
    run.sweep = null
  }
  if (run.reduced) {
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(
      await run.web.web.evaluate(
        (css: string) => document.querySelector(css) === null,
        SWEEP
      ),
      'no sweep under Reduce Motion'
    ).eq(true)
  } else {
    const at = async (): Promise<string> =>
      await run.web.web.evaluate((css: string) => {
        const sweep = document.querySelector<HTMLElement>(css)
        return sweep === null ? '' : sweep.style.transform
      }, SWEEP)
    await element(run.web, SWEEP)
    const first = await at()
    // Longer than the 500 ms it rests at the end of each pass.
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(await at(), 'the sweep moves').not.eq(first)
  }
  await holdSweep(run)
}

/** The Age draft (`seedAgeRoom`), opened by the league administrator. */
export async function adminRoom(
  ctx: HarnessContext,
  world: FixtureManifest,
  reduced: boolean,
  log: string[],
  file: string
): Promise<{
  run: MotionRun
  room: Awaited<ReturnType<typeof seedAgeRoom>>
  board: string
}> {
  const room = await seedAgeRoom(ctx, world)
  const web = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path: room.path,
    reducedMotion: reduced
  })
  await web.m.assertVisible({ text: '^Age draft$', timeout: 20000 })
  const run: MotionRun = { ctx, web, reduced, log, file, sweep: null }
  await holdSweep(run)
  return {
    run,
    room,
    board: '/leagues/' + world.ids.league + '/drafts/' + room.draft
  }
}

/** The board as the page's session reads it. */
async function boardOf(
  web: WebSession,
  board: string
): Promise<{ version: number; nextTeamId: string | null }> {
  const read = await api(web, 'GET', board)
  expect(read.status, 'board read').eq(200)
  return read.body
}

/** Starts the draft through the API, as the signed-in administrator. */
export async function startByApi(
  web: WebSession,
  board: string
): Promise<void> {
  const { version } = await boardOf(web, board)
  const started = await api(web, 'POST', board + '/state', {
    version,
    action: 'start'
  })
  expect(started.status, 'start').eq(200)
}

/**
 * Records `playerId` for the team on the turn through the API, as the
 * administrator's proxy pick: the page sees it at its next poll.
 */
export async function pickByApi(
  web: WebSession,
  board: string,
  playerId: string,
  pickId: string
): Promise<void> {
  const { version, nextTeamId } = await boardOf(web, board)
  const picked = await api(web, 'POST', board + '/picks', {
    version,
    teamId: nextTeamId,
    playerId,
    pickId,
    proxy: true
  })
  expect(picked.status, 'pick ' + pickId).eq(200)
}

/** Undoes the latest pick through the API. */
export async function undoByApi(
  web: WebSession,
  board: string,
  pickId: string
): Promise<void> {
  const { version } = await boardOf(web, board)
  const undone = await api(web, 'POST', board + '/state', {
    version,
    action: 'undo',
    pickId
  })
  expect(undone.status, 'undo ' + pickId).eq(200)
}

/** Waits until the pool's shown body holds exactly these players' rows. */
export async function poolRows(
  web: WebSession,
  body: 'available' | 'picked',
  ids: string[]
): Promise<void> {
  await until(
    web,
    (css: string, wanted: string[]) => {
      const holder = document.querySelector(css)
      if (holder === null) return wanted.length === 0
      const shown = Array.from(
        holder.querySelectorAll('[data-testid^="draft-pool-row-"]')
      ).map(n => String(n.getAttribute('data-testid')).slice(15))
      return (
        shown.length === wanted.length && wanted.every(id => shown.includes(id))
      )
    },
    `[data-testid="draft-pool-${body}-rows"]`,
    ids
  )
}

/**
 * Changes what the page's reads of `board` answer: `set` merges its fields
 * into every answer from the next poll on, so a warning the board draws
 * comes and goes on its own, with nothing else on the board changing. A poll
 * asks only for what changed since its board (`since`), and an unchanged one
 * is answered with no board to merge into, so each asks for the whole board.
 */
export async function changeBoard(
  web: WebSession,
  board: string
): Promise<{
  set: (fields: Record<string, unknown>) => void
  stop: () => Promise<void>
}> {
  const cdp = await pageFor(web, REQUEST_HOLD_GAP).createCDPSession()
  let fields: Record<string, unknown> = {}
  const answer = async (event: {
    requestId: string
    request: { url: string; method: string }
    responseStatusCode?: number
    responseErrorReason?: string
  }): Promise<void> => {
    const { requestId } = event
    const asked = new URL(event.request.url)
    const { pathname } = asked
    if (
      event.responseStatusCode === undefined &&
      event.responseErrorReason === undefined
    ) {
      // On its way out, before any answer.
      asked.searchParams.delete('since')
      await cdp.send('Fetch.continueRequest', { requestId, url: asked.href })
      return
    }
    if (
      event.request.method !== 'GET' ||
      event.responseStatusCode !== 200 ||
      !pathname.endsWith(board)
    ) {
      await cdp.send('Fetch.continueRequest', { requestId })
      return
    }
    const read = await cdp.send('Fetch.getResponseBody', { requestId })
    const text = read.base64Encoded
      ? Buffer.from(read.body, 'base64').toString('utf8')
      : read.body
    await cdp.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(
        JSON.stringify({ ...JSON.parse(text), ...fields })
      ).toString('base64')
    })
  }
  cdp.on('Fetch.requestPaused', event => {
    // A page that closes takes its requests with it.
    answer(event).catch(() => undefined)
  })
  await cdp.send('Network.enable')
  // Whole answers only: a 304 has no body to change.
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  await cdp.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*' + board + '?since=*', requestStage: 'Request' },
      { urlPattern: '*' + board + '*', requestStage: 'Response' }
    ]
  })
  return {
    set: next => {
      fields = next
    },
    stop: async () => {
      await cdp.send('Fetch.disable').catch(() => undefined)
    }
  }
}
