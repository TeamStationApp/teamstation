import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { pageFor, REQUEST_HOLD_GAP } from '../../../core/masonGap'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import {
  bothModes,
  eased,
  type MotionRun
} from '../../../rigs/league/draftMotion'
import { seedRoom } from '../../../rigs/league/draftRoom'
import { PROGRAM_SEASON } from '../../../rigs/league/programSeason'
import { withReader } from '../../../rigs/readerSession'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { LOS_ANGELES, NARROW } from '../../../rigs/umpires/session'
import { address, api, element, present } from '../../../rigs/umpires/web'

// Joined: spelled whole, its "/home/" reads as a home directory to the lint.
const SPEC_ID = ['app-shell', 'home', 'runs'].join('/')
const SPEC = `e2e/tests/${SPEC_ID}.e2e.ts`

const API = '/api/v1'

/** A league's list, or one of its records, as Home could ask for it. */
const LEAGUE_READ =
  /^\/leagues\/([^/?]+)\/(assessments|drafts)(\/[^?]+)?(\?.*)?$/

/** Every league assessment and draft read the page has made since the mark, in order. */
async function runReads(
  session: WebSession,
  origin: string,
  since: number
): Promise<string[]> {
  const sent = await session.network.exchanges(
    { url: `${API}/leagues/`, method: 'GET' },
    { since, need: 'sent' }
  )
  return sent
    .map(({ url }) => new URL(url))
    .filter(url => url.origin === origin && url.pathname.startsWith(API))
    .map(url => url.pathname.slice(API.length) + url.search)
    .filter(path => LEAGUE_READ.test(path))
}

/** A read for the log: its path, and the states it asks for by name. */
function readLine(path: string): string {
  const { pathname, searchParams } = new URL(API + path, 'https://x.test')
  return `  GET ${pathname}, states: ${searchParams.getAll('state').join(', ')}`
}

async function settle(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Signs `role` in, then loads Home once and waits
 * for `row`: the reads of that one load, once nothing more arrives for 2 s.
 */
async function homeOf(
  ctx: HarnessContext,
  role: string,
  row: string
): Promise<{ web: WebSession; reads: string[] }> {
  const web = withReader(
    await ctx.browser(NARROW, { timeZone: LOS_ANGELES, observeNetwork: true })
  )
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  await settle(2000)
  const since = await web.network.mark()
  await web.m.openLink({ link: `${ctx.stack.origin}/` })
  await element(web, `[aria-label="${row}"]`)
  let reads = await runReads(web, ctx.stack.origin, since)
  for (;;) {
    await settle(2000)
    const now = await runReads(web, ctx.stack.origin, since)
    if (now.length === reads.length) return { web, reads: now }
    reads = now
  }
}

/**
 * Two list requests per league, each with Home's states, and no record read:
 * the request log of one Home load.
 */
function twoPerLeague(reads: string[], league: string): string[] {
  const records = reads.filter(path => LEAGUE_READ.exec(path)?.[3] != null)
  expect(records, 'no assessment or draft read by id').deep.eq([])
  const leagues = new Set(reads.map(path => LEAGUE_READ.exec(path)![1]))
  expect([...leagues], 'the world’s league').includes(league)
  for (const each of leagues)
    expect(
      reads.filter(path => LEAGUE_READ.exec(path)![1] === each).sort(),
      each
    ).deep.eq([
      `/leagues/${each}/assessments?state=open`,
      `/leagues/${each}/drafts?state=live&state=paused`
    ])
  return [...leagues]
}

/**
 * Home's Assessments and Drafts rows. Uma Lee rates an open tryout: Run
 * Assessment, with the league's emblem, opens its entry page. Lou Gehrig, a
 * league member, is Demo Hawks' head coach in a live draft: Run Draft opens
 * the board. Each Home load reads two lists per league, each asking only for
 * what Home shows, and no assessment or draft by id.
 */
async function rowsAndOpen(ctx: HarnessContext): Promise<void> {
  const world: FixtureManifest = await ctx.fixture('umpire-league')
  const league = world.ids.league
  const assessment = await assessmentDay(ctx, world, 'Home tryouts')
  const { draft } = await seedRoom(ctx, world, 'Home draft')
  const sql = stackSql(ctx)
  await sql("update league_drafts set state='live' where id=$1", [draft])
  // Home reads the runs of the leagues it lists: Lou's include the world's
  // league as one he is a member of.
  await insert(sql, 'league_members', {
    id: newId('leagueMember'),
    league_id: league,
    user_id: world.accounts.lou.userId
  })
  const log: string[] = [
    `$ npm run -s e2e -- run ${SPEC} --scenario rows-and-open --surface web-chromium`
  ]

  // Each row names its season after the run's own name.
  const tryouts = `Home tryouts · ${PROGRAM_SEASON}`
  const room = `Home draft · ${PROGRAM_SEASON}`
  const uma = await homeOf(ctx, 'uma', `Run Assessment, ${tryouts}`)
  const umaLeagues = twoPerLeague(uma.reads, league)
  log.push(
    `uma: ${uma.reads.length} league requests for ${umaLeagues.length} league(s)`,
    ...uma.reads.map(readLine)
  )
  await ctx.checkpoint(
    'assessment-row',
    {
      readBack: async () => {
        const row = await uma.web.page.$(
          `[aria-label="Run Assessment, ${tryouts}"]`
        )
        expect(row, 'Run Assessment row').not.eq(null)
        // The league's emblem: its picture, or its initials, in the row.
        // Runs in the page, so plain expressions only: the spec's own
        // transpiled helpers are not there.
        const emblem = await row!.evaluate(
          node =>
            node.querySelector('img') !== null ||
            String(node.textContent)
              .replace('Run Assessment', '')
              .replace(/Home tryouts · .*/, '')
              .trim() !== ''
        )
        expect(emblem, 'the league emblem').eq(true)
      }
    },
    uma.web.m
  )
  await uma.web.m.tapOn({ text: `^${tryouts}$`, timeout: 15000 })
  await element(uma.web, '[aria-label^="Rating station, "]')
  expect((await address(uma.web)).pathname).includes(assessment)

  const lou = await homeOf(ctx, 'lou', `Run Draft, ${room}`)
  const louLeagues = twoPerLeague(lou.reads, league)
  log.push(
    `lou: ${lou.reads.length} league requests for ${louLeagues.length} league(s)`,
    ...lou.reads.map(readLine)
  )
  await ctx.checkpoint(
    'draft-row',
    { expect: [{ text: `^${room}$`, timeout: 15000 }] },
    lou.web.m
  )
  await lou.web.m.tapOn({ text: `^${room}$`, timeout: 15000 })
  await lou.web.m.assertVisible({ text: '^Current pick.*', timeout: 15000 })
  expect((await address(lou.web)).pathname).includes(draft)

  writeFileSync(
    ctx.artifact('home-runs-requests-after.log'),
    log.join('\n') + '\n'
  )
}

const RUNS = '[data-testid="home-runs"]'

/**
 * Holds Home's two list requests for each league at the network: `hold`
 * starts, `caught` waits for the first two, and `release` lets them and any
 * that follow go.
 */
async function holdLists(web: WebSession): Promise<{
  hold: () => void
  caught: () => Promise<void>
  release: () => Promise<void>
  stop: () => Promise<void>
}> {
  const cdp = await pageFor(web, REQUEST_HOLD_GAP).createCDPSession()
  const held: string[] = []
  let holding = true
  const go = async (requestId: string): Promise<void> => {
    await cdp.send('Fetch.continueRequest', { requestId })
  }
  cdp.on('Fetch.requestPaused', event => {
    if (holding) held.push(event.requestId)
    // A page that closes takes its requests with it.
    else go(event.requestId).catch(() => undefined)
  })
  await cdp.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*/leagues/*/assessments?*', requestStage: 'Request' },
      { urlPattern: '*/leagues/*/drafts?*', requestStage: 'Request' }
    ]
  })
  return {
    hold: () => {
      holding = true
    },
    caught: async () => {
      for (let wait = 0; held.length < 2; wait++) {
        expect(wait, 'Home asks for its league lists').lt(100)
        await settle(200)
      }
    },
    release: async () => {
      holding = false
      for (const requestId of held.splice(0)) await go(requestId)
    },
    stop: async () => {
      await cdp.send('Fetch.disable').catch(() => undefined)
    }
  }
}

/**
 * Home's Assessments and Drafts section grows open once its rows arrive and
 * collapses once none is left, and the sections below it slide rather than
 * jump, with motion on and under Reduce Motion. Home's list requests for
 * its leagues are held at the network until Home has drawn everything else,
 * then let go. Home asks for them again when its leagues change, so the
 * collapse follows the draft's finish and a league that Lou joins.
 */
async function sectionMotion(ctx: HarnessContext): Promise<void> {
  const world: FixtureManifest = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const join = async (league: string): Promise<void> => {
    await insert(sql, 'league_members', {
      id: newId('leagueMember'),
      league_id: league,
      user_id: world.accounts.lou.userId
    })
  }
  await join(world.ids.league)
  await bothModes(
    ctx,
    SPEC,
    'section-motion',
    'home-section',
    async (reduced, log, file) => {
      const name = reduced ? 'Quiet draft' : 'Moving draft'
      const { draft } = await seedRoom(ctx, world, name)
      await sql("update league_drafts set state='live' where id=$1", [draft])
      const web = await ctx.browser(NARROW, {
        timeZone: LOS_ANGELES,
        reducedMotion: reduced
      })
      const run: MotionRun = { ctx, web, reduced, log, file, sweep: null }
      await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
      await ctx.signIn('lou', web.m)
      const lists = await holdLists(web)
      await web.m.openLink({ link: `${ctx.stack.origin}/` })
      // Home asks for them once its own lists have drawn.
      await lists.caught()
      expect(await present(web, RUNS), 'shut').eq(false)
      // Under Reduce Motion the section's Expanding keeps its app-wide 120 ms
      // height ease (tracked in #686), which moves the sections below it.
      await eased(
        run,
        'Home runs section grows',
        async () => {
          await lists.release()
          await element(
            web,
            `[aria-label="Run Draft, ${name} · ${PROGRAM_SEASON}"]`
          )
        },
        { pushedBy: [RUNS] }
      )

      await sql("update league_drafts set state='finished' where id=$1", [
        draft
      ])
      const league = newId('league')
      await sql(
        'insert into leagues (id, name, locality) select $1, $2, locality from leagues where id=$3',
        [league, reduced ? 'Quiet League' : 'Moving League', world.ids.league]
      )
      await join(league)
      lists.hold()
      // A follow, or its end, tells Home to read its lists again.
      const told = await api(
        web,
        reduced ? 'DELETE' : 'PUT',
        `/teams/${world.ids.visitorsTeam}/follow`
      )
      expect(told.status, 'follow').eq(200)
      await lists.caught()
      expect(await present(web, RUNS), 'still open').eq(true)
      await eased(
        run,
        'Home runs section collapses',
        async () => {
          await lists.release()
          await element(web, RUNS, true)
        },
        { pushedBy: [RUNS] }
      )
      await lists.stop()
      await web.close()
    }
  )
}

export default defineHarness({
  id: SPEC_ID,
  title:
    'Home’s Run Assessment and Run Draft rows open their screens, read from two state-filtered list requests per league and no record reads',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/components/MotionListCard.tsx',
    'src/common/leagueAssessmentClient.ts',
    'src/common/leagueDraftClient.ts',
    'src/server/assessments/results.ts',
    'src/server/drafts/board.ts',
    'src/server/routes/leagueAssessments.ts',
    'src/server/routes/leagueDrafts.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'rows-and-open': rowsAndOpen,
    'section-motion': sectionMotion
  }
})
