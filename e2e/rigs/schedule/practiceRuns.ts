import { expect } from 'chai'

import type {
  ScheduleSettings,
  ScheduleSetup
} from '../../../src/common/divisionScheduling'
import type { PracticeSettings } from '../../../src/common/practiceSettings'
import type {
  ClearCounts,
  ClearSelection
} from '../../../src/common/scheduleClearing'
import type {
  PreviewOptionPractices,
  Publication,
  SchedulePreview
} from '../../../src/common/schedulePreviews'
import { placeLabel } from '../../../src/common/venues'
import { practiceCalendar } from '../../../src/server/dev/fixtures/practiceCalendar'
import type { HarnessContext, WebSession } from '../../core/spec'
import {
  api,
  labelCss,
  must,
  openedPreview,
  openStageWeb,
  pageHolds,
  stagePaths,
  type StageWeb,
  tapLabel,
  tapText
} from './divisionStages'
import {
  calendarTo,
  DESKTOP,
  readerOf,
  tapUncovered,
  toPageEnd
} from './schedulerSteps'

/**
 * Browser build actions and signed-in read-backs shared by the practices and
 * send scenarios. The browser opens at `size`. A scenario that parses an
 * answer the page got (`publishPracticeRun`, `clearPracticeCalendar`) asks for
 * `observeNetwork: 'bodies'`.
 */
export async function openPracticeWorld(
  ctx: HarnessContext,
  {
    size = DESKTOP,
    observeNetwork = false
  }: {
    size?: { width: number; height: number }
    observeNetwork?: boolean | 'bodies'
  } = {}
): Promise<StageWeb & { on: (date: string) => string }> {
  const world = await openStageWeb(ctx, 'practice', {
    size,
    emulation: { observeNetwork }
  })
  const start = world.manifest.practiceStartsOn
  if (start == null) throw new Error('The practice fixture has no calendar')
  return { ...world, on: practiceCalendar(start) }
}
export async function selectDivisions(
  world: StageWeb,
  ids: string[]
): Promise<void> {
  await api(
    world.web,
    'PUT',
    '/leagues/' + world.ids.league + '/schedule-setup',
    { divisionIds: ids, fieldIds: [world.ids.field] }
  )
}
/** Saves some of a division's schedule settings, and leaves the rest. */
export async function saveSettings(
  web: WebSession,
  division: string,
  change: Partial<ScheduleSettings>
): Promise<void> {
  const path = `/divisions/${encodeURIComponent(division)}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    path
  )
  await api(web, 'PUT', path, { ...settings, ...change })
}

/**
 * Taps Build Schedule on the scheduler that is open, works around what is
 * already scheduled when it is asked, and answers the id of the preview that
 * opens.
 */
export async function buildFromPage(
  web: WebSession,
  timeout = 120_000
): Promise<string> {
  await pageHolds(web, 'Build Schedule', 30_000)
  await tapText(web, 'Build Schedule')
  await web.web.waitFor(
    () =>
      /\/scheduler\/previews\/[^/]+$/.test(location.pathname) ||
      String(document.body.innerText).includes('Work around them'),
    { timeout }
  )
  const asked = await web.web.evaluate(
    () => !/\/scheduler\/previews\/[^/]+$/.test(location.pathname)
  )
  if (asked) await tapText(web, 'Work around them')
  return await openedPreview(web, timeout)
}

/**
 * Builds and publishes the regular division's games alone: its practice date
 * windows are cleared for the build, and put back after it.
 */
export async function buildAndPublishGames(
  world: Awaited<ReturnType<typeof openPracticeWorld>>
): Promise<string> {
  const { web, ids, visit, on } = world
  const hours = Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    start: '08:00',
    end: '18:00'
  }))
  const windows = [{ from: on('2027-03-01'), until: on('2027-04-11'), hours }]
  await api(web, 'PUT', '/venues/' + ids.venue + '/fields/' + ids.field, {
    windows
  })
  await saveSettings(web, ids.division, {
    fieldIds: [must(ids.field, 'field')],
    regularGames: 2,
    exhibitionGames: 0,
    gameMinutes: 60,
    bufferMinutes: 15,
    startsOn: on('2027-03-01'),
    endsOn: on('2027-04-11'),
    windows
  })
  const path = '/divisions/' + ids.division + '/practice-settings'
  const practices = await api<PracticeSettings>(web, 'GET', path)
  await api(web, 'PUT', path, { ...practices, blocks: [] })
  await selectDivisions(world, [ids.division])
  await visit(stagePaths(ids).scheduler)
  const id = await buildFromPage(web)
  await toPageEnd(web)
  await tapText(web, 'Publish this option')
  await pageHolds(web, 'games scheduled')
  await api(web, 'PUT', path, practices)
  return id
}

/** The practices of a preview's first option, and the names they are told by. */
export interface PracticeRun extends Required<
  Pick<PreviewOptionPractices, 'practices' | 'shortfalls' | 'bookedOver'>
> {
  id: string
  /** Each division's time zone. */
  timezones: Record<string, string>
  /** Every team of the run's divisions. */
  teamNames: Record<string, string>
  /** Each field practices are on, as Venue/Field. */
  fieldNames: Record<string, string>
}

export function practiceRunOf(preview: SchedulePreview): PracticeRun {
  const [option] = preview.options
  if (option?.practices === undefined)
    throw new Error(`The preview ${preview.id} has no practices`)
  const playing = new Set(
    preview.divisions.flatMap(({ participants }) => participants)
  )
  return {
    id: preview.id,
    practices: option.practices,
    shortfalls: option.shortfalls ?? [],
    bookedOver: option.bookedOver ?? {},
    timezones: Object.fromEntries(
      preview.divisions.map(({ id, timezone }) => [id, timezone])
    ),
    teamNames: Object.fromEntries(
      preview.teams
        .filter(({ id }) => playing.has(id))
        .map(({ id, name }) => [id, name])
    ),
    fieldNames: Object.fromEntries(
      (preview.practiceFields ?? []).map(field => [field.id, placeLabel(field)])
    )
  }
}

/** Reads the practices of a preview from the API. */
export async function readPracticeRun(
  web: WebSession,
  id: string
): Promise<PracticeRun> {
  return practiceRunOf(
    await api<SchedulePreview>(
      web,
      'GET',
      `/schedule-previews/${encodeURIComponent(id)}`
    )
  )
}

/** Leaves the chosen divisions of a league with practices alone to build. */
export async function playNoGames(
  web: WebSession,
  league: string
): Promise<void> {
  const setup = await api<ScheduleSetup>(
    web,
    'GET',
    `/leagues/${encodeURIComponent(league)}/schedule-setup`
  )
  for (const { id, settings } of setup.divisions)
    if (setup.divisionIds.includes(id) && settings.regularGames > 0)
      await saveSettings(web, id, { regularGames: 0 })
}

/**
 * Builds the practices of the league's chosen divisions alone, around all that
 * is scheduled, and answers those of the open preview's one option.
 */
export async function buildPracticeRun(world: StageWeb): Promise<PracticeRun> {
  const { web, ids, visit } = world
  await playNoGames(web, must(ids.league, 'league'))
  await visit(stagePaths(ids).scheduler)
  const value = await api<SchedulePreview>(
    web,
    'GET',
    `/schedule-previews/${encodeURIComponent(await buildFromPage(web))}`
  )
  expect(value.status).equals('open')
  expect(value.options.flatMap(({ games }) => games)).deep.equals([])
  return practiceRunOf(value)
}

export async function publishPracticeRun(
  web: WebSession,
  id: string
): Promise<{ path: string; status: number; body: Publication }> {
  const path = '/schedule-previews/' + id + '/publications'
  const since = await web.network.mark()
  await toPageEnd(web)
  await tapText(web, 'Publish this option')
  const received = await web.network.waitForResponse(
    {
      url: '/api/v1' + path,
      method: 'POST',
      where: request => new URL(request.url).pathname === '/api/v1' + path
    },
    { since, timeout: 60000, need: 'body' }
  )
  expect(received.response.status).equals(200)
  const body = web.network.json(received) as Publication
  expect(body.preview).includes({ id, status: 'published' })
  return {
    path: received.path,
    status: received.response.status,
    body
  }
}

/** Drive both phases of the administrator's clear sheet and retain the two actual responses. */
export async function clearPracticeCalendar(
  world: StageWeb,
  choice: ClearSelection,
  beforeClear?: (counts: ClearCounts) => Promise<void>
): Promise<ClearCounts> {
  const { web, visit, ids, names } = world
  await visit(stagePaths(ids).scheduler)
  await tapText(web, 'Clear games and practices…')
  for (const [label, selected] of [
    [names.regular, choice.divisionIds.includes(ids.division)],
    [names.playoffs, choice.divisionIds.includes(ids.playoffs)],
    ['Games', choice.games],
    ['Practices', choice.practices]
  ] as Array<[string, boolean]>) {
    const selector = '[data-testid="schedule-clear-sheet"] ' + labelCss(label)
    const checked = await web.web.evaluate((s: string) => {
      const el = document.querySelector(s)
      return el === null ? null : el.getAttribute('aria-checked')
    }, selector)
    expect(checked, 'checkbox ' + label).oneOf(['true', 'false'])
    if ((checked === 'true') !== selected) await tapUncovered(web.m, selector)
  }
  await tapLabel(web, 'Clear date range')
  for (const day of [choice.from, choice.until]) {
    const first = await web.web.evaluate(() =>
      Array.from(document.querySelectorAll('[aria-label]'))
        .map(el => String(el.getAttribute('aria-label')))
        .find(s => /^\d{4}-\d{2}-\d{2}$/.test(s))
    )
    await calendarTo(
      web.m,
      readerOf(web),
      day,
      first !== undefined && day < first
    )
    await tapLabel(web, day)
  }
  await tapText(web, 'Use this range')
  const route = '/api/v1/leagues/' + ids.league + '/schedule-clearings'
  const result = async (dry: boolean, since: number): Promise<ClearCounts> => {
    const reply = await web.network.waitForResponse(
      {
        url: route,
        method: 'POST',
        where: request => {
          const url = new URL(request.url)
          return (
            url.pathname === route &&
            (url.searchParams.get('dryRun') === '1') === dry
          )
        }
      },
      { since, need: 'body' }
    )
    expect(reply.response.status).equals(200)
    return web.network.json(reply) as ClearCounts
  }
  const reviewing = await web.network.mark()
  await tapText(web, 'Review clearing')
  const counts = await result(true, reviewing)
  await pageHolds(web, 'Clear')
  if (beforeClear != null) await beforeClear(counts)
  const clearing = await web.network.mark()
  await tapLabel(web, 'Confirm clearing')
  return await result(false, clearing)
}
