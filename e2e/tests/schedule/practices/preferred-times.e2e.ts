import { expect } from 'chai'

import type { ScheduleSetup } from '../../../../src/common/divisionScheduling'
import type { PracticePreview } from '../../../../src/common/practicePreviews'
import type {
  PracticeSettings,
  TeamPreference
} from '../../../../src/common/practiceSettings'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  filmed,
  motion,
  motionClean,
  type Session,
  sessionOf
} from '../../../rigs/motionSession'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  api,
  labelCss,
  openStageWeb,
  pageHolds,
  PHONE,
  stagePaths
} from '../../../rigs/schedule/divisionStages'
import {
  DESKTOP,
  scrollTo,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

/**
 * Schedule Practices' last step, teams by weekdays: an empty cell tapped
 * prefers the day, all day; its time opens as two lines, Enter going from the
 * first to the second and then keeping it; its check box turns the time off
 * and on; a cell copies as one line, and a pasted block fills right and down,
 * turning each time on, with one notice for what is no time. Every change is
 * saved. A cell filling, a tick and the notice move in place, with motion on
 * and with Reduce Motion. A build then puts each team in its preferred times
 * where they are free, and elsewhere where a division with a higher number on
 * the field has taken them.
 */

const TUESDAY = 2
const WEDNESDAY = 3
const FRIDAY = 5
const SATURDAY = 6

const cellCss = (team: string, weekday: number): string =>
  `[data-testid="preferred-${team}-${weekday}"]`
const timeCss = (team: string, weekday: number): string =>
  `[data-testid="preferred-time-${team}-${weekday}"]`
const ENTRY = '[data-testid="preferred-times"] textarea'

interface World {
  web: WebSession
  path: string
  practices: string
  teams: Array<{ id: string; name: string }>
}

/** The Regular division's Schedule Practices, at its preferred times. */
async function openTimes(
  ctx: HarnessContext,
  size: { width: number; height: number },
  reduced = false
): Promise<World> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup', {
    size,
    emulation: reduced ? { reducedMotion: true } : {}
  })
  const setup = await api<ScheduleSetup>(
    web,
    'GET',
    `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
  )
  const { teams } = setup.divisions.find(
    division => division.id === ids.division
  )!
  const practices = `${stagePaths(ids).division(ids.division)}/practices`
  await visit(practices)
  await pageHolds(web, 'Step 4: Preferred practice times')
  await scrollTo(web.m, { css: '[data-testid="preferred-times"]' }, 'start')
  return {
    web,
    path: `/divisions/${encodeURIComponent(ids.division)}/practice-settings`,
    practices,
    teams
  }
}

/** What a cell's time reads, its two lines. */
async function timeText(
  { web }: World,
  team: string,
  weekday: number
): Promise<string> {
  return await web.web.evaluate(
    (css: string) =>
      String(document.querySelector<HTMLElement>(css)!.innerText),
    timeCss(team, weekday)
  )
}

/** Waits until the team's stored preferences are these. */
async function stored(
  { web, path }: World,
  team: string,
  wanted: TeamPreference[]
): Promise<void> {
  await web.web.waitFor(
    async ({
      route,
      id,
      days
    }: {
      route: string
      id: string
      days: string
    }) => {
      const r = await fetch('/api/v1' + route)
      const saved = await r.json()
      return JSON.stringify(saved.teamPreferences[id]) === days
    },
    { timeout: 15000 },
    { route: path, id: team, days: JSON.stringify(wanted) }
  )
}

/** Waits for the entry to be open with all of its text selected. */
async function entrySelected(web: WebSession): Promise<string> {
  await web.web.waitFor(
    (css: string) => {
      const input = document.querySelector(css)
      return (
        input instanceof HTMLTextAreaElement &&
        document.activeElement === input &&
        input.selectionStart === 0 &&
        input.selectionEnd === input.value.length
      )
    },
    { timeout: 15000 },
    ENTRY
  )
  return await web.web.evaluate(
    (css: string) => document.querySelector<HTMLTextAreaElement>(css)!.value,
    ENTRY
  )
}

/** Puts the focus on what `css` names. */
async function focusCss(web: WebSession, css: string): Promise<void> {
  await web.web.evaluate((selector: string) => {
    document.querySelector<HTMLElement>(selector)!.focus()
  }, css)
}

/** A clipboard event on what has the focus, as the shortcut sends it. */
async function clipboard(
  web: WebSession,
  command: 'copy' | 'paste',
  text = ''
): Promise<void> {
  await web.m.evalBrowserScript({
    script: `
      const data = new DataTransfer()
      if (${scriptLiteral(text)} !== '') data.setData('text/plain', ${scriptLiteral(text)})
      document.activeElement.dispatchEvent(new ClipboardEvent(${scriptLiteral(command)}, { clipboardData: data, bubbles: true, cancelable: true }))
      return true`
  })
}

const day = (
  weekday: number,
  start: string,
  end: string,
  on = true
): TeamPreference => ({ weekday, on, start, end })

async function cells(ctx: HarnessContext): Promise<void> {
  const world = await openTimes(ctx, DESKTOP)
  const { web, path, teams } = world
  const [first, second] = teams
  // What the page copies, in place of a clipboard a browser keeps to itself.
  await web.m.evalBrowserScript({
    script: `
      window.__copied = []
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copied.push(text) } }
      })
      return true`
  })
  await tapUncovered(web.m, cellCss(first.id, TUESDAY))
  await stored(world, first.id, [day(TUESDAY, '00:00', '24:00')])
  expect(await timeText(world, first.id, TUESDAY)).equals('All\nday')
  await tapUncovered(web.m, timeCss(first.id, TUESDAY))
  expect(await entrySelected(web)).equals('12:00 AM\n12:00 AM')
  await web.m.inputText({ text: '4:30' })
  await web.m.pressKey({ key: 'ENTER' })
  await web.m.inputText({ text: '7:30' })
  await web.m.pressKey({ key: 'ENTER' })
  await web.web.waitFor(
    (css: string) => document.querySelector(css) === null,
    { timeout: 15000 },
    ENTRY
  )
  await stored(world, first.id, [day(TUESDAY, '16:30', '19:30')])
  await ctx.checkpoint('typed-on-two-lines', {
    readBack: async () => {
      expect(await timeText(world, first.id, TUESDAY)).equals(
        '4:30 PM\n7:30 PM'
      )
    }
  })
  // The cell keeps the focus, so a copy takes it.
  await clipboard(web, 'copy')
  await web.web.waitFor(
    () => (window as unknown as { __copied: string[] }).__copied.length === 1,
    { timeout: 15000 }
  )
  expect(
    await web.web.evaluate(
      () => (window as unknown as { __copied: string[] }).__copied[0]
    )
  ).equals('4:30 PM - 7:30 PM')
  const tick = labelCss(`Prefer ${first.name} Tuesday`)
  await tapUncovered(web.m, tick)
  await stored(world, first.id, [day(TUESDAY, '16:30', '19:30', false)])
  // Into another cell, on again.
  await focusCss(web, cellCss(second.id, TUESDAY))
  await clipboard(web, 'paste', '4:30 PM - 7:30 PM')
  await stored(world, second.id, [day(TUESDAY, '16:30', '19:30')])
  // A block of two days for two teams, one of them no time.
  await focusCss(web, cellCss(first.id, FRIDAY))
  await clipboard(web, 'paste', '4-6\t5-7\n4-6\tx')
  await pageHolds(web, '1 pasted value is not a time and was left out.')
  await stored(world, first.id, [
    day(TUESDAY, '16:30', '19:30', false),
    day(FRIDAY, '16:00', '18:00'),
    day(SATURDAY, '17:00', '19:00')
  ])
  await stored(world, second.id, [
    day(TUESDAY, '16:30', '19:30'),
    day(FRIDAY, '16:00', '18:00')
  ])
  await web.web.reload()
  await waitForCss(web, timeCss(first.id, TUESDAY), { timeout: 30000 })
  await scrollTo(web.m, { css: '[data-testid="preferred-times"]' }, 'start')
  await ctx.checkpoint('preferred-times-survive-reload', {
    readBack: async () => {
      expect(await timeText(world, first.id, TUESDAY)).equals(
        '4:30 PM\n7:30 PM'
      )
      expect(
        await web.web.evaluate(
          (css: string) =>
            document.querySelector(css)!.getAttribute('aria-checked'),
          tick
        )
      ).equals('false')
      // Every time fits its cell, `4:30 PM` and its like whole.
      const clipped = await web.web.evaluate(() =>
        Array.from(
          document.querySelectorAll('[data-testid^="preferred-time-"] *')
        )
          .filter(node => node.scrollWidth > node.clientWidth + 1)
          .map(node => String(node.textContent))
      )
      expect(clipped).deep.equals([])
      const saved = await api<PracticeSettings>(web, 'GET', path)
      expect(Object.keys(saved.teamPreferences)).to.have.members([
        first.id,
        second.id
      ])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('preferred-times.png'))

  const sessions: Session[] = []
  for (const reduced of [false, true])
    sessions.push(await cellsMove(ctx, reduced))
  for (const session of sessions) motionClean(session)
  await onPhone(ctx)
}

/** A cell filled by a tap and by a paste, a tick and the notice, in place. */
async function cellsMove(
  ctx: HarnessContext,
  reduced: boolean
): Promise<Session> {
  const world = await openTimes(ctx, DESKTOP, reduced)
  const { web, path, teams } = world
  const [first, second] = teams
  /** An empty table, which each pass starts from. */
  const emptied = async (): Promise<void> => {
    const saved = await api<PracticeSettings>(web, 'GET', path)
    await api(web, 'PUT', path, { ...saved, teamPreferences: {} })
    await web.web.reload()
    await waitForCss(web, cellCss(first.id, TUESDAY), {
      timeout: 30000
    })
    await scrollTo(web.m, { css: '[data-testid="preferred-times"]' }, 'start')
  }
  const s = sessionOf(ctx, web, reduced)
  const changes = async (): Promise<void> => {
    await motion(s, 'cell tapped', async () => {
      await tapUncovered(web.m, cellCss(first.id, TUESDAY))
      await waitForCss(web, timeCss(first.id, TUESDAY), {
        timeout: 15000
      })
    })
    for (const to of ['off', 'on'])
      await motion(s, `preferred time ${to}`, async () => {
        await tapUncovered(web.m, labelCss(`Prefer ${first.name} Tuesday`))
      })
    await motion(s, 'time opened', async () => {
      await tapUncovered(web.m, timeCss(first.id, TUESDAY))
      await entrySelected(web)
    })
    // Drawing the check's strip takes the window's focus, which leaves the
    // entry and keeps it as it was: it is opened again.
    if (s.filming !== true)
      await tapUncovered(web.m, timeCss(first.id, TUESDAY))
    await entrySelected(web)
    await web.m.inputText({ text: '4:30' })
    await web.m.pressKey({ key: 'ENTER' })
    await web.m.inputText({ text: '7:30' })
    await motion(s, 'time kept', async () => {
      await web.m.pressKey({ key: 'ENTER' })
    })
    await focusCss(web, cellCss(second.id, WEDNESDAY))
    await motion(s, 'block pasted', async () => {
      await clipboard(web, 'paste', '4-6\t5-7\tx')
      await pageHolds(web, '1 pasted value is not a time and was left out.')
    })
  }
  if (!reduced) {
    await emptied()
    await filmed(s, 'preferred-times-cells.mp4', changes)
  }
  await emptied()
  await changes()
  await stored(world, first.id, [day(TUESDAY, '16:30', '19:30')])
  return s
}

/** On a phone two to three days show beside the names, and the rest scroll in. */
async function onPhone(ctx: HarnessContext): Promise<void> {
  const { web } = await openTimes(ctx, PHONE)
  const days = async (): Promise<string[]> =>
    await web.web.evaluate(() => {
      const table = document.querySelector('[data-testid="preferred-times"]')!
      const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
      const heads = Array.from(table.querySelectorAll('div')).filter(
        node =>
          node.children.length === 0 && names.includes(String(node.textContent))
      )
      let cells = heads[0].parentElement!
      while (cells.scrollWidth <= cells.clientWidth + 1)
        cells = cells.parentElement!
      const { left, right } = cells.getBoundingClientRect()
      return heads
        .filter(node => {
          const box = node.getBoundingClientRect()
          return box.right > left + 1 && box.left < right - 1
        })
        .map(node => String(node.textContent))
    })
  await ctx.checkpoint('phone-days', {
    readBack: async () => {
      const shown = await days()
      expect(shown.length).within(2, 3)
      expect(shown[0]).equals('Mon')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('preferred-times-phone.png'))
  await web.m.evalBrowserScript({
    script: `
      const table = document.querySelector('[data-testid="preferred-times"]')
      for (const node of table.querySelectorAll('div'))
        if (node.scrollWidth > node.clientWidth + 1) node.scrollLeft = node.scrollWidth
      return true`
  })
  await ctx.checkpoint('phone-days-scrolled', {
    readBack: async () => {
      expect((await days()).at(-1)).equals('Sun')
    }
  })
}

/** Each practice of a team, as `Tue 17:00 <field>`, in its league's zone. */
function times(
  preview: PracticePreview,
  division: string,
  team: string
): string[] {
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone: preview.timezones[division],
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  return preview.practices
    .filter(p => p.teamId === team)
    .map(
      p => local.format(new Date(p.startAt)).replace(',', '') + ' ' + p.fieldId
    )
}

async function buildHonours(ctx: HarnessContext): Promise<void> {
  const { ids } = await ctx.fixture('pilot-practices')
  const web = await ctx.browser(DESKTOP)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('admin')
  const setup = await api<ScheduleSetup>(
    web,
    'GET',
    `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
  )
  const [team] = setup.divisions.find(each => each.id === ids.Juniors)!.teams
  const save = async (
    division: string,
    change: (saved: PracticeSettings) => Partial<PracticeSettings>
  ): Promise<void> => {
    const path = `/divisions/${encodeURIComponent(ids[division])}/practice-settings`
    const saved = await api<PracticeSettings>(web, 'GET', path)
    await api(web, 'PUT', path, { ...saved, ...change(saved) })
  }
  const build = async (): Promise<PracticePreview> => {
    await web.m.openLink({
      link: `${ctx.stack.origin}/groups/league/${encodeURIComponent(ids.league)}/scheduler`
    })
    await web.m.tapOn({ text: 'Build practices', timeout: 30_000 })
    await web.web.waitFor(
      () => location.pathname.includes('/practice-previews/'),
      { timeout: 240_000 }
    )
    const id = await web.web.evaluate(() =>
      location.pathname.slice(location.pathname.lastIndexOf('/') + 1)
    )
    const preview = await api<PracticePreview>(
      web,
      'GET',
      '/practice-previews/' + id
    )
    expect(preview.practices).length(960)
    expect(preview.shortfalls).deep.equals([])
    return preview
  }
  await save('Juniors', () => ({
    teamPreferences: {
      [team.id]: [day(2, '17:00', '19:00'), day(4, '17:00', '19:00')]
    }
  }))
  const free = await build()
  await ctx.checkpoint('preferred-when-free', {
    expect: [{ text: '960 practices', timeout: 30_000 }],
    readBack: async () => {
      const placed = times(free, ids.Juniors, team.id)
      expect(placed).length(24)
      for (const time of placed) expect(time).matches(/^(Tue|Thu) 1[78]:00 /)
    }
  })
  // Juniors practice on Lent1 alone, and Majors, with a higher number there,
  // only on Tuesdays and Thursdays from 5 to 7 PM: they take all of it.
  await save('Juniors', () => ({
    fieldIds: [ids.lent1],
    fieldRanks: { [ids.lent1]: 4 }
  }))
  await save('Majors', ({ blocks }) => ({
    fieldIds: [ids.lent1, ids.f1],
    fieldRanks: { [ids.lent1]: 5 },
    blocks: blocks.map(block => ({
      ...block,
      hours: [2, 4].map(weekday => ({ weekday, start: '17:00', end: '19:00' }))
    }))
  }))
  const taken = await build()
  await ctx.checkpoint('elsewhere-when-taken', {
    expect: [{ text: '960 practices', timeout: 30_000 }],
    readBack: async () => {
      const majors = taken.practices.filter(
        p => p.divisionId === ids.Majors && p.fieldId === ids.lent1
      )
      // Four hours a week, two teams in each, for twelve weeks.
      expect(majors).length(4 * 2 * 12)
      const placed = times(taken, ids.Juniors, team.id)
      expect(placed).length(24)
      for (const time of placed) {
        expect(time).not.matches(/^(Tue|Thu) 1[78]:00 /)
        expect(time.endsWith(' ' + ids.lent1)).equals(true)
      }
    }
  })
  await web.m.takeScreenshot(ctx.artifact('preferred-times-built.png'))
}

export default defineHarness({
  id: 'schedule/practices/preferred-times',
  title:
    'Teams’ preferred practice times are ticked, typed, copied and pasted in one table, and kept',
  kind: 'e2e',
  covers: [
    'src/app/components/PreferredTimesTable.tsx',
    'src/app/components/SpreadsheetTable.tsx',
    'src/app/components/Checkbox.tsx',
    'src/app/screens/DivisionPracticesScreen.tsx',
    'src/common/clockText.ts',
    'src/common/practiceScheduler/buildPractices.ts',
    'src/common/practiceSettings.ts',
    'src/server/scheduler/practiceSettings.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division', 'pilot-practices'],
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
  scenarios: { cells, 'build-honours': buildHonours }
})
