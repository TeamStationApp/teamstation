import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { NETWORK_LOG_GAP, pageFor } from '../../../core/masonGap'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import { seedRoom } from '../../../rigs/league/draftRoom'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'
import { LOS_ANGELES, NARROW } from '../../../rigs/umpires/session'
import { address, element } from '../../../rigs/umpires/web'

const API = '/api/v1'

/** A league's list, or one of its records, as Home could ask for it. */
const LEAGUE_READ =
  /^\/leagues\/([^/?]+)\/(assessments|drafts)(\/[^?]+)?(\?.*)?$/

/** Every league assessment and draft read the page makes, in order. */
async function watchRuns(
  session: WebSession,
  origin: string
): Promise<string[]> {
  const reads: string[] = []
  const cdp = await pageFor(session, NETWORK_LOG_GAP).createCDPSession()
  await cdp.send('Network.enable')
  cdp.on('Network.requestWillBeSent', event => {
    const url = new URL(event.request.url)
    if (event.request.method !== 'GET' || url.origin !== origin) return
    if (!url.pathname.startsWith(API)) return
    const path = url.pathname.slice(API.length) + url.search
    if (LEAGUE_READ.test(path)) reads.push(path)
  })
  return reads
}

async function settle(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Signs `role` in with Home's reads watched, then loads Home once and waits
 * for `row`: the reads of that one load, once nothing more arrives for 2 s.
 */
async function homeOf(
  ctx: HarnessContext,
  role: string,
  row: string
): Promise<{ web: WebSession; reads: string[] }> {
  const web = await ctx.browser(NARROW, { timeZone: LOS_ANGELES })
  const reads = await watchRuns(web, ctx.stack.origin)
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  await settle(2000)
  reads.length = 0
  await web.m.openLink({ link: `${ctx.stack.origin}/` })
  await element(web, `[aria-label="${row}"]`)
  let seen = -1
  while (seen !== reads.length) {
    seen = reads.length
    await settle(2000)
  }
  return { web, reads: [...reads] }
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
    `$ npm run -s e2e -- run e2e/tests/app-shell/home/runs.e2e.ts --scenario rows-and-open --surface web-chromium`
  ]

  const uma = await homeOf(ctx, 'uma', 'Run Assessment, Home tryouts')
  const umaLeagues = twoPerLeague(uma.reads, league)
  log.push(
    `uma: ${uma.reads.length} league requests for ${umaLeagues.length} league(s)`,
    ...uma.reads.map(path => `  GET ${API}${path}`)
  )
  await ctx.checkpoint(
    'assessment-row',
    {
      readBack: async () => {
        const row = await uma.web.page.$(
          '[aria-label="Run Assessment, Home tryouts"]'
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
              .replace('Home tryouts', '')
              .trim() !== ''
        )
        expect(emblem, 'the league emblem').eq(true)
      }
    },
    uma.web.m
  )
  await uma.web.m.tapOn({ text: '^Home tryouts$', timeout: 15000 })
  await element(uma.web, '[aria-label^="Rating station, "]')
  expect((await address(uma.web)).pathname).includes(assessment)

  const lou = await homeOf(ctx, 'lou', 'Run Draft, Home draft')
  const louLeagues = twoPerLeague(lou.reads, league)
  log.push(
    `lou: ${lou.reads.length} league requests for ${louLeagues.length} league(s)`,
    ...lou.reads.map(path => `  GET ${API}${path}`)
  )
  await ctx.checkpoint(
    'draft-row',
    { expect: [{ text: '^Home draft$', timeout: 15000 }] },
    lou.web.m
  )
  await lou.web.m.tapOn({ text: '^Home draft$', timeout: 15000 })
  await lou.web.m.assertVisible({ text: '^Current pick.*', timeout: 15000 })
  expect((await address(lou.web)).pathname).includes(draft)

  writeFileSync(
    ctx.artifact('home-runs-requests-after.log'),
    log.join('\n') + '\n'
  )
}

export default defineHarness({
  id: 'app-shell/home/runs',
  title:
    'Home’s Run Assessment and Run Draft rows open their screens, read from two state-filtered list requests per league and no record reads',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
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
  scenarios: { 'rows-and-open': rowsAndOpen }
})
