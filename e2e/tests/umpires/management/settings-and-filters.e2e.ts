import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { tapPoint } from '../../../rigs/tapPoint'
import {
  addLevel,
  rows,
  type Sql,
  stackSql,
  update
} from '../../../rigs/umpires/seed'
import {
  DESKTOP,
  moved,
  NARROW,
  openPath,
  signedIn
} from '../../../rigs/umpires/session'
import {
  address,
  attribute,
  chooseTime,
  contains,
  element,
  evaluate,
  fill,
  fitsWidth,
  tap,
  tapCss,
  textOf,
  until
} from '../../../rigs/umpires/web'

/**
 * The umpire settings and filters, measured (E1–E6): the Umpire Management
 * section last and spaced as the others, its rows disabled and muted while
 * management is off; the level editor's rows, targets and hints; a division's
 * 48-point checkbox by tap, Space and Enter, and requirements saved for two
 * divisions; the schedule's fixed columns and pills at every width; the
 * filter sheet's days, levels and times at 320 and 390 points, with Cancel,
 * Clear, Apply and history; and the schedule after the levels are removed.
 */

const LONG_PLAYOFFS =
  'Demo Playoffs with a long regional tournament division name'
const LONG_AAA = 'AAA advanced certification for regional tournament games'
const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday'
]

/** Demo Playoffs current again, under a long name (scenario 8's start). */
async function begin(
  ctx: HarnessContext
): Promise<{ world: FixtureManifest; sql: Sql }> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  await update(
    sql,
    'divisions',
    {
      starts_on: moved(world, '2027-03-02'),
      ends_on: moved(world, '2027-06-30'),
      name: LONG_PLAYOFFS
    },
    { id: world.ids.playoffs }
  )
  return { world, sql }
}

/** The levels the level editor leaves: AAA and its long cousin. */
async function editedLevels(sql: Sql, world: FixtureManifest): Promise<void> {
  await addLevel(sql, world, 'AAA', 1)
  await addLevel(sql, world, LONG_AAA, 2)
}

const disabled = async (
  web: WebSession,
  label: string
): Promise<string | null> =>
  await attribute(web, `[aria-label="${label}"]`, 'aria-disabled')

export default defineHarness({
  id: 'umpires/management/settings-and-filters',
  title:
    'The umpire settings, level editor, division selection, schedule columns and filter sheet keep their measured layout',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireSettingsCard.tsx',
    'src/app/umpires/UmpireLevelsScreen.tsx',
    'src/app/umpires/UmpireRequirementsScreen.tsx',
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/server/umpires/admin.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // E1 and E2.
    'settings-and-levels': async ctx => {
      const { world } = await begin(ctx)
      const toggle = '[role="switch"][aria-label="Enable umpire management"]'
      const web = await signedIn(ctx, world, 'ada', DESKTOP, {
        path: `/groups/league/${world.ids.league}/settings`
      })
      await element(web, toggle)
      const layout = await evaluate(web, () => {
        const leaf = (text: string): HTMLElement =>
          [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
            n => n.textContent === text
          )!
        const details = leaf('LEAGUE DETAILS')
        const umpire = leaf('UMPIRE MANAGEMENT')
        const section = umpire.parentElement!.parentElement!
        return {
          last:
            leaf('LEAGUE MANAGEMENT').compareDocumentPosition(umpire) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          detailsGap: getComputedStyle(details.parentElement!.parentElement!)
            .gap,
          umpireGap: getComputedStyle(section).gap,
          // From the section above it: SafeSport's, since the league's
          // SafeSport switch came between League Management and it.
          sectionGap:
            section.getBoundingClientRect().top -
            section.previousElementSibling!.getBoundingClientRect().bottom,
          expectedSectionGap: parseFloat(
            getComputedStyle(section.parentElement!).gap
          ),
          rowColor: getComputedStyle(leaf('Manage Umpire Levels')).color
        }
      })
      expect(layout.last).not.equals(0)
      expect(layout.umpireGap).equals(layout.detailsGap)
      expect(layout.sectionGap).equals(layout.expectedSectionGap)
      await tapCss(web, toggle)
      await until(
        web,
        () =>
          document
            .querySelector('[aria-label="Enable umpire management"]')!
            .getAttribute('aria-checked') === 'false'
      )
      for (const label of [
        'Manage Umpire Levels',
        'Set Division Requirements',
        'Manage Umpires',
        'Umpire schedule'
      ])
        expect(await disabled(web, label)).equals('true')
<<<<<<< origin/develop
      expect(
        await evaluate(
          web,
          (css: string) =>
            document.querySelector<HTMLInputElement>(css)!.disabled,
          '[aria-label="Enable Team Credits"]'
        )
      ).equals(true)
      const muted = await evaluate(
        web,
        (css: string) =>
          getComputedStyle(
            document.querySelector(css)!.firstElementChild!.firstElementChild!
          ).color,
        '[aria-label="Manage Umpire Levels"]'
=======
      expect(await disabled(web, 'Enable Team Credits')).equals('true')
      const muted = await web.page.$eval(
        '[aria-label="Manage Umpire Levels"]',
        n => getComputedStyle(n.firstElementChild!.firstElementChild!).color
>>>>>>> paul/schedulingImprovements
      )
      expect(muted).not.equals(layout.rowColor)
      await tapCss(web, toggle)
      await until(
        web,
        () =>
          document
            .querySelector('[aria-label="Enable Team Credits"]')!
            .getAttribute('aria-disabled') !== 'true'
      )
      expect(
<<<<<<< origin/develop
        await evaluate(
          web,
          (css: string) =>
            document.querySelector<HTMLInputElement>(css)!.checked,
          '[aria-label="Enable Team Credits"]'
=======
        await attribute(
          web,
          '[aria-label="Enable Team Credits"]',
          'aria-checked'
>>>>>>> paul/schedulingImprovements
        )
      ).equals('true')
      // E2: the level editor, narrow.
      await tap(web, 'Manage Umpire Levels')
      await web.resize(NARROW)
      await element(web, '[aria-label="Remove majors"]')
      const editor = await evaluate(web, () => {
        const remove = document.querySelector<HTMLElement>(
          '[aria-label="Remove majors"]'
        )!
        const input = document.querySelector<HTMLInputElement>(
          '[aria-label="Level name"]'
        )!
        const add = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ].find(n => n.textContent === 'Add Level')!
        return {
          rowHeight: remove.parentElement!.getBoundingClientRect().height,
          targetHeight: remove.getBoundingClientRect().height,
          hint: input.placeholder,
          caps: input.autocapitalize,
          ordered:
            add.getBoundingClientRect().bottom <=
            remove.parentElement!.getBoundingClientRect().top
        }
      })
      expect(editor.rowHeight).within(50, 64)
      expect(editor.targetHeight).at.least(48)
      expect(editor.hint).equals('ie. Majors, Minors, AA, AAA')
      expect(editor.caps).equals('words')
      expect(editor.ordered).equals(true)
      await fill(web, 'Level name', 'AA')
      await tap(web, 'Add Level')
      await element(web, '[aria-label="Remove AA"]')
      await tap(web, 'Remove AA')
      await element(web, '[aria-label="Remove AA"]', true)
      await tap(web, 'Remove majors')
      await contains(web, 'Removing level “majors”')
      await tap(web, 'Cancel')
      await fill(web, 'Level name', 'AAA')
      await tap(web, 'Add Level')
      await element(web, '[aria-label="Remove AAA"]')
      await fill(web, 'Level name', 'AAA')
      await tap(web, 'Add Level')
      await element(web, '[role="alert"]')
      await fill(web, 'Level name', LONG_AAA)
      await tap(web, 'Add Level')
      await element(web, `[aria-label="Remove ${LONG_AAA}"]`)
      expect(await fitsWidth(web)).equals(true)
      await ctx.checkpoint(
        'levels',
        {
          expect: [{ text: `.*${LONG_AAA}.*` }],
          readBack: async () => {
            expect(
              await rows(
                stackSql(ctx),
                'select name from umpire_levels where league_id = $1 order by position',
                [world.ids.league]
              )
            ).deep.equals([
              { name: 'majors' },
              { name: 'AAA' },
              { name: LONG_AAA }
            ])
          }
        },
        web.m
      )
    },

    // E3: the division checkbox's padded 48-point target, Space and Enter,
    // and both divisions' Plate requirement saved as none.
    'division-selection': async ctx => {
      const { world, sql } = await begin(ctx)
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        observeNetwork: true,
        path: `/groups/league/${world.ids.league}/umpire-requirements`
      })
      const division = '[aria-label="Select Demo Regular"]'
      await element(web, division)
      const check = await evaluate(
        web,
        (css: string) => {
          const n = document.querySelector(css)!
          return {
            text: n.textContent,
            target: n.getBoundingClientRect().width,
            box: n
              .querySelector('[data-testid="checkbox-square"]')!
              .getBoundingClientRect().width
          }
        },
        division
      )
      expect(check).deep.equals({ text: '', target: 48, box: 24 })
      const padded = await evaluate(
        web,
        (css: string) => {
          const r = document.querySelector(css)!.getBoundingClientRect()
          return { x: Math.round(r.x + 2), y: Math.round(r.y + r.height / 2) }
        },
        division
      )
      await web.m.tapOnPoint(tapPoint(padded))
      expect(await attribute(web, division, 'aria-checked')).equals('true')
      await web.m.pressKey({ key: 'space' })
      await until(
        web,
        (css: string) =>
          document.querySelector(css)!.getAttribute('aria-checked') === 'false',
        division
      )
      await web.m.pressKey({ key: 'enter' })
      await until(
        web,
        (css: string) =>
          document.querySelector(css)!.getAttribute('aria-checked') === 'true',
        division
      )
      await tapCss(web, `[aria-label="Select ${LONG_PLAYOFFS}"]`)
      await tap(web, 'Next')
      await tap(web, 'Required Plate')
      await tap(web, 'Required Plate 0')
      await tap(web, 'Done')
      const put = web.page.waitForResponse(
        r =>
          r.request().method() === 'PUT' &&
          r.url().endsWith('/umpire-requirements')
      )
      await tap(web, 'Apply umpire requirements to the below divisions')
      expect((await put).status()).equals(200)
      await contains(web, 'Select divisions to apply umpire needs.')
      await ctx.checkpoint(
        'applied',
        {
          expect: [{ text: '.*Select divisions to apply umpire needs.*' }],
          readBack: async () => {
            const plate = await rows(
              sql,
              'select required_count from division_umpire_type_requirements where type_id = $1 and division_id = any($2)',
              [world.ids.plate, [world.ids.regular, world.ids.playoffs]]
            )
            expect(plate).length(2)
            expect(plate.every(r => r.required_count === 0)).equals(true)
          }
        },
        web.m
      )
    },

    // E4: the schedule's equal fixed columns, header and row aligned, the
    // funnel, the 48-point action and its 24-point pills, at 1920, 1280 and
    // 390 points (where the table scrolls).
    'schedule-geometry': async ctx => {
      const { world } = await begin(ctx)
      const row = `[data-testid="umpire-game-${world.ids.game}"]`
      const web = await signedIn(ctx, world, 'uma', DESKTOP, {
        path: `/umpires/${world.ids.league}`
      })
      await element(web, row)
      for (const width of [1920, 1280, 390]) {
        await web.resize({ width, height: width === 390 ? 844 : 800 })
        await until(
          web,
          (css: string) => {
            const game = document.querySelector(css)!
            const measured = Math.max(
              ...[
                ...document.querySelectorAll(
                  '[data-testid="umpire-date-measure"]'
                )
              ].map(node => node.getBoundingClientRect().width)
            )
            const column = Math.ceil(Math.max(98, measured) + 16)
            const date = game.children[0].getBoundingClientRect().width
            const field = game.children[5].getBoundingClientRect().width
            // Seven fixed columns (Date, Division, Home and Away team,
            // Venue, Field, Notes), Plate, Field and the conflicts column.
            return (
              game.children.length === 10 &&
              Math.abs(date - column) < 1 &&
              Math.abs(field - column) < 1
            )
          },
          row
        )
        const geometry = await evaluate(
          web,
          (css: string) => {
            const game = document.querySelector(css)!
            const header = document.querySelector(
              '[data-testid="umpire-table-header"]'
            )!
            const viewport = document.querySelector(
              '[data-testid="umpire-table-body-scroll"]'
            )!
            const funnel = document.querySelector(
              '[aria-label="Schedule filters"]'
            )!
            return {
              widths: [...game.children].map((n, i) => [
                n.getBoundingClientRect().width,
                header.children[i].getBoundingClientRect().width
              ]),
              table: game.getBoundingClientRect().width,
              viewport: viewport.getBoundingClientRect().width,
              funnel: funnel.getBoundingClientRect().width,
              overflow: document.documentElement.scrollWidth > innerWidth,
              action: document
                .querySelector('[aria-label^="Sign Up, Plate"]')!
                .getBoundingClientRect().height,
              pills: [
                ...game.querySelectorAll(
                  '[data-testid="text-width-button-pill"]'
                )
              ].map(n => ({
                width: n.getBoundingClientRect().width,
                height: n.getBoundingClientRect().height,
                cell: n.parentElement!.parentElement!.getBoundingClientRect()
                  .width,
                padding: getComputedStyle(n).paddingLeft
              }))
            }
          },
          row
        )
        expect(geometry.widths.every(([a, b]) => Math.abs(a - b) < 1)).equals(
          true
        )
        expect(geometry.funnel).lessThan(100)
        expect(geometry.overflow).equals(false)
        expect(geometry.action).equals(48)
        expect(geometry.pills.length).greaterThan(0)
        for (const pill of geometry.pills) {
          expect(pill.height).equals(24)
          expect(pill.width).lessThan(pill.cell)
          expect(pill.padding).equals('12px')
        }
        if (width === 390) expect(geometry.table).greaterThan(geometry.viewport)
      }
      await ctx.checkpoint(
        'columns',
        { expect: [{ text: '.*Sign Up.*' }] },
        web.m
      )
    },

    // The filter sheet at 320 and 390 points, its levels and times, Cancel
    // keeping the applied filter, an end before its start, Clear and Apply,
    // and Back to the filtered schedule.
    'filter-sheet': async ctx => {
      const { world, sql } = await begin(ctx)
      await editedLevels(sql, world)
      const row = `[data-testid="umpire-game-${world.ids.game}"]`
      const web = await signedIn(ctx, world, 'uma', NARROW, {
        path: `/umpires/${world.ids.league}`
      })
      await element(web, row)
      await tap(web, 'Schedule filters')
      await web.resize({ width: 320, height: 844 })
      await until(web, () => {
        const first = document.querySelector('[aria-label="Monday"]')!
        const last = document.querySelector('[aria-label="Sunday"]')!
        return (
          last.getBoundingClientRect().right <=
          first.parentElement!.parentElement!.parentElement!.getBoundingClientRect()
            .right
        )
      })
      const narrowDays = await evaluate(web, () => {
        const monday = document.querySelector('[aria-label="Monday"]')!
        const sunday = document.querySelector('[aria-label="Sunday"]')!
        const clip =
          monday.parentElement!.parentElement!.parentElement!.getBoundingClientRect()
        return {
          left: monday.getBoundingClientRect().left,
          right: sunday.getBoundingClientRect().right,
          clipLeft: clip.left,
          clipRight: clip.right,
          width: sunday.getBoundingClientRect().width
        }
      })
      expect(narrowDays.left).at.least(narrowDays.clipLeft)
      expect(narrowDays.right).at.most(narrowDays.clipRight)
      expect(narrowDays.width).at.least(40)
      await web.resize(NARROW)
      // The day row lays itself out again at the new width: every pill has
      // its 32-point circle back before it is measured.
      await until(
        web,
        (names: string[]) =>
          names.every(name => {
            const pill = document.querySelector(`[aria-label="${name}"]`)
            const circle = pill === null ? null : pill.firstElementChild
            return (
              circle !== null &&
              circle.getBoundingClientRect().width === 32 &&
              pill!.getBoundingClientRect().width >= 40
            )
          }),
        DAYS
      )
      const sheet = await evaluate(
        web,
        (names: string[]) => {
          const days = names.map(name => {
            const n = document.querySelector(`[aria-label="${name}"]`)!
            const r = n.getBoundingClientRect()
            return {
              text: n.textContent,
              y: r.y,
              width: r.width,
              height: r.height,
              circle: n.firstElementChild!.getBoundingClientRect().width
            }
          })
          const a = document
            .querySelector('[aria-label="Start time"]')!
            .getBoundingClientRect()
          const b = document
            .querySelector('[aria-label="End time"]')!
            .getBoundingClientRect()
          return { days, timeY: [a.y, b.y], timeWidth: [a.width, b.width] }
        },
        DAYS
      )
      expect(sheet.days.map(d => d.text)).deep.equals([
        'M',
        'T',
        'W',
        'T',
        'F',
        'S',
        'S'
      ])
      expect(new Set(sheet.days.map(d => d.y)).size).equals(1)
      expect(
        sheet.days.every(
          d => d.width >= 40 && d.height >= 44 && d.circle === 32
        ),
        `day pills ${JSON.stringify(sheet.days)}`
      ).equals(true)
      expect(sheet.timeY[0]).equals(sheet.timeY[1])
      expect(sheet.timeWidth[0]).closeTo(sheet.timeWidth[1], 1)
      await tap(web, 'Monday')
      await tap(web, 'Sunday')
      await tap(web, 'majors')
      await tap(web, 'AAA')
      await tap(web, LONG_AAA)
      expect(
        await evaluate(
          web,
          (css: string) =>
            document.querySelector(css)!.getBoundingClientRect().right <=
            innerWidth,
          `[aria-label="${LONG_AAA}"]`
        )
      ).equals(true)
      await chooseTime(web, 'Start time', '08:00')
      await chooseTime(web, 'End time', '18:00')
      await web.resize(NARROW)
      await tap(web, 'Apply filters')
      await contains(web, 'No games match this schedule.')
      const applied = (await address(web)).search
      expect((await address(web)).searchParams.get('days')).equals('0,6')
      await tap(web, 'Schedule filters')
      await tap(web, 'Monday')
      await chooseTime(web, 'Start time', '10:00')
      await tap(web, 'Cancel')
      expect((await address(web)).search).equals(applied)
      await tap(web, 'Schedule filters')
      await chooseTime(web, 'End time', '07:00')
      await web.resize(NARROW)
      await contains(web, 'End time must be after start time.')
      await tap(web, 'Clear filters')
      await tap(web, 'Apply filters')
      await element(web, row)
      for (const key of ['days', 'levels', 'from', 'to'])
        expect((await address(web)).searchParams.has(key)).equals(false)
      await tap(web, 'Schedule filters')
      expect(
        await attribute(web, '[aria-label="Monday"]', 'aria-pressed')
      ).equals('false')
      expect(await textOf(web, '[aria-label="Start time"]')).contains(
        'Any time'
      )
      await tap(web, 'Cancel')
      await web.m.back()
      await contains(web, 'No games match this schedule.')
      await ctx.checkpoint(
        'back-to-filtered',
        {
          expect: [{ text: 'No games match this schedule.' }],
          readBack: async () => {
            expect((await address(web)).search).equals(applied)
          }
        },
        web.m
      )
    },

    // E6: a filtered link opens filtered; two Field umpires add a column;
    // with its levels removed the league's requirements are off, and the
    // sheet keeps only its seven days.
    persistence: async ctx => {
      const { world, sql } = await begin(ctx)
      await editedLevels(sql, world)
      const { ids } = world
      const row = `[data-testid="umpire-game-${ids.game}"]`
      const web = await signedIn(ctx, world, 'uma', NARROW, {
        path: `/umpires/${ids.league}?days=5&from=08%3A00&to=18%3A00`
      })
      await element(web, row)
      await update(
        sql,
        'division_umpire_type_requirements',
        { required_count: 2 },
        { type_id: ids.field, division_id: ids.regular }
      )
      await web.resize({ width: 1920, height: 800 })
      await openPath(ctx, web, `/umpires/${ids.league}`, 'Field 2')
      await until(
        web,
        (css: string) => {
          const game = document.querySelector(css)!
          const date = game.children[0].getBoundingClientRect().width
          const field = game.children[5].getBoundingClientRect().width
          // Field 2 is the one more column.
          return game.children.length === 11 && Math.abs(field - date) < 1
        },
        row
      )
      const admin = await signedIn(ctx, world, 'ada', DESKTOP, {
        path: `/groups/league/${ids.league}/umpire-levels`
      })
      await element(admin, '[aria-label="Remove AAA"]')
      await tap(admin, 'Remove AAA')
      await tap(admin, `Remove ${LONG_AAA}`)
      await tap(admin, 'Remove majors')
      await tap(admin, 'Remove level')
      await element(admin, '[aria-label="Remove majors"]', true)
      await openPath(ctx, admin, `/groups/league/${ids.league}/settings`)
      await element(
        admin,
        '[aria-label="Set Division Requirements"][aria-disabled="true"]'
      )
      await openPath(ctx, admin, `/umpires/${ids.league}?view=league`)
      await tap(admin, 'Schedule filters')
      expect(
        await evaluate(
          admin,
          (css: string) => document.querySelectorAll(css).length,
          '[aria-pressed]'
        )
      ).equals(7)
      await tap(admin, 'Clear filters')
      await tap(admin, 'Apply filters')
      await ctx.checkpoint(
        'levels-removed',
        {
          expect: [{ text: '.*Schedule.*' }],
          readBack: async () => {
            expect(
              await rows(
                sql,
                'select id from umpire_levels where league_id = $1',
                [ids.league]
              )
            ).length(0)
          }
        },
        admin.m
      )
    }
  }
})
