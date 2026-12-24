import { writeFileSync } from 'node:fs'
import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { VenueDetail, VenueSummary } from '../../../../src/common/venues'
import { checkMotion } from '../../../core/motion'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import {
  filmed,
  motion,
  motionClean,
  type Session
} from '../../../rigs/motionSession'
import {
  api,
  apiCall,
  EXAMPLE_PARK_ADDRESS,
  fillLabel,
  HARBOR_ADDRESS,
  labelCss,
  labelled,
  labelText,
  must,
  openPractices,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  tapLabel,
  tapText,
  WORLD
} from '../../../rigs/schedule/divisionStages'
import {
  chooseRange,
  DESKTOP,
  eachFrame,
  gone,
  OPACITY,
  PHONE,
  PHOTO_INPUT,
  scrollTo,
  shown,
  solidPng,
  STEP_MS,
  tapUncovered,
  toPageEnd
} from '../../../rigs/schedule/schedulerSteps'

/**
 * The scheduler's screens number their steps. The Auto-Scheduler's two steps
 * and its grid's Set pill; a division's four steps, its Add Field pill when it
 * has no field and its practices as the last step; the practices' four steps; a venue's and a
 * field's steps for the league that owns them, and the same headers
 * unnumbered for another league; and a place's photo added and changed in
 * place.
 */

/** The top of the page, which the screen may have scrolled away from. */
async function toTop(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `
      window.scrollTo(0, 0)
      for (const node of document.querySelectorAll('div'))
        if (node.scrollTop > 0) node.scrollTop = 0
      return true`
  })
  await web.m.waitForAnimationToEnd()
}

/** The division grid scrolled sideways to its last column. */
async function toGridEnd(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `
      const grid = document.querySelector('[data-testid="division-schedule-grid"]')
      if (grid === null) return 'none'
      for (const node of [grid, ...grid.querySelectorAll('div')])
        if (node.scrollWidth > node.clientWidth + 1)
          node.scrollLeft = node.scrollWidth
      return 'scrolled'`
  })
  await web.m.waitForAnimationToEnd()
}

/** Each text is on the page, in this order. */
function inOrder(page: string, texts: string[]): void {
  let from = -1
  for (const text of texts) {
    const at = page.indexOf(text, from + 1)
    expect(at, `${text} after ${texts[0]}`).greaterThan(from)
    from = at
  }
}

/** Keeps the screen as a checkpoint left it. */
async function keep(
  ctx: HarnessContext,
  web: WebSession,
  file: string
): Promise<void> {
  await web.m.takeScreenshot(ctx.artifact(`${file}.png`))
}

/** A second browser at `size`, signed in as `role`. */
async function second(
  ctx: HarnessContext,
  role: string,
  size: { width: number; height: number }
): Promise<{ web: WebSession; visit: (path: string) => Promise<void> }> {
  const web = await ctx.browser(size)
  const visit = async (path: string): Promise<void> => {
    await web.m.openLink({ link: ctx.stack.origin + path })
  }
  await visit('/')
  await ctx.signIn(role, web.m)
  return { web, visit }
}

/** Where the elements named `label` are, and whether each holds a header's action. */
async function named(
  web: WebSession,
  label: string
): Promise<Array<{ top: number; bottom: number; inHeader: boolean }>> {
  return await web.page.evaluate(
    (wanted: string) =>
      [...document.querySelectorAll('[aria-label]')]
        .filter(
          node =>
            node.getAttribute('aria-label') === wanted &&
            node.closest('[aria-hidden="true"]') === null
        )
        .map(node => {
          const box = node.getBoundingClientRect()
          return {
            top: box.top,
            bottom: box.bottom,
            inHeader:
              node.querySelector(
                '[data-testid="settings-pill-header-action"]'
              ) !== null
          }
        }),
    label
  )
}

/** The box of the one text node that reads exactly `text`. */
async function textBox(
  web: WebSession,
  text: string
): Promise<{ top: number; bottom: number; height: number } | null> {
  return await web.page.evaluate((wanted: string) => {
    const node = [...document.querySelectorAll('div, span')].find(
      found =>
        found.childElementCount === 0 &&
        found.textContent === wanted &&
        found.closest('[aria-hidden="true"]') === null
    )
    if (node === undefined) return null
    const box = node.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, height: box.height }
  }, text)
}

/** A row's height and its floor (its minimum height), found by its exact accessible name. */
async function rowBox(
  web: WebSession,
  label: string
): Promise<{ height: number; floor: number }> {
  return await web.page.evaluate((wanted: string) => {
    const node = [...document.querySelectorAll('[aria-label]')].find(
      found => found.getAttribute('aria-label') === wanted
    )
    if (node === undefined) return { height: -1, floor: -1 }
    return {
      height: node.getBoundingClientRect().height,
      floor: parseFloat(getComputedStyle(node).minHeight)
    }
  }, label)
}

/** Whether the input with exactly this label takes typing. */
async function editable(web: WebSession, label: string): Promise<boolean> {
  return await web.page.evaluate((wanted: string) => {
    const input = [
      ...document.querySelectorAll<HTMLInputElement>('input, textarea')
    ].find(
      node =>
        node.getAttribute('aria-label') === wanted &&
        node.closest('[aria-hidden="true"]') === null
    )
    return input !== undefined && !input.readOnly && !input.disabled
  }, label)
}

/** Gives the photo picker a picture of this colour. */
async function givePhoto(
  ctx: HarnessContext,
  web: WebSession,
  label: string,
  file: string,
  rgb: [number, number, number]
): Promise<void> {
  const photo = ctx.artifact(file)
  writeFileSync(photo, solidPng(1280, 720, rgb))
  await gone(web.page, 'Photo saved.')
  await tapLabel(web, label)
  await web.m.uploadFile({ css: PHOTO_INPUT, path: photo, timeout: STEP_MS })
  await shown(web.page, 'Photo saved.')
  await gone(web.page, 'Photo saved.')
}

/** What a photo's tile draws in one frame: its pill, and photos that have loaded. */
interface TileFrame {
  t: number
  pill: number
  photo: number
  /** How much of the tile all that is drawn there covers together. */
  tile: number
}
const TILE_FRAME = `() => {
  const opacity = ${OPACITY}
  const pills = [...document.querySelectorAll('[aria-label^="Add "][aria-label$=" photo"]')].map(opacity)
  const photos = [...document.querySelectorAll('[data-testid="place-photo"]')].filter(node => {
    const picture = node.querySelector('img')
    return picture !== null && picture.complete && picture.naturalWidth > 0
  }).map(opacity)
  return {
    t: performance.now(),
    pill: Math.max(0, ...pills),
    photo: Math.max(0, ...photos),
    tile: 1 - [...pills, ...photos].reduce((clear, faint) => clear * (1 - faint), 1)
  }
}`
/** How long a new photo is held back, as on a slow link. */
const SLOW_MS = 1500

/** Holds each picture the page asks for back while `act` runs. */
async function slowPictures(
  web: WebSession,
  act: () => Promise<void>
): Promise<void> {
  const intercept = (request: HTTPRequest): void => {
    if (request.isInterceptResolutionHandled()) return
    const wait = request.resourceType() === 'image' ? SLOW_MS : 0
    setTimeout(() => {
      // A request the page gave up is nobody's to answer.
      request.continue().catch(() => undefined)
    }, wait)
  }
  await web.page.setRequestInterception(true)
  web.page.on('request', intercept)
  try {
    await act()
  } finally {
    web.page.off('request', intercept)
    await web.page.setRequestInterception(false)
  }
}

/**
 * A division's own changes in place, from the `setup` stage, with motion on
 * and with Reduce Motion: a field's tick, a field added and taken off the
 * list with the step below moving, and a refused save's alert coming and
 * going. The refusals come last: a 503 in the page's console fails any later
 * checkpoint.
 */
async function divisionMotion(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null) throw new BlockedError('this stack has no fault routes')
  const browsers: Array<{ s: Session; field: string }> = []
  for (const reduced of [false, true]) {
    const { web, ids, names, visit } = await openStageWeb(ctx, 'setup', {
      size: DESKTOP,
      emulation: reduced ? { reducedMotion: true } : {}
    })
    const s: Session = { ctx, web, reduced, reports: [] }
    const field = `${names.park}/Field 1`
    // With no windows the whole page is in the window: a change moves it, and
    // nothing scrolls.
    const settingsPath = `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`
    const { settings } = await api<{ settings: ScheduleSettings }>(
      web,
      'GET',
      settingsPath
    )
    await api(web, 'PUT', settingsPath, {
      ...settings,
      fieldIds: [must(ids.field, 'Field 1')],
      windows: []
    })
    const diamond = `${names.harbor}/Harbor Diamond`
    await visit(stagePaths(ids).division(ids.division))
    await labelled(web, field)
    const changes = async (): Promise<void> => {
      for (const ticked of ['off', 'on'])
        await motion(s, `field tick ${ticked}`, async () => {
          await tapLabel(web, field)
          await pageHolds(web, 'Fields saved.')
        })
      await tapLabel(web, 'Add a field from the registry')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', names.harbor)
      await tapLabel(web, `${names.harbor}, ${HARBOR_ADDRESS}`)
      await pageHolds(web, 'Field added.')
      await labelled(web, diamond)
      await gone(web.page, 'Field added.')
      await motion(s, 'field removed', async () => {
        await tapLabel(web, `Remove ${diamond} from the list`)
        await labelled(web, diamond, false)
      })
    }
    if (!reduced) await filmed(s, 'division-set-motion.mp4', changes)
    await changes()
    browsers.push({ s, field })
  }
  for (const { s, field } of browsers) {
    const refused = async (on: boolean): Promise<void> => {
      await control.call(
        'PUT',
        'refuse',
        on
          ? {
              method: 'PUT',
              pattern: '^/api/v1/divisions/[^/]+/schedule-settings$',
              status: 503,
              body: { error: 'Temporarily unavailable' }
            }
          : null
      )
    }
    const alerts = async (): Promise<void> => {
      await refused(true)
      try {
        await motion(s, 'save refused', async () => {
          await tapLabel(s.web, field)
          await s.web.page.waitForSelector('[role="alert"]', {
            timeout: STEP_MS
          })
        })
      } finally {
        await refused(false)
      }
      await motion(s, 'save goes through', async () => {
        await tapLabel(s.web, field)
        await s.web.page.waitForFunction(
          () => document.querySelector('[role="alert"]') === null,
          { timeout: STEP_MS }
        )
      })
    }
    if (!s.reduced) await filmed(s, 'division-set-alert.mp4', alerts)
    await alerts()
  }
  for (const { s } of browsers) motionClean(s)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/scheduler-steps',
  title:
    'The Auto-Scheduler, division constraints, practices, venues and fields number their steps, and photos change in place',
  kind: 'e2e',
  covers: [
    'src/app/components/StepHeader.tsx',
    'src/app/components/CheckRow.tsx',
    'src/app/components/FieldRowsCard.tsx',
    'src/app/components/PlacePhoto.tsx',
    'src/app/components/EditBadge.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/DivisionPracticesScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/LeagueTimeWindowsList.tsx',
    'src/app/screens/FieldPickerScene.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/common/venues.ts',
    'src/server/venues/mainFields.ts',
    'src/server/venues/venues.ts',
    'src/server/venues/ownership.ts'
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'auto-scheduler-steps': async ctx => {
      const { web, ids, names, visit } = await openStageWeb(ctx, 'setup', {
        size: DESKTOP
      })
      const paths = stagePaths(ids)
      await visit(paths.scheduler)
      await pageHolds(web, 'Step 6: Select division schedule constraints')
      await toTop(web)
      await ctx.checkpoint(
        'auto-scheduler-steps',
        {
          readBack: async () => {
            inOrder(await pageText(web), [
              'Step 1: Pick other leagues to cross-schedule with (optional)',
              'Search leagues',
              'Step 2: Select season',
              'Step 3: Select fields for your schedule',
              'Step 4: Group divisions for cross-scheduling',
              'Step 5: Select division group scheduling constraints',
              'Step 6: Select division schedule constraints',
              'Step 7: Rank fields for games (optional)',
              'Step 8: Rank fields for practices (optional)',
              'Step 9: Other constraints'
            ])
            // The Constraints column comes first after the divisions' names.
            const first = await web.page.evaluate(() => {
              const grid = document.querySelector(
                '[data-testid="division-schedule-grid"]'
              )
              const names = document.querySelector(
                '[data-testid="division-schedule-names"]'
              )
              if (grid === null || names === null) return null
              const leaves = [...grid.querySelectorAll('div, span')].filter(
                node =>
                  node.childElementCount === 0 &&
                  !names.contains(node) &&
                  String(node.textContent).trim() !== ''
              )
              const head = leaves.find(
                node => node.textContent === 'Constraints'
              )
              if (head === undefined) return null
              const top = head.getBoundingClientRect().top
              const row = leaves.filter(
                node => Math.abs(node.getBoundingClientRect().top - top) < 2
              )
              row.sort(
                (a, b) =>
                  a.getBoundingClientRect().left -
                  b.getBoundingClientRect().left
              )
              return row[0].textContent
            })
            expect(first).equals('Constraints')
            await labelled(web, `${names.regular}: Set constraints`)
            await labelled(web, `${names.playoffs}: Set constraints`)
          }
        },
        web.m
      )
      await keep(ctx, web, 'auto-scheduler-after')
      await toGridEnd(web)
      await ctx.checkpoint(
        'grid-end-has-no-other-columns',
        {
          readBack: async () => {
            // No optional chain in page code: the transform breaks it there.
            const grid = await web.page.evaluate(() => {
              const node = document.querySelector(
                '[data-testid="division-schedule-grid"]'
              )
              return node === null ? '' : String(node.textContent)
            })
            expect(grid).not.includes('Other Constraints')
            expect(grid).not.includes('Practices')
            await labelled(web, `${names.regular}: Practices`, false)
          }
        },
        web.m
      )
      await keep(ctx, web, 'auto-scheduler-grid-end-after')
      await tapLabel(web, `${names.regular}: Set constraints`)
      await ctx.checkpoint(
        'set-opens-division',
        {
          readBack: async () => {
            await web.page.waitForFunction(
              (path: string) => location.pathname === path,
              { timeout: STEP_MS },
              paths.division(ids.division)
            )
            await pageHolds(web, 'Step 1: Date windows')
          }
        },
        web.m
      )
    },
    'division-steps': async ctx => {
      const { web, ids, names, visit } = await openStageWeb(ctx, 'park')
      const paths = stagePaths(ids)
      const division = paths.division(ids.division)
      const pill = 'Add a field from the registry'
      await visit(division)
      await pageHolds(web, 'Step 4: Schedule practices')
      await ctx.checkpoint(
        'four-steps',
        {
          readBack: async () => {
            const shown = await pageText(web)
            inOrder(shown, [
              'Step 1: Date windows',
              'Step 2: Blackout dates',
              'Step 3: Select fields to use',
              'Step 4: Schedule practices'
            ])
            // The size is the grid's, and no team only plays exhibitions.
            expect(shown).not.includes('field size')
            expect(shown).not.includes('exhibition')
          }
        },
        web.m
      )
      // Step 3 at the centre: Step 2's pill above it, its own pill below.
      await scrollTo(web.m, { text: 'Step 3: Select fields to use' })
      await ctx.checkpoint(
        'add-field-pill',
        {
          readBack: async () => {
            const found = await named(web, pill)
            expect(found).lengthOf(1)
            expect(found[0].inHeader, 'a pill, not the header action').equals(
              false
            )
            const header = await textBox(web, 'Step 3: Select fields to use')
            expect(header).not.equals(null)
            expect(found[0].top - header!.bottom).within(0, 32)
          }
        },
        web.m
      )
      await keep(ctx, web, 'division-constraints-fields-after')
      // Harbor Diamond's size, so the field added below is one the division
      // can use: the grid sets it.
      const settingsPath = `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`
      const { settings } = await api<{ settings: ScheduleSettings }>(
        web,
        'GET',
        settingsPath
      )
      await api(web, 'PUT', settingsPath, { ...settings, fieldSize: '50/70' })
      await visit(division)
      await pageHolds(web, 'Step 4: Schedule practices')
      await toPageEnd(web)
      await ctx.checkpoint(
        'practices-step',
        {
          readBack: async () => {
            await pageHolds(web, 'No date windows yet')
          }
        },
        web.m
      )
      await keep(ctx, web, 'division-constraints-end-after')
      // Schedule Practices at its desktop size, in a browser opened at it.
      const wide = await second(ctx, 'parkAdmin', DESKTOP)
      await wide.visit(`${division}/practices`)
      await pageHolds(wide.web, 'Step 1: Select practice fields')
      await toTop(wide.web)
      await ctx.checkpoint(
        'practices-steps',
        {
          readBack: async () => {
            inOrder(await pageText(wide.web), [
              'Step 1: Select practice fields',
              'Step 2: Date windows',
              'Step 3: Blackout dates',
              'Step 4: Preferred practice times'
            ])
          }
        },
        wide.web.m
      )
      await keep(ctx, wide.web, 'practices-steps-after')
      // A field added through the pill leaves the header's own action. Harbor
      // Field offers one game field, so tapping the venue adds Harbor Diamond.
      await tapLabel(web, pill)
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', names.harbor)
      await tapLabel(web, `${names.harbor}, ${HARBOR_ADDRESS}`)
      await pageHolds(web, 'Field added.')
      const diamond = `${names.harbor}/Harbor Diamond`
      await labelled(web, diamond)
      await ctx.checkpoint('header-add-after-a-field', {
        readBack: async () => {
          const found = await named(web, pill)
          expect(found).lengthOf(1)
          expect(found[0].inHeader, 'the header action').equals(true)
          // The row's floor, 3 rem, from which its detail line grows it.
          const field = await rowBox(web, diamond)
          expect(field.floor, 'the field row floor').equals(48)
          expect(field.height, 'a field row').at.least(field.floor - 1)
        }
      })
      // The practices open from the last step; a window added there and
      // left at once is counted when the division shows again.
      await openPractices(web)
      await pageHolds(web, 'Step 1: Select practice fields')
      await tapText(web, 'Add date window')
      await chooseRange(web.m, web.page, '2027-03-01', '2027-03-31')
      await web.m.back()
      await ctx.checkpoint(
        'practices-step-counts-window',
        {
          readBack: async () => {
            await pageHolds(web, 'Step 4: Schedule practices')
            await pageHolds(web, '1 date window')
            await pageHolds(web, 'Mar 1 – Mar 31: 90 minutes')
          }
        },
        web.m
      )
      await divisionMotion(ctx)
    },
    'venue-and-field-steps': async ctx => {
      const { web, ids, names, visit } = await openStageWeb(ctx, 'fields', {
        size: DESKTOP
      })
      const paths = stagePaths(ids)
      // Every league's times for the field, listed under its steps.
      const times = 'League time windows'
      await visit(paths.venue)
      await pageHolds(web, 'Step 1: Fields')
      await scrollTo(web.m, { text: 'Step 1: Fields' })
      await ctx.checkpoint(
        'owner-venue-steps',
        {
          readBack: async () => {
            const page = await pageText(web)
            inOrder(page, [
              names.park,
              'Step 1: Fields',
              'Step 2: Date windows',
              'Step 3: Blackout dates',
              'Owners'
            ])
          }
        },
        web.m
      )
      await keep(ctx, web, 'venue-steps-after')
      await visit(paths.field)
      await pageHolds(web, 'Step 1: Where it is')
      await scrollTo(web.m, { text: 'Step 1: Where it is' }, 'start')
      await ctx.checkpoint(
        'owner-field-steps',
        {
          readBack: async () => {
            const page = await pageText(web)
            inOrder(page, [
              'Step 1: Where it is',
              'Step 2: Field sizes',
              'Step 3: Date windows',
              'Step 4: Blackout dates'
            ])
            expect(page.toLowerCase()).not.includes('availability')
          }
        },
        web.m
      )
      await keep(ctx, web, 'field-steps-after')
      await visit(`${paths.field}?leagueId=${encodeURIComponent(ids.league)}`)
      await pageHolds(web, times)
      await scrollTo(web.m, { text: times })
      await ctx.checkpoint(
        'league-hours-unnumbered',
        {
          readBack: async () => {
            const page = await pageText(web)
            inOrder(page, ['Step 4: Blackout dates', times])
            expect(page).not.includes(times.toUpperCase())
            // The league's own hours and blackouts are on its own screen.
            expect(page).not.includes(`${names.league} hours`)
            expect(page).not.includes('League blackout dates')
          }
        },
        web.m
      )
      await keep(ctx, web, 'field-league-hours-after')
      const other = await second(ctx, 'neighbourAdmin', DESKTOP)
      await other.visit(paths.venue)
      await pageHolds(other.web, 'Request to co-own')
      await scrollTo(other.web.m, { text: 'Fields' })
      await ctx.checkpoint(
        'other-league-venue',
        {
          readBack: async () => {
            const page = await pageText(other.web)
            inOrder(page, ['Request to co-own', 'Fields', 'Owners', 'Map'])
            expect(page).not.includes('Step ')
            expect(page).not.includes('Date windows')
            expect(page).not.includes('Blackout dates')
          }
        },
        other.web.m
      )
      await keep(ctx, other.web, 'venue-steps-other-league-after')
      await other.visit(paths.field)
      await pageHolds(other.web, 'Where it is')
      await scrollTo(other.web.m, { text: 'Where it is' }, 'start')
      await ctx.checkpoint(
        'other-league-field',
        {
          readBack: async () => {
            const page = await pageText(other.web)
            inOrder(page, [
              'Where it is',
              'Field sizes',
              'Date windows',
              'Blackout dates'
            ])
            expect(page).not.includes('Step ')
            await labelled(other.web, 'Field name', false)
          }
        },
        other.web.m
      )
      await keep(ctx, other.web, 'field-steps-other-league-after')
    },
    'photo-in-place': async ctx => {
      const { web, ids, names, visit } = await openStageWeb(ctx, 'fields', {
        emulation: { observeNetwork: true }
      })
      const paths = stagePaths(ids)
      const venuePath = '/venues/' + must(ids.venue, 'venue')
      const photoOf = async (field?: string): Promise<string | undefined> => {
        const venue = await api<VenueDetail>(web, 'GET', venuePath)
        return field == null
          ? (venue.photoUrl ?? undefined)
          : (venue.fields.find(item => item.id === field)?.photoUrl ??
              undefined)
      }
      const fieldId = must(ids.field, 'Field 1')
      for (const [path, place, file, field] of [
        [paths.venue, names.park, 'venue-hero', undefined],
        [paths.field, 'Field 1', 'field-hero', fieldId]
      ] as const) {
        await visit(path)
        await labelled(web, `Add ${place} photo`)
        await toTop(web)
        // The venue's tile crosses from what it held to the new photo.
        const crossing = async (
          name: string,
          act: () => Promise<void>
        ): Promise<void> => {
          if (field !== undefined) {
            await act()
            return
          }
          let frames: TileFrame[] = []
          const report = await checkMotion(
            web.page,
            `venue-photo-${name}`,
            async () => {
              await slowPictures(web, async () => {
                frames = await eachFrame(web.page, TILE_FRAME, act)
              })
            },
            {
              dir: ctx.artifact('motion'),
              stripAlways: true
            }
          )
          expect(
            report.flags.map(flag => flag.detail),
            `the ${name} photo`
          ).deep.equals([])
          expect(report.changed, `the ${name} photo seen`).equals(true)
          writeFileSync(
            ctx.artifact(`venue-photo-${name}-frames.json`),
            JSON.stringify(frames)
          )
          // Never blank, however long the photo takes: what was there stands
          // until the photo has loaded, and the two cross.
          const held = frames.map(({ tile }) => tile)
          expect(Math.min(...held), `the ${name} photo's tile`).greaterThan(0.5)
          const partway = frames.filter(
            ({ photo }) => photo > 0.02 && photo < 0.95
          )
          expect(partway.length, `the ${name} photo fades in`).greaterThan(2)
        }
        await ctx.checkpoint(
          `${file}-add-pill`,
          {
            readBack: async () => {
              const page = await pageText(web)
              expect(page).includes('Add Photo')
              expect(page).not.includes('Add photo')
            }
          },
          web.m
        )
        await keep(ctx, web, `${file}-after`)
        await crossing('first', async () => {
          await givePhoto(
            ctx,
            web,
            `Add ${place} photo`,
            `${file}-1.png`,
            [0x3f, 0x7f, 0x2f]
          )
        })
        await labelled(web, `Change ${place} photo`)
        await toTop(web)
        const first = await photoOf(field)
        await ctx.checkpoint(
          `${file}-pencil`,
          {
            readBack: async () => {
              expect(first).not.equals(undefined)
              const page = await pageText(web)
              expect(page).not.includes('Change photo')
              expect(
                await web.page.evaluate((wanted: string) => {
                  const pill = [
                    ...document.querySelectorAll('[aria-label]')
                  ].find(node => node.getAttribute('aria-label') === wanted)
                  return (
                    pill !== undefined &&
                    pill.querySelector('[data-testid="edit-badge"]') !== null
                  )
                }, `Change ${place} photo`),
                'the pencil on the photo'
              ).equals(true)
            }
          },
          web.m
        )
        await keep(ctx, web, `${file}-pencil`)
        await crossing('next', async () => {
          await givePhoto(
            ctx,
            web,
            `Change ${place} photo`,
            `${file}-2.png`,
            [0x2f, 0x4f, 0x9f]
          )
        })
        await ctx.checkpoint(`${file}-changed`, {
          readBack: async () => {
            const changed = await photoOf(field)
            expect(changed).not.equals(undefined)
            expect(changed).not.equals(first)
          }
        })
      }
      // Another league's admin sees the photos, with no way to change them.
      const other = await second(ctx, 'neighbourAdmin', PHONE)
      for (const [path, place, file] of [
        [paths.venue, names.park, 'venue'],
        [paths.field, 'Field 1', 'field']
      ] as const) {
        await other.visit(path)
        await labelled(other.web, `${place} photo`)
        await ctx.checkpoint(`${file}-photo-locked`, {
          readBack: async () => {
            await labelled(other.web, `Add ${place} photo`, false)
            await labelled(other.web, `Change ${place} photo`, false)
            expect(
              await other.web.page.evaluate(
                () =>
                  document.querySelector('[data-testid="edit-badge"]') === null
              )
            ).equals(true)
          }
        })
      }
    },
    // E17: a venue with one field to offer is one choice in each of the field
    // picker's three hosts, and a field shown with its venue reads Venue/Field.
    'one-field-venues': async ctx => {
      const { web, ids, names, manifest, visit } = await openStageWeb(
        ctx,
        'setup'
      )
      const paths = stagePaths(ids)
      const world = await ctx.fixture(WORLD)
      must(world.ids.baysideVenue, 'Bayside Lot in the world')
      const bayside = `Bayside Lot ${manifest.nonce}`
      const parkField = `${names.park}/Field 1`
      const harborField = `${names.harbor}/Harbor Diamond`
      const lines: string[] = []
      const said = (out: unknown): void => {
        lines.push(JSON.stringify(out))
        console.log(`PROBE ${JSON.stringify(out)}`)
        writeFileSync(ctx.artifact('probe.jsonl'), lines.join('\n'))
      }
      const stageOf = Object.fromEntries(
        Object.entries(world.ids)
          .filter(([key]) => /Venue$/.test(key))
          .map(([key, id]) => [id, key])
      )
      await visit(`/games/${encodeURIComponent(ids.g1)}/settings`)
      await pageHolds(web, 'Swap home and away')
      await web.page.evaluate(`(() => {
        window.__lists = []; window.__opened = []
        const real = window.fetch
        window.fetch = async (...args) => {
          const url = String(args[0]?.url ?? args[0])
          const answer = await real(...args)
          if (/\\/venues\\?/.test(url)) answer.clone().json().then(body => { window.__lists.push([url.split('?')[1], (body.items ?? body).map(item => item.id)]) })
          const one = /\\/venues\\/([^/?]+)$/.exec(url)
          if (one) window.__opened.push(decodeURIComponent(one[1]))
          return answer
        }
      })()`)
      await tapUncovered(web.m, '[aria-label^="Field: "]')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', names.park)
      await new Promise(resolve => setTimeout(resolve, 2500))
      const lists = (await web.page.evaluate('window.__lists')) as Array<
        [string, string[]]
      >
      said({
        lists: lists.map(([query, found]) => [
          query,
          found.map(id => stageOf[id] ?? id)
        ])
      })
      const rowCss = labelCss(`${names.park}, ${EXAMPLE_PARK_ADDRESS}`)
      const count = Number(
        await web.page.evaluate(
          `document.querySelectorAll(${JSON.stringify(rowCss)}).length`
        )
      )
      for (let row = 0; row <= count; row++) {
        // Last of all, the test's own tap.
        if (row === count)
          await tapLabel(web, `${names.park}, ${EXAMPLE_PARK_ADDRESS}`)
        else
          await web.page.evaluate(
            `document.querySelectorAll(${JSON.stringify(rowCss)})[${row}].click()`
          )
        await new Promise(resolve => setTimeout(resolve, 1500))
        const text = String(
          await web.page.evaluate(
            `document.querySelector('[data-testid="field-picker"]').innerText`
          )
        )
        const opened = (await web.page.evaluate('window.__opened')) as string[]
        said({
          tap: row === count ? 'the test\u2019s' : row,
          venue: stageOf[String(opened.at(-1))] ?? opened.at(-1),
          text: text.replace(/\s+/g, ' ').slice(0, 90)
        })
        await tapText(web, 'Back')
        await labelled(web, 'Search venues')
      }
      if (lines.length > 0) return
      // Step 3: Harbor Field offers one game field, so tapping it adds that field.
      await visit(paths.division(ids.division))
      await pageHolds(web, 'Step 3: Select fields to use')
      await labelled(web, parkField)
      await tapLabel(web, 'Add a field from the registry')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', names.harbor)
      await tapLabel(web, `${names.harbor}, ${HARBOR_ADDRESS}`)
      await gone(web.page, 'Choose field')
      await pageHolds(web, 'Field added.')
      await labelled(web, harborField)
      await scrollTo(web.m, { text: 'Step 3: Select fields to use' }, 'start')
      await ctx.checkpoint(
        'one-tap-division',
        {
          readBack: async () => {
            expect(await labelText(web, harborField)).equals(
              `✓${harborField}50/70 · unclaimed`
            )
            expect(await labelText(web, parkField)).includes(parkField)
          }
        },
        web.m
      )
      await keep(ctx, web, 'place-labels-after')
      // Bayside Lot's only field is its Main field, with no size, so it has
      // no game field to offer; Back returns to the venues.
      await tapLabel(web, 'Add a field from the registry')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', bayside)
      await tapUncovered(web.m, `[aria-label^="${bayside}, "]`)
      await pageHolds(web, 'This venue has no game fields.')
      await tapText(web, 'Back')
      await labelled(web, 'Search venues')
      await tapText(web, 'Cancel')
      await gone(web.page, 'Choose field')
      // Schedule Practices: Bayside Lot's Main field, in one tap, by its venue alone.
      await visit(`${paths.division(ids.division)}/practices`)
      await pageHolds(web, 'Step 1: Select practice fields')
      await tapLabel(web, 'Add a practice field from the registry')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', bayside)
      await tapUncovered(web.m, `[aria-label^="${bayside}, "]`)
      await gone(web.page, 'Choose field')
      await labelled(web, bayside)
      await ctx.checkpoint(
        'one-tap-practices',
        {
          readBack: async () => {
            expect(await labelText(web, bayside)).equals(`✓${bayside}`)
          }
        },
        web.m
      )
      // Event Info's place line, before the game form below leaves an edit open.
      await visit(paths.gameInfo)
      await pageHolds(web, parkField)
      await toTop(web)
      await ctx.checkpoint(
        'place-line',
        {
          readBack: async () => {
            await pageHolds(web, parkField)
            expect(await pageText(web)).not.includes(`${names.park} · Field 1`)
          }
        },
        web.m
      )
      await keep(ctx, web, 'event-place-after')
      // The game form: Example Park's one field goes straight to its sizes.
      await visit(`/games/${encodeURIComponent(ids.g1)}/settings`)
      await pageHolds(web, 'Swap home and away')
      await tapUncovered(web.m, '[aria-label^="Field: "]')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', names.park)
      await tapLabel(web, `${names.park}, ${EXAMPLE_PARK_ADDRESS}`)
      await pageHolds(web, 'Choose size')
      await ctx.checkpoint(
        'one-field-sizes',
        {
          readBack: async () => {
            await labelled(web, 'Use 46/60')
            await labelled(web, 'Use 50/70')
            expect(
              await web.page.evaluate(
                () =>
                  document.querySelector('[aria-label^="Field 1, "]') === null
              )
            ).equals(true)
          }
        },
        web.m
      )
      await keep(ctx, web, 'one-field-picker-after')
      await tapText(web, 'Back')
      await labelled(web, `${names.park}, ${EXAMPLE_PARK_ADDRESS}`)
      await tapLabel(web, `${names.park}, ${EXAMPLE_PARK_ADDRESS}`)
      await tapLabel(web, 'Use 50/70')
      const row = `Field: ${parkField}, 50/70`
      await labelled(web, row)
      await scrollTo(web.m, { css: labelCss(row) })
      await ctx.checkpoint(
        'game-field-row',
        {
          readBack: async () => {
            await labelled(web, row)
          }
        },
        web.m
      )
      await keep(ctx, web, 'game-field-row-after')
    },
    // E24: a new venue starts with a Main field, kept as its last field and
    // renamed once the venue is claimed.
    'main-field': async ctx => {
      const { web, ids, manifest, visit } = await openStageWeb(ctx, 'setup')
      const paths = stagePaths(ids)
      const lakeside = `Lakeside Park ${manifest.nonce}`
      const address = '3 Demo Way, Demo City'
      const control = ctx.stack.control
      if (control == null)
        throw new BlockedError('this stack has no control routes')
      await control.call('PUT', 'places', {
        query: lakeside,
        answer: {
          id: `e2e-lakeside-park-${manifest.nonce}`,
          displayName: { text: lakeside },
          formattedAddress: address,
          location: { latitude: 34.002, longitude: 13.002 },
          primaryType: 'park'
        }
      })
      const found = await api<{ items: VenueSummary[] }>(
        web,
        'GET',
        `/venues?query=${encodeURIComponent(lakeside)}`
      )
      const placeId = must(
        found.items.find(item => item.name === lakeside)?.placeId,
        'the scripted place'
      )
      const venue = await api<VenueDetail>(web, 'POST', '/venues', {
        placeId,
        leagueId: ids.league
      })
      expect(venue.fields.map(field => [field.name, field.sizes])).deep.equals([
        ['Main field', []]
      ])
      expect(venue.claims.map(claim => claim.status)).deep.equals(['pending'])
      const venueId = must(venue.id ?? undefined, 'the new venue')
      const fieldId = venue.fields[0].id
      const venuePath = `/venues/${encodeURIComponent(venueId)}`
      const fieldPath = `${venuePath}/fields/${encodeURIComponent(fieldId)}`
      await visit(venuePath)
      await labelled(web, 'Open Main field')
      await scrollTo(web.m, { css: labelCss('Add field') })
      await ctx.checkpoint(
        'main-field-created',
        {
          readBack: async () => {
            await pageHolds(web, 'Practice only')
            await labelled(web, 'Delete Main field', false)
            await labelled(web, 'Add field')
            expect(
              (await named(web, 'Add')).filter(each => each.inHeader)
            ).deep.equals([])
          }
        },
        web.m
      )
      await keep(ctx, web, 'main-field-venue-after')
      // Before the claim counts: the last field stays, and keeps its name.
      const refused = await apiCall(web, 'DELETE', fieldPath)
      expect(refused.status).equals(409)
      expect(JSON.stringify(refused.body)).includes(
        'A venue needs at least one field. Add another field before deleting this one.'
      )
      expect(
        (await api<VenueDetail>(web, 'GET', venuePath)).fields.map(
          field => field.id
        )
      ).deep.equals([fieldId])
      await visit(fieldPath)
      await pageHolds(
        web,
        'This field can be renamed once the venue is claimed.'
      )
      await scrollTo(web.m, { css: labelCss('Field name') })
      await ctx.checkpoint(
        'main-field-locked',
        {
          readBack: async () => {
            expect(await editable(web, 'Field name')).equals(false)
            expect(await pageText(web)).not.includes('Save name')
          }
        },
        web.m
      )
      await keep(ctx, web, 'main-field-name-after')
      expect(
        (await apiCall(web, 'PUT', fieldPath, { name: 'North diamond' })).status
      ).equals(409)
      // Schedule Practices: the venue's only Main field, by its venue alone.
      const practices = `${paths.division(ids.division)}/practices`
      await visit(practices)
      await pageHolds(web, 'Step 1: Select practice fields')
      await tapLabel(web, 'Add a practice field from the registry')
      await pageHolds(web, 'Choose field')
      await fillLabel(web, 'Search venues', lakeside)
      await tapLabel(web, `${lakeside}, ${address}`)
      await gone(web.page, 'Choose field')
      await labelled(web, lakeside)
      await toTop(web)
      await ctx.checkpoint(
        'venue-alone-label',
        {
          readBack: async () => {
            expect(await labelText(web, lakeside)).equals(`✓${lakeside}`)
          }
        },
        web.m
      )
      await keep(ctx, web, 'venue-alone-label-after')
      // The site administrator approves the claim; the name opens.
      const site = await second(ctx, 'siteAdmin', PHONE)
      await api(
        site.web,
        'POST',
        `${venuePath}/claims/${encodeURIComponent(venue.claims[0].id)}/decisions`,
        { decision: 'approve' }
      )
      await visit(fieldPath)
      await labelled(web, 'Field name')
      await gone(
        web.page,
        'This field can be renamed once the venue is claimed.'
      )
      expect(await editable(web, 'Field name')).equals(true)
      await fillLabel(web, 'Field name', 'North diamond')
      await tapText(web, 'Save name')
      await pageHolds(web, 'Name saved.')
      expect(
        (await api<VenueDetail>(web, 'GET', venuePath)).fields.map(field => [
          field.id,
          field.name
        ])
      ).deep.equals([[fieldId, 'North diamond']])
      const renamed = `${lakeside}/North diamond`
      await visit(practices)
      await labelled(web, renamed)
      await toTop(web)
      await ctx.checkpoint(
        'main-field-renamed',
        {
          readBack: async () => {
            expect(await labelText(web, renamed)).equals(`✓${renamed}`)
          }
        },
        web.m
      )
      await keep(ctx, web, 'practice-fields-after')
      // A second field brings back Delete on both; deleting it hides it again.
      await visit(venuePath)
      await tapUncovered(web.m, labelCss('Add field'))
      await pageHolds(web, 'The sizes it can be set up in.')
      await fillLabel(web, 'Field name', 'South diamond')
      await tapText(web, 'Add field')
      await pageHolds(web, 'South diamond added.')
      await labelled(web, 'Delete North diamond')
      await labelled(web, 'Delete South diamond')
      await tapLabel(web, 'Delete South diamond')
      await pageHolds(web, 'Delete South diamond?')
      await tapText(web, 'Delete')
      await labelled(web, 'Open South diamond', false)
      await ctx.checkpoint(
        'last-field-kept',
        {
          readBack: async () => {
            await labelled(web, 'Open North diamond')
            await labelled(web, 'Delete North diamond', false)
            expect(
              (await api<VenueDetail>(web, 'GET', venuePath)).fields.map(
                field => field.name
              )
            ).deep.equals(['North diamond'])
          }
        },
        web.m
      )
    }
  }
})
