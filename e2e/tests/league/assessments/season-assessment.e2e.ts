import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { proof } from '../../../rigs/league/assessmentPeople'
import { atRest, wheelOf } from '../../../rigs/league/entryMotion'
import {
  done,
  openProgram,
  SEASON_WORLD,
  turnOffer
} from '../../../rigs/league/seasonPrograms'
import { stackSql } from '../../../rigs/umpires/seed'
import { signedIn, WIDE } from '../../../rigs/umpires/session'
import { address, fill, until } from '../../../rigs/umpires/web'

const NAME = 'Spring tryouts'

/**
 * An assessment made from the bottom of its season: created there, players
 * of the season added to it, one on a team and one on none, a rating given,
 * and then imported into a draft of the same season with its rating.
 */
async function fromSeason(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(SEASON_WORLD)
  const { ids, accounts } = world
  const sql = stackSql(ctx)
  const admin = await signedIn(ctx, world, 'leagueAdmin', WIDE, {
    clock: false,
    path: '/seasons/' + ids.spring2027
  })
  await openProgram(admin, 'Player Assessments')
  await admin.m.assertVisible({
    text: '^No assessments yet\\.$',
    timeout: 20000
  })
  const listed = await address(admin)
  expect(listed.pathname + listed.search).eq(
    `/groups/league/${ids.harbor}/assessments?season=${ids.spring2027}`
  )
  await admin.m.tapOn({ text: '^Create assessment$' })
  await fill(admin, 'Assessment name', NAME)
  await admin.m.tapOn({ text: '^Create$' })
  await admin.m.assertVisible({ text: '^Players · 0$', timeout: 20000 })
  const path = (await address(admin)).pathname
  const id = path.split('/').pop()!
  const route = `/leagues/${ids.harbor}/assessments/${id}`

  // Everybody in the season may be assessed, on a team or not.
  await admin.m.tapOn({ text: '^Players · 0$' })
  await admin.m.tapOn({
    text: '^Add players from the season$',
    timeout: 15000
  })
  await turnOffer(admin, 'Hank Aaron', true)
  await turnOffer(admin, 'Mookie Betts', true)
  await proof(ctx, admin, 'assessment-from-season-1280.png')
  await admin.m.tapOn({ text: '^Add 2$' })
  await ctx.checkpoint(
    'players-from-season',
    {
      expect: [
        { text: '^Hank Aaron(,.*)?$', timeout: 20000 },
        { text: '^Mookie Betts(,.*)?$' }
      ],
      readBack: async () => {
        const { rows } = await sql(
          'select user_id from assessment_players where assessment_id=$1',
          [id]
        )
        expect(rows.map(row => String(row.user_id)).sort()).deep.eq(
          [ids.hankAaron, ids.mookieBetts].sort()
        )
      }
    },
    admin.m
  )

  // Its one station, its assessor, and its start: other specs' subjects.
  const { version } = await done(admin, 'GET', route)
  const rated = await done(admin, 'PUT', `${route}/rubric`, {
    version,
    ratings: [
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 5
      }
    ]
  })
  const staffed = await done(
    admin,
    'PUT',
    `${route}/assessors/${accounts.leagueAdmin.userId}`,
    { version: rated.version }
  )
  await done(admin, 'PATCH', route, {
    version: staffed.version,
    state: 'open'
  })
  await admin.m.openLink({ link: ctx.stack.origin + path })
  await admin.m.tapOn({
    text: '^Do player assessments(,.*)?$',
    timeout: 20000
  })
  await admin.m.tapOn({ css: wheelOf('Throwing', 'Hank Aaron') })
  await admin.m.pressKey({ key: 'Enter' })
  await admin.m.tapOn({ css: 'input[aria-label="Enter rating"]' })
  await admin.m.inputText({ text: '4' })
  await admin.m.tapOn({ text: '^Done$' })
  await atRest(admin, 'Throwing', 'Hank Aaron')
  await ctx.checkpoint(
    'rated-one',
    {
      readBack: async () => {
        const { rows } = await sql(
          'select player_id, reading from assessment_entries where assessment_id=$1',
          [id]
        )
        expect(
          rows.map(row => [String(row.player_id), Number(row.reading)])
        ).deep.eq([[ids.hankAaron, 4]])
      }
    },
    admin.m
  )

  // A draft of the season imports from it.
  const draft = randomUUID()
  await done(admin, 'POST', `/leagues/${ids.harbor}/drafts`, {
    id: draft,
    name: 'Spring draft',
    seasonId: ids.spring2027
  })
  await admin.m.openLink({
    link: `${ctx.stack.origin}/groups/league/${ids.harbor}/drafts/${draft}`
  })
  await admin.m.tapOn({
    text: '^Add players from assessments$',
    timeout: 20000
  })
  const use = `input[role="switch"][aria-label="Use ${NAME}"]`
  await admin.m.tapOn({ css: use, timeout: 15000 })
  await until(
    admin,
    (css: string) => {
      const node = document.querySelector<HTMLInputElement>(css)
      if (node === null) return false
      return node.checked
    },
    use
  )
  await admin.m.tapOn({ text: '^Preview players$' })
  await admin.m.tapOn({ text: '^Import 2 players$', timeout: 15000 })
  await ctx.checkpoint(
    'imported',
    {
      expect: [{ text: '^Draft pool · 2$', timeout: 20000 }],
      readBack: async () => {
        const board = await done(
          admin,
          'GET',
          `/leagues/${ids.harbor}/drafts/${draft}`
        )
        const hank = board.players.find(
          (one: { userId: string }) => one.userId === ids.hankAaron
        )
        const metric = board.metrics[0].id as string
        expect(hank.combined[metric].value, 'his rating').eq(4)
      }
    },
    admin.m
  )
  await admin.m.assertVisible({ text: '^Player details for Hank Aaron.*' })
  await proof(ctx, admin, 'draft-imports-season-assessment-1280.png')
}

export default defineHarness({
  id: 'league/assessments/season-assessment',
  title:
    'An assessment is made from the bottom of its season, takes the season’s players, and a draft of the season imports its ratings',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonScreen.tsx',
    'src/app/screens/SeasonPoolPicker.tsx',
    'src/app/assessments/LeagueAssessmentsScreen.tsx',
    'src/app/assessments/AssessmentPeople.tsx',
    'src/app/drafts/DraftImports.tsx',
    'src/server/assessments/results.ts',
    'src/server/assessments/service.ts',
    'src/server/seasons/players.ts'
  ],
  stack: 'isolated',
  fixtures: [SEASON_WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: { 'from-season': fromSeason }
})
