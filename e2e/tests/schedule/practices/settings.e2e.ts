import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import type { PracticePreview } from '../../../../src/common/practicePreviews'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { VenueDetail } from '../../../../src/common/venues'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  filmed,
  motion,
  motionClean,
  type Session
} from '../../../rigs/motionSession'
import {
  api,
  labelCss,
  labelled,
  must,
  openPractices,
  openStageWeb,
  pageHolds,
  PHONE,
  sqlRows,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  buildPracticeRun,
  openPracticeWorld,
  publishPracticeRun,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import {
  atRest,
  calendarOpen,
  calendarTo,
  DESKTOP,
  element,
  gone,
  scrollTo,
  setDay,
  tapUncovered,
  toPageEnd,
  weekKey,
  weekSaved
} from '../../../rigs/schedule/schedulerSteps'

async function date(web: WebSession, day: string): Promise<void> {
  await calendarOpen(web.page)
  const first = await web.page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]'))
      .map(el => String(el.getAttribute('aria-label')))
      .find(s => /^\d{4}-\d{2}-\d{2}$/.test(s))
  )
  await calendarTo(web.m, web.page, day, first != null && day < first)
  await tapLabel(web, day)
}
async function range(
  web: WebSession,
  from: string,
  until: string
): Promise<void> {
  await date(web, from)
  await date(web, until)
  await tapText(web, 'Use this range')
  // The closed calendar gives its focus back, which can scroll the page.
  await gone(web.page, 'Use this range')
}
const blockCss = (n: number): string => `[data-testid="practice-block-${n}"]`
/** The section's header, as the page shows it. */
const PRACTICE_BLACKOUTS = 'Step 3: Blackout dates'
async function setHours(
  web: WebSession,
  n: number,
  weekday: string,
  start: string,
  end: string
): Promise<void> {
  // Each window's week carries one label, so its day button names it.
  const button = `${blockCss(n)} [data-testid="week-day-${weekKey(weekday)}"]`
  await web.page.waitForSelector(button, { timeout: 15000 })
  const named = await web.page.evaluate(
    (css: string) =>
      String(document.querySelector(css)!.getAttribute('aria-label')),
    button
  )
  const list = named.slice(0, named.length - `: ${weekday}`.length)
  await setDay(web.m, web.page, list, weekday, start, end, blockCss(n))
}
async function getBlock(
  web: WebSession,
  n: number,
  control: string
): Promise<void> {
  await tapUncovered(web.m, blockCss(n) + ' ' + labelCss(control))
}
async function blocksAndBlackouts(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup', {
    size: DESKTOP
  })
  await web.resize(DESKTOP)
  const paths = stagePaths(ids)
  const fieldId = must(ids.field, 'field')
  const venueId = must(ids.venue, 'venue')
  const venue = await api<VenueDetail>(
    web,
    'POST',
    '/venues/' + venueId + '/fields',
    { name: 'Practice area', sizes: [] }
  )
  const other = must(
    venue.fields.find(field => field.name === 'Practice area')?.id,
    'practice field'
  )
  const path = '/divisions/' + ids.division + '/practice-settings'
  const gamePath = '/divisions/' + ids.division + '/schedule-settings'
  const game = await api<{ settings: ScheduleSettings }>(web, 'GET', gamePath)
  await api(web, 'PUT', gamePath, {
    ...game.settings,
    timedBlackouts: [{ date: '2027-04-14', start: '16:00', end: '17:30' }]
  })
  await visit(paths.division(ids.division))
  await pageHolds(web, 'Schedule practices')
  await pageHolds(web, 'Apr 14, 4:00 PM – 5:30 PM')
  await web.m.scrollUntilVisible({
    element: { text: 'Apr 14, 4:00 PM – 5:30 PM' },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('division-constraints-after.png'))
  await openPractices(web)
  await tapLabel(web, `${names.park}/Field 1`)
  await tapLabel(web, `${names.park}/Practice area`)
  await tapText(web, 'Add date window')
  await range(web, '2027-02-02', '2027-03-06')
  await pageHolds(web, 'Feb 2, 2027 – Mar 6, 2027')
  await web.resize({ width: 844, height: 390 })
  await tapLabel(web, 'Practice length')
  await tapText(web, '30 minutes')
  await tapLabel(web, 'Practice length')
  await tapText(web, '240 minutes')
  await tapLabel(web, 'Practice length')
  await tapText(web, 'Cancel')
  expect(
    (await api<PracticeSettings>(web, 'GET', path)).blocks[0].practiceMinutes
  ).equals(240)
  await web.resize(DESKTOP)
  await tapLabel(web, 'Practice length')
  await tapText(web, '120 minutes')
  await tapLabel(web, 'Practice length')
  await tapText(web, '90 minutes')
  // The sheet gives its focus back once it has gone, from a field tapped before.
  await gone(web.page, 'Cancel')
  // A window starts with every day on, all day.
  const sunday = `${blockCss(1)} [data-testid="week-day-sun"]`
  await element(web.page, `${sunday}[aria-checked="true"]`)
  await atRest(web.page, sunday)
  await tapUncovered(web.m, sunday)
  await element(web.page, `${sunday}[aria-checked="false"]`)
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])
    await setHours(web, 1, day, '16:00', '19:00')
  await setHours(web, 1, 'Saturday', '08:00', '13:00')
  // Adjust the two steppers through their presented values.
  await setCount(web, 1, 'Weekday practices per week', 2)
  await setCount(web, 1, 'Weekend practices per week', 1)
  await tapText(web, 'Add date window')
  await range(web, '2027-03-07', '2027-05-15')
  await pageHolds(web, 'Mar 7, 2027 – May 15, 2027')
  await setCount(web, 2, 'Weekday practices per week', 1)
  await setCount(web, 2, 'Weekend practices per week', 0)
  // The division's one list of practice blackouts, after its windows.
  await pageHolds(web, PRACTICE_BLACKOUTS)
  await tapText(web, 'Add blackout dates')
  await range(web, '2027-03-30', '2027-04-03')
  await tapText(web, 'Add blackout dates')
  await tapLabel(web, 'All day')
  await date(web, '2027-04-14')
  await tapLabel(web, '2027-04-14')
  await tapLabel(web, 'Blackout start time')
  await tapText(web, '4:00 PM')
  await tapLabel(web, 'Blackout end time')
  await tapText(web, '5:30 PM')
  await tapText(web, 'Use this range')
  await gone(web.page, 'Use this range')
  await pageHolds(web, 'Apr 14, 4:00 PM – 5:30 PM')
  await tapUncovered(web.m, `${blockCss(2)} [aria-label^="Dates of "]`)
  await range(web, '2027-03-06', '2027-05-15')
  await pageHolds(web, 'Practice date windows can’t overlap')
  await web.page.reload({ waitUntil: 'domcontentloaded' })
  await pageHolds(web, 'Apr 14, 4:00 PM – 5:30 PM')
  await ctx.checkpoint('practice-blocks-survive-reload', {
    readBack: async () => {
      const saved = await api<PracticeSettings>(web, 'GET', path)
      expect(saved.fieldIds).to.have.members([fieldId, other])
      expect(saved.blocks).length(2)
      for (const block of saved.blocks)
        expect(block).deep.includes({
          practiceMinutes: 90,
          sameSlot: true,
          shareTeams: 0
        })
      expect(saved.blocks[0]).deep.includes({
        from: '2027-02-02',
        until: '2027-03-06',
        weekdayPractices: 2,
        weekendPractices: 1
      })
      expect(saved.blocks[0].hours).deep.equals([
        ...Array.from({ length: 5 }, (_, i) => ({
          weekday: i + 1,
          start: '16:00',
          end: '19:00'
        })),
        { weekday: 6, start: '08:00', end: '13:00' }
      ])
      expect(saved.blocks[1]).deep.includes({
        from: '2027-03-07',
        until: '2027-05-15',
        weekdayPractices: 1,
        weekendPractices: 0
      })
      expect(saved.blocks[1]).not.to.have.any.keys(
        'blackouts',
        'timedBlackouts'
      )
      expect(saved.blackouts).deep.equals([
        '2027-03-30',
        '2027-03-31',
        '2027-04-01',
        '2027-04-02',
        '2027-04-03'
      ])
      expect(saved.timedBlackouts).deep.equals([
        { date: '2027-04-14', start: '16:00', end: '17:30' }
      ])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('division-practices.png'))
  // The page's foot at the desktop size: its last card and the space below.
  await toPageEnd(web)
  await ctx.checkpoint('practices-page-end', {
    expect: [{ text: 'Add date window', timeout: 20000 }]
  })
  await web.m.takeScreenshot(ctx.artifact('practices-page-end.png'))
}
async function setCount(
  web: WebSession,
  n: number,
  label: string,
  count: number
): Promise<void> {
  const current = await web.page.evaluate(
    ({ container, name }: { container: string; name: string }) => {
      const elements = document.querySelectorAll(container + ' [aria-label]')
      for (const element of Array.from(elements)) {
        const value = String(element.getAttribute('aria-label'))
        if (value.startsWith(name + ': '))
          return Number(value.slice(name.length + 2))
      }
      return -1
    },
    { container: blockCss(n), name: label }
  )
  expect(current).within(0, 7)
  for (let i = current; i !== count; i += i < count ? 1 : -1)
    await getBlock(web, n, (i < count ? 'Increase ' : 'Decrease ') + label)
}

/**
 * A week closed in the division's one list of practice blackouts, from the
 * `practice` stage: listed once, after both date windows and in neither, and
 * a build places no practice on its days.
 */
async function blackoutsApart(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, {
    size: { width: 1280, height: 1200 }
  })
  const { web, ids, manifest, visit, on } = world
  const division = ids.playoffs
  const path = '/divisions/' + division + '/practice-settings'
  const week = {
    hours: [1, 2, 3, 4, 5].map(weekday => ({
      weekday,
      start: '16:00',
      end: '19:00'
    })),
    weekdayPractices: 1,
    weekendPractices: 0,
    practiceMinutes: 90,
    sameSlot: true
  }
  await api(web, 'PUT', path, {
    fieldIds: [manifest.ids.practiceNorth, manifest.ids.practiceSouth],
    blocks: [
      { ...week, from: on('2027-03-01'), until: on('2027-03-28') },
      { ...week, from: on('2027-03-29'), until: on('2027-04-25') }
    ],
    // The world's closed week goes with the settings this replaces.
    blackouts: [],
    timedBlackouts: []
  })
  // Monday to Friday of the second window's third week.
  const closed = [
    '2027-04-12',
    '2027-04-13',
    '2027-04-14',
    '2027-04-15',
    '2027-04-16'
  ].map(on)
  await visit(stagePaths(ids).division(division))
  await openPractices(web)
  await web.page.waitForSelector(blockCss(2), { timeout: 15000 })
  await pageHolds(web, PRACTICE_BLACKOUTS)
  await tapText(web, 'Add blackout dates')
  await range(web, closed[0], closed[4])
  const spoken = new Intl.DateTimeFormat('en', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  })
  const label =
    'Remove blackout ' +
    [closed[0], closed[4]]
      .map(day => spoken.format(new Date(day + 'T12:00:00Z')))
      .join(' – ')
  await web.page.waitForSelector(labelCss(label), { timeout: 15000 })
  // The windows' weeks read busy until the save is answered.
  await weekSaved(web.page)
  await ctx.checkpoint('blackouts-apart', {
    readBack: async () => {
      const shown = await web.page.evaluate((last: string) => {
        const open = (node: Element): boolean =>
          node.closest('[aria-hidden="true"]') === null
        const windows = Array.from(
          document.querySelectorAll('[data-testid^="practice-block-"]')
        ).filter(open)
        const end = document.querySelector(last)
        return {
          windows: windows.map(node => String(node.textContent)),
          listed: Array.from(
            document.querySelectorAll('[aria-label^="Remove blackout "]')
          )
            .filter(open)
            .map(node => ({
              label: String(node.getAttribute('aria-label')),
              inWindow: windows.some(item => item.contains(node)),
              afterWindows:
                end !== null &&
                (end.compareDocumentPosition(node) &
                  Node.DOCUMENT_POSITION_FOLLOWING) !==
                  0
            }))
        }
      }, blockCss(2))
      expect(shown.listed).deep.equals([
        { label, inWindow: false, afterWindows: true }
      ])
      expect(shown.windows).length(2)
      for (const text of shown.windows) expect(text).not.matches(/blackout/i)
      const saved = await api<PracticeSettings>(web, 'GET', path)
      expect(saved.blackouts).deep.equals(closed)
      expect(saved.timedBlackouts).deep.equals([])
      expect(saved.blocks).length(2)
      for (const block of saved.blocks)
        expect(block).not.to.have.any.keys('blackouts', 'timedBlackouts')
    }
  })
  // The last window's card, with the blackouts under it.
  await scrollTo(web.m, { css: blockCss(2) }, 'start')
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact('practice-blackouts-after.png'))

  await selectDivisions(world, [division])
  const { id } = await buildPracticeRun(world)
  await ctx.checkpoint('blackout-shortfall', {
    readBack: async () => {
      const run = await api<PracticePreview>(
        web,
        'GET',
        '/practice-previews/' + id
      )
      const days = run.practices
        .filter(practice => practice.divisionId === division)
        .map(practice =>
          gameCalendarDay(practice.startAt, run.timezones[division])
        )
      expect(days.filter(day => closed.includes(day))).deep.equals([])
      // The second window's other weeks still have theirs.
      expect(days.some(day => day > closed[4])).equals(true)
      const short = run.shortfalls.filter(line => line.cause === 'blackout')
      expect(short.map(line => line.teamId)).to.have.members(
        Object.keys(run.teamNames)
      )
      for (const line of short)
        expect(line).includes({
          divisionId: division,
          weekOf: closed[0],
          part: 'weekdays',
          wanted: 1,
          placed: 0
        })
    }
  })
}

/** Keeps the screen as a checkpoint left it. */
async function shot(
  ctx: HarnessContext,
  web: WebSession,
  file: string
): Promise<void> {
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact(`${file}.png`))
}

/** Waits until the screen on top holds `text`. */
async function topHolds(
  web: WebSession,
  text: string,
  timeout = 15000
): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) => {
      // No `??` or `?.` in here: this runs in the page, which has no helper
      // for them.
      let root: Element = document.body
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene !== null) root = scene
      return String((root as HTMLElement).innerText).includes(wanted)
    },
    { timeout },
    text
  )
}

/**
 * Brings the top screen's element whose own text is `text`, or a step header
 * `Step <n>: <text>`, to the top under the app's header, as the rig's
 * `scrollTo(…, 'start')` does, but only on the screen on top: a screen pushed
 * over another keeps the one beneath mounted, with texts of its own.
 */
async function toTop(web: WebSession, text: string): Promise<void> {
  const found = await web.page.evaluate((wanted: string) => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    // The deepest element of any tag whose text is the wanted text: a title
    // may be a heading, and its text may sit in nested elements.
    const matches = [...root.querySelectorAll('*')].filter(item => {
      const own = String(item.textContent)
      return own === wanted || own.replace(/^Step \d+: /, '') === wanted
    })
    if (matches.length === 0) return false
    const node = matches[matches.length - 1]
    node.scrollIntoView({ block: 'start' })
    let scroller = node.parentElement
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight)
      scroller = scroller.parentElement
    if (scroller !== null) scroller.scrollTop -= 72
    else window.scrollBy(0, -72)
    return true
  }, text)
  if (!found) throw new Error(`Nothing reads ${text} on the screen on top`)
  await web.m.waitForAnimationToEnd()
}

const SHARE = 'Number of other teams to share practice time and field'
const SAME_DAY = 'Prefer same day each week'

/** Whether the control with this label is disabled. */
async function disabled(web: WebSession, label: string): Promise<boolean> {
  return await web.page.evaluate((css: string) => {
    const control = document.querySelector(css)
    return control !== null && control.getAttribute('aria-disabled') === 'true'
  }, labelCss(label))
}

/** Waits until the division's saved first practice window shares with `count` teams. */
async function sharesSaved(
  web: WebSession,
  path: string,
  count: number
): Promise<void> {
  await web.page.waitForFunction(
    async ({ route, wanted }: { route: string; wanted: number }) => {
      const r = await fetch('/api/v1' + route)
      return r.ok && (await r.json()).blocks[0].shareTeams === wanted
    },
    { timeout: 15000 },
    { route: path, wanted: count }
  )
}

/**
 * The division's Step 4 opens the practices screen titled Schedule Practices,
 * each of whose date windows steps how many other teams share a slot, under
 * the same day switch, from 0 to 4; each press is saved.
 */
async function titleAndOrder(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup')
  const path = '/divisions/' + ids.division + '/practice-settings'
  await api(web, 'PUT', path, {
    fieldIds: [],
    blocks: [
      {
        from: '2027-03-01',
        until: '2027-03-31',
        hours: [],
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 90,
        sameSlot: true,
        shareTeams: 0
      }
    ]
  })
  await visit(stagePaths(ids).division(ids.division))
  await pageHolds(web, 'Schedule practices')
  await openPractices(web)
  await topHolds(web, 'Preferred practice times')
  await labelled(web, SAME_DAY)
  await ctx.checkpoint('practices-title', {
    readBack: async () => {
      await topHolds(web, 'Schedule Practices')
      await labelled(web, 'Prefer same night each week', false)
      await labelled(web, `${SHARE}: 0`)
      expect(await disabled(web, `Decrease ${SHARE}`)).equals(true)
      expect(await disabled(web, `Increase ${SHARE}`)).equals(false)
      // The stepper comes straight after the switch: nothing labelled
      // stands between them.
      const between = await web.page.evaluate(
        ({ after, share }: { after: string; share: string }) => {
          let root: Element = document.body
          const scene = document.querySelector('[data-scene-role="top"]')
          if (scene !== null) root = scene
          const labels = [...root.querySelectorAll('[aria-label]')].map(node =>
            String(node.getAttribute('aria-label'))
          )
          const from = labels.lastIndexOf(after)
          const to = labels.indexOf('Decrease ' + share)
          if (from < 0 || to < from) return null
          return labels
            .slice(from + 1, to)
            .filter(label => label !== after && !label.startsWith(share))
        },
        { after: SAME_DAY, share: SHARE }
      )
      expect(between).deep.equals([])
    }
  })
  await toTop(web, 'Date windows')
  await shot(ctx, web, 'practices-after')
  await tapLabel(web, `Increase ${SHARE}`)
  await sharesSaved(web, path, 1)
  await labelled(web, `${SHARE}: 1`)
  expect(await disabled(web, `Decrease ${SHARE}`)).equals(false)
  for (const count of [2, 3, 4]) {
    await tapLabel(web, `Increase ${SHARE}`)
    await sharesSaved(web, path, count)
  }
  await labelled(web, `${SHARE}: 4`)
  expect(await disabled(web, `Increase ${SHARE}`)).equals(true)
  // Back to none, as the world had it.
  for (const count of [3, 2, 1, 0]) {
    await tapLabel(web, `Decrease ${SHARE}`)
    await sharesSaved(web, path, count)
  }
  await labelled(web, `${SHARE}: 0`)
}

/**
 * The Playoffs division's three teams over one slot that holds two: the
 * preview names each sharing team's partner, publishing books both at one
 * field and time, Step 4 says how many teams a slot holds, and each team's
 * summary on Send names the team it shares with.
 */
async function shareTeams(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx, { size: PHONE })
  const { web, ids, manifest, names, on, visit } = world
  const division = ids.playoffs
  await selectDivisions(world, [division])
  await api(web, 'PUT', '/divisions/' + division + '/practice-settings', {
    fieldIds: [must(manifest.ids.practiceNorth, 'practiceNorth')],
    blocks: [
      {
        from: on('2027-03-01'),
        until: on('2027-03-07'),
        hours: [{ weekday: 1, start: '16:00', end: '17:30' }],
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 90,
        sameSlot: true,
        shareTeams: 1
      }
    ],
    blackouts: [],
    timedBlackouts: []
  })
  const preview = await buildPracticeRun(world)
  const log: string[] = ['$ build']
  const name = (team: string): string =>
    must(preview.teamNames[team], 'the name of ' + team)
  expect(preview.practices).length(2)
  const [first, second] = preview.practices
  expect([second.fieldId, second.startAt, second.endAt]).deep.equals([
    first.fieldId,
    first.startAt,
    first.endAt
  ])
  const sharing = [first.teamId, second.teamId]
  const left = Object.keys(preview.teamNames).filter(
    team => !sharing.includes(team)
  )
  expect(left).length(1)
  expect(preview.shortfalls.map(line => [line.teamId, line.cause])).deep.equals(
    [[left[0], 'noFieldTime']]
  )
  for (const p of preview.practices)
    log.push(`${name(p.teamId)}: ${p.startAt} – ${p.endAt} on ${p.fieldId}`)
  log.push(`${name(left[0])}: short of field time`)
  await topHolds(web, name(first.teamId))
  const partners = async (): Promise<string[]> =>
    await web.page.evaluate(() => {
      let root: Element = document.body
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene !== null) root = scene
      // The deepest elements whose text names a shared slot: each row's
      // subtitle.
      return [...root.querySelectorAll('*')]
        .filter(
          node =>
            String(node.textContent).includes(' · Shared with ') &&
            [...node.children].every(
              child => !String(child.textContent).includes(' · Shared with ')
            )
        )
        .map(node => {
          const text = String(node.textContent)
          return text.slice(text.indexOf(' · Shared with ') + 15)
        })
    })
  await ctx.checkpoint('practice-preview-shared', {
    readBack: async () => {
      expect((await partners()).sort()).deep.equals(sharing.map(name).sort())
    }
  })
  await shot(ctx, web, 'practice-preview-shared')

  const publication = await publishPracticeRun(web, preview.id)
  log.push('$ POST ' + publication.path, 'HTTP ' + publication.status)
  const booked: Array<[string, string | null, string | null, string | null]> =
    []
  for (const team of sharing) {
    const events = await api<
      Array<{
        eventType?: string
        startAt: string | null
        endAt?: string | null
        venue: string | null
      }>
    >(web, 'GET', '/teams/' + team + '/games')
    const practices = events.filter(event => event.eventType === 'practice')
    expect(practices, name(team)).length(1)
    const [practice] = practices
    booked.push([
      team,
      practice.startAt,
      practice.endAt ?? null,
      practice.venue
    ])
    log.push(
      `$ GET /api/v1/teams/${team}/games`,
      `${name(team)}: practice ${String(practice.startAt)} – ${String(practice.endAt)} at ${String(practice.venue)}`
    )
  }
  expect(booked[1].slice(1)).deep.equals(booked[0].slice(1))
  expect(Date.parse(String(booked[0][1]))).equals(Date.parse(first.startAt))
  const fields = await sqlRows(
    ctx,
    'select distinct field_id from team_events where practice_preview_id=$1',
    [preview.id]
  )
  expect(fields).deep.equals([{ field_id: first.fieldId }])

  await visit(stagePaths(ids).division(division))
  const practicesStep = async (): Promise<string> =>
    await web.page.evaluate(() => {
      const row = document.querySelector(
        '[role="button"][aria-label^="Schedule practices"]'
      )
      return row === null ? '' : String(row.getAttribute('aria-label'))
    })
  await web.page.waitForFunction(
    () => {
      const row = document.querySelector(
        '[role="button"][aria-label^="Schedule practices"]'
      )
      return (
        row !== null &&
        String(row.getAttribute('aria-label')).includes('teams per slot')
      )
    },
    { timeout: 15000 }
  )
  await ctx.checkpoint('division-practices-step', {
    readBack: async () => {
      expect(await practicesStep()).matches(
        /^Schedule practices, 1 date window\n[A-Z][a-z]+ \d+ – [A-Z][a-z]+ \d+: 90 minutes, 2 teams per slot$/
      )
    }
  })
  await toTop(web, 'Schedule practices')
  await shot(ctx, web, 'division-practices-step-after')

  // Send for the Playoffs division alone.
  await visit(stagePaths(ids).scheduler)
  await tapText(web, 'Send notifications…')
  for (const [label, wanted] of [
    [names.playoffs, true],
    [names.regular, false]
  ] as Array<[string, boolean]>) {
    const selector = '[data-testid="schedule-send-sheet"] ' + labelCss(label)
    const checked = await web.page.evaluate((css: string) => {
      const box = document.querySelector(css)
      return box === null ? null : box.getAttribute('aria-checked')
    }, selector)
    if (checked === null && !wanted) continue
    expect(checked, label).oneOf(['true', 'false'])
    if ((checked === 'true') !== wanted) await tapUncovered(web.m, selector)
  }
  const endpoint = '/api/v1/leagues/' + ids.league + '/schedule-sends'
  const sent = web.page.waitForResponse(
    r =>
      new URL(r.url()).pathname === endpoint && r.request().method() === 'POST',
    { timeout: 30000 }
  )
  await tapLabel(web, 'Send divisional notifications')
  expect((await sent).status()).equals(200)
  log.push('$ POST ' + endpoint, 'HTTP 200')
  const notices = await sqlRows(
    ctx,
    "select metadata->>'teamId' as team, metadata->>'description' as description from notification_events where source_type='schedulePublished' and metadata->>'teamId'=any($1::text[])",
    [[...sharing, ...left]]
  )
  const lines = new Map(
    notices.map(row => [
      String(row.team),
      String(row.description)
        .split('\n')
        .find(line => line.startsWith(names.playoffs + ': '))
    ])
  )
  for (const team of [...sharing, ...left]) {
    const line = must(lines.get(team), 'the summary of ' + name(team))
    log.push(`${name(team)}: ${line}`)
    const partner = sharing.find(other => other !== team)
    if (left.includes(team)) expect(line).not.includes('shared with')
    else
      expect(line).includes(
        `1 practice (shared with ${name(must(partner, 'partner'))})`
      )
  }
  writeFileSync(ctx.artifact('shared-practices.log'), log.join('\n') + '\n')
}

/**
 * What a window's card uncovers or covers within one frame as its edge goes
 * by, as `e2e/motion/dateEditorRows.ts` leaves out of its checks of the card:
 * a row of its week's hours, and its week's end fields and blocks.
 */
const WEEK_EDGE = [/^\d+[ap]$/, /^week-(end|block)-/]

/**
 * Taps a switch and checks that its thumb is drawn on its way between its two
 * ends: the thumb has no name for `checkMotion` to sample it by. While the
 * page is filmed the tap is made and not judged, as `motion` does it: filming
 * leaves the page too few frames to tell.
 */
async function thumbTravels(
  s: Session,
  web: WebSession,
  css: string
): Promise<void> {
  await web.page.evaluate((selector: string) => {
    const thumb = document.querySelector(selector)!.previousElementSibling!
    const seen: number[] = []
    Object.assign(window, { __thumb: seen })
    const until = performance.now() + 5000
    const sample = (): void => {
      seen.push(thumb.getBoundingClientRect().left)
      if (performance.now() < until) requestAnimationFrame(sample)
    }
    sample()
  }, css)
  await tapUncovered(web.m, css)
  await new Promise(resolve => setTimeout(resolve, 600))
  if (s.filming === true) return
  const seen = await web.page.evaluate(
    () => (window as unknown as { __thumb: number[] }).__thumb
  )
  const [from, to] = [seen[0], seen[seen.length - 1]]
  expect(Math.abs(to - from), 'the thumb’s way').greaterThan(10)
  expect(
    seen.filter(
      x => x > Math.min(from, to) + 0.5 && x < Math.max(from, to) - 0.5
    ).length,
    'frames of the thumb on its way'
  ).greaterThan(0)
}

/** The label of a window's own control, drawn once for each window. */
const inBlock = (n: number, label: string): string =>
  `${blockCss(n)} ${labelCss(label)}`

/**
 * Each practice date window keeps its own practice length, same day and
 * sharing, and one added takes those of the window before it, from the
 * `setup` stage; a window coming and going, and its switch, move in place,
 * with motion on and with Reduce Motion.
 */
async function windowSettings(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup', {
    size: DESKTOP
  })
  const path = '/divisions/' + ids.division + '/practice-settings'
  const practices = stagePaths(ids).division(ids.division) + '/practices'
  const own = async (): Promise<unknown[][]> =>
    (await api<PracticeSettings>(web, 'GET', path)).blocks.map(block => [
      block.from,
      block.practiceMinutes,
      block.sameSlot,
      block.shareTeams
    ])
  await visit(practices)
  await topHolds(web, 'Step 4: Preferred practice times')
  await ctx.checkpoint('four-steps', {
    readBack: async () => {
      const steps = await web.page.evaluate(() => {
        // The division's own screen stays mounted beneath this one.
        let root: Element = document.body
        const scene = document.querySelector('[data-scene-role="top"]')
        if (scene !== null) root = scene
        return Array.from(root.querySelectorAll('div'))
          .filter(
            node =>
              node.children.length === 0 &&
              /^Step \d: /.test(String(node.textContent))
          )
          .map(node => String(node.textContent))
      })
      expect(steps).deep.equals([
        'Step 1: Select practice fields',
        'Step 2: Date windows',
        'Step 3: Blackout dates',
        'Step 4: Preferred practice times'
      ])
    }
  })
  await tapText(web, 'Add date window')
  await range(web, '2027-03-01', '2027-03-31')
  await web.page.waitForSelector(blockCss(1), { timeout: 15000 })
  const choose = async (n: number, minutes: number): Promise<void> => {
    await tapUncovered(web.m, inBlock(n, 'Practice length'))
    await tapText(web, `${minutes} minutes`)
    await gone(web.page, 'Cancel')
  }
  await choose(1, 120)
  await tapUncovered(web.m, inBlock(1, SAME_DAY))
  await tapUncovered(web.m, inBlock(1, `Increase ${SHARE}`))
  await tapText(web, 'Add date window')
  await range(web, '2027-04-01', '2027-04-30')
  await web.page.waitForSelector(blockCss(2), { timeout: 15000 })
  await weekSaved(web.page)
  await ctx.checkpoint('second-copies-first', {
    readBack: async () => {
      expect(await own()).deep.equals([
        ['2027-03-01', 120, false, 1],
        ['2027-04-01', 120, false, 1]
      ])
    }
  })
  await choose(2, 60)
  await tapUncovered(web.m, inBlock(2, SAME_DAY))
  await weekSaved(web.page)
  await web.page.reload({ waitUntil: 'domcontentloaded' })
  await web.page.waitForSelector(blockCss(2), { timeout: 15000 })
  await ctx.checkpoint('each-keeps-its-own', {
    readBack: async () => {
      expect(await own()).deep.equals([
        ['2027-03-01', 120, false, 1],
        ['2027-04-01', 60, true, 1]
      ])
      const shown = await web.page.evaluate(
        (blocks: string[]) =>
          blocks.map(css =>
            String(document.querySelector<HTMLElement>(css)!.innerText)
          ),
        [blockCss(1), blockCss(2)]
      )
      expect(shown[0]).includes('120 minutes')
      expect(shown[1]).includes('60 minutes')
    }
  })
  await toTop(web, 'Date windows')
  await shot(ctx, web, 'practice-window-settings')
  const { blocks } = await api<PracticeSettings>(web, 'GET', path)
  for (const reduced of [false, true]) {
    const other = await openStageWeb(ctx, 'setup', {
      size: { width: DESKTOP.width, height: 3200 },
      emulation: reduced ? { reducedMotion: true } : {}
    })
    const s: Session = { ctx, web: other.web, reduced, reports: [] }
    // A world of its own, with one window. The whole page is in the browser's
    // window: what comes and goes moves the rest, and nothing scrolls.
    await api(
      other.web,
      'PUT',
      '/divisions/' + other.ids.division + '/practice-settings',
      { fieldIds: [], blocks: blocks.slice(0, 1) }
    )
    await other.visit(
      stagePaths(other.ids).division(other.ids.division) + '/practices'
    )
    await other.web.page.waitForSelector(blockCss(1), { timeout: 15000 })
    const changes = async (): Promise<void> => {
      await tapText(other.web, 'Add date window')
      await date(other.web, '2027-05-01')
      await date(other.web, '2027-05-31')
      await motion(
        s,
        'practice window added',
        async () => {
          await tapText(other.web, 'Use this range')
          await other.web.page.waitForSelector(blockCss(2), { timeout: 15000 })
        },
        WEEK_EDGE
      )
      await weekSaved(other.web.page)
      for (let taps = 0; taps < 2; taps++)
        await thumbTravels(s, other.web, inBlock(1, SAME_DAY))
      await motion(
        s,
        'practice window removed',
        async () => {
          await tapUncovered(
            other.web.m,
            `${blockCss(2)} [aria-label^="Remove "]`
          )
          await gone(other.web.page, 'May 1, 2027 – May 31, 2027')
        },
        WEEK_EDGE
      )
      await weekSaved(other.web.page)
    }
    if (!reduced) await filmed(s, 'practice-windows.mp4', changes)
    await changes()
    motionClean(s)
  }
}

export default defineHarness({
  id: 'schedule/practices/settings',
  title:
    'Practice date windows and blackouts persist and overlapping dates are refused',
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionPracticesScreen.tsx',
    'src/app/components/FieldRowsCard.tsx',
    'src/app/components/DateWindowsEditor.tsx',
    'src/app/components/BlackoutDatesEditor.tsx',
    'src/server/scheduler/practiceSettings.ts',
    'src/common/practiceSettings.ts',
    'src/common/practiceScheduler/practiceCandidates.ts',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/PracticePreviewScreen.tsx',
    'src/common/practicePreviews.ts',
    'src/common/practiceScheduler/buildPractices.ts',
    'src/server/autoScheduler/practiceInput.ts',
    'src/server/autoScheduler/practices.ts',
    'src/server/autoScheduler/send.ts',
    'src/server/venues/occupancy.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'blocks-and-blackouts': blocksAndBlackouts,
    'blackouts-apart': blackoutsApart,
    'title-and-order': titleAndOrder,
    'share-teams': shareTeams,
    'window-settings': windowSettings
  }
})
