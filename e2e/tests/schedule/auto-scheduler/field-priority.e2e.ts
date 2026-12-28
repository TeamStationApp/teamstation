import { expect } from 'chai'

import type { ScheduleSetup } from '../../../../src/common/divisionScheduling'
import { BlockedError } from '../../../core/result'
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
import { api, labelCss, pageHolds } from '../../../rigs/schedule/divisionStages'
import { DESKTOP, tapUncovered } from '../../../rigs/schedule/schedulerSteps'

/**
 * A league's field priorities, on the Auto-Scheduler's two optional rank
 * steps: a table of its divisions against its fields, typed like a
 * spreadsheet. A number typed over another division's on a field moves that
 * one just below it and says so; tapping a field or a division shows that
 * line alone in order; and a save that fails puts every number it moved back.
 */

const WORLD = 'pilot-practices'
type Kind = 'games' | 'practices'

interface World {
  web: WebSession
  ids: Record<string, string>
  /** The rows, in the league's order. */
  divisions: Array<{ id: string; name: string }>
  /** A field's header, as it is read out. */
  place: (name: 'F1' | 'F2' | 'Lent1' | 'Lent2') => string
  visit: (path: string) => Promise<void>
  setup: () => Promise<ScheduleSetup>
}

async function open(ctx: HarnessContext, reduced = false): Promise<World> {
  const { ids, nonce } = await ctx.fixture(WORLD)
  const web = await ctx.browser(DESKTOP, reduced ? { reducedMotion: true } : {})
  const visit = async (path: string): Promise<void> => {
    await web.m.openLink({ link: ctx.stack.origin + path })
  }
  await visit('/')
  await ctx.signIn('admin')
  const setup = async (): Promise<ScheduleSetup> =>
    await api<ScheduleSetup>(
      web,
      'GET',
      `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
    )
  return {
    web,
    ids,
    divisions: (await setup()).divisions,
    place: name =>
      `${name.startsWith('Lent') ? 'Lent' : 'Pilot'} Park ${nonce}/${name}`,
    visit,
    setup
  }
}

const schedulerPath = ({ ids }: World): string =>
  `/groups/league/${encodeURIComponent(ids.league)}/scheduler`
const cellCss = (division: string, field: string): string =>
  `[data-testid="rank-${division}-${field}"]`
const OPEN = '[data-testid="field-ranks"] input'

/** The table, whole, with a number in every cell. */
async function openTable(world: World, kind: Kind): Promise<void> {
  const { web, ids } = world
  await world.visit(`${schedulerPath(world)}/ranks/${kind}/${ids.league}`)
  await web.page.waitForSelector(cellCss(ids.Juniors, ids.f1), {
    timeout: 30000
  })
}

/** Waits for the open cell to be this one, with its number selected. */
async function opened(
  { web }: World,
  division: string,
  field: string
): Promise<void> {
  await web.page.waitForFunction(
    (css: string) => {
      const input = document.querySelector(css)
      return (
        input instanceof HTMLInputElement &&
        document.activeElement === input &&
        input.selectionStart === 0 &&
        input.selectionEnd === input.value.length
      )
    },
    { timeout: 15000 },
    `[data-testid="rank-${division}-${field}-input"]`
  )
}

/** Opens a cell and types over its number. */
async function type(
  world: World,
  division: string,
  field: string,
  text: string
): Promise<void> {
  await tapUncovered(world.web.m, cellCss(division, field))
  await opened(world, division, field)
  await world.web.m.inputText({ text })
}

/** The text of the cell the cursor is in, or null when it is in none. */
async function draft({ web }: World): Promise<string | null> {
  // A cell just left still fades out beside it.
  return await web.page.evaluate(() => {
    const input = document.activeElement
    return input instanceof HTMLInputElement ? input.value : null
  })
}

/** Presses Esc, and waits until no cell is open, nor its field fading out. */
async function escape({ web }: World): Promise<void> {
  await web.page.keyboard.press('Escape')
  await web.page.waitForFunction(
    (css: string) => document.querySelector(css) === null,
    { timeout: 15000 },
    OPEN
  )
}

/** Waits until the cells of a field read these numbers, by division. */
async function reads(
  { web }: World,
  field: string,
  wanted: Record<string, string>
): Promise<void> {
  await web.page.waitForFunction(
    (pairs: Array<[string, string]>) =>
      pairs.every(([css, text]) => {
        const cell = document.querySelector(css)
        return cell !== null && cell.textContent === text
      }),
    { timeout: 15000 },
    Object.entries(wanted).map(([division, text]): [string, string] => [
      cellCss(division, field),
      text
    ])
  )
}

/** Waits until the server has these numbers for games on a field. */
async function stored(
  world: World,
  field: string,
  wanted: Record<string, number | undefined>
): Promise<void> {
  let found: Record<string, number | undefined> = {}
  for (let tries = 0; tries < 40; tries++) {
    const { divisions } = await world.setup()
    found = Object.fromEntries(
      Object.keys(wanted).map(id => [
        id,
        divisions.find(division => division.id === id)?.settings.fieldRanks?.[
          field
        ]
      ])
    )
    if (JSON.stringify(found) === JSON.stringify(wanted)) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  expect(found).deep.equals(wanted)
}

/** Gives the divisions these numbers for games on F1, and none elsewhere. */
async function store(
  world: World,
  ranks: Record<string, number>
): Promise<void> {
  for (const { id, settings } of (await world.setup()).divisions)
    await api(
      world.web,
      'PUT',
      `/divisions/${encodeURIComponent(id)}/schedule-settings`,
      {
        ...settings,
        fieldRanks: ranks[id] == null ? {} : { [world.ids.f1]: ranks[id] }
      }
    )
}

/** The table's rows and columns on show, top to bottom and left to right. */
async function shape({
  web,
  divisions
}: World): Promise<{ divisions: string[]; fields: string[] }> {
  const cells = await web.page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="field-ranks"] [data-testid^="rank-"]'
      )
    ).map(node => {
      const box = node.getBoundingClientRect()
      return {
        id: String(node.getAttribute('data-testid')),
        x: box.left,
        y: box.top
      }
    })
  )
  // An id may hold a dash of its own.
  const placed = cells.map(({ id, x, y }) => {
    const rest = id.slice('rank-'.length)
    const row = divisions.find(division => rest.startsWith(`${division.id}-`))!
    return { x, y, division: row.id, field: rest.slice(row.id.length + 1) }
  })
  const along = (axis: 'x' | 'y', part: 'division' | 'field'): string[] => [
    ...new Set(
      [...placed].sort((a, b) => a[axis] - b[axis]).map(cell => cell[part])
    )
  ]
  return { divisions: along('y', 'division'), fields: along('x', 'field') }
}

/** Waits until only these rows and columns are drawn, in this order. */
async function shows(
  world: World,
  wanted: { divisions?: string[]; fields?: string[] }
): Promise<void> {
  let found = await shape(world)
  const matches = (): boolean =>
    (['divisions', 'fields'] as const).every(
      line =>
        wanted[line] == null ||
        JSON.stringify(wanted[line]) === JSON.stringify(found[line])
    )
  for (let tries = 0; tries < 40 && !matches(); tries++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    found = await shape(world)
  }
  expect(found).deep.include(wanted)
}

async function typing(ctx: HarnessContext): Promise<void> {
  const world = await open(ctx)
  const { web, ids } = world
  const after = (id: string, { divisions }: World = world): string =>
    divisions[divisions.findIndex(division => division.id === id) + 1].id
  await world.visit(schedulerPath(world))
  await pageHolds(web, 'Step 8: Rank fields for games (optional)')
  await pageHolds(web, 'Step 9: Rank fields for practices (optional)')
  await pageHolds(web, 'Step 10: Other constraints')
  await tapUncovered(web.m, '[data-testid^="rank-games-"] [role="button"]')
  await pageHolds(
    web,
    'Tap on the cell for a division or field to edit its priority ranking. The higher the number, the higher priority a division has to get scheduled for a field. Tap on a field header or a division to see its fields or divisions in ranked order'
  )
  await web.page.waitForSelector(cellCss(ids.Juniors, ids.f1), {
    timeout: 30000
  })
  await ctx.checkpoint('all-ones', {
    readBack: async () => {
      const numbers = await web.page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '[data-testid="field-ranks"] [data-testid^="rank-"]'
          )
        ).map(node => String(node.textContent))
      )
      expect(numbers).deep.equals(Array(20).fill('1'))
      // Every header fits its column.
      const cut = await web.page.evaluate(
        () =>
          Array.from(
            document.querySelectorAll('[data-testid="field-ranks"] [title] *')
          ).filter(
            node =>
              node.scrollHeight > node.clientHeight + 1 ||
              node.scrollWidth > node.clientWidth + 1
          ).length
      )
      expect(cut).equals(0)
    }
  })
  // The numbers typed, and what a tie moves.
  await type(world, ids.Juniors, ids.f1, '5')
  await web.m.pressKey({ key: 'ENTER' })
  await opened(world, after(ids.Juniors), ids.f1)
  await stored(world, ids.f1, { [ids.Juniors]: 5 })
  await type(world, ids.AA, ids.f1, '5')
  await web.m.pressKey({ key: 'ENTER' })
  await pageHolds(web, 'Juniors moved to 4.9 on')
  await reads(world, ids.f1, { [ids.AA]: '5', [ids.Juniors]: '4.9' })
  await stored(world, ids.f1, { [ids.AA]: 5, [ids.Juniors]: 4.9 })
  // A second decimal is no number a field has: the key is refused, and the
  // border flashes.
  await type(world, ids.Juniors, ids.lent2, '2.5')
  await web.page.evaluate((css: string) => {
    const border = document.querySelector(css)!.parentElement!
    const page = window as unknown as { __borders: string[] }
    page.__borders = []
    const until = performance.now() + 15000
    const note = (): void => {
      const colour = getComputedStyle(border).borderTopColor
      if (!page.__borders.includes(colour)) page.__borders.push(colour)
      if (performance.now() < until) requestAnimationFrame(note)
    }
    note()
  }, `[data-testid="rank-${ids.Juniors}-${ids.lent2}-input"]`)
  await web.m.inputText({ text: '5' })
  await web.page.waitForFunction(
    () => (window as unknown as { __borders: string[] }).__borders.length > 2,
    { timeout: 15000 }
  )
  expect(await draft(world)).equals('2.5')
  await web.page.keyboard.press('Tab')
  await opened(world, ids.Juniors, ids.f1)
  await web.page.keyboard.down('Shift')
  await web.page.keyboard.press('Tab')
  await web.page.keyboard.up('Shift')
  await opened(world, ids.Juniors, ids.lent2)
  await web.m.inputText({ text: '9' })
  await escape(world)
  await reads(world, ids.lent2, { [ids.Juniors]: '2.5' })
  await stored(world, ids.lent2, { [ids.Juniors]: 2.5 })
  await web.page.reload({ waitUntil: 'domcontentloaded' })
  await web.page.waitForSelector(cellCss(ids.Juniors, ids.f1), {
    timeout: 30000
  })
  await ctx.checkpoint('numbers-survive-reload', {
    readBack: async () => {
      await reads(world, ids.f1, { [ids.AA]: '5', [ids.Juniors]: '4.9' })
      await reads(world, ids.lent2, { [ids.Juniors]: '2.5' })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-ranks.png'))

  const sessions: Session[] = []
  for (const reduced of [false, true]) {
    const at = reduced ? await open(ctx, true) : world
    // Each session has a league of its own.
    const { Juniors, AA, f1 } = at.ids
    const s: Session = { ctx, web: at.web, reduced, reports: [] }
    const changes = async (): Promise<void> => {
      await type(at, Juniors, f1, '5')
      await motion(s, 'number kept', async () => {
        await at.web.m.pressKey({ key: 'ENTER' })
        await opened(at, after(Juniors, at), f1)
      })
      await type(at, AA, f1, '5')
      await motion(s, 'tie moved', async () => {
        await at.web.m.pressKey({ key: 'ENTER' })
        await pageHolds(at.web, 'Juniors moved to 4.9 on')
      })
    }
    const fresh = async (): Promise<void> => {
      await store(at, {})
      await openTable(at, 'games')
    }
    if (!reduced) {
      await fresh()
      await filmed(s, 'field-ranks-typing.mp4', changes)
    }
    await fresh()
    await changes()
    sessions.push(s)
  }
  for (const s of sessions) motionClean(s)
}

async function focus(ctx: HarnessContext): Promise<void> {
  const sessions: Session[] = []
  for (const reduced of [false, true]) {
    const world = await open(ctx, reduced)
    const { web, ids, divisions } = world
    const s: Session = { ctx, web, reduced, reports: [] }
    const all = divisions.map(division => division.id)
    const ranked = [ids.Majors, ids.AA]
    const rest = all.filter(id => !ranked.includes(id))
    const others = rest.filter(id => id !== ids.Juniors)
    const header = labelCss(world.place('F1'))
    const changes = async (): Promise<void> => {
      await motion(s, 'field focused', async () => {
        await tapUncovered(web.m, header)
        await shows(world, {
          divisions: [...ranked, ...rest],
          fields: [ids.f1]
        })
      })
      await type(world, ids.Juniors, ids.f1, '9')
      await motion(s, 'sorted again', async () => {
        await web.m.pressKey({ key: 'ENTER' })
        await shows(world, {
          divisions: [ids.Juniors, ...ranked, ...others],
          fields: [ids.f1]
        })
      })
      await escape(world)
      await motion(s, 'whole table again', async () => {
        await tapUncovered(web.m, labelCss('Show the whole table'))
        await shows(world, { divisions: all })
      })
      expect((await shape(world)).fields).length(4)
    }
    const fresh = async (): Promise<void> => {
      await store(world, { [ids.Majors]: 5, [ids.AA]: 4 })
      await openTable(world, 'games')
    }
    if (!reduced) {
      await fresh()
      await filmed(s, 'field-ranks-focus.mp4', changes)
    }
    await fresh()
    await changes()
    // A division's own line, among the practice numbers.
    await openTable(world, 'practices')
    await type(world, ids.AA, ids.lent1, '6')
    await web.m.pressKey({ key: 'ENTER' })
    await opened(world, all[all.indexOf(ids.AA) + 1], ids.lent1)
    await escape(world)
    await motion(s, 'division focused', async () => {
      await tapUncovered(web.m, labelCss('AA'))
      await shows(world, { divisions: [ids.AA] })
    })
    expect((await shape(world)).fields[0]).equals(ids.lent1)
    await motion(s, 'every division again', async () => {
      await tapUncovered(web.m, labelCss('AA'))
      await shows(world, { divisions: all })
    })
    sessions.push(s)
  }
  for (const s of sessions) motionClean(s)
}

/**
 * The stack's fault server answers the settings' writes with a 503. A 5xx in
 * the page's console fails any later checkpoint's invariants, so after it the
 * scenario reads with plain expectations only.
 */
async function saveFails(ctx: HarnessContext): Promise<void> {
  const world = await open(ctx)
  const { web, ids } = world
  const control = ctx.stack.control
  if (control == null) throw new BlockedError('this stack has no fault routes')
  const before = { [ids.Juniors]: 5, [ids.Majors]: 4.9, [ids.AA]: undefined }
  await store(world, { [ids.Juniors]: 5, [ids.Majors]: 4.9 })
  await openTable(world, 'games')
  await control.call('PUT', 'refuse', {
    method: 'PUT',
    pattern: '^/api/v1/divisions/[^/]+/schedule-settings$',
    status: 503,
    body: { error: 'Temporarily unavailable' }
  })
  try {
    await type(world, ids.AA, ids.f1, '5')
    await web.m.pressKey({ key: 'ENTER' })
    await pageHolds(
      web,
      'The priorities could not be saved. They are back as they were.'
    )
    await reads(world, ids.f1, {
      [ids.Juniors]: '5',
      [ids.Majors]: '4.9',
      [ids.AA]: '1'
    })
    await web.m.takeScreenshot(ctx.artifact('save-failed.png'))
    await stored(world, ids.f1, before)
  } finally {
    await control.call('PUT', 'refuse', null)
  }
  // The same number is taken once the server answers, moving the two others.
  await type(world, ids.AA, ids.f1, '5')
  await web.m.pressKey({ key: 'ENTER' })
  await stored(world, ids.f1, {
    [ids.Juniors]: 4.9,
    [ids.Majors]: 4.8,
    [ids.AA]: 5
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/field-priority',
  title:
    'A league’s field priorities are typed in a table that breaks ties, sorts by a field or a division, and rolls back a failed save',
  kind: 'e2e',
  covers: [
    'src/app/components/PriorityRankTable.tsx',
    'src/app/components/SpreadsheetTable.tsx',
    'src/app/screens/FieldRanksScreen.tsx',
    'src/app/screens/fieldRankWrites.ts',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/common/autoScheduler/fieldRanks.ts',
    'src/common/fieldLabels.ts',
    'src/server/scheduler/setup.ts',
    'src/server/scheduler/practiceSettings.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  // `save-fails` has the whole stack refuse settings.
  exclusive: true,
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
  scenarios: { typing, focus, 'save-fails': saveFails }
})
