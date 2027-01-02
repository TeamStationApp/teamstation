import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { ScoringSession } from '../../../../src/common/scoring/session'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { filmForReview } from '../../../core/video'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { unitsPerPoint } from '../../../rigs/people/pinnedHeadLogic'
import {
  phoneScreen,
  signedInPhone
} from '../../../rigs/platform/existingPlayerNative'
import {
  apiAs,
  flatten,
  labelOf,
  type Node,
  sleep
} from '../../../rigs/scoring/phoneScorer'
import { openStoredSession } from '../runners/scoringWorld'

/**
 * A game's Plays tab open on a phone while the game goes on: each play, the
 * half-inning that follows and the figures that close the one before are shown
 * as they are scored, as tall as on the page opened again. Only the phones lay
 * out what is inside a box of a set height no taller than the box, so the
 * web's `live-follow.e2e.ts` cannot show it.
 *
 * A piece that is missing or cut short does not stop the run: all of them are
 * named together at the end, once the film and the pictures are kept.
 */

/** How long an arrival is waited for, and the page's coming to rest. */
const ARRIVAL_MS = 10000
const REST_MS = 15000
const OPEN_MS = 60000

/** Past the longest ease a change starts, so no read of the tree lands in one. */
const PLAYED_MS = 2500

/** How far apart two heights may be, in points, and be the same. */
const SAME = 1

/** A box shorter than this, in points, shows nothing. */
const LEAST = 4

/** A piece of the stream as the phone's tree gives it, in points. */
interface Piece {
  y: number
  height: number
}

/** The pieces drawn: each line by its at-bat, each half's figures and heading. */
type Pieces = Record<string, Piece>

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

/** The at-bat being played, as the server holds the game. */
function atBatOf(session: ScoringSession): AtBat {
  const about = session.state.liveData.plays.currentPlay?.about
  if (about == null) throw new Error('nobody is at bat in the stored game')
  return {
    index: about.atBatIndex,
    half: `${about.halfInning}-${about.inning}`
  }
}

/** Strikes the batter out through the API, and answers who is up next. */
async function strikeOut(
  client: TeamStationClient,
  gameId: string
): Promise<AtBat> {
  const { nextDecision } = await import('../../../../src/common/scoring/rules')
  const session = await openStoredSession(client, gameId)
  const batter = atBatOf(session)
  const take = (action: Parameters<ScoringSession['apply']>[0]): void => {
    const { problems } = session.apply(action)
    if (problems.length > 0)
      throw new Error(`${JSON.stringify(action)}: ${problems[0].message}`)
  }
  while (nextDecision(session.state) !== 'close')
    take({ type: 'pitch', call: 'S' })
  take({ type: 'gameFlow', kind: 'closePlay' })
  await session.flush()
  const next = atBatOf(await openStoredSession(client, gameId))
  if (next.index !== batter.index + 1)
    throw new Error(`at-bat ${next.index} follows ${batter.index}`)
  return next
}

async function arrivals(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('plays-game')
  const { client } = await apiAs(ctx, world.accounts.scorer)
  const { m, appId } = await signedInPhone(ctx, 'member')
  const gameId = world.ids.inProgress
  const faults: string[] = []
  const log = ctx.artifact('live-arrivals.log')
  writeFileSync(log, '')
  const note = (line: string): void => {
    appendFileSync(log, `${new Date().toISOString()} ${line}\n`)
  }

  const pieces = async (): Promise<Pieces> => {
    const root = (await m.hierarchy()) as Node
    const scale = unitsPerPoint(
      ctx.surface === 'ios-app',
      phoneScreen(root)?.width ?? 0
    )
    const found: Pieces = {}
    for (const node of flatten(root)) {
      if (node.bounds == null) continue
      const piece = {
        y: node.bounds.y / scale,
        height: node.bounds.height / scale
      }
      if (piece.height < LEAST) continue
      const id = node.id ?? ''
      const half = halfNamed(labelOf(node))
      if (/^plays-(line|summary)-/.test(id)) found[id] ??= piece
      else if (half != null) found[headingOf(half)] ??= piece
    }
    return found
  }
  /** The page once two readings of it are alike, or the last one read. */
  const rest = async (what: string): Promise<Pieces> => {
    const end = Date.now() + REST_MS
    let last = await pieces()
    for (;;) {
      await sleep(400)
      const now = await pieces()
      if (JSON.stringify(now) === JSON.stringify(last) || Date.now() > end) {
        note(`${what}: ${JSON.stringify(now)}`)
        return now
      }
      last = now
    }
  }
  const latestShown = async (): Promise<boolean> =>
    flatten((await m.hierarchy()) as Node).some(
      node => node.id === 'plays-latest'
    )
  const open = async (atBat: AtBat): Promise<Pieces> => {
    await openInApp(m, appId, appLink(`games/${gameId}?tab=plays`))
    await eventually(
      async () => {
        if ((await pieces())[lineOf(atBat)] == null)
          throw new Error('the at-bat in progress is not shown')
      },
      OPEN_MS,
      1000
    )
    const opened = await rest('opened')
    // A page that opens short of its end follows nothing, and Android's tree
    // leaves out what is out of sight: taken to its end, as a viewer would.
    if (!(await latestShown())) return opened
    note('opened short of its end: Latest play tapped')
    await m.tapOn({ id: 'plays-latest' })
    await eventually(
      async () => {
        if (await latestShown()) throw new Error('the page is not at its end')
      },
      REST_MS,
      500
    )
    return await rest('at its end')
  }

  let batter = atBatOf(await openStoredSession(client, gameId))
  const played = batter.half
  await open(batter)

  // Strikeouts until the half ends, each waited for on the open page.
  let arrived: Pieces = {}
  const film = async (): Promise<void> => {
    await sleep(1000)
    while (batter.half === played) {
      batter = await strikeOut(client, gameId)
      const names = [
        lineOf(batter),
        ...(batter.half === played
          ? []
          : [figuresOf(played), headingOf(batter.half)])
      ]
      await sleep(PLAYED_MS)
      const end = Date.now() + ARRIVAL_MS
      for (;;) {
        const now = await pieces()
        if (names.every(name => now[name] != null) || Date.now() > end) break
        await sleep(400)
      }
      arrived = await rest(`at-bat ${batter.index} up`)
      for (const name of names)
        if (arrived[name] == null)
          faults.push(`${name}: not shown as it was scored`)
    }
  }
  // No check reads the film: a run that loses it still says what was shown.
  await filmForReview(m, ctx.runDir, 'arrivals', film, note)
  writeFileSync(ctx.artifact('arrived.png'), await m.screenshot())

  // The page opened again draws all of it with the stream.
  const reopened = await open(batter)
  writeFileSync(ctx.artifact('opened-again.png'), await m.screenshot())
  for (const name of [
    lineOf({ index: batter.index - 1, half: played }),
    figuresOf(played),
    headingOf(batter.half),
    lineOf(batter)
  ]) {
    const was = arrived[name]?.height
    const now = reopened[name]?.height
    if (now == null) faults.push(`${name}: not shown on the page opened again`)
    else if (was == null)
      faults.push(`${name}: missing until the page was opened again`)
    else if (Math.abs(was - now) > SAME)
      faults.push(`${name}: ${was} tall, and ${now} opened again`)
  }
  // In the message: chai cuts a list it compares.
  expect(faults.length, `the open page lacked:\n${faults.join('\n')}`).equals(0)
}

export default defineHarness({
  id: 'scoring/plays/live-arrivals-phone',
  title:
    'A phone’s open Plays tab shows each play, half and figure as it is scored, as tall as the page opened again',
  kind: 'e2e',
  covers: ['src/app/plays/**', 'src/app/components/Expanding.tsx'],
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { arrivals }
})
