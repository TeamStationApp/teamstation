import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { ScoringSession } from '../../../../src/common/scoring/session'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { withoutAnimations } from '../../../rigs/app/androidAnimations'
import { bandFrameOf } from '../../../rigs/app/glassGrowth'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { withReduceMotion } from '../../../rigs/app/tabBarMotion'
import { unitsPerPoint } from '../../../rigs/people/pinnedHeadLogic'
import {
  phoneScreen,
  signedInPhone
} from '../../../rigs/platform/existingPlayerNative'
import {
  apiAs,
  type Bounds,
  flatten,
  labelOf,
  type Node,
  sleep
} from '../../../rigs/scoring/phoneScorer'
import { openStoredSession } from '../runners/scoringWorld'

/**
 * A game's Plays tab open on a phone while the game goes on: what a scorer
 * adds is shown as it comes, as tall as on the page opened again, and the
 * page stays at its end under its pinned section pills. Only the phones lay
 * out what is inside a box of a set height no taller than the box, so the
 * web's `live-follow.e2e.ts` cannot show it.
 *
 * Nothing on the page stops a run: a piece that is missing or has no height
 * is noted, and every fault is named together at the end, once the films and
 * the pictures of the whole journey are kept. What was scored is read from
 * the server, never from the phone.
 */

/** How long an arrival is waited for, and the page's coming to rest. */
const ARRIVAL_MS = 10000
const REST_MS = 15000

/** Past the longest ease a change starts, so no read of the tree lands in one. */
const PLAYED_MS = 2500

/** How far apart two places or heights may be, in points, and be the same. */
const SAME = 1

/**
 * How often an only pitch is taken back: its head came to rest off its place
 * in about one undo in five, by whether the page was drawn before it moved.
 */
const UNDOS = 6

/** A box shorter than this, in points, shows nothing. */
const LEAST = 4

/** A piece of the stream as the phone's tree gives it, in points. */
interface Piece {
  y: number
  height: number
}

/** What a page at rest shows. */
interface Page {
  /** The pieces drawn: each line by its at-bat, each half's figures and heading. */
  pieces: Record<string, Piece>
  /** The pitches drawn, by where each stands. */
  pitches: number[]
  /** The top of the section pills. */
  strip: number | null
  /** How far below the header's lower edge their band starts: 0 once pinned. */
  belowHeader: number | null
  /** The screen's height. */
  screen: number
}

interface AtBat {
  index: number
  half: string
}

const lineOf = (atBat: AtBat): string => `plays-line-${atBat.index}`
const headingOf = (half: string): string => `heading-${half}`
const figuresOf = (half: string): string => `plays-summary-${half}`

/** The half a heading names: `Top 3rd  Harbor Hawks` is `top-3`. */
function halfNamed(text: string): string | undefined {
  const found = /^(Top|Bottom) (\d+)(?:st|nd|rd|th)\b/.exec(text)
  return found == null ? undefined : `${found[1].toLowerCase()}-${found[2]}`
}

/** The page as `root` draws it, in points. */
function pageOf(root: Node, ios: boolean): Page {
  const screen = phoneScreen(root)
  const scale = unitsPerPoint(ios, screen?.width ?? 0)
  const nodes = flatten(root)
  const points = (box: Bounds): Piece => ({
    y: box.y / scale,
    height: box.height / scale
  })
  const pieces: Record<string, Piece> = {}
  const pitches: number[] = []
  let strip: number | null = null
  for (const node of nodes) {
    if (node.bounds == null) continue
    const piece = points(node.bounds)
    if (piece.height < LEAST) continue
    const id = node.id ?? ''
    const half = halfNamed(labelOf(node))
    if (/^plays-(line|change|summary)-/.test(id)) pieces[id] ??= piece
    else if (id === 'plays-pitch') pitches.push(piece.y)
    else if (half != null) pieces[headingOf(half)] ??= piece
    else if (labelOf(node) === 'Plays') strip ??= piece.y
  }
  const band = bandFrameOf(root, 'band')
  return {
    pieces,
    pitches: pitches.sort((a, b) => a - b),
    strip,
    belowHeader:
      band == null ? null : (band.bandTop - band.headerBottom) / scale,
    screen: (screen?.height ?? 0) / scale
  }
}

/** Whether all of `piece` is in sight, between the pills and the screen's foot. */
function inSight(page: Page, piece: Piece): boolean {
  // Android gives only what is in sight of a box: one cut by an edge has
  // that edge as its own.
  return (
    piece.y > (page.strip ?? 0) + 44 &&
    piece.y + piece.height < page.screen - LEAST
  )
}

/** The stream's last piece: the at-bat in progress ends it. */
function endOf(page: Page): number | null {
  const ends = Object.values(page.pieces).map(({ y, height }) => y + height)
  return ends.length === 0 ? null : Math.max(...ends)
}

/** The at-bat being played, as the server holds the game. */
function atBatOf(session: ScoringSession): AtBat {
  const about = session.state.liveData.plays.currentPlay?.about
  if (about == null) throw new Error('nobody is at bat in the stored game')
  return {
    index: about.atBatIndex,
    half: `${about.halfInning}-${about.inning}`
  }
}

/** The game as the scorer keeps it: through the API, each change one save. */
interface Scorer {
  atBat: () => Promise<AtBat>
  strike: () => Promise<void>
  /** Strikes the batter out, and answers who is up next. */
  strikeOut: () => Promise<AtBat>
  /** Takes the last strikeout back until `atBat` is at bat again. */
  undoTo: (atBat: AtBat) => Promise<{ pitches: number }>
  /** Takes back the only pitch of the at-bat in progress. */
  undoOnlyPitch: () => Promise<void>
}

async function scorerOf(
  client: TeamStationClient,
  gameId: string
): Promise<Scorer> {
  const { nextDecision } = await import('../../../../src/common/scoring/rules')
  const open = async (): Promise<ScoringSession> =>
    await openStoredSession(client, gameId)
  const take = (
    session: ScoringSession,
    action: Parameters<ScoringSession['apply']>[0]
  ): void => {
    const { problems } = session.apply(action)
    if (problems.length > 0)
      throw new Error(`${JSON.stringify(action)}: ${problems[0].message}`)
  }
  return {
    atBat: async () => atBatOf(await open()),
    strike: async () => {
      const session = await open()
      take(session, { type: 'pitch', call: 'C' })
      await session.flush()
    },
    strikeOut: async () => {
      const session = await open()
      const batter = atBatOf(session)
      while (nextDecision(session.state) !== 'close')
        take(session, { type: 'pitch', call: 'S' })
      take(session, { type: 'gameFlow', kind: 'closePlay' })
      await session.flush()
      const next = atBatOf(await open())
      if (next.index !== batter.index + 1)
        throw new Error(`at-bat ${next.index} follows ${batter.index}`)
      return next
    },
    undoTo: async atBat => {
      const session = await open()
      const back = (): boolean =>
        session.state.pending == null && atBatOf(session).index === atBat.index
      for (let step = 0; step < 4 && !back(); step++) {
        const { problems } = session.undo()
        if (problems.length > 0) throw new Error(problems[0].message)
      }
      if (!back()) throw new Error(`at-bat ${atBat.index} did not come back`)
      await session.flush()
      const stored = (await open()).state.liveData.plays.currentPlay
      return {
        pitches: (stored?.playEvents ?? []).filter(event => event.isPitch)
          .length
      }
    },
    undoOnlyPitch: async () => {
      const session = await open()
      const { problems } = session.undo()
      if (problems.length > 0) throw new Error(problems[0].message)
      await session.flush()
      const left = (
        (await open()).state.liveData.plays.currentPlay?.playEvents ?? []
      ).filter(event => event.isPitch).length
      if (left > 0) throw new Error(`${left} pitches left after the undo`)
    }
  }
}

/** The page's readings, and what each was found to lack. */
class Watched {
  /** What to say of the run, once all of it is kept. */
  readonly faults: string[] = []
  private readonly log: string

  constructor(
    private readonly ctx: HarnessContext,
    readonly m: any,
    readonly appId: string,
    private readonly gameId: string
  ) {
    this.log = ctx.artifact('live-arrivals.log')
    writeFileSync(this.log, '')
  }

  note(line: string): void {
    appendFileSync(this.log, `${new Date().toISOString()} ${line}\n`)
  }

  fault(what: string): void {
    this.note(`FAULT ${what}`)
    this.faults.push(what)
  }

  async open(): Promise<void> {
    await openInApp(
      this.m,
      this.appId,
      appLink(`games/${this.gameId}?tab=plays`)
    )
  }

  async page(): Promise<Page> {
    return pageOf(
      (await this.m.hierarchy()) as Node,
      this.ctx.surface === 'ios-app'
    )
  }

  /** The page once two readings of it are alike, or the last one read. */
  async rest(what: string): Promise<Page> {
    const end = Date.now() + REST_MS
    let last = await this.page()
    for (;;) {
      await sleep(400)
      const now = await this.page()
      if (JSON.stringify(now) === JSON.stringify(last) || Date.now() > end) {
        this.note(`${what}: ${JSON.stringify(now)}`)
        return now
      }
      last = now
    }
  }

  /**
   * The page at rest after a change was scored, waited on for `shown` as
   * long as an arrival may take: a page that never shows it is answered as
   * it is.
   */
  async after(what: string, shown: (page: Page) => boolean): Promise<Page> {
    await sleep(PLAYED_MS)
    const end = Date.now() + ARRIVAL_MS
    while (!shown(await this.page()) && Date.now() < end) await sleep(400)
    return await this.rest(what)
  }

  async picture(name: string): Promise<void> {
    writeFileSync(this.ctx.artifact(name), await this.m.screenshot())
  }

  /** The section pills stand right under the header, whatever stood before. */
  pinned(what: string, page: Page): void {
    if (page.belowHeader == null || Math.abs(page.belowHeader) > SAME)
      this.fault(
        `${what}: the section pills start ${String(page.belowHeader)} below the header`
      )
  }

  /** The page stands at its end, where `first` had it, its pills pinned. */
  atEnd(what: string, first: Page, page: Page): void {
    this.pinned(what, page)
    const wanted = endOf(first)
    const found = endOf(page)
    if (wanted == null || found == null || Math.abs(wanted - found) > SAME)
      this.fault(
        `${what}: the last piece ends at ${String(found)}, not ${String(wanted)}`
      )
  }
}

/** The whole journey, on a phone whose motion is already as the row wants it. */
async function journey(
  watched: Watched,
  scorer: Scorer,
  runDir: string
): Promise<void> {
  const { m } = watched
  const has =
    (...names: string[]) =>
    (page: Page): boolean =>
      names.every(name => page.pieces[name] != null)
  const missing = (page: Page, when: string, ...names: string[]): void => {
    for (const name of names)
      if (page.pieces[name] == null) watched.fault(`${when}: ${name} missing`)
  }

  // 1. The page as it opens, at its end.
  let batter = await scorer.atBat()
  const played = batter.half
  await watched.open()
  // The app's own launch and read of the game, not a piece that arrives.
  await eventually(
    async () => {
      if (!has(lineOf(batter))(await watched.page()))
        throw new Error('the at-bat in progress is not shown')
    },
    60000,
    1000
  )
  const first = await watched.rest('opened')
  watched.pinned('as opened', first)

  // 2. A called strike, then strikeouts until the half ends.
  await recordScreen(m, runDir, 'arrivals', async () => {
    await sleep(1000)
    await scorer.strike()
    const pitched = await watched.after(
      'a called strike',
      page => page.pitches.length > first.pitches.length
    )
    watched.atEnd('after a called strike', first, pitched)
    while (batter.half === played) {
      batter = await scorer.strikeOut()
      const what = `a strikeout, at-bat ${batter.index} up`
      const names = [
        lineOf(batter),
        ...(batter.half === played
          ? []
          : [figuresOf(played), headingOf(batter.half)])
      ]
      const page = await watched.after(what, has(...names))
      missing(page, `after ${what}`, ...names)
      watched.atEnd(`after ${what}`, first, page)
    }
  })

  // 3. What stands there, before the page is opened again.
  const arrived = await watched.rest('the half over')
  await watched.picture('arrived.png')

  // 4. The last stored line, which arrived live: opened, read, shut.
  const stored: AtBat = { index: batter.index - 1, half: played }
  const target = arrived.pieces[lineOf(stored)]
  if (target == null)
    watched.fault(`${lineOf(stored)}: no height to tap, so it cannot be opened`)
  else {
    const root = (await m.hierarchy()) as Node
    const box = flatten(root).find(node => node.id === lineOf(stored))?.bounds
    if (box == null) throw new Error(`${lineOf(stored)} left the tree at rest`)
    const point = `${Math.round(box.x + box.width / 2)},${Math.round(
      box.y + box.height / 2
    )}`
    await m.tapOn({ point })
    const opened = await watched.after(
      'the last stored line, tapped',
      page => page.pitches.length > arrived.pitches.length
    )
    if (opened.pitches.length <= arrived.pitches.length)
      watched.fault(`${lineOf(stored)}: tapped, it showed no pitches`)
    // It may have moved as it opened: its words are at its top.
    const again = opened.pieces[lineOf(stored)] ?? target
    const units = box.height / target.height
    await m.tapOn({
      point: `${Math.round(box.x + box.width / 2)},${Math.round(
        (again.y + target.height / 2) * units
      )}`
    })
    await watched.after(
      'the last stored line, tapped again',
      page => page.pitches.length <= arrived.pitches.length
    )
  }

  // 5. The page opened again, which draws all of it with the stream.
  await watched.open()
  await eventually(
    async () => {
      if (!has(lineOf(batter))(await watched.page()))
        throw new Error('the page opened again shows no at-bat in progress')
    },
    60000,
    1000
  )
  const reopened = await watched.rest('opened again')
  watched.atEnd('opened again', first, reopened)
  await watched.picture('opened-again.png')
  const compared = Object.entries(reopened.pieces).filter(([, piece]) =>
    inSight(reopened, piece)
  )
  for (const name of [
    lineOf(batter),
    lineOf(stored),
    figuresOf(played),
    headingOf(batter.half)
  ])
    if (!compared.some(([seen]) => seen === name))
      watched.fault(`opened again: ${name} is not in sight to compare`)
  for (const [name, piece] of compared) {
    const was = arrived.pieces[name]
    if (was == null)
      watched.fault(`${name}: missing until the page was opened again`)
    else if (Math.abs(was.height - piece.height) > SAME)
      watched.fault(
        `${name}: ${was.height} tall, and ${piece.height} opened again`
      )
  }

  // 6. A strikeout, taken back.
  await recordScreen(m, runDir, 'undone', async () => {
    await sleep(1000)
    const struck = batter
    const next = await scorer.strikeOut()
    const out = await watched.after(
      'a strikeout to take back',
      has(lineOf(next))
    )
    missing(out, 'before the undo', lineOf(next))
    watched.atEnd('before the undo', reopened, out)
    const { pitches } = await scorer.undoTo(struck)
    const back = await watched.after(
      'the strikeout undone',
      page =>
        page.pieces[lineOf(next)] == null && page.pitches.length === pitches
    )
    missing(back, 'after the undo', lineOf(struck))
    if (back.pieces[lineOf(next)] != null)
      watched.fault(`after the undo: ${lineOf(next)} is still there`)
    if (back.pitches.length !== pitches)
      watched.fault(
        `after the undo: ${back.pitches.length} pitches shown, not ${pitches}`
      )
    watched.atEnd('after the undo', reopened, back)
  })

  // 7. All that was found, in the message: chai cuts a list it compares.
  expect(
    watched.faults.length,
    `the open page lacked:\n${watched.faults.join('\n')}`
  ).equals(0)
}

/**
 * The only pitch of an at-bat that arrived live, taken back again and again:
 * the page gets shorter in one frame under a viewer at its end, and each time
 * the pills come to rest where they were before the pitch.
 */
async function onlyPitchUndone(
  watched: Watched,
  scorer: Scorer,
  runDir: string
): Promise<void> {
  const { m } = watched
  const drawn = await scorer.atBat()
  await watched.open()
  await eventually(
    async () => {
      if ((await watched.page()).pieces[lineOf(drawn)] == null)
        throw new Error('the at-bat in progress is not shown')
    },
    60000,
    1000
  )
  const opened = await watched.rest('opened')
  await recordScreen(m, runDir, 'only-pitch-undone', async () => {
    await sleep(1000)
    const batter = await scorer.strikeOut()
    const arrived = await watched.after(
      `at-bat ${batter.index} up`,
      page => page.pieces[lineOf(batter)] != null
    )
    if (arrived.pieces[lineOf(batter)] == null)
      watched.fault(`${lineOf(batter)} missing`)
    // The page as it opened, against the same page once a play has moved it.
    watched.atEnd('as opened', arrived, opened)
    watched.pinned(`at-bat ${batter.index} up`, arrived)
    for (let turn = 1; turn <= UNDOS; turn++) {
      await scorer.strike()
      const pitched = await watched.after(
        `its first pitch, ${turn}`,
        page => page.pitches.length > 0
      )
      if (pitched.pitches.length === 0)
        watched.fault(`its first pitch, ${turn}: not shown`)
      watched.atEnd(`its first pitch, ${turn}`, arrived, pitched)
      await scorer.undoOnlyPitch()
      const back = await watched.after(
        `the pitch taken back, ${turn}`,
        page => page.pitches.length === 0
      )
      if (back.pitches.length > 0)
        watched.fault(`the pitch taken back, ${turn}: still shown`)
      watched.atEnd(`the pitch taken back, ${turn}`, arrived, back)
    }
  })
  await watched.picture('only-pitch-undone.png')
  expect(
    watched.faults.length,
    `the open page was wrong:\n${watched.faults.join('\n')}`
  ).equals(0)
}

/**
 * Settings on its first page, with Accessibility in sight: it opens on the
 * page it was left on, scrolled as it was, and `withReduceMotion` looks for
 * Accessibility downwards only.
 */
async function settingsAtItsFirstPage(m: any): Promise<void> {
  await m.launchApp({ appId: 'com.apple.Preferences' })
  for (let page = 0; page < 6; page++) {
    await sleep(800)
    const bar = flatten((await m.hierarchy()) as Node).find(
      node => node.type?.endsWith('NavigationBar') === true
    )
    const back = (bar == null ? [] : flatten(bar)).find(
      node =>
        node.type?.endsWith('Button') === true &&
        node.bounds != null &&
        node.bounds.x < 60
    )?.bounds
    if (back == null) {
      await m.scrollUntilVisible({
        element: { text: 'Accessibility' },
        direction: 'UP',
        timeout: 15000
      })
      return
    }
    await m.tapOn({
      point: `${Math.round(back.x + back.width / 2)},${Math.round(
        back.y + back.height / 2
      )}`
    })
  }
  throw new Error('Settings never came back to its first page')
}

async function follow(
  ctx: HarnessContext,
  reduced: boolean,
  play = journey
): Promise<void> {
  const world = await ctx.fixture('plays-game')
  const { client } = await apiAs(ctx, world.accounts.scorer)
  const { m, appId } = await signedInPhone(ctx, 'member')
  const gameId = world.ids.inProgress
  const watched = new Watched(ctx, m, appId, gameId)
  const scorer = await scorerOf(client, gameId)
  const run = async (): Promise<void> => {
    await play(watched, scorer, ctx.runDir)
  }
  if (!reduced) await run()
  else if (ctx.surface === 'android-app') await withoutAnimations(m, run)
  else {
    await settingsAtItsFirstPage(m)
    await withReduceMotion(m, appId, run)
  }
}

export default defineHarness({
  id: 'scoring/plays/live-arrivals-phone',
  title:
    'A phone’s open Plays tab shows each play, half and figure as it is scored, as tall as the page opened again',
  kind: 'e2e',
  covers: [
    'src/app/plays/**',
    'src/app/components/Expanding.tsx',
    'src/app/components/usePinnedHead.native.ts'
  ],
  stack: 'isolated',
  fixtures: ['plays-game'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // No `scenarioNeeds`: `arrivals-reduced-motion` sets Reduce Motion on the
  // phone it has leased, in Settings on an iPhone and through Mason on an
  // Android phone. No phone lists `appearance`, so declaring it would block
  // the scenario on every one.
  scenarios: {
    arrivals: async ctx => {
      await follow(ctx, false)
    },
    'arrivals-reduced-motion': async ctx => {
      await follow(ctx, true)
    },
    'only-pitch-undone': async ctx => {
      await follow(ctx, false, onlyPitchUndone)
    }
  }
})
