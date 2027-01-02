import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

import { expect } from 'chai'

import { addDays } from '../../../../src/common/calendarDates'
import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { filmed, type Session } from '../../../rigs/motionSession'
import { LIMIT_REACHED } from '../../../rigs/schedule/autoScheduler'
import {
  bookedGame,
  bookedPractice,
  type Booking,
  type GameOver,
  gameOver,
  gameOverNext,
  meetings,
  PAIRED_EVENINGS
} from '../../../rigs/schedule/bookings'
import {
  api,
  labelCss,
  labelled,
  openedPreview,
  pageHolds,
  pageText,
  sqlRows,
  tapLast,
  tapText,
  topText
} from '../../../rigs/schedule/divisionStages'
import { saveSettings } from '../../../rigs/schedule/practiceRuns'
import {
  behindLoaded,
  divisionOf,
  keepPractices,
  type LeagueKey,
  majorsGroup,
  preview,
  saveRun,
  schedulerPath,
  setupPath,
  visit,
  waitForBuild,
  WORLD,
  type World
} from '../../../rigs/schedule/runWorld'
import {
  chooseDate,
  disabled,
  PHONE,
  pickTime,
  readerOf,
  scrollTo,
  setNumber,
  tapLastLabel,
  tapUncovered,
  toPageEnd,
  wheel
} from '../../../rigs/schedule/schedulerSteps'

/**
 * One build of a run makes its games, then its practices, into one preview
 * that is published whole or not at all, and what that preview is then
 * changed by. The motion of these screens is checked by the motion job
 * `e2e/motion/schedulePreview.ts`, which needs no stack.
 *
 * - `games-and-practices`: two leagues with practices and one without, built
 *   by one tap and published by another.
 * - `replace-and-work-around`: the question over what is already scheduled,
 *   of either kind, and what each of its answers does.
 * - `short-and-broken`: a week with room for a few of sixty teams' practices,
 *   and a practice step that fails, which keeps the games.
 * - `practice-limit`: the practices stop at their time limit, go on, stop
 *   again and are used as they are.
 * - `practices-only`: a division that plays no games and has practice dates,
 *   and then neither.
 * - `game-over-practice`: a game added in the place of a practice, taken off,
 *   recalculated and published.
 * - `cancel-and-stale`: a build canceled during its practices, and a preview
 *   that a later booking makes unpublishable.
 * - `tabs-motion`: the preview's tabs, filters and shortfalls.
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
  return { ctx, web, reports: [] }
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

/** A league's two divisions. */
const divisionsOf = (world: World, keys: LeagueKey[]): string[] =>
  keys.flatMap(key => [
    divisionOf(world, key, 'Majors'),
    divisionOf(world, key, 'Minors')
  ])

const divisionPath = (id: string, page: string): string =>
  `/divisions/${encodeURIComponent(id)}/${page}`

/** Westside's Auto-Scheduler, read whole. */
async function openScheduler(s: Session, world: World): Promise<void> {
  await visit(s, schedulerPath(world))
  await pageHolds(s.web, 'Step 10: Other constraints')
  await behindLoaded(s)
}

const QUESTION = 'already scheduled'

/** Taps Build Schedule, answers the question when one is expected, and reads the preview. */
async function build(
  s: Session,
  answer?: 'Replace them' | 'Work around them'
): Promise<SchedulePreview> {
  await waitForBuild(s)
  await tapText(s.web, 'Build Schedule')
  if (answer !== undefined) {
    await pageHolds(s.web, QUESTION)
    await s.web.m.waitForAnimationToEnd()
    await tapText(s.web, answer)
  }
  const id = await openedPreview(s.web, 240_000)
  await pageHolds(s.web, 'Schedule preview', 30_000)
  await s.web.m.waitForAnimationToEnd()
  return await preview(s, id)
}

/** What the page shows at a test id, or nothing. */
const textAt = async (s: Session, id: string): Promise<string> =>
  await s.web.web.evaluate((css: string) => {
    const node = document.querySelector<HTMLElement>(css)
    return node === null ? '' : node.innerText
  }, `[data-testid="${id}"]`)

const PUBLISHED = 'Choose Send notifications in the Auto-Scheduler'

/** Publishes the option shown, and answers what the page then says. */
async function publish(s: Session): Promise<string> {
  await toPageEnd(s.web)
  await tapText(s.web, 'Publish this option')
  await pageHolds(s.web, PUBLISHED, 60_000)
  const text = await s.web.web.evaluate(() => document.body.innerText)
  return text.split('\n').find(line => line.includes(PUBLISHED)) ?? ''
}

interface Booked extends Booking {
  division: string | null
  /** The schedule preview it was published from, or null. */
  previewId: string | null
}

const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null

const bookedOf = (row: Record<string, unknown>): Booked => ({
  id: String(row.id),
  division: textOrNull(row.division_id),
  teamIds: (row.team_ids as unknown[]).map(String),
  fieldId: textOrNull(row.field_id),
  start: Date.parse(String(row.start_at)),
  end: Date.parse(String(row.end_at)),
  previewId: textOrNull(row.schedule_preview_id)
})

/** What these teams have on the calendar, still to come. */
async function calendar(
  ctx: HarnessContext,
  teams: string[]
): Promise<{ games: Booked[]; practices: Booked[] }> {
  const games = await sqlRows(
    ctx,
    `select id, division_id, array[home_team_id, away_team_id] as team_ids,
       field_id, start_at, end_at, schedule_preview_id
     from games
     where home_team_id = any($1) and status = 'scheduled' and start_at > now()
     order by start_at, id`,
    [teams]
  )
  const practices = await sqlRows(
    ctx,
    `select id, division_id, array[team_id] as team_ids, field_id, start_at,
       coalesce(end_at, start_at + interval '1 hour') as end_at,
       schedule_preview_id
     from team_events
     where team_id = any($1) and event_type = 'practice'
       and status = 'scheduled' and start_at > now()
     order by start_at, id`,
    [teams]
  )
  return { games: games.map(bookedOf), practices: practices.map(bookedOf) }
}

const idsOf = (events: ReadonlyArray<{ id: string }>): string[] =>
  events.map(({ id }) => id).sort()
const teamsOf = (shown: SchedulePreview, division: string): string[] =>
  shown.divisions.find(({ id }) => id === division)!.participants

/** Waits for the calendar to have, or lack, each kind of box. */
async function boxesShown(
  s: Session,
  wanted: { games: boolean; practices: boolean }
): Promise<void> {
  await s.web.web.waitFor(
    (games: boolean, practices: boolean) =>
      (document.querySelector('[data-testid="preview-game"]') !== null) ===
        games &&
      (document.querySelector('[data-testid="preview-practice"]') !== null) ===
        practices,
    { timeout: 15_000 },
    wanted.games,
    wanted.practices
  )
}

async function turnTo(s: Session, tab: string): Promise<void> {
  await tapText(s.web, tab)
  await s.web.m.waitForAnimationToEnd()
}

const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? '' : 's'}`

/**
 * What the build window's page is told to do with the practices' step, which
 * runs in a worker of its own: break it, hold it so that the build is in its
 * practices until it is canceled, or give it a millisecond, so that it stops
 * at its time limit until it is told to use what it has. It lasts until the
 * page loads again.
 */
async function practiceStep(
  s: Session,
  what: 'fails' | 'waits' | 'stops'
): Promise<void> {
  await s.web.web.evaluate((does: string) => {
    const Own = window.Worker
    window.Worker = function (url: string) {
      const worker = new Own(url)
      const post = worker.postMessage.bind(worker)
      worker.postMessage = (message: {
        type?: string
        input?: { solverLeftMs?: number }
      }) => {
        const { type, input } = message
        if (type !== 'build-practices') post(message)
        else if (does === 'stops')
          // One left no time has had its answer: it solves nothing more.
          post(
            input === undefined || input.solverLeftMs === 0
              ? message
              : {
                  ...message,
                  input: { ...input, solverLimitMs: 1, solverLeftMs: 1 }
                }
          )
        else if (does === 'fails')
          setTimeout(() => {
            worker.dispatchEvent(
              new MessageEvent('message', {
                data: { type: 'practice-failed', reason: 'made to fail' }
              })
            )
          }, 0)
      }
      return worker
    } as unknown as typeof Worker
  }, what)
}

/** Keeps every wording of the build log's lines, from now on. */
async function watchLog(s: Session): Promise<void> {
  await s.web.web.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { __logSeen: seen })
    const read = (): void => {
      const full = document.querySelector(
        '[data-testid="schedule-build-log-full"]'
      )
      if (full === null) return
      for (const line of String(full.textContent).split('\n')) {
        const text = line.replace(/^\d+:\d\d {2}/, '')
        if (text !== '' && !seen.includes(text)) seen.push(text)
      }
    }
    new MutationObserver(read).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true
    })
  })
}
const logSeen = async (s: Session): Promise<string[]> =>
  await s.web.web.evaluate(
    () => (window as unknown as { __logSeen: string[] }).__logSeen
  )

async function gamesAndPractices(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  await saveRun(s, world, ['eastside', 'northside'])
  await keepPractices(ctx, divisionsOf(world, ['westside', 'eastside']))
  await openScheduler(s, world)
  await waitForBuild(s)
  await scrollTo(s.web.m, { text: 'Build Schedule' })
  await s.web.m.takeScreenshot(ctx.artifact('scheduler-buttons-after.png'))
  await watchLog(s)
  let built!: SchedulePreview
  await filmed(s, 'build-window.mp4', async () => {
    built = await build(s)
  })
  const log = await logSeen(s)
  const placing = (text: string): number =>
    log.findIndex(line => line.startsWith(text))
  const saved = placing('Saving…')
  built.options.forEach((_, index) => {
    const which = built.options.length > 1 ? `Option ${index + 1}` : undefined
    for (const key of ['westside', 'eastside'] as const) {
      const whose = [which, `${leagueName(key)} ${world.nonce}`]
        .filter(Boolean)
        .join(', ')
      const at = placing(`Placing practices for ${whose}`)
      expect(at, `the log places the practices of ${whose}`).greaterThan(
        placing('Finding a schedule…')
      )
      if (saved >= 0) expect(at).lessThan(saved)
    }
  })
  expect(
    log.some(line => line.includes(`Northside ${world.nonce}`)),
    'practices for the league with none'
  ).equals(false)

  await boxesShown(s, { games: true, practices: true })
  await s.web.m.takeScreenshot(ctx.artifact('preview-tabs-after.png'))
  await turnTo(s, 'Games')
  await boxesShown(s, { games: true, practices: false })
  await turnTo(s, 'Practices')
  await boxesShown(s, { games: false, practices: true })
  await s.web.m.takeScreenshot(ctx.artifact('practices-tab.png'))
  await turnTo(s, 'All Events')
  await boxesShown(s, { games: true, practices: true })

  const practiced = new Set(divisionsOf(world, ['westside', 'eastside']))
  for (const option of built.options) {
    const practices = option.practices ?? []
    expect(option.games.length).greaterThan(0)
    expect(new Set(practices.map(({ divisionId }) => divisionId))).deep.equals(
      practiced
    )
    expect(
      meetings(practices.map(bookedPractice), option.games.map(bookedGame)),
      'practices over games'
    ).deep.equals([])
  }
  const teams = built.divisions.flatMap(({ participants }) => participants)
  expect(await calendar(ctx, teams), 'before publishing').deep.equals({
    games: [],
    practices: []
  })
  let said = ''
  await filmed(s, 'publish-motion.mp4', async () => {
    said = await publish(s)
  })
  await boxesShown(s, { games: true, practices: true })
  const [option] = built.options
  expect(said).includes(
    `${plural(option.games.length, 'game')} and ${plural(option.practices!.length, 'practice')} scheduled.`
  )
  await ctx.checkpoint('published', {
    expect: [{ text: 'Published schedule' }],
    readBack: async () => {
      const now = await calendar(ctx, teams)
      expect(now.games).length(option.games.length)
      expect(now.practices).length(option.practices!.length)
      const without = divisionsOf(world, ['northside']).flatMap(id =>
        teamsOf(built, id)
      )
      expect((await calendar(ctx, without)).practices).deep.equals([])
      proof(ctx, 'publish-both.log', [
        `$ e2e run build-together#games-and-practices`,
        `before publishing: 0 games, 0 practices on the calendar`,
        said,
        `after publishing: ${now.games.length} games, ${now.practices.length} practices on the calendar; 0 practices in the league without practice dates`
      ])
    }
  })
}

/** Writes a scenario's record of what it read, as its artifact. */
function proof(ctx: HarnessContext, file: string, lines: string[]): void {
  writeFileSync(ctx.artifact(file), `${lines.join('\n')}\n`)
}

async function replaceAndWorkAround(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const divisions = divisionsOf(world, ['westside'])
  const minors = divisions[1]
  await keepPractices(ctx, divisions)
  await openScheduler(s, world)
  const first = await build(s)
  await publish(s)
  const teams = divisions.flatMap(id => teamsOf(first, id))
  const published = await calendar(ctx, teams)

  // One practice entered by hand, on a Sunday, when nothing is built.
  const example = published.practices[0]
  const sunday = new Date(example.start)
  sunday.setUTCDate(sunday.getUTCDate() + ((7 - sunday.getUTCDay()) % 7))
  const byHand = await api<{ id: string }>(s.web, 'POST', '/events', {
    teamId: example.teamIds[0],
    eventType: 'practice',
    title: 'Practice',
    startAt: sunday.toISOString(),
    timezone: 'America/New_York',
    venue: null,
    status: 'scheduled',
    idempotencyKey: `by-hand-${world.nonce}`
  })
  // One the build made, edited since.
  const info = await api<Record<string, unknown>>(
    s.web,
    'GET',
    `/events/${example.id}/info`
  )
  await api(s.web, 'PUT', `/events/${example.id}/info`, {
    ...info,
    title: 'Infield practice'
  })

  // Two practices a week leave a second one each to place around the first.
  await keepPractices(ctx, divisions, { weekdayPractices: 2 })
  await openScheduler(s, world)
  const counts = `${plural(published.games.length, 'upcoming game')} and ${plural(published.practices.length, 'practice')}`
  await waitForBuild(s)
  await filmed(s, 'question-motion.mp4', async () => {
    await tapText(s.web, 'Build Schedule')
    await pageHolds(s.web, `${counts} are already scheduled`)
    await s.web.m.waitForAnimationToEnd()
    await s.web.m.takeScreenshot(ctx.artifact('existing-question.png'))
    await tapLast(s.web, '[role="button"]', 'Cancel')
    await s.web.m.waitForAnimationToEnd()
  })
  expect(
    await s.web.web.evaluate(() => location.pathname),
    'canceled, it stays on the scheduler'
  ).match(/\/scheduler$/)
  const around = await build(s, 'Work around them')
  expect(await pageText(s.web)).not.includes('replaces')
  const second = await publish(s)
  expect(second).not.includes('replaced')
  const both = await calendar(ctx, teams)
  const oldIds = [...idsOf(published.games), ...idsOf(published.practices)]
  expect(
    [...idsOf(both.games), ...idsOf(both.practices)],
    'after working around'
  ).includes.members([...oldIds, byHand.id])
  const all = [...both.games, ...both.practices]
  const added = all.filter(({ previewId }) => previewId === around.id)
  const old = all.filter(({ previewId }) => previewId !== around.id)
  const addedPractices = both.practices.filter(
    ({ previewId }) => previewId === around.id
  )
  expect(addedPractices.length, 'practices built around').greaterThan(0)
  expect(meetings(added, old), 'new events over old ones').deep.equals([])

  // The Minors now play no games: theirs go with nothing in their place.
  await saveSettings(s.web, minors, { regularGames: 0 })
  await openScheduler(s, world)
  const going = {
    games: both.games.length,
    practices: both.practices.length - 1
  }
  await tapText(s.web, 'Build Schedule')
  await pageHolds(
    s.web,
    `${plural(going.games, 'upcoming game')} and ${plural(going.practices, 'practice')} are already scheduled`
  )
  await s.web.m.waitForAnimationToEnd()
  await tapText(s.web, 'Replace them')
  const instead = await preview(s, await openedPreview(s.web, 240_000))
  const summary = `replaces ${plural(going.games, 'upcoming game')} and ${plural(going.practices, 'practice')}`
  await pageHolds(s.web, summary, 30_000)
  const before = await calendar(ctx, teams)
  expect(idsOf(before.games)).deep.equals(idsOf(both.games))
  expect(idsOf(before.practices)).deep.equals(idsOf(both.practices))
  const third = await publish(s)
  expect(third).includes(
    `${plural(going.games, 'game')} and ${plural(going.practices, 'practice')} replaced`
  )
  await ctx.checkpoint('replaced', {
    expect: [{ text: 'Published schedule' }],
    readBack: async () => {
      const now = await calendar(ctx, teams)
      expect(now.games.every(game => game.previewId === instead.id)).equals(
        true
      )
      expect(now.games.some(game => game.division === minors)).equals(false)
      expect(
        now.practices.filter(practice => practice.previewId !== instead.id)
      )
        .length(1)
        .and.satisfies((left: Booked[]) => left[0].id === byHand.id)
      proof(ctx, 'replace.log', [
        '$ e2e run build-together#replace-and-work-around',
        `published first: ${counts}; 1 practice entered by hand, 1 published practice edited`,
        `asked: ${counts} are already scheduled`,
        `worked around: ${added.length} new events, 0 meet an old one, all ${oldIds.length} old ones kept`,
        `line under the title: ${summary}`,
        third,
        `after replacing: 0 of the old events left, the edited practice gone, the practice entered by hand kept, 0 games in the division that plays none now`
      ])
    }
  })
}

/** Sixty teams in Westside: its eleven, and the rest added to the Majors. */
async function sixtyTeams(ctx: HarnessContext, world: World): Promise<void> {
  const majors = divisionOf(world, 'westside', 'Majors')
  await sqlRows(
    ctx,
    `with example as (select * from teams where id = $1),
      made as (
        insert into teams (id, name, league_id, locality, latitude, longitude, created_from, kind)
        select 'tm_' || $3 || n, 'Westside ' || n, league_id, locality, latitude, longitude, created_from, kind
        from example, generate_series(12, 60) as n
        returning id)
     insert into division_teams (division_id, team_id, active)
     select $2, id, true from made`,
    [world.ids.westsideTeamFoxes, majors, world.nonce]
  )
}

const SHORT = '[data-testid="preview-shortfall"]'
const countOf = async (s: Session, css: string): Promise<number> =>
  await s.web.web.evaluate(
    (selector: string) => document.querySelectorAll(selector).length,
    css
  )

async function shortAndBroken(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const divisions = divisionsOf(world, ['westside'])
  const [majors] = divisions
  await sixtyTeams(ctx, world)
  for (const id of divisions) await saveSettings(s.web, id, { regularGames: 1 })
  const { settings } = await api<{ settings: ScheduleSettings }>(
    s.web,
    'GET',
    divisionPath(majors, 'schedule-settings')
  )
  const from = String(settings.startsOn)
  // Two fields for four hours of one evening: eight practices for sixty teams.
  await keepPractices(ctx, divisions, {
    from,
    until: addDays(from, 6),
    hours: [{ weekday: 1, start: '17:00', end: '21:00' }]
  })
  await openScheduler(s, world)
  const short = await build(s)
  const [option] = short.options
  expect(option.practices!.length).within(1, 8)
  const lines = 60 - option.practices!.length
  expect(option.shortfalls).length(lines)
  await pageHolds(s.web, 'What couldn’t be met'.toUpperCase()).catch(
    async () => {
      await pageHolds(s.web, 'What couldn’t be met')
    }
  )
  expect(await countOf(s, SHORT)).equals(5)
  await pageHolds(s.web, '1 practice short in the week of ')
  await pageHolds(s.web, 'Why: no field time.')
  await scrollTo(s.web.m, { css: SHORT })
  await s.web.m.takeScreenshot(ctx.artifact('short-practices.png'))
  await filmed(s, 'shortfalls-motion.mp4', async () => {
    await tapText(s.web, `Show all ${lines} shortfalls`)
    await s.web.m.waitForAnimationToEnd()
    const shown = async (): Promise<number> =>
      (await textAt(s, 'preview-shortfalls')).split(' practice short in ')
        .length - 1
    expect(await shown(), 'the first shortfalls of the scene').equals(50)
    await scrollTo(s.web.m, { text: 'Show more' })
    await tapText(s.web, 'Show more')
    await s.web.m.waitForAnimationToEnd()
    expect(await shown(), 'all the shortfalls').equals(lines)
    await s.web.m.pressKey({ key: 'Escape' })
    await s.web.m.waitForAnimationToEnd()
  })
  await publish(s)
  const teams = divisions.flatMap(id => teamsOf(short, id))
  const published = await calendar(ctx, teams)
  expect(published.practices).length(option.practices!.length)

  // The practice step breaks: the games are kept, and what goes is said. Each
  // team is due a second game, as a build with none to keep fails as a whole.
  for (const id of divisions) await saveSettings(s.web, id, { regularGames: 2 })
  await openScheduler(s, world)
  await practiceStep(s, 'fails')
  const broken = await build(s, 'Work around them')
  expect(broken.options[0].practicesFailed).equals(true)
  await pageHolds(
    s.web,
    'The practices could not be built. You can publish the games, or build again.'
  )
  await scrollTo(s.web.m, { css: '[data-testid="preview-unmet"]' })
  await s.web.m.takeScreenshot(ctx.artifact('practices-failed.png'))
  await openScheduler(s, world)
  await practiceStep(s, 'fails')
  await build(s, 'Replace them')
  const goes = published.practices.length
  await pageHolds(
    s.web,
    `The practices could not be built. Publishing this option removes ${plural(goes, 'published practice')} and puts none in ${goes === 1 ? 'its' : 'their'} place. You can publish the games, or build again.`
  )
  await scrollTo(s.web.m, { css: '[data-testid="preview-unmet"]' })
  await s.web.m.takeScreenshot(ctx.artifact('failed-replaces.png'))
  expect((await calendar(ctx, teams)).practices).length(goes)
  await publish(s)
  await ctx.checkpoint('removed', {
    expect: [{ text: 'Published schedule' }],
    readBack: async () => {
      const now = await calendar(ctx, teams)
      expect(now.practices).deep.equals([])
      expect(now.games.length).greaterThan(0)
    }
  })
}

/** What the build window says at the practices' limit, once it asks. */
async function limitAsked(s: Session): Promise<string> {
  await s.web.web.waitFor(
    (title: string) => {
      const modal = document.querySelector<HTMLElement>(
        '[data-testid="schedule-build-modal"]'
      )
      return (
        modal !== null &&
        modal.innerText.startsWith(title) &&
        /Placed [\d,]+ practices? through week \d+ of \d+\./.test(
          modal.innerText
        )
      )
    },
    { timeout: 240_000 },
    LIMIT_REACHED
  )
  await s.web.m.waitForAnimationToEnd()
  return await textAt(s, 'schedule-build-modal')
}

async function practiceLimit(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const divisions = divisionsOf(world, ['westside'])
  await sixtyTeams(ctx, world)
  for (const id of divisions) await saveSettings(s.web, id, { regularGames: 1 })
  await keepPractices(ctx, divisions)
  await openScheduler(s, world)
  await practiceStep(s, 'stops')
  await waitForBuild(s)
  let id = ''
  await filmed(s, 'practice-limit-pause.mp4', async () => {
    await tapText(s.web, 'Build Schedule')
    const asked = await limitAsked(s)
    expect(asked).includes('Use this schedule')
    await tapText(s.web, 'Continue processing')
    // It goes on from where it stopped, and has a millisecond again.
    await limitAsked(s)
    await tapText(s.web, 'Use this schedule')
    id = await openedPreview(s.web, 240_000)
  })
  await pageHolds(s.web, 'Schedule preview', 30_000)
  await scrollTo(s.web.m, { css: SHORT })
  await ctx.checkpoint('limit-used', {
    expect: [{ text: '.*stopped at the build’s time limit.*' }],
    readBack: async () => {
      const { options } = await preview(s, id)
      // The games are kept, and the weeks not reached say why.
      expect(options[0].games.length).greaterThan(0)
      const late = options[0].shortfalls!.filter(line => line.timeLimit)
      expect(late.length).greaterThan(0)
      expect(late.every(line => line.cause === 'noFieldTime')).equals(true)
    }
  })
}

async function practicesOnly(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const page = readerOf(s.web)
  const league = world.ids.westsideLeague
  const minors = divisionOf(world, 'westside', 'Minors')
  const seasonId = world.ids.westsideCurrentSeason
  const { fieldIds } = await api<{ fieldIds: string[] }>(
    s.web,
    'GET',
    `${setupPath(league)}?seasonId=${seasonId}`
  )
  await api(s.web, 'PUT', setupPath(league), {
    seasonId,
    divisionIds: [minors],
    fieldIds
  })
  await openScheduler(s, world)
  const played = await build(s)
  expect(played.options[0].practices ?? []).deep.equals([])
  await publish(s)
  const teams = teamsOf(played, minors)
  const [game] = (await calendar(ctx, teams)).games

  await saveSettings(s.web, minors, { regularGames: 0 })
  await keepPractices(ctx, [minors])
  await openScheduler(s, world)
  const practiced = await build(s, 'Work around them')
  expect(practiced.options).length(1)
  expect(practiced.options[0].games).deep.equals([])
  expect(practiced.options[0].practices!.length).greaterThan(0)
  await boxesShown(s, { games: false, practices: true })
  await tapText(s.web, 'Minors')
  await s.web.m.waitForAnimationToEnd()
  await boxesShown(s, { games: false, practices: true })
  expect(await topText(s.web)).not.includes('Add game')
  await filmed(s, 'fairness-empty-motion.mp4', async () => {
    await turnTo(s, 'Fairness')
    await pageHolds(s.web, 'No games in this schedule.')
    await turnTo(s, 'All Events')
  })
  expect(await publish(s)).includes(
    `${plural(practiced.options[0].practices!.length, 'practice')} scheduled`
  )
  expect((await calendar(ctx, teams)).games.map(({ id }) => id)).includes(
    game.id
  )

  // The game is called off: it needs another time.
  const scheduling = await api<{
    game: Record<string, unknown>
    version: string
  }>(s.web, 'GET', `/games/${game.id}/scheduling`)
  await api(s.web, 'POST', '/game-requests', {
    sender: { kind: 'division', id: minors },
    gameId: game.id,
    expected: scheduling.version,
    game: { ...scheduling.game, status: 'cancelled' },
    idempotencyKey: `called-off-${world.nonce}`
  })
  await openScheduler(s, world)
  await pageHolds(s.web, 'Recalculate just these teams', 30_000)
  await waitForBuild(s)
  const BUTTONS = [
    'Build Schedule',
    'Clear games and practices…',
    'Recalculate just these teams',
    'Recalculate everything'
  ]
  const faint = async (): Promise<boolean[]> => {
    const read: boolean[] = []
    for (const label of BUTTONS) read.push(await disabled(page, label))
    return read
  }
  expect(await faint()).deep.equals(BUTTONS.map(() => false))
  await practiceStep(s, 'waits')
  await tapText(s.web, 'Build Schedule')
  await pageHolds(s.web, QUESTION)
  await s.web.m.waitForAnimationToEnd()
  await tapText(s.web, 'Work around them')
  await pageHolds(s.web, 'Placing practices', 120_000)
  expect(await faint(), 'while it builds').deep.equals(BUTTONS.map(() => true))
  await tapLast(s.web, '[role="button"]', 'Cancel')
  await waitForBuild(s)
  await s.web.m.waitForAnimationToEnd()
  expect(await faint(), 'once canceled').deep.equals(BUTTONS.map(() => false))

  // With neither kind there is nothing to build; with games there is.
  await sqlRows(
    ctx,
    `update division_practice_settings set blocks = '[]' where division_id = $1`,
    [minors]
  )
  await openScheduler(s, world)
  const NOTHING = 'Minors has no games or practices to schedule.'
  const REST = 'No early warnings.'
  await pageHolds(s.web, NOTHING)
  expect(await disabled(page, 'Build Schedule')).equals(true)
  expect(await disabled(page, 'Recalculate everything')).equals(true)
  // Each number is saved with the warnings in sight, which the film is of.
  const warnings = async (): Promise<void> => {
    await scrollTo(s.web.m, { text: 'Early warnings' })
    await sleep(1000)
  }
  /** Whether this line is in the window, not only on the page. */
  const inSight = async (text: string): Promise<boolean> =>
    await s.web.web.evaluate((wanted: string) => {
      const line = Array.from(document.querySelectorAll('div, span')).find(
        node =>
          node.childElementCount === 0 &&
          String(node.textContent).includes(wanted)
      )
      if (line === undefined) return false
      const { top, bottom } = line.getBoundingClientRect()
      return top > 0 && bottom < innerHeight
    }, text)
  await filmed(s, 'early-warnings-motion.mp4', async () => {
    await setNumber(s.web.m, page, 'Minors Games: 0', '1', async () => {
      await warnings()
      expect(await inSight(NOTHING), 'the warning in sight').equals(true)
    })
    await pageHolds(s.web, REST)
    await sleep(1000)
    expect(await inSight(REST), 'its note in sight').equals(true)
    expect(await pageText(s.web)).not.includes(NOTHING)
    expect(await disabled(page, 'Build Schedule')).equals(false)
    expect(await disabled(page, 'Recalculate everything')).equals(false)
    await setNumber(s.web.m, page, 'Minors Games: 1', '0', warnings)
    await pageHolds(s.web, NOTHING)
    await sleep(1000)
    expect(await inSight(NOTHING), 'the warning back in sight').equals(true)
  })
  expect(await pageText(s.web)).not.includes(REST)
}

/** Fills in Add game, and leaves it open with its warning. */
async function fillGame(
  s: Session,
  shown: SchedulePreview,
  { game, date, time }: GameOver
): Promise<void> {
  const nameOf = (id: string): string =>
    shown.teams.find(team => team.id === id)!.name
  await toPageEnd(s.web)
  await tapText(s.web, 'Add game')
  await pageHolds(s.web, 'Add this game')
  await s.web.m.waitForAnimationToEnd()
  const division = shown.divisions.find(({ id }) => id === game.divisionId)!
  const current = await s.web.web.evaluate(() =>
    String(
      document
        .querySelector('[aria-label^="Division: "]')!
        .getAttribute('aria-label')
    )
  )
  if (current !== `Division: ${division.name}`) {
    await openList(s, current)
    await tapLastLabel(s.web.m, division.name)
    await labelled(s.web, `Division: ${division.name}`)
    await s.web.m.waitForAnimationToEnd()
  }
  await choose(s, 'Home', nameOf(game.homeTeamId))
  await choose(s, 'Away', nameOf(game.awayTeamId))
  const field = shown.fields.find(({ id }) => id === game.fieldId)!
  await choose(s, 'Field', `${field.venueName}/${field.name}`)
  await tapUncovered(s.web.m, labelCss('Size: Choose'))
  await tapLastLabel(s.web.m, game.size)
  await tapUncovered(s.web.m, labelCss('Date: Choose'))
  await chooseDate(s.web.m, readerOf(s.web), date)
  await tapUncovered(s.web.m, labelCss('Start: Choose'))
  await pickTime(s.web.m, time)
  await s.web.m.waitForAnimationToEnd()
}

/** What Add game's warning says. */
const warningOf = async (s: Session): Promise<string> =>
  await textAt(s, 'add-game-warnings')

const LEFT = (count: number): string =>
  `${plural(count, 'practice')} left the schedule for a changed game. Recalculate places ${count === 1 ? 'it' : 'them'} again.`
const ADDED = 'Game added. 1 practice left the schedule to make room for it.'

/** Takes an added game off again, by its box's own button. */
async function takeOff(
  s: Session,
  shown: SchedulePreview,
  { game }: GameOver
): Promise<void> {
  const nameOf = (id: string): string =>
    shown.teams.find(team => team.id === id)!.name
  const label = `Reject ${nameOf(game.awayTeamId)} at ${nameOf(game.homeTeamId)}, `
  const date = new Date(game.startAt).toLocaleDateString('en', {
    timeZone: 'America/Los_Angeles',
    month: 'long',
    day: 'numeric'
  })
  // The day tells it from the two teams' other games.
  const css = `[aria-label^="${label}"][aria-label*="${date}"]`
  await turnTo(s, 'Games')
  await tapText(s.web, nameOf(game.homeTeamId))
  await s.web.m.waitForAnimationToEnd()
  await wheel(s.web.m, -100_000)
  for (let turns = 0; turns < 20 && (await countOf(s, css)) === 0; turns++)
    await wheel(s.web.m, 500, 400)
  await scrollTo(s.web.m, { css })
  await tapUncovered(s.web.m, css)
  await pageHolds(s.web, 'Reject this game?')
  await s.web.m.waitForAnimationToEnd()
  await tapLast(s.web, '[role="button"]', 'Reject')
  await pageHolds(s.web, 'Game rejected.')
  await s.web.m.waitForAnimationToEnd()
  await tapText(s.web, 'All teams')
  await turnTo(s, 'All Events')
}

async function gameOverPractice(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const page = readerOf(s.web)
  const [majors, minors] = divisionsOf(world, ['westside'])
  // Hours that leave a game for each cause below in every schedule.
  const [early, late] = PAIRED_EVENINGS
  await keepPractices(ctx, [majors], { hours: early })
  await keepPractices(ctx, [minors], { hours: late })
  await openScheduler(s, world)
  const built = await build(s)
  const now = async (): Promise<SchedulePreview> => await preview(s, built.id)
  const nameOf = (id: string): string =>
    built.teams.find(team => team.id === id)!.name
  const over = gameOver(built, 0, majors, 'overlap')
  expect(await disabled(page, 'Recalculate')).equals(true)
  await fillGame(s, built, over)
  expect(await warningOf(s)).includes(
    `This game overlaps an existing practice: ${nameOf(over.practice.teamId)}, `
  )
  expect(await warningOf(s)).includes(
    'Adding it takes the practice off this schedule.'
  )
  await s.web.m.takeScreenshot(ctx.artifact('overlap-warning.png'))
  const second = gameOverNext(built, 0, majors, over)
  await filmed(s, 'displaced-motion.mp4', async () => {
    await tapText(s.web, 'Add this game')
    await pageHolds(s.web, ADDED)
    await pageHolds(s.web, LEFT(1))
    await s.web.m.waitForAnimationToEnd()
    await toPageEnd(s.web)
  })
  // The other practices stay on the page, which the answer leaves out.
  await boxesShown(s, { games: true, practices: true })
  await s.web.m.takeScreenshot(ctx.artifact('practices-left.png'))
  expect(await disabled(page, 'Recalculate')).equals(false)
  expect((await now()).edits.displacedPracticeKeys).deep.equals([
    over.practice.key
  ])

  await fillGame(s, built, second)
  await tapText(s.web, 'Add this game')
  await pageHolds(s.web, LEFT(2))
  await s.web.m.waitForAnimationToEnd()
  await takeOff(s, built, second)
  await pageHolds(s.web, LEFT(1))
  await takeOff(s, built, over)
  await s.web.web.waitFor(
    () =>
      !String(document.body.innerText).includes(
        'left the schedule for a changed game'
      ),
    { timeout: 15_000 }
  )
  const { edits } = await now()
  expect(edits.displacedPracticeKeys ?? []).deep.equals([])
  expect(edits.addedGames).deep.equals([])
  expect(await disabled(page, 'Recalculate')).equals(true)

  await fillGame(s, built, over)
  await tapText(s.web, 'Add this game')
  await pageHolds(s.web, LEFT(1))
  await s.web.m.waitForAnimationToEnd()
  await wheel(s.web.m, -100_000)
  await tapText(s.web, 'Recalculate')
  await s.web.web.waitFor(
    (was: string) =>
      /\/scheduler\/previews\/[^/]+$/.test(location.pathname) &&
      !location.pathname.endsWith(was),
    { timeout: 240_000 },
    encodeURIComponent(built.id)
  )
  const again = await preview(s, await openedPreview(s.web))
  await pageHolds(s.web, 'Schedule preview')
  await s.web.m.waitForAnimationToEnd()
  const [placed] = again.options
  const same = ({ game }: GameOver): boolean =>
    placed.games.some(
      each =>
        each.homeTeamId === game.homeTeamId &&
        each.awayTeamId === game.awayTeamId &&
        each.startAt === game.startAt
    )
  expect(same(over), 'the added game kept').equals(true)
  expect(placed.practices).length(built.options[0].practices!.length)
  expect(
    meetings(
      placed.practices!.map(bookedPractice),
      placed.games.map(bookedGame)
    )
  ).deep.equals([])
  const gamesOf = (shown: SchedulePreview, team: string): number =>
    shown.options[0].fairness.find(({ teamId }) => teamId === team)!
      .regularGames
  const home = over.game.homeTeamId
  expect(gamesOf(again, home)).equals(gamesOf(built, home) + 1)
  await turnTo(s, 'Fairness')
  await labelStarts(s, `${nameOf(home)}: ${gamesOf(again, home)} games`)
  await turnTo(s, 'All Events')

  const later = gameOver(again, 0, majors, 'sameDay')
  await fillGame(s, again, later)
  expect(await warningOf(s)).includes(
    `${nameOf(later.practice.teamId)} already practice that day, `
  )
  await s.web.m.takeScreenshot(ctx.artifact('same-day-warning.png'))
  await tapText(s.web, 'Add this game')
  await pageHolds(s.web, ADDED)
  await s.web.m.waitForAnimationToEnd()
  await publish(s)
  await ctx.checkpoint('published', {
    expect: [{ text: 'Published schedule' }],
    readBack: async () => {
      const teams = [majors, minors].flatMap(id => teamsOf(built, id))
      const booked = await calendar(ctx, teams)
      expect(booked.games).length(placed.games.length + 1)
      for (const { game } of [over, later])
        expect(
          booked.games.some(
            ({ teamIds, start }) =>
              start === Date.parse(game.startAt) &&
              teamIds.includes(game.homeTeamId)
          )
        ).equals(true)
      const kept = placed
        .practices!.filter(({ key }) => key !== later.practice.key)
        .map(({ teamId, startAt }) => `${teamId} ${Date.parse(startAt)}`)
      expect(
        booked.practices.map(({ teamIds, start }) => `${teamIds[0]} ${start}`)
      ).to.have.members(kept)
    }
  })
}

/** Waits for an element whose label starts with `text`. */
async function labelStarts(s: Session, text: string): Promise<void> {
  await s.web.web.waitFor(
    (wanted: string) =>
      Array.from(document.querySelectorAll('[aria-label]')).some(node =>
        String(node.getAttribute('aria-label')).startsWith(wanted)
      ),
    { timeout: 15_000 },
    text
  )
}

async function cancelAndStale(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const divisions = divisionsOf(world, ['westside'])
  await keepPractices(ctx, divisions)
  await openScheduler(s, world)
  const built = await build(s)
  const teams = divisions.flatMap(id => teamsOf(built, id))

  await openScheduler(s, world)
  await practiceStep(s, 'waits')
  await waitForBuild(s)
  await tapText(s.web, 'Build Schedule')
  await pageHolds(s.web, 'Placing practices', 240_000)
  await tapLast(s.web, '[role="button"]', 'Cancel')
  await waitForBuild(s)
  await pageHolds(s.web, 'Show previous schedule preview')
  expect(await calendar(ctx, teams)).deep.equals({ games: [], practices: [] })
  expect((await preview(s, built.id)).status).equals('open')
  await s.web.m.waitForAnimationToEnd()
  await tapText(s.web, 'Show previous schedule preview')
  expect(await openedPreview(s.web)).equals(built.id)
  await pageHolds(s.web, 'Schedule preview')

  // Booked since: another event of a team, over one of its practices.
  const [practice] = built.options[0].practices!
  await api(s.web, 'POST', '/events', {
    teamId: practice.teamId,
    eventType: 'other',
    title: 'Team pictures',
    startAt: practice.startAt,
    timezone: 'America/New_York',
    venue: null,
    status: 'scheduled',
    idempotencyKey: `booked-since-${world.nonce}`
  })
  const REFUSED =
    'Something changed since this preview was built. Build it again.'
  await toPageEnd(s.web)
  await tapText(s.web, 'Publish this option')
  await pageHolds(s.web, REFUSED, 60_000)
  await ctx.checkpoint('refused', {
    expect: [{ text: 'Schedule preview' }],
    readBack: async () => {
      const after = await calendar(ctx, teams)
      expect(after).deep.equals({ games: [], practices: [] })
      expect((await preview(s, built.id)).status).equals('open')
      proof(ctx, 'publish-both.log', [
        '$ e2e run build-together#cancel-and-stale',
        'canceled during the practices: the earlier preview is open, 0 games and 0 practices on the calendar',
        `published after another booking: ${REFUSED}`,
        `after the refusal: ${after.games.length} games, ${after.practices.length} practices on the calendar`
      ])
    }
  })
}

async function tabsMotion(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const s = await signedIn(ctx, DESKTOP)
  const divisions = divisionsOf(world, ['westside'])
  await keepPractices(ctx, divisions)
  await openScheduler(s, world)
  const { id } = await build(s)
  const built = await preview(s, id)
  const names = built.teams.map(team => team.name)
  // Three options, with seven shortfalls, two others, and none, whatever the
  // solver found.
  const from = new Date(built.options[0].games[0].startAt)
    .toISOString()
    .slice(0, 10)
  const missing = built.divisions.flatMap(division =>
    division.participants.map(teamId => ({
      divisionId: division.id,
      teamId,
      weekOf: from,
      part: 'weekdays',
      wanted: 1,
      placed: 0,
      cause: 'noFieldTime'
    }))
  )
  const shortfalls = [missing.slice(0, 7), missing.slice(7, 9), []]
  const [row] = await sqlRows(
    ctx,
    'select options, practices from schedule_previews where id = $1',
    [id]
  )
  const options = row.options as Array<Record<string, unknown>>
  const practices = row.practices as { options: Array<Record<string, unknown>> }
  await sqlRows(
    ctx,
    'update schedule_previews set options = $2, practices = $3 where id = $1',
    [
      id,
      JSON.stringify(
        shortfalls.map(() => ({ ...options[0], unmet: [], reasons: [] }))
      ),
      JSON.stringify({
        ...practices,
        options: shortfalls.map(list => ({
          ...practices.options[0],
          shortfalls: list
        }))
      })
    ]
  )
  await visit(
    s,
    `/groups/league/${encodeURIComponent(built.leagueId)}/scheduler/previews/${encodeURIComponent(id)}`
  )
  await pageHolds(s.web, 'Option 3', 30_000)
  await behindLoaded(s)
  const short = async (count: number): Promise<void> => {
    await s.web.web.waitFor(
      (css: string, wanted: number) =>
        document.querySelectorAll(css).length === wanted,
      { timeout: 15_000 },
      SHORT,
      count
    )
  }
  await filmed(s, 'tabs-motion.mp4', async () => {
    await short(5)
    await pageHolds(s.web, 'Show all 7 shortfalls')
    await tapText(s.web, 'Option 2')
    await short(2)
    await tapText(s.web, 'Option 3')
    await short(0)
    expect(await countOf(s, '[data-testid="preview-unmet"]')).equals(0)
    await tapText(s.web, 'Option 1 · Recommended')
    await short(5)
    for (const [tab, shown] of [
      ['Games', { games: true, practices: false }],
      ['Practices', { games: false, practices: true }],
      ['Fairness', { games: false, practices: false }],
      ['All Events', { games: true, practices: true }]
    ] as const) {
      await turnTo(s, tab)
      await boxesShown(s, shown)
    }
  })
  // Each tab's pills name what its events have, and its filter holds.
  await tapText(s.web, 'Majors')
  await s.web.m.waitForAnimationToEnd()
  const pills = async (label: string): Promise<string[]> =>
    await s.web.web.evaluate(
      (wanted: string) =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            `[aria-label="${wanted}"] [role="tab"], [aria-label="${wanted}"] [role="radio"], [aria-label="${wanted}"] [role="button"]`
          )
        ).map(node => node.innerText.trim()),
      label
    )
  const teams = teamsOf(built, divisions[0]).map(
    team => built.teams.find(each => each.id === team)!.name
  )
  expect(await pills('Teams')).have.members(['All teams', ...teams])
  expect(names).include.members(teams)
  await tapText(s.web, teams[0])
  await s.web.m.waitForAnimationToEnd()
  await turnTo(s, 'Games')
  await boxesShown(s, { games: true, practices: false })
  await turnTo(s, 'Practices')
  await boxesShown(s, { games: false, practices: true })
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
  await tapText(wide.web, 'Build Schedule')
  const built = await preview(wide, await openedPreview(wide.web, 240_000))
  const divisionIds = LEAGUES.map(key => divisionOf(world, key, 'Majors'))
  const playing = (id: string): string[] => teamsOf(built, id)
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
  const last = playing(divisionIds.at(-1)!).at(-1)!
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
  expect(homes).deep.equals(divisionIds.flatMap(playing).map(nameOf))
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
  expect(visitors).length(homes.length - playing(game.divisionId).length)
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
    LEAGUES[divisionIds.findIndex(id => playing(id).includes(game.awayTeamId))]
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

  await toPageEnd(web)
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
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/screens/schedulePreviewCalendar.ts',
    'src/app/scheduling/buildLog.ts',
    'src/app/scheduling/practiceWords.ts',
    'src/common/practiceScheduler/planned.ts',
    'src/app/components/ChoiceScene.tsx',
    'src/server/autoScheduler/previews.ts',
    'src/server/autoScheduler/publish.ts',
    'src/server/autoScheduler/practiceView.ts'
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
  minutes: 30,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'games-and-practices': gamesAndPractices,
    'replace-and-work-around': replaceAndWorkAround,
    'short-and-broken': shortAndBroken,
    'practice-limit': practiceLimit,
    'practices-only': practicesOnly,
    'game-over-practice': gameOverPractice,
    'cancel-and-stale': cancelAndStale,
    'tabs-motion': tabsMotion,
    'add-to-group': addToGroup
  }
})
