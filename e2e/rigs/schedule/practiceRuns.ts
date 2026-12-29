import { expect } from 'chai'

import type { ScheduleSettings } from '../../../src/common/divisionScheduling'
import type { PracticePreview } from '../../../src/common/practicePreviews'
import type {
  ClearCounts,
  ClearSelection
} from '../../../src/common/scheduleClearing'
import { practiceCalendar } from '../../../src/server/dev/fixtures/practiceCalendar'
import type { HarnessContext, WebSession } from '../../core/spec'
import {
  api,
  labelCss,
  openedPreview,
  openStageWeb,
  pageHolds,
  stagePaths,
  type StageWeb,
  tapLabel,
  tapText
} from './divisionStages'
import { calendarTo, DESKTOP, readerOf, tapUncovered } from './schedulerSteps'

/**
 * Browser build actions and signed-in read-backs shared by the practices and
 * send scenarios. The browser opens at `size`: a screenshot is taken at the
 * size it opened with, whatever a later resize says. A scenario that parses an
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
export async function buildAndPublishGames(
  world: Awaited<ReturnType<typeof openPracticeWorld>>
): Promise<string> {
  const { web, ids, visit, on } = world
  const settingsPath = '/divisions/' + ids.division + '/schedule-settings'
  const read = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    settingsPath
  )
  const hours = Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    start: '08:00',
    end: '18:00'
  }))
  const windows = [{ from: on('2027-03-01'), until: on('2027-04-11'), hours }]
  await api(web, 'PUT', '/venues/' + ids.venue + '/fields/' + ids.field, {
    windows
  })
  await api(web, 'PUT', settingsPath, {
    ...read.settings,
    fieldIds: [ids.field],
    regularGames: 2,
    exhibitionGames: 0,
    gameMinutes: 60,
    bufferMinutes: 15,
    startsOn: on('2027-03-01'),
    endsOn: on('2027-04-11'),
    windows
  })
  await selectDivisions(world, [ids.division])
  await visit(stagePaths(ids).scheduler)
  await tapText(web, 'Build schedule')
  await tapText(web, 'Work around them')
  const id = await openedPreview(web)
  await tapText(web, 'Publish this option')
  await pageHolds(web, 'games scheduled')
  return id
}
export async function buildPracticeRun(
  world: StageWeb
): Promise<PracticePreview> {
  const { web, ids, visit } = world
  await visit(stagePaths(ids).scheduler)
  await tapText(web, 'Build practices')
  await web.web.waitFor(
    () => location.pathname.includes('/practice-previews/'),
    { timeout: 120000 }
  )
  const id = await web.web.evaluate(() =>
    decodeURIComponent(
      location.pathname.slice(location.pathname.lastIndexOf('/') + 1)
    )
  )
  const value = await api<PracticePreview>(
    web,
    'GET',
    '/practice-previews/' + id
  )
  expect(value.status).equals('open')
  return value
}
export async function publishPracticeRun(
  web: WebSession,
  id: string
): Promise<{ path: string; status: number; body: PracticePreview }> {
  const path = '/practice-previews/' + id + '/publications'
  const since = await web.network.mark()
  await tapText(web, 'Publish practices')
  const received = await web.network.waitForResponse(
    {
      url: '/api/v1' + path,
      method: 'POST',
      where: request => new URL(request.url).pathname === '/api/v1' + path
    },
    { since, timeout: 60000, need: 'body' }
  )
  expect(received.response.status).equals(200)
  const body = web.network.json(received) as PracticePreview
  expect(body).deep.includes({ id, status: 'published' })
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
