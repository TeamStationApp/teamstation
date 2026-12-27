import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../../../src/common/scoring/teamRecord'
import type { FixtureManifest } from '../../../core/fixtures'
import { NETWORK_LOG_GAP, pageFor } from '../../../core/masonGap'
import { isWaitTimeout } from '../../../core/masonPage'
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
  /** The scoring the last post left, which the next one builds on. */
  base: unknown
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
  const read = (await readJson(
    origin,
    `/api/v1/games/${world.ids.game}/events`,
    {
      headers: { authorization: `Bearer ${token}` }
    }
  )) as { scoringMutation?: unknown }
  return {
    origin,
    api,
    token,
    gameId: world.ids.game,
    base: read.scoringMutation ?? null
  }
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

/**
 * A live TeamStation post of `plays` (and the at-bat in progress), on the
 * scoring the last post left, as the scorer's app sends one. The plays are
 * made by hand and carry no record, which a TeamStation post may still send.
 */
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
        source: { system: 'teamstation' },
        scoringBase: scoring.base,
        ...body
      })
    }
  )
  const text = await response.text()
  if (response.status !== 200)
    expect.fail(`a post answered ${response.status} ${text}`)
  const answer = JSON.parse(text) as {
    scoringMutation?: unknown
    superseded?: boolean
  }
  if (answer.superseded === true) expect.fail(`a post was superseded ${text}`)
  scoring.base = answer.scoringMutation ?? null
}

interface Frame {
  type?: string
  scope?: string
  gameId?: string
  kind?: string
}

/** One browser session's API reads and socket frames, on the browser's clock. */
interface Watched {
  reads: Read[]
  frames: Array<{ at: number; text: string; frame: Frame }>
}

/** Records the page's GETs to the API and the change frames it hears. */
async function watch(
  session: WebSession,
  origin: string,
  name: string,
  print: (line: string) => void
): Promise<Watched> {
  const watched: Watched = { reads: [], frames: [] }
  const apiPath = '/api/v1'
  const cdp = await pageFor(session, NETWORK_LOG_GAP).createCDPSession()
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', event => {
    const url = new URL(event.request.url)
    if (event.request.method !== 'GET' || url.origin !== origin) return
    if (!url.pathname.startsWith(apiPath)) return
    const path = url.pathname.slice(apiPath.length) + url.search
    watched.reads.push({ at: event.timestamp, path })
    print(`  ${name} read ${path}`)
  })
  cdp.on('Network.webSocketFrameReceived', event => {
    const text = event.response.payloadData
    let frame: Frame
    try {
      frame = JSON.parse(text) as Frame
    } catch {
      return
    }
    if (frame.type !== 'change' && frame.type !== 'changed') return
    watched.frames.push({ at: event.timestamp, text, frame })
    print(
      `  ${name} heard ${frame.type === 'change' ? `change ${frame.kind ?? ''}` : text}`
    )
  })
  return watched
}

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A browser signed in as the world's reader, on `path`, its reads watched. */
async function readerOn(
  ctx: HarnessContext,
  scoring: Scoring,
  path: string,
  name: string,
  print: (line: string) => void
): Promise<{ session: WebSession; seen: Watched }> {
  const session = await ctx.browser(PHONE)
  const seen = await watch(session, scoring.origin, name, print)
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
  while (
    wanted.some(({ seen, paths }) =>
      paths.some(path => !seen.reads.some(read => read.path === path))
    ) &&
    Date.now() - opened < 30_000
  )
    await sleep(100)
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
        const { session, seen } = await readerOn(
          ctx,
          scoring,
          '/',
          'home',
          () => undefined
        )
        const notices = (): number[] =>
          seen.frames
            .filter(
              ({ frame }) => frame.type === 'changed' && frame.scope === 'home'
            )
            .map(({ at }) => at)
        const start = await playsOf(scoring)
        const { index, home, count } = start
        let away = start.away
        say(
          `# the game has ${count} plays; posting from at-bat ${index}, ${away}-${home}`
        )
        await settle([{ seen, paths: ROUTES }])
        const before = seen.reads.length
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

        const heard = notices()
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
            seen.reads.slice(before),
            route,
            firstAt
          )
          const spaced =
            gaps.length === 0
              ? 'none'
              : gaps.map(gap => `${Math.round(gap)} ms`).join(', ')
          say(
            `GET ${route}: ${times.length} reads after the first notice, at ${times.map(since).join(', ')}; ` +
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
        const homeScreen = await readerOn(ctx, scoring, '/', 'home', timed)
        const gameScreen = await readerOn(ctx, scoring, gamePath, 'game', timed)
        await settle([
          { seen: homeScreen.seen, paths: ROUTES },
          { seen: gameScreen.seen, paths: [gamePath] }
        ])
        const mark = (): {
          home: number
          homeFrames: number
          game: number
          frames: number
        } => ({
          home: homeScreen.seen.reads.length,
          homeFrames: homeScreen.seen.frames.length,
          game: gameScreen.seen.reads.length,
          frames: gameScreen.seen.frames.length
        })
        const opening = mark()
        say(
          `# both screens open; Home ${opening.home} API reads, the game screen ${opening.game}`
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
        const pitched = mark()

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
        const ran = mark()

        for (const route of ROUTES) {
          const reads = homeScreen.seen.reads
          const duringPitches = readsBetween(
            reads,
            opening.home,
            pitched.home,
            route
          )
          const afterRun = readsBetween(reads, pitched.home, ran.home, route)
          say(
            `Home GET ${route}: ${duringPitches} reads for the ${COUNT_ONLY.length} count-only pitches, ${afterRun} after the run`
          )
          expect(
            duringPitches,
            `${route}: no read for count-only pitches`
          ).equals(0)
          expect(afterRun, `${route}: at most one read after the run`).most(1)
        }
        const homeNotices = (from: number, to: number): string => {
          const heard = homeScreen.seen.frames
            .slice(from, to)
            .filter(seen => seen.frame.type === 'changed')
          return `${heard.length}${heard.length === 0 ? '' : ` (${heard.map(seen => seen.text).join(' ')})`}`
        }
        say(
          `# Home heard ${homeNotices(opening.homeFrames, pitched.homeFrames)} scope notices for the pitches, ` +
            `${homeNotices(pitched.homeFrames, ran.homeFrames)} after the run`
        )

        const frames = gameScreen.seen.frames
          .slice(opening.frames)
          .filter(
            seen =>
              seen.frame.type === 'change' &&
              seen.frame.gameId === scoring.gameId &&
              (seen.frame.kind === 'playEdits' || seen.frame.kind === 'game')
          )
        const notices = gameScreen.seen.frames
          .slice(opening.frames)
          .filter(seen => seen.frame.type === 'changed')
        const gameReads = gameScreen.seen.reads
          .slice(opening.game)
          .filter(read => read.path === gamePath).length
        say(
          `Game screen: ${frames.length} play frames heard for ${COUNT_ONLY.length + 1} posts; ${gameReads} GET ${gamePath} reads; ` +
            `${notices.length} scope notices${notices.length === 0 ? '' : `: ${notices.map(seen => seen.text).join(' ')}`}`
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
