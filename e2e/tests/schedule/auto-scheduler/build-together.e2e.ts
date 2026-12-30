import { expect } from 'chai'

import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { Session } from '../../../rigs/motionSession'
import {
  api,
  labelCss,
  labelled,
  openedPreview,
  pageHolds,
  sqlRows,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  behindLoaded,
  divisionOf,
  type LeagueKey,
  majorsGroup,
  preview,
  saveRun,
  schedulerPath,
  visit,
  waitForBuild,
  WORLD,
  type World
} from '../../../rigs/schedule/runWorld'
import {
  chooseDate,
  PHONE,
  pickTime,
  readerOf,
  scrollTo,
  tapLastLabel,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

/**
 * One build of a run, and what its preview is then changed by.
 *
 * - `add-to-group`: Add game offers the run's group under its divisions. On a
 *   phone-sized window the home team is the last of a list longer than the
 *   screen, the visitor one of another division, and the game is named, and
 *   counts in both divisions' standings, as the run's others are.
 */

const DESKTOP = { width: 1280, height: 900 }
const LEAGUES: LeagueKey[] = ['westside', 'eastside', 'northside']
const leagueName = (key: LeagueKey): string =>
  `${key[0].toUpperCase()}${key.slice(1)}`

/** The world's administrator, in a browser of this size. */
async function signedIn(
  ctx: HarnessContext,
  size: { width: number; height: number }
): Promise<Session> {
  const web = await ctx.browser(size)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('admin', web.m)
  return { ctx, web, reduced: false, reports: [] }
}

/** Opens Add game on a preview. */
async function openAddGame(s: Session, shown: SchedulePreview): Promise<void> {
  await visit(
    s,
    `/groups/league/${encodeURIComponent(shown.leagueId)}/scheduler/previews/${encodeURIComponent(shown.id)}`
  )
  await pageHolds(s.web, 'Publish this option')
  await behindLoaded(s)
  await scrollTo(s.web.m, { text: 'Add game' })
  await tapText(s.web, 'Add game')
  await pageHolds(s.web, 'Add this game')
}

/** Opens one of Add game's lists, once it has slid up. */
async function openList(s: Session, row: string): Promise<void> {
  await tapUncovered(s.web.m, labelCss(row))
  await s.web.web.waitFor(
    () => document.querySelector('[data-testid="add-game-choices"]') !== null,
    { timeout: 10_000 }
  )
  await s.web.m.waitForAnimationToEnd()
}

const ROW = '[data-testid="add-game-choices"] [role="button"]'

/** The labels of the list that is up, in order. */
const listed = async (s: Session): Promise<string[]> =>
  await s.web.web.evaluate(
    (css: string) =>
      Array.from(document.querySelectorAll(css)).map(node =>
        String(node.getAttribute('aria-label'))
      ),
    ROW
  )

/** Whether the whole of a row of the list is in the window. */
const inWindow = async (s: Session, label: string): Promise<boolean> =>
  await s.web.web.evaluate(
    (css: string) => {
      const box = document.querySelector(css)!.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= window.innerHeight
    },
    `[data-testid="add-game-choices"] ${labelCss(label)}`
  )

async function choose(s: Session, row: string, label: string): Promise<void> {
  await openList(s, `${row}: Choose`)
  await tapLastLabel(s.web.m, label)
  await labelled(s.web, `${row}: ${label}`)
  await s.web.m.waitForAnimationToEnd()
}

/** Each team's games decided in a division's standings. */
async function decided(
  s: Session,
  division: string
): Promise<Map<string, number>> {
  const rows = await api<Array<{ teamId: string; w: number; l: number }>>(
    s.web,
    'GET',
    `/divisions/${division}/standings?includeExhibitions=false`
  )
  return new Map(rows.map(({ teamId, w, l }) => [teamId, w + l]))
}

async function addToGroup(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const wide = await signedIn(ctx, DESKTOP)
  await saveRun(
    wide,
    world,
    ['eastside', 'northside'],
    [majorsGroup(world, LEAGUES, 2)]
  )
  await visit(wide, schedulerPath(world))
  await pageHolds(wide.web, 'Step 10: Other constraints')
  await behindLoaded(wide)
  await waitForBuild(wide)
  await tapText(wide.web, 'Build schedule')
  const built = await preview(wide, await openedPreview(wide.web, 240_000))
  const divisionIds = LEAGUES.map(key => divisionOf(world, key, 'Majors'))
  const teamsOf = (id: string): string[] =>
    built.divisions.find(division => division.id === id)!.participants
  const nameOf = (id: string): string =>
    built.teams.find(team => team.id === id)!.name

  await openAddGame(wide, built)
  const division = await wide.web.web.evaluate(() =>
    String(
      document
        .querySelector('[aria-label^="Division: "]')!
        .getAttribute('aria-label')
    )
  )
  await openList(wide, division)
  const offered = await listed(wide)
  expect(offered).length(built.divisions.length + 1)
  expect(offered.at(-1)).equals('Majors')
  await pageHolds(
    wide.web,
    LEAGUES.map(key => `Majors · ${leagueName(key)} ${world.nonce}`).join(', ')
  )
  await scrollTo(wide.web.m, { css: `${ROW}[aria-label="Majors"]` })
  await wide.web.m.takeScreenshot(ctx.artifact('add-game-division-after.png'))

  // The last home team of the list, whose own slot a rejected game frees.
  const last = teamsOf(divisionIds.at(-1)!).at(-1)!
  const game = built.options[0].games.find(
    each => each.groupId !== undefined && each.homeTeamId === last
  )
  if (game === undefined)
    throw new Error(`${nameOf(last)} has no interleague game at home`)
  await api(wide.web, 'PUT', `/schedule-previews/${built.id}`, {
    option: 0,
    rejectedGameKeys: [game.key]
  })

  const s = await signedIn(ctx, PHONE)
  const { web } = s
  await openAddGame(s, built)
  await openList(s, division)
  await tapLastLabel(web.m, 'Majors')
  await labelled(web, 'Division: Majors')
  await web.m.waitForAnimationToEnd()
  await openList(s, 'Home: Choose')
  const home = nameOf(game.homeTeamId)
  const homes = await listed(s)
  expect(homes).deep.equals(divisionIds.flatMap(teamsOf).map(nameOf))
  expect(homes.at(-1)).equals(home)
  expect(await inWindow(s, home), 'the last team before a scroll').equals(false)
  await scrollTo(web.m, { css: `${ROW}${labelCss(home)}` })
  expect(await inWindow(s, home), 'the last team once scrolled to').equals(true)
  await tapLastLabel(web.m, home)
  await labelled(web, `Home: ${home}`)
  await web.m.waitForAnimationToEnd()
  await openList(s, 'Away: Choose')
  const away = nameOf(game.awayTeamId)
  const visitors = await listed(s)
  expect(visitors).length(homes.length - teamsOf(game.divisionId).length)
  expect(visitors).includes(away)
  expect(visitors).not.includes(home)
  await tapLastLabel(web.m, away)
  await labelled(web, `Away: ${away}`)
  await web.m.waitForAnimationToEnd()
  const field = built.fields.find(each => each.id === game.fieldId)!
  await choose(s, 'Field', `${field.venueName}/${field.name}`)
  await tapUncovered(web.m, labelCss('Size: Choose'))
  await tapLastLabel(web.m, game.size)
  // The date and start are the field's own, whatever zone the page is in.
  const local = new Date(game.startAt).toLocaleString('sv-SE', {
    timeZone: field.timezone
  })
  await tapUncovered(web.m, labelCss('Date: Choose'))
  await chooseDate(web.m, readerOf(web), local.slice(0, 10))
  await tapUncovered(web.m, labelCss('Start: Choose'))
  await pickTime(web.m, local.slice(11, 16))
  await web.m.waitForAnimationToEnd()
  await tapText(web, 'Add this game')
  await pageHolds(web, 'Game added.')
  const visiting =
    LEAGUES[divisionIds.findIndex(id => teamsOf(id).includes(game.awayTeamId))]
  await ctx.checkpoint('added', {
    expect: [{ text: 'Schedule preview' }],
    readBack: async () => {
      const { edits } = await preview(s, built.id)
      expect(edits.addedGames).length(1)
      expect(edits.addedGames[0]).includes({
        divisionId: game.divisionId,
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        groupId: game.groupId
      })
    }
  })
  await tapText(web, home)
  await pageHolds(
    web,
    `Interleague · vs ${away} (${leagueName(visiting)} ${world.nonce})`
  )

  await scrollTo(web.m, { text: 'Publish this option' })
  await tapText(web, 'Publish this option')
  await pageHolds(web, 'games scheduled', 60_000)
  const crossed = await sqlRows(
    ctx,
    `select id, home_team_id, away_team_id, division_id, cross_division_id
       from games
      where schedule_preview_id = $1 and cross_division_id is not null
        and counts_in_both and not exhibition`,
    [built.id]
  )
  // Fifteen teams of two each, the added one among them.
  expect(crossed).length(15)
  const added = crossed.find(
    row =>
      row.home_team_id === game.homeTeamId &&
      row.away_team_id === game.awayTeamId
  )
  if (added === undefined) throw new Error('The added game was not published')
  // The world has played games of its own, in both divisions.
  const sides = [
    { division: String(added.division_id), team: game.homeTeamId },
    { division: String(added.cross_division_id), team: game.awayTeamId }
  ]
  const counts = async (): Promise<number[]> =>
    await Promise.all(
      sides.map(
        async ({ division: id, team }) => (await decided(s, id)).get(team) ?? 0
      )
    )
  const before = await counts()
  await sqlRows(
    ctx,
    `update games
        set status = 'final', home_score = 6, away_score = 2,
            start_at = now() - interval '2 days',
            end_at = now() - interval '46 hours'
      where id = $1`,
    [added.id]
  )
  expect(await counts()).deep.equals(before.map(count => count + 1))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/build-together',
  title:
    'One build makes a run’s whole schedule, and its preview takes changes',
  kind: 'e2e',
  covers: [
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/screens/schedulePreviewCalendar.ts',
    'src/app/components/ChoiceScene.tsx',
    'src/server/autoScheduler/previews.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'add-to-group': addToGroup }
})
