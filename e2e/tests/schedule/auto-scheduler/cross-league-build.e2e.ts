import { expect } from 'chai'

import type { PlannedGame } from '../../../../src/common/autoScheduler/types'
import type { ScheduleSetup } from '../../../../src/common/divisionScheduling'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { pageFor, REQUEST_HOLD_GAP } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import { waitForCss } from '../../../core/webReads'
import {
  filmed,
  motion,
  motionClean,
  openedThenLeft,
  type Session,
  session
} from '../../../rigs/motionSession'
import {
  bodyText,
  buildLog,
  WATCH_PAGE
} from '../../../rigs/schedule/autoScheduler'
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
  built,
  divisionOf,
  GRID_CELLS,
  type LeagueKey,
  leagueOf,
  majorsGroup,
  preview,
  saveRun,
  schedulerPath,
  scrolledTo,
  setupPath,
  TALL,
  visit,
  waitForBuild,
  WORLD,
  type World
} from '../../../rigs/schedule/runWorld'
import {
  at,
  chooseDate,
  pickTime,
  readerOf,
  scrollTo,
  tapLastLabel,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'
import { holdUnseen, letGo, tapUnderHeld } from '../../../rigs/unseenMoves'

/**
 * Builds of several leagues together, on the `run-leagues` world.
 *
 * - `two-leagues`: Westside and Eastside with their Majors grouped: every
 *   crossover on the home team's league's fields, no team or coach in two
 *   places, home and away even, and both leagues' own games placed; what the
 *   preview says of them, and the motion of its options and filters; a group
 *   whose games did not all fit; and nothing said of a group's numbers until
 *   Eastside is read.
 * - `reject-and-recalculate`: a rejected crossover is placed again in the same
 *   run, with both leagues' games and the group kept; and the motion of
 *   rejecting one and of adding it back by hand.
 * - `three-and-same-league`: three leagues in one group; a group of two
 *   divisions of one league; the switches of step 10; and the motion of the
 *   steps and the early warnings as a league joins and a number changes.
 */

const SIZE = { width: 1280, height: 900 }
/** Tall enough for steps 1 to 7 at once, and for step 7 to the last button. */
const FILM = { width: 1280, height: 2000 }

/** Watches the build's log from the page's first load. */
async function open(
  ctx: HarnessContext,
  world: World,
  added: LeagueKey[],
  groups: Parameters<typeof saveRun>[3]
): Promise<Session> {
  const web = await ctx.browser(SIZE, {
    beforeLoad: WATCH_PAGE,
    observeNetwork: true
  })
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('admin', web.m)
  const s: Session = { ctx, web, reduced: false, reports: [] }
  await saveRun(s, world, added, groups)
  await visit(s, schedulerPath(world))
  await pageHolds(web, 'Step 10: Other constraints')
  return s
}

const ms = (instant: string): number => Date.parse(instant)

/** No team, and no team's head coach, in two games at once. */
function expectNoOverlap(
  games: PlannedGame[],
  coachOf: ReadonlyMap<string, string>
): void {
  const held = new Map<string, PlannedGame[]>()
  for (const game of games)
    for (const team of [game.homeTeamId, game.awayTeamId])
      for (const who of [team, coachOf.get(team)]) {
        if (who === undefined) continue
        const others = held.get(who) ?? []
        for (const other of others)
          if (other !== game)
            expect(
              ms(other.endAt) <= ms(game.startAt) ||
                ms(game.endAt) <= ms(other.startAt),
              `${who} in ${other.key} and ${game.key}`
            ).equals(true)
        held.set(who, [...others, game])
      }
}

interface Teams {
  /** Each team's division. */
  division: Map<string, string>
  /** Each division's league. */
  league: Map<string, LeagueKey>
}

async function teamsOf(
  s: Session,
  world: World,
  keys: LeagueKey[]
): Promise<Teams> {
  const division = new Map<string, string>()
  const league = new Map<string, LeagueKey>()
  for (const key of keys) {
    const setup = await api<{
      divisions: Array<{ id: string; teams: Array<{ id: string }> }>
    }>(
      s.web,
      'GET',
      `${setupPath(leagueOf(world, key))}?seasonId=${world.ids[`${key}CurrentSeason`]}`
    )
    for (const each of setup.divisions) {
      league.set(each.id, key)
      for (const team of each.teams) division.set(team.id, each.id)
    }
  }
  return { division, league }
}

/** The crossovers are the group's: across divisions, on the hosts' fields. */
function expectCrossovers(
  world: World,
  games: PlannedGame[],
  { division, league }: Teams
): PlannedGame[] {
  const crossed = games.filter(game => game.groupId !== undefined)
  for (const game of crossed) {
    const home = division.get(game.homeTeamId)!
    expect(home).not.equals(division.get(game.awayTeamId))
    expect(game.divisionId).equals(home)
  }
  for (const game of games) {
    const key = league.get(game.divisionId)!
    expect(
      [world.ids[`${key}Field1`], world.ids[`${key}Field2`]],
      `${game.key} on ${key}’s field`
    ).includes(game.fieldId)
  }
  return crossed
}

async function headCoaches(ctx: HarnessContext): Promise<Map<string, string>> {
  return new Map(
    (
      await sqlRows(
        ctx,
        'select scope_id, user_id from scope_roles where is_head_coach'
      )
    ).map(row => [String(row.scope_id), String(row.user_id)])
  )
}

/** Opens a preview again, as the page draws it. */
async function openPreview(s: Session, id: string): Promise<void> {
  await visit(
    s,
    `/groups/league/${encodeURIComponent((await preview(s, id)).leagueId)}/scheduler/previews/${encodeURIComponent(id)}`
  )
  await pageHolds(s.web, 'Publish this option')
  await behindLoaded(s)
}

/** The words of a row of filter pills, in order. */
const pillsOf = async (s: Session, row: string): Promise<string[]> =>
  await s.web.web.evaluate(
    (css: string) =>
      Array.from(document.querySelectorAll(css)).map(node =>
        String(node.textContent)
      ),
    `${labelCss(row)} [role="tab"]`
  )

/**
 * Room at the page's foot that keeps the pinned rows where they are as the
 * page grows shorter: nothing is drawn in it.
 */
const SPACER = ['pinnedSpacer']

const NO_MATCH = 'No games match these filters.'

/** Whether the calendar gave way to `NO_MATCH`, the leaving copy aside. */
async function noMatch(s: Session, there: boolean): Promise<void> {
  await s.web.web.waitFor(
    (words: string, wanted: boolean) =>
      Array.from(document.querySelectorAll('div')).some(
        node =>
          node.childElementCount === 0 &&
          node.textContent === words &&
          node.closest('[aria-hidden="true"]') === null
      ) === wanted,
    { timeout: 10_000 },
    NO_MATCH,
    there
  )
}

/**
 * Its options in turn, a division, then a team and a field that share no
 * game: each other set of games fades in as the page eases to its height.
 */
async function switchedOptions(
  s: Session,
  world: World,
  id: string
): Promise<void> {
  const { web } = s
  await openPreview(s, id)
  await web.m.waitForAnimationToEnd()
  await motion(
    s,
    'option 2',
    async () => {
      await tapText(web, 'Option 2')
      // As it is drawn: a section's title is in capitals.
      await pageHolds(web, 'WHY NOT OPTION 1')
    },
    SPACER
  )
  await motion(
    s,
    'back to option 1',
    async () => {
      await tapText(web, 'Option 1 · Recommended')
    },
    SPACER
  )
  await motion(
    s,
    'one division',
    async () => {
      await tapText(web, `Majors · Eastside ${world.nonce}`)
    },
    SPACER
  )
  await motion(
    s,
    'every division',
    async () => {
      await tapText(web, 'All divisions')
    },
    SPACER
  )
  // Westside's Minors play in no group, so never on Eastside's fields.
  await tapText(web, 'Westside Rockets')
  await web.m.waitForAnimationToEnd()
  const field = (await pillsOf(s, 'Fields')).find(name => name.startsWith('E'))
  if (field === undefined) throw new Error('Eastside has no field pill')
  await motion(
    s,
    'nothing matches',
    async () => {
      await tapText(web, field)
      await noMatch(s, true)
    },
    SPACER
  )
  await motion(
    s,
    'the field cleared',
    async () => {
      await tapText(web, 'All fields')
      await noMatch(s, false)
    },
    SPACER
  )
}

async function twoLeagues(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await open(
    ctx,
    world,
    ['eastside'],
    [majorsGroup(world, ['westside', 'eastside'], 3)]
  )
  const letIn = await unreadOpened(s, world, 'eastside')
  await letIn()
  await waitForBuild(s)
  await waitForCss(
    s.web,
    `${interleagueCss(world)}:not([aria-disabled="true"])`,
    { timeout: 10_000 }
  )
  expect(await bodyText(s.web)).not.includes('interleague games instead of')
  const teams = await teamsOf(s, world, ['westside', 'eastside'])
  const found = await built(s)
  const log = await buildLog(s.web)
  expect(log[0], JSON.stringify(log)).includes('2 leagues, 1 division group')
  expect(found.options.length).greaterThan(0)
  const coaches = await headCoaches(ctx)
  for (const { games, fairness } of found.options) {
    const crossed = expectCrossovers(world, games, teams)
    // Ten teams of 3 crossovers each.
    expect(crossed).length(15)
    expectNoOverlap(games, coaches)
    for (const key of ['westside', 'eastside'] as const)
      // Six teams of 8 games among themselves.
      expect(
        games.filter(
          game => game.divisionId === divisionOf(world, key, 'Minors')
        )
      ).length(24)
    for (const row of fairness) {
      const majors = teams.division.get(row.teamId)!
      if (
        majors !== divisionOf(world, 'westside', 'Majors') &&
        majors !== divisionOf(world, 'eastside', 'Majors')
      ) {
        expect(row.interleague ?? 0).equals(0)
        continue
      }
      expect(row.interleague).equals(3)
      expect(Math.abs(row.crossHome! - row.crossAway!)).equals(1)
    }
  }
  await s.web.m.waitForAnimationToEnd()
  await ctx.checkpoint('preview', {
    expect: [{ text: 'Schedule preview' }],
    readBack: async () => {
      expect(found.leagueId).equals(leagueOf(world, 'westside'))
      expect(found.divisions.map(division => division.id).sort()).deep.equals(
        [...teams.league.keys()].sort()
      )
    }
  })
  await s.web.m.takeScreenshot(ctx.artifact('cross-league-preview.png'))
  await s.web.m.takeScreenshot(ctx.artifact('schedule-preview-after.png'))
  // Each division under its own league's name, the run's own league first.
  expect(await pillsOf(s, 'Divisions')).deep.equals([
    'All divisions',
    ...['Westside', 'Eastside'].flatMap(league =>
      ['Majors', 'Minors'].map(name => `${name} · ${league} ${world.nonce}`)
    )
  ])
  expect(await bodyText(s.web)).includes('Interleague · vs ')
  // A grouped team's fairness says how many it plays in the group, and where.
  await tapText(s.web, 'Fairness')
  for (const key of ['westside', 'eastside'] as const) {
    const league = key === 'westside' ? 'Westside' : 'Eastside'
    await tapText(s.web, `Majors · ${league} ${world.nonce}`)
    const hawks = found.options[0].fairness.find(
      row => row.teamId === world.ids[`${key}TeamHawks`]
    )!
    await waitForCss(
      s.web,
      `[aria-label^="${league} Hawks: "][aria-label$=" · 3 interleague · ${hawks.crossHome} home / ${hawks.crossAway} away"]`,
      { timeout: 10_000 }
    )
  }
  await optionsMotion(ctx, world, found.id)
  // Eastside's own administrator list keeps a stranger out of the same run.
  const refused = await s.web.web.evaluate(
    async (path: string, body: string) =>
      (
        await fetch(`/api/v1${path}`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body
        })
      ).status,
    `/leagues/${encodeURIComponent(leagueOf(world, 'westside'))}/schedule-previews/preparations`,
    JSON.stringify({
      supportsRunInput: true,
      mode: 'full',
      existing: 'workAround',
      run: {
        leagues: ['westside', 'southside'].map(key => ({
          leagueId: world.ids[`${key}League`],
          seasonId: world.ids[`${key}CurrentSeason`],
          divisionIds: [world.ids[`${key}CurrentMajors`]]
        })),
        groups: [],
        countInBoth: true
      }
    })
  )
  expect(refused).equals(403)
  await shortGroup(ctx, world, s)
}

/** The options' film and their checks, with motion on and with it reduced. */
async function optionsMotion(
  ctx: HarnessContext,
  world: World,
  id: string
): Promise<void> {
  for (const reduced of [false, true]) {
    const s = await session(ctx, 'admin', SIZE, reduced)
    if (!reduced)
      await filmed(s, 'preview-options.mp4', async () => {
        await switchedOptions(s, world, id)
      })
    await switchedOptions(s, world, id)
    motionClean(s)
  }
}

/**
 * Westside's Majors play the first four weeks and Eastside's the last four,
 * so no two of them can meet: what is short names the group, under the
 * team's division.
 */
async function shortGroup(
  ctx: HarnessContext,
  world: World,
  s: Session
): Promise<void> {
  const majors = (['westside', 'eastside'] as const).map(key =>
    divisionOf(world, key, 'Majors')
  )
  await sqlRows(
    ctx,
    `update division_schedule_settings set ends_on = starts_on + 27,
       windows = jsonb_set(windows, '{0,until}', to_jsonb((starts_on + 27)::text))
     where division_id = $1`,
    [majors[0]]
  )
  await sqlRows(
    ctx,
    `update division_schedule_settings set starts_on = starts_on + 28,
       windows = jsonb_set(windows, '{0,from}', to_jsonb((starts_on + 28)::text))
     where division_id = $1`,
    [majors[1]]
  )
  await visit(s, schedulerPath(world))
  const [{ unmet }] = (await built(s)).options
  const short = unmet.filter(line => line.groupId !== undefined)
  // Each of the ten teams.
  expect(short, JSON.stringify(unmet)).length(10)
  for (const line of short) {
    expect(majors).includes(line.divisionId)
    await pageHolds(s.web, `${line.message}.`)
    expect(line.message).matches(/^Majors: .+ got 0 of 3 interleague games$/)
  }
}

/**
 * A crossover, with its home team's few games on its field: the whole
 * calendar of those fits the window, with what is under it.
 */
function crossoversInView(
  games: PlannedGame[]
): Array<{ game: PlannedGame; beside: number }> {
  return games
    .filter(game => game.groupId !== undefined)
    .map(game => ({
      game,
      beside: games.filter(
        other =>
          other.fieldId === game.fieldId &&
          [other.homeTeamId, other.awayTeamId].includes(game.homeTeamId)
      ).length
    }))
    .filter(({ beside }) => beside > 1)
    .sort((a, b) => a.beside - b.beside)
}

/** Rejects a crossover of the preview, then adds it back by hand. */
async function rejectedAndAdded(
  s: Session,
  world: World,
  shown: SchedulePreview,
  game: PlannedGame
): Promise<void> {
  const { web } = s
  const nameOf = (id: string): string =>
    shown.teams.find(team => team.id === id)!.name
  const field = shown.fields.find(each => each.id === game.fieldId)!
  const league =
    game.divisionId === divisionOf(world, 'westside', 'Majors')
      ? 'Westside'
      : 'Eastside'
  const matchup = `Reject ${nameOf(game.awayTeamId)} at ${nameOf(game.homeTeamId)}, `
  await openPreview(s, shown.id)
  await tapText(web, nameOf(game.homeTeamId))
  const pill = (await pillsOf(s, 'Fields')).find(
    name => name.startsWith(league[0]) && name.endsWith(field.name)
  )
  if (pill === undefined) throw new Error(`No pill of ${field.name}`)
  await tapText(web, pill)
  await web.m.waitForAnimationToEnd()
  await scrollTo(web.m, { text: 'Add game' })
  await tapUncovered(web.m, `[role="button"][aria-label^="${matchup}"]`)
  await pageHolds(web, 'Reject this game?')
  await web.m.waitForAnimationToEnd()
  await motion(
    s,
    'a crossover rejected',
    async () => {
      await tapText(web, 'Reject')
      await pageHolds(web, ' rejected. Recalculate to place')
    },
    // The app's button draws its spinner in its word's place while busy.
    ['Reject', ...SPACER]
  )
  await tapText(web, 'Add game')
  if (league === 'Eastside') {
    await tapUncovered(web.m, '[aria-label^="Division: "]')
    await tapLastLabel(web.m, `Majors · Eastside ${world.nonce}`)
  }
  for (const [side, id] of [
    ['Home', game.homeTeamId],
    ['Away', game.awayTeamId]
  ]) {
    await tapUncovered(web.m, labelCss(`${side}: Choose`))
    await tapLastLabel(web.m, nameOf(id))
    await labelled(web, `${side}: ${nameOf(id)}`)
  }
  await tapUncovered(web.m, labelCss('Field: Choose'))
  await tapLastLabel(web.m, `${league} Park ${world.nonce}/${field.name}`)
  await tapUncovered(web.m, labelCss('Size: Choose'))
  await tapLastLabel(web.m, game.size)
  // The date and start are the field's own, whatever zone the page is in.
  const local = new Date(game.startAt).toLocaleString('sv-SE', {
    timeZone: 'America/Los_Angeles'
  })
  await tapUncovered(web.m, labelCss('Date: Choose'))
  await chooseDate(web.m, readerOf(web), local.slice(0, 10))
  await tapUncovered(web.m, labelCss('Start: Choose'))
  await pickTime(web.m, local.slice(11, 16))
  await web.m.waitForAnimationToEnd()
  await motion(
    s,
    'a crossover added by hand',
    async () => {
      await tapText(web, 'Add this game')
      await pageHolds(web, 'Game added.')
    },
    SPACER
  )
  const { edits } = await preview(s, shown.id)
  const added = edits.addedGames.at(-1)!
  expect([
    added.divisionId,
    added.homeTeamId,
    added.awayTeamId,
    Date.parse(added.startAt)
  ]).deep.equals([
    game.divisionId,
    game.homeTeamId,
    game.awayTeamId,
    ms(game.startAt)
  ])
}

async function rejectAndRecalculate(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await open(
    ctx,
    world,
    ['eastside'],
    [majorsGroup(world, ['westside', 'eastside'], 2)]
  )
  const { web } = s
  const teams = await teamsOf(s, world, ['westside', 'eastside'])
  const first = await built(s)
  const [{ games }] = first.options
  const crossed = expectCrossovers(world, games, teams)
  expect(crossed).length(10)
  const nameOf = (id: string): string =>
    first.teams.find(team => team.id === id)!.name
  const rejected = crossed[0]
  const matchup = `Reject ${nameOf(rejected.awayTeamId)} at ${nameOf(rejected.homeTeamId)}, `
  await tapUncovered(web.m, `[role="button"][aria-label^="${matchup}"]`)
  await pageHolds(web, 'Reject this game?')
  await tapText(web, 'Reject')
  await pageHolds(web, '1 game rejected. Recalculate to place')
  await tapText(web, 'Recalculate')
  await web.web.waitFor(
    (id: string) =>
      /\/scheduler\/previews\/[^/]+$/.test(location.pathname) &&
      !location.pathname.endsWith(id),
    { timeout: 240_000 },
    first.id
  )
  const second = await preview(s, await openedPreview(web))
  const [again] = second.options
  await ctx.checkpoint('recalculated', {
    expect: [{ text: 'Schedule preview' }],
    readBack: async () => {
      // Both leagues' games and the group's crossovers, the rejected matchup
      // among them, at another time or on another field.
      expect(again.games).length(games.length)
      expect(expectCrossovers(world, again.games, teams)).length(10)
      const kept = new Set(
        again.games.map(game => `${game.fieldId} ${game.startAt}`)
      )
      const before = games.filter(game => game.key !== rejected.key)
      expect(
        before.every(game => kept.has(`${game.fieldId} ${game.startAt}`))
      ).equals(true)
      expect((await preview(s, first.id)).status).equals('discarded')
    }
  })
  // Another crossover for the film, and for each of the two checks.
  const picked = crossoversInView(again.games).map(({ game }) => game)
  expect(picked.length).greaterThan(2)
  for (const reduced of [false, true]) {
    const each = await session(ctx, 'admin', SIZE, reduced)
    if (!reduced)
      await filmed(each, 'preview-edits.mp4', async () => {
        await rejectedAndAdded(each, world, second, picked[2])
      })
    await rejectedAndAdded(each, world, second, picked[reduced ? 1 : 0])
    motionClean(each)
  }
}

/** The page's warnings, as the early-warnings card lists them. */
async function warned(s: Session, words: string, there = true): Promise<void> {
  await s.web.web.waitFor(
    (wanted: string, present: boolean) => {
      const card = document.querySelector('[data-testid="early-warnings"]')
      const said =
        card !== null &&
        card.closest('[aria-hidden="true"]') === null &&
        Array.from(card.children).some(
          line =>
            line.getAttribute('aria-hidden') !== 'true' &&
            String(line.textContent).includes(wanted)
        )
      return said === present
    },
    { timeout: 10_000 },
    words,
    there
  )
}

/** Westside's own Majors' # Interleague, in step 6. */
const interleagueCss = (world: World): string =>
  `[data-testid="interleague-cell-${divisionOf(world, 'westside', 'Majors')}-interleague"]`

const totalCss = (division: string): string =>
  `[data-testid="grid-cell-${division}-regularGames"]`

/** Opens a table's number cell, its number selected. */
async function opened(s: Session, css: string): Promise<void> {
  await tapUncovered(s.web.m, css)
  await s.web.web.waitFor(
    () =>
      document.activeElement !== null &&
      document.activeElement.tagName === 'INPUT',
    { timeout: 5000 }
  )
  await new Promise(resolve => setTimeout(resolve, 60))
}

/** Types the open cell's number, leaves it, and waits for it to show. */
async function left(s: Session, css: string, text: string): Promise<void> {
  await s.web.m.inputText({ text })
  await s.web.m.pressKey({ key: 'ENTER' })
  await s.web.web.waitFor(
    (cell: string, wanted: string) => {
      const node = document.querySelector(cell)
      return node !== null && node.textContent === wanted
    },
    { timeout: 10_000 },
    css,
    text
  )
}

/** Types a table's number cell, and waits for it to be saved. */
async function typed(s: Session, css: string, text: string): Promise<void> {
  await opened(s, css)
  await left(s, css, text)
}

const total = async (
  s: Session,
  division: string,
  text: string
): Promise<void> => {
  await typed(s, totalCss(division), text)
}

/**
 * Holds back a league's setup, which its grid is drawn from, and answers
 * what lets it through. Its session observes the network.
 */
async function setupHeld(
  { web }: Session,
  path: string
): Promise<() => Promise<void>> {
  const page = pageFor(web, REQUEST_HOLD_GAP)
  const held: HTTPRequest[] = []
  const intercept = (request: HTTPRequest): void => {
    if (
      request.method() === 'GET' &&
      new URL(request.url()).pathname.endsWith(path)
    )
      held.push(request)
    else request.continue().catch(() => undefined)
  }
  await page.setRequestInterception(true)
  page.on('request', intercept)
  return async () => {
    expect(held.length, `reads of ${path} held`).greaterThan(0)
    for (const request of held) await request.continue()
    await page.setRequestInterception(false)
    page.off('request', intercept)
  }
}

/**
 * Opens the steps with one league still to be read, which say nothing of
 * its numbers or of early warnings and hold the group's cells until then, and
 * answers what lets it be read.
 */
async function unreadOpened(
  s: Session,
  world: World,
  league: LeagueKey
): Promise<() => Promise<void>> {
  const letIn = await setupHeld(s, setupPath(leagueOf(world, league)))
  await visit(s, schedulerPath(world))
  await waitForCss(s.web, `${interleagueCss(world)}[aria-disabled="true"]`, {
    timeout: 30_000
  })
  const called = league[0].toUpperCase() + league.slice(1)
  await labelled(s.web, `${called} ${world.nonce}, Majors: not read yet`)
  await behindLoaded(s)
  await s.web.m.waitForAnimationToEnd()
  const said = await bodyText(s.web)
  expect(said).includes('Step 10: Other constraints')
  expect(said).includes('Early warnings')
  for (const claim of [
    'interleague games instead of',
    'asks for',
    'No early warnings.',
    'an odd number',
    'Must fix'
  ])
    expect(said).not.includes(claim)
  return letIn
}

/** Waits until the page has saved its run with Eastside alone. */
async function eastsideAlone(s: Session, world: World): Promise<void> {
  await eventually(async () => {
    const { crossSchedule } = await api<ScheduleSetup>(
      s.web,
      'GET',
      setupPath(leagueOf(world, 'westside'))
    )
    expect(crossSchedule?.leagues.map(each => each.leagueId)).deep.equals([
      leagueOf(world, 'eastside')
    ])
  })
}

const checkedSwitch = async (s: Session, label: string): Promise<string> =>
  await s.web.web.evaluate(
    (words: string) =>
      String(
        Array.from(document.querySelectorAll('[role="switch"]'))
          .find(node =>
            String(node.getAttribute('aria-label')).startsWith(words)
          )!
          .getAttribute('aria-checked')
      ),
    label
  )

async function threeAndSameLeague(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const keys: LeagueKey[] = ['westside', 'eastside', 'northside']
  const minors = divisionOf(world, 'westside', 'Minors')
  const eastMinors = divisionOf(world, 'eastside', 'Minors')
  const sessions: Session[] = []

  // The steps as a league joins and leaves, and the warnings as they change:
  // checked in both motion modes, then filmed.
  for (const [reduced, filming] of [[false], [true], [false, true]]) {
    const steps = async (s: Session): Promise<void> => {
      const { web } = s
      if (s.filming === true) {
        // Five teams of 3 and ten of 2 is odd: a note, over the grids.
        await saveRun(
          s,
          world,
          ['eastside', 'northside'],
          [majorsGroup(world, keys, 2)]
        )
        await visit(s, schedulerPath(world))
        await waitForBuild(s)
        const open = async (): Promise<void> => {
          await opened(s, interleagueCss(world))
        }
        await openedThenLeft(s, 'note', open, async () => {
          await left(s, interleagueCss(world), '3')
          await pageHolds(web, 'will play 2 interleague games instead of 3.')
        })
        await openedThenLeft(s, 'no note', open, async () => {
          await left(s, interleagueCss(world), '2')
        })
      }
      await saveRun(
        s,
        world,
        ['eastside'],
        [majorsGroup(world, ['westside', 'eastside'], 2)]
      )
      await visit(s, schedulerPath(world))
      await waitForBuild(s)
      // Found on the search screen, it is in every step on the way back.
      await tapUncovered(web.m, '[data-testid="search-leagues"]')
      await at(readerOf(web), /\/scheduler\/leagues$/)
      // With Reduce Motion on, what was in the run fades out where it was as
      // the leagues found come in over it, and in below them: its heading,
      // held where it can't be seen, lies over the first league found. Put in
      // whole, as a paste is, the name is one search with one answer: typed,
      // each letter's own may be drawn first, and the heading then goes from
      // below that answer's leagues, over none of them.
      const name = `Northside ${world.nonce}`
      if (reduced) {
        await holdUnseen(web, 'In this schedule')
        // The screen puts the cursor in its field as it opens.
        await web.web.waitFor(
          () =>
            document.activeElement !== null &&
            document.activeElement.tagName === 'INPUT',
          { timeout: 15000 }
        )
        // Given its field, Mason puts the text in whole; without one it
        // presses a key for each letter.
        await web.m.inputText({
          text: name,
          css: `input${labelCss('Search leagues you’re an admin of')}`
        })
      } else await web.m.inputText({ text: name })
      const add = labelCss(`Add Northside ${world.nonce}`)
      await labelled(web, `Add Northside ${world.nonce}`)
      // The film sees the league's grid come in, back on the steps.
      const letIn =
        s.filming === true
          ? await setupHeld(s, setupPath(leagueOf(world, 'northside')))
          : undefined
      if (reduced) {
        expect(
          await tapUnderHeld(web, add),
          'what took the tap on the league found'
        ).equals(`Add Northside ${world.nonce}`)
      } else await tapUncovered(web.m, add)
      await labelled(web, `Remove Northside ${world.nonce}`)
      if (reduced) await letGo(web)
      await web.m.back()
      await at(readerOf(web), /\/scheduler$/)
      if (letIn !== undefined) {
        await web.m.waitForAnimationToEnd()
        await motion(s, 'grid added', async () => {
          await letIn()
          await labelled(web, `Northside ${world.nonce} divisions`)
        })
      }
      await labelled(web, `Northside ${world.nonce} divisions`)
      await motion(s, 'league and its grid gone', async () => {
        await tapUncovered(web.m, labelCss(`Remove Northside ${world.nonce}`))
        await labelled(web, `Northside ${world.nonce} divisions`, false)
      })
    }
    const checks = async (s: Session): Promise<void> => {
      const { web } = s
      await visit(s, schedulerPath(world))
      await waitForBuild(s)
      // Taken out in the steps before, it stays out.
      await labelled(web, `Remove Northside ${world.nonce}`, false)
      await pageHolds(web, 'No early warnings.')
      const early = async (
        label: string,
        division: string,
        text: string,
        said: () => Promise<void>
      ): Promise<void> => {
        await openedThenLeft(
          s,
          label,
          async () => {
            await opened(s, totalCss(division))
          },
          async () => {
            await left(s, totalCss(division), text)
            await said()
          },
          GRID_CELLS
        )
      }
      // The film's window holds the grids and all below them at once.
      const seen = async (css: string): Promise<void> => {
        if (s.filming !== true) await scrolledTo(s, css)
      }
      if (s.filming === true) await scrollTo(web.m, { text: 'Build schedule' })
      await seen(totalCss(minors))
      await early('first warning', minors, '0', async () => {
        await warned(s, 'has no games to schedule.')
      })
      await seen(totalCss(eastMinors))
      await early('second warning', eastMinors, '0', async () => {
        await warned(s, `Minors · Eastside ${world.nonce} has no games`)
      })
      await total(s, eastMinors, '8')
      await seen(totalCss(minors))
      await early('no warning left', minors, '8', async () => {
        await warned(s, 'has no games', false)
        await pageHolds(web, 'No early warnings.')
      })
    }
    if (filming) {
      const film = await session(ctx, 'admin', FILM, false, false, true)
      // A preview made before, whose button the warnings move.
      await visit(film, schedulerPath(world))
      await built(film)
      await filmed(film, 'auto-scheduler-steps.mp4', async () => {
        await steps(film)
      })
      await eastsideAlone(film, world)
      await filmed(film, 'early-warnings.mp4', async () => {
        await checks(film)
      })
      continue
    }
    const s = await session(ctx, 'admin', TALL, reduced, false, true)
    // Fifteen teams of 3 is odd, which is said once every team is read.
    await saveRun(
      s,
      world,
      ['eastside', 'northside'],
      [majorsGroup(world, keys, 3)]
    )
    const letIn = await unreadOpened(s, world, 'northside')
    // Its cards are called anew, their words fading in.
    const called = `Northside ${world.nonce}`
    await motion(
      s,
      'last league read',
      async () => {
        await letIn()
        await pageHolds(
          s.web,
          `Westside ${world.nonce} Majors: 1 of its 5 teams will play 2 interleague games instead of 3.`
        )
      },
      [
        called,
        `${called}, Spring`,
        `${called}, Spring · 2 divisions`,
        `${called}, 2 fields`,
        `${called}, 2 divisions · 2 fields`,
        `${called}, 2 divisions · 0 fields`
      ].map(name => ({ name }))
    )
    await steps(s)
    await eastsideAlone(s, world)
    await checks(s)
    sessions.push(s)
  }

  const s = await open(
    ctx,
    world,
    ['eastside', 'northside'],
    [majorsGroup(world, keys, 4)]
  )
  const { web } = s
  // A row of step 10 is its switch, wherever it is pressed.
  for (const label of [
    'Count interdivision games in both divisions',
    'Avoid manager/head coach double bookings'
  ]) {
    expect(await checkedSwitch(s, label)).equals('true')
    for (const next of ['false', 'true']) {
      await tapUncovered(web.m, `[role="switch"][aria-label^="${label}"]`)
      await web.web.waitFor(
        (words: string, wanted: string) =>
          Array.from(document.querySelectorAll('[role="switch"]')).some(
            node =>
              String(node.getAttribute('aria-label')).startsWith(words) &&
              node.getAttribute('aria-checked') === wanted
          ),
        { timeout: 10_000 },
        label,
        next
      )
    }
  }
  expect(await bodyText(web)).includes('Step 10: Other constraints')
  // The whole page at once, in a window tall enough for it.
  const tall = await session(ctx, 'admin', TALL)
  await visit(tall, schedulerPath(world))
  await waitForBuild(tall)
  await tall.web.m.waitForAnimationToEnd()
  await tall.web.m.takeScreenshot(ctx.artifact('auto-scheduler-after.png'))
  const teams = await teamsOf(s, world, keys)
  const three = await built(s)
  const crossed = expectCrossovers(world, three.options[0].games, teams)
  // Fifteen teams of 4 crossovers.
  expect(crossed).length(30)
  expectNoOverlap(three.options[0].games, await headCoaches(ctx))

  // Two divisions of one league.
  await saveRun(
    s,
    world,
    [],
    [
      {
        ...majorsGroup(world, ['westside'], 2),
        divisionIds: [divisionOf(world, 'westside', 'Majors'), minors],
        interleagueGames: {
          [divisionOf(world, 'westside', 'Majors')]: 2,
          [minors]: 2
        }
      }
    ]
  )
  await visit(s, schedulerPath(world))
  const same = await built(s)
  const inner = expectCrossovers(world, same.options[0].games, teams)
  // The Majors' five teams of 2, for the Minors' six to share.
  expect(inner).length(10)
  for (const game of inner)
    expect(teams.league.get(teams.division.get(game.awayTeamId)!)).equals(
      'westside'
    )
  for (const each of sessions) motionClean(each)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/cross-league-build',
  title:
    'One build schedules several leagues, each on its own fields, with their division groups’ games between them',
  kind: 'e2e',
  covers: [
    'src/app/scheduling/schedulerRun.ts',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/screens/schedulePreviewCalendar.ts',
    'src/app/components/WarningLines.tsx',
    'src/common/autoScheduler/groups.ts',
    'src/common/schedulePreviews.ts',
    'src/server/autoScheduler/previews.ts',
    'src/server/autoScheduler/snapshot.ts',
    'src/server/routes/schedulePreviews.ts'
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
  minutes: 18,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'two-leagues': twoLeagues,
    'reject-and-recalculate': rejectAndRecalculate,
    'three-and-same-league': threeAndSameLeague
  }
})
