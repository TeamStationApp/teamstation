import { expect } from 'chai'

import type { PracticePreview } from '../../../src/common/practicePreviews'
import type { ScheduleSettings } from '../../../src/common/seasonScheduling'
import { practiceCalendar } from '../../../src/server/dev/fixtures/practiceCalendar'
import type { HarnessContext, WebSession } from '../../core/spec'
import { DESKTOP } from './schedulerSteps'
import {
  api,
  openedPreview,
  openStageWeb,
  pageHolds,
  stagePaths,
  type StageWeb,
  tapText
} from './seasonStages'

/** Browser build actions and signed-in read-backs shared by the practices and send scenarios. */
export async function openPracticeWorld(
  ctx: HarnessContext
): Promise<StageWeb & { on: (date: string) => string }> {
  const world = await openStageWeb(ctx, 'practice', {
    size: DESKTOP,
    emulation: { observeNetwork: true }
  })
  await world.web.resize(DESKTOP)
  const start = world.manifest.practiceStartsOn
  if (start == null) throw new Error('The practice fixture has no calendar')
  return { ...world, on: practiceCalendar(start) }
}
export async function selectSeasons(
  world: StageWeb,
  ids: string[]
): Promise<void> {
  await api(
    world.web,
    'PUT',
    '/leagues/' + world.ids.league + '/schedule-setup',
    { seasonIds: ids, fieldIds: [world.ids.field] }
  )
}
export async function buildAndPublishGames(
  world: Awaited<ReturnType<typeof openPracticeWorld>>
): Promise<string> {
  const { web, ids, visit, on } = world
  const settingsPath = '/seasons/' + ids.season + '/schedule-settings'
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
  await selectSeasons(world, [ids.season])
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
  await web.page.waitForFunction(
    () => location.pathname.includes('/practice-previews/'),
    { timeout: 120000 }
  )
  const id = await web.page.evaluate(() =>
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
  const response = web.page.waitForResponse(
    r =>
      new URL(r.url()).pathname === '/api/v1' + path &&
      r.request().method() === 'POST',
    { timeout: 60000 }
  )
  await tapText(web, 'Publish practices')
  const received = await response
  expect(received.status()).equals(200)
  const body = (await received.json()) as PracticePreview
  expect(body).deep.includes({ id, status: 'published' })
  return {
    path: new URL(received.url()).pathname,
    status: received.status(),
    body
  }
}
