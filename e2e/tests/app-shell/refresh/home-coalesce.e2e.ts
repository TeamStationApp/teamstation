import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../../../src/common/scoring/teamRecord'
import type { FixtureManifest } from '../../../core/fixtures'
import { isWaitTimeout } from '../../../core/masonPage'
import { frameJson } from '../../../core/networkLog'
import { readJson } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  type Call,
  CALLS,
  currentAtBat,
  homeRunAtBat,
  nextAtBat,
  pitchEvents,
  type Read,
  readsBetween,
  readTiming,
  scoringPlay,
  type StoredPlay
} from '../../../rigs/app-shell/homeLogic'

/**
 * Home follows its scope's notices through the gate, on a live game of a
 * team the reader is in, its plays posted through the API as the world's
 * scorer. `coalesce`: 20 plays, each scoring a run, one every 200 ms; for
 * each of Home's two gated loads that show games, `GET /live` and
 * `GET /events?played=1&limit=1`, the first read starts within 300 ms of
 * the first `changed` frame the page heard, later reads are at least 3 s
 * apart, and there is at most one for the first notice and one for each 3 s
 * after it that still heard a notice, and fewer than the notices; Home then
 * shows the final score.
 * `shown`: Home and the game's screen in two browser sessions; ten pitches
 * that change only the count reach no Home read, a home run at most one of
 * each, and the game screen reads the game once per play frame.
 */

const ROUTES = ['/live', '/events?played=1&limit=1'] as const

const PLAYS = 20
const GAP_MS = 200
const FIRST_WITHIN_MS = 300
const APART_MS = 3000

const PHONE = { width: 390, height: 844 }

/**
 * The pitches of the shown scenario's at-bat, after the ball that starts the
 * game: each changes the count and nothing a list shows, and none ends the
 * at-bat (a foul at two strikes leaves the count as it was).
 */
const COUNT_ONLY: readonly Call[] = [
  'C',
  'B',
  'F',
  'B',
  'F',
  'F',
  'F',
  'F',
  'F',
  'F'
]

/** The world's game and its scorer, signed in to the API. */
interface Scoring {
  origin: string
  api: string
  token: string
  gameId: string
}

async function scoringOf(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<Scoring> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const api = `${origin}/api/v1`
  const token = await signInTestAccount(api, world.accounts.scorer)
  return { origin, api, token, gameId: world.ids.game }
}

/** The game's stored plays, as the scorer reads them. */
async function playsOf(
  scoring: Scoring
): Promise<ReturnType<typeof nextAtBat>> {
  const { plays } = (await readJson(
    scoring.origin,
    `/api/v1/games/${scoring.gameId}/events`,
    { headers: { authorization: `Bearer ${scoring.token}` } }
  )) as { plays: StoredPlay[] }
  return nextAtBat(plays)
}

/** A live post of `plays` (and the at-bat in progress), as a scorer sends it. */
async function postLive(
  scoring: Scoring,
  body: { plays: unknown[]; currentPlay?: unknown }
): Promise<void> {
  const response = await fetch(
    `${scoring.api}/games/${scoring.gameId}/events`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${scoring.token}`,
        'content-type': 'application/json',
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES
      },
      body: JSON.stringify({
        mode: 'live',
        source: { system: 'manual' },
        ...body
      })
    }
  )
  const text = await response.text()
  if (response.status !== 200)
    expect.fail(`a post answered ${response.status} ${text}`)
}

interface Frame {
  type?: string
  scope?: string
  gameId?: string
  kind?: string
}

/** One browser session's API reads and change frames so far, in seconds on its machine's clock. */
interface Seen {
  reads: Read[]
  frames: Array<{ at: number; frame: Frame }>
}

/** Reads what the browser's network log holds now. */
interface Watched {
  (): Promise<Seen>
  /** The API reads alone: one read of the log, for a wait to poll. */
  reads: () => Promise<Read[]>
}

const API_PATH = '/api/v1'

function watch({ network }: WebSession, origin: string): Watched {
  const at = (time: string): number => Date.parse(time) / 1000
  const reads = async (): Promise<Read[]> => {
    const sent = await network.exchanges(
      {
        url: API_PATH,
        method: 'GET',
        where: request => {
          const url = new URL(request.url)
          return url.origin === origin && url.pathname.startsWith(API_PATH)
        }
      },
      { need: 'sent' }
    )
    return sent.map(({ url, request }) => {
      const { pathname, search } = new URL(url)
      return {
        at: at(request.time),
        path: pathname.slice(API_PATH.length) + search
      }
    })
  }
  const seen = async (): Promise<Seen> => {
    const asked = await reads()
    const heard = await network.frames({
      url: '/socket',
      // Only these are parsed: another frame may be longer than Mason keeps.
      where: ({ direction, payload }) =>
        direction === 'received' && /"type":\s*"changed?"/.test(payload ?? '')
    })
    return {
      reads: asked,
      frames: heard
        .map(entry => ({
          at: at(entry.time),
          frame: frameJson(entry) as Frame
        }))
        .filter(({ frame }) => /^changed?$/.test(String(frame.type)))
    }
  }
  return Object.assign(seen, { reads })
}

/** A read for the log: its path, without the query. */
function pathOf(path: string): string {
  return path.split('?')[0]
}

/** A frame for the log: what it is and what it is of, never its payload. */
function frameLine({ type, scope, kind, gameId }: Frame): string {
  return [type, scope, kind, gameId].filter(part => part != null).join(' ')
}

/** Prints what a session read and heard from `from` on, each from the first of them, for the run's log. */
function printSeen(name: string, { reads, frames }: Seen, from: number): void {
  const lines = [
    ...reads.map(({ at, path }) => ({
      at,
      line: `read ${pathOf(path)}`
    })),
    ...frames.map(({ at, frame }) => ({
      at,
      line: `heard ${frameLine(frame)}`
    }))
  ]
    .filter(({ at }) => at >= from)
    .sort((a, b) => a.at - b.at)
  for (const { at, line } of lines)
    console.log(
      `  ${name} ${line} at ${Math.round((at - lines[0].at) * 1000)} ms`
    )
}

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A browser signed in as the world's reader, on `path`, its network logged. */
async function readerOn(
  ctx: HarnessContext,
  scoring: Scoring,
  path: string
): Promise<{ session: WebSession; seen: Watched }> {
  const session = await ctx.browser(PHONE, { observeNetwork: true })
  const seen = watch(session, scoring.origin)
  await session.m.openLink({ link: `${scoring.origin}/` })
  await ctx.signIn('reader', session.m)
  await session.m.openLink({ link: `${scoring.origin}${path}` })
  return { session, seen }
}

/** Waits until every read in `wanted` has been seen, then lets the gates settle. */
async function settle(
  wanted: Array<{ seen: Watched; paths: readonly string[] }>
): Promise<void> {
  const opened = Date.now()
  const missing = async (): Promise<boolean> => {
    for (const { seen, paths } of wanted) {
      const reads = await seen.reads()
      if (paths.some(path => !reads.some(read => read.path === path)))
        return true
    }
    return false
  }
  while ((await missing()) && Date.now() - opened < 30_000) await sleep(250)
  // Long enough that no gate holds a read back.
  await sleep(4000)
}

export default defineHarness({
  id: 'app-shell/refresh/home-coalesce',
  title:
    'Home reads at once on a notice, then at most every 3 s, and only for changes it shows',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/hooks/useScreenScope.tsx',
    'src/app/hooks/useNoticedRead.ts',
    'src/server/socket/**',
    'src/server/routes/events.ts'
  ],
  stack: 'isolated',
  fixtures: ['home-live-game'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['api-500', 'socket-drop', 'wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    coalesce: async ctx => {
      const world = await ctx.fixture('home-live-game')
      const scoring = await scoringOf(ctx, world)
      const lines: string[] = []
      const say = (line: string): void => {
        lines.push(line)
        console.log(line)
      }
      try {
        const { session, seen } = await readerOn(ctx, scoring, '/')
        const start = await playsOf(scoring)
        const { index, home, count } = start
        let away = start.away
        say(
          `# the game has ${count} plays; posting from at-bat ${index}, ${away}-${home}`
        )
        await settle([{ seen, paths: ROUTES }])
        const before = (await seen()).reads.length
        say(`# Home opened; ${before} API reads so far`)

        const posting = Date.now()
        const took: number[] = []
        for (let i = 0; i < PLAYS; i++) {
          const started = Date.now()
          away += 1
          await postLive(scoring, {
            plays: [scoringPlay(index + i, away, home)]
          })
          took.push(Date.now() - started)
          console.log(`  post ${i + 1}/${PLAYS}: ${away}-${home}`)
          const left = GAP_MS - (Date.now() - started)
          if (left > 0) await sleep(left)
        }
        // How long the posts took: the gate reads once per 3 s while notices
        // still arrive, so the span of the posts sets how many reads it owes.
        say(
          `# ${PLAYS} posts in ${Date.now() - posting} ms; each took ${took.join(', ')} ms`
        )
        // Long enough for every read the gate still owes.
        await sleep(7000)

        const { reads, frames } = await seen()
        const heard = frames
          .filter(
            ({ frame }) => frame.type === 'changed' && frame.scope === 'home'
          )
          .map(({ at }) => at)
        const firstAt = heard[0] as number | undefined
        const since = (at: number): string =>
          firstAt == null ? '-' : `${Math.round((at - firstAt) * 1000)} ms`
        say(
          `# ${heard.length} home notices heard, at ${heard.map(since).join(', ')}`
        )
        // The gate owes a read for the first notice and one for each 3 s
        // after it that heard another: how many follows from when the last
        // notice came, which the posts' own speed sets, not from a count
        // fixed in advance.
        const lastMs = firstAt == null ? 0 : (heard.at(-1)! - firstAt) * 1000
        const mostReads = 1 + Math.ceil(lastMs / APART_MS)
        say(
          `# the last notice came ${Math.round(lastMs)} ms after the first: at most ${mostReads} reads of each`
        )
        for (const route of ROUTES) {
          const { times, lead, gaps } = readTiming(
            reads.slice(before),
            route,
            firstAt
          )
          const spaced =
            gaps.length === 0
              ? 'none'
              : gaps.map(gap => `${Math.round(gap)} ms`).join(', ')
          say(
            `GET ${pathOf(route)}: ${times.length} reads after the first notice, at ${times.map(since).join(', ')}; ` +
              `first ${lead == null ? 'none' : `${Math.round(lead)} ms`} after it; ` +
              `gaps ${spaced}`
          )
          expect(lead, `${route}: a read after the first notice`).not.equals(
            undefined
          )
          expect(lead!, `${route}: the first read is prompt`).most(
            FIRST_WITHIN_MS
          )
          for (const gap of gaps)
            expect(gap, `${route}: reads ${APART_MS} ms apart`).least(
              APART_MS - 50
            )
          expect(times.length, `${route}: at most ${mostReads}`).most(mostReads)
          expect(
            times.length,
            `${route}: fewer reads than the ${heard.length} notices`
          ).below(heard.length)
        }

        const score = String(away)
        const shown = await session.web
          .waitFor(
            (want: string) =>
              [...document.querySelectorAll('*')].some(
                node =>
                  node.childElementCount === 0 && node.textContent === want
              ),
            { timeout: 15000 },
            score
          )
          .then(() => true)
          .catch((error: unknown) => {
            // A read that broke is the test breaking, not a score unseen.
            if (!isWaitTimeout(error) || error.lastError !== undefined)
              throw error
            return false
          })
        say(`# Home shows the final score ${away}-${home}: ${shown}`)
        expect(shown, 'Home shows the final score').equals(true)
        await ctx.checkpoint(
          'final-score',
          {
            readBack: async () => {
              const stored = await playsOf(scoring)
              expect([stored.away, stored.home]).deep.equals([away, home])
            }
          },
          session.m
        )
      } finally {
        writeFileSync(
          ctx.artifact('home-coalesce.log'),
          `${lines.join('\n')}\n`
        )
      }
    },

    shown: async ctx => {
      const world = await ctx.fixture('home-live-game')
      const scoring = await scoringOf(ctx, world)
      const lines: string[] = []
      const say = (line: string): void => {
        lines.push(line)
        console.log(line)
      }
      try {
        const { count, index, away, home } = await playsOf(scoring)
        say(
          `# the game has ${count} plays; at-bat ${index}, top of the 1st, ${away}-${home}`
        )
        // The game starts before anything is watched: its status is shown.
        await postLive(scoring, {
          plays: [],
          currentPlay: currentAtBat(index, pitchEvents(['B']))
        })
        say('# posted a ball: the game is in progress')

        // Lines are timed from the first pitch posted while both screens watch.
        let firstPost: number | undefined
        const timed = (line: string): void => {
          console.log(
            firstPost == null ? line : `${line} at ${Date.now() - firstPost} ms`
          )
        }
        const gamePath = `/games/${scoring.gameId}`
        const homeScreen = await readerOn(ctx, scoring, '/')
        const gameScreen = await readerOn(ctx, scoring, gamePath)
        await settle([
          { seen: homeScreen.seen, paths: ROUTES },
          { seen: gameScreen.seen, paths: [gamePath] }
        ])
        const mark = async (): Promise<{ home: Seen; game: Seen }> => ({
          home: await homeScreen.seen(),
          game: await gameScreen.seen()
        })
        const opening = await mark()
        say(
          `# both screens open; Home ${opening.home.reads.length} API reads, the game screen ${opening.game.reads.length}`
        )

        for (const [i, call] of COUNT_ONLY.entries()) {
          const started = Date.now()
          firstPost ??= started
          const pitched = pitchEvents(['B', ...COUNT_ONLY.slice(0, i + 1)])
          await postLive(scoring, {
            plays: [],
            currentPlay: currentAtBat(index, pitched)
          })
          timed(
            `  pitch ${i + 1}/${COUNT_ONLY.length}: ${CALLS[call].description}, ${pitched.balls}-${pitched.strikes}`
          )
          const left = GAP_MS - (Date.now() - started)
          if (left > 0) await sleep(left)
        }
        // Long enough for any read a gate owes.
        await sleep(4000)
        const pitched = await mark()

        const run = homeRunAtBat(
          index,
          pitchEvents(['B', ...COUNT_ONLY, 'X']),
          away + 1,
          home
        )
        await postLive(scoring, {
          plays: [run],
          currentPlay: currentAtBat(index + 1, pitchEvents([]))
        })
        timed(`  home run: ${away + 1}-${home}`)
        await sleep(7000)
        const ran = await mark()

        for (const route of ROUTES) {
          const { reads } = ran.home
          const duringPitches = readsBetween(
            reads,
            opening.home.reads.length,
            pitched.home.reads.length,
            route
          )
          const afterRun = readsBetween(
            reads,
            pitched.home.reads.length,
            reads.length,
            route
          )
          say(
            `Home GET ${pathOf(route)}: ${duringPitches} reads for the ${COUNT_ONLY.length} count-only pitches, ${afterRun} after the run`
          )
          expect(
            duringPitches,
            `${route}: no read for count-only pitches`
          ).equals(0)
          expect(afterRun, `${route}: at most one read after the run`).most(1)
        }
        const after = ({ reads }: Seen): number => reads.at(-1)?.at ?? 0
        printSeen('home', ran.home, after(opening.home))
        printSeen('game', ran.game, after(opening.game))

        const homeNotices = (from: Seen, to: Seen): string => {
          const heard = to.frames
            .slice(from.frames.length)
            .filter(seen => seen.frame.type === 'changed')
          return `${heard.length}${heard.length === 0 ? '' : ` (${heard.map(seen => frameLine(seen.frame)).join('; ')})`}`
        }
        say(
          `# Home heard ${homeNotices(opening.home, pitched.home)} scope notices for the pitches, ` +
            `${homeNotices(pitched.home, ran.home)} after the run`
        )

        const frames = ran.game.frames
          .slice(opening.game.frames.length)
          .filter(
            seen =>
              seen.frame.type === 'change' &&
              seen.frame.gameId === scoring.gameId &&
              (seen.frame.kind === 'playEdits' || seen.frame.kind === 'game')
          )
        const notices = ran.game.frames
          .slice(opening.game.frames.length)
          .filter(seen => seen.frame.type === 'changed')
        const gameReads = ran.game.reads
          .slice(opening.game.reads.length)
          .filter(read => read.path === gamePath).length
        say(
          `Game screen: ${frames.length} play frames heard for ${COUNT_ONLY.length + 1} posts; ${gameReads} GET ${gamePath} reads; ` +
            `${notices.length} scope notices${notices.length === 0 ? '' : `: ${notices.map(seen => frameLine(seen.frame)).join('; ')}`}`
        )
        expect(frames.length, 'the game screen hears every post').least(
          COUNT_ONLY.length + 1
        )
        expect(gameReads, 'one game read per frame, none for a notice').equals(
          frames.length
        )
        await ctx.checkpoint(
          'play-only-home',
          {
            readBack: async () => {
              const stored = await playsOf(scoring)
              expect([stored.away, stored.home]).deep.equals([away + 1, home])
            }
          },
          homeScreen.session.m
        )
        await ctx.checkpoint('play-only-game', {}, gameScreen.session.m)
      } finally {
        writeFileSync(ctx.artifact('play-only.log'), `${lines.join('\n')}\n`)
      }
    }
  }
})
