import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ElementHandle } from 'puppeteer'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/dateEditorRows.ts`):
 * date windows, blackout dates and timed blackouts coming, going and changing
 * on the five screens that edit them, with their dialogs and error lines.
 * It bundles those screens over a fake client (`dateEditorScreens.tsx`) as it
 * loads and opens them from the disk, so it needs no stack, and removes the
 * bundle as the process ends.
 * `DATE_EDITOR_SCREENS=venue,field` runs only those screens' steps.
 */
const out = mkdtempSync(join(tmpdir(), 'date-editor-rows-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'dateEditorScreens.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the screens did not bundle')
const url = pathToFileURL(join(out, 'index.html')).href

/**
 * The topmost control whose name (its label, else its words) is, or with
 * `starts` begins with, this: a dialog's over the page's, and never one that
 * is leaving.
 */
async function control(
  page: JobPage,
  name: string,
  starts = false
): Promise<ElementHandle<HTMLElement>> {
  const found = await page.waitForFunction(
    (wanted: string, prefix: boolean) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="button"], [role="switch"], [role="radio"], [role="tab"], [aria-label]'
        )
      )
        .filter(
          node =>
            node.closest('[aria-hidden="true"]') === null &&
            node.getClientRects().length > 0
        )
        .reverse()
        .find(node => {
          const label = node.getAttribute('aria-label')
          const own =
            label === null || label === '' ? String(node.textContent) : label
          return prefix ? own.startsWith(wanted) : own === wanted
        }),
    { polling: 50, timeout: 5000 },
    name,
    starts
  )
  return found.asElement() as ElementHandle<HTMLElement>
}

// The functions a page runs hold no `??` or `?.`: they reach it as built, whose
// helpers for those are not there.

/** Presses a control, once whatever brought it in has come to rest. */
async function tap(page: JobPage, name: string, starts = false): Promise<void> {
  const node = await control(page, name, starts)
  await node.evaluate(async element => {
    let still = 0
    let last = NaN
    for (let frame = 0; still < 3 && frame < 60; frame++) {
      const { top, bottom } = element.getBoundingClientRect()
      const there = top === last && bottom > 0 && top < window.innerHeight
      still = there ? still + 1 : 0
      last = top
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
  })
  await node.click()
}

/** Brings a control to the middle of the page, so its tap scrolls nothing. */
async function show(
  page: JobPage,
  name: string,
  starts = false
): Promise<void> {
  const node = await control(page, name, starts)
  await node.evaluate(element => {
    element.scrollIntoView({ block: 'center' })
  })
}

const LONG = new Intl.DateTimeFormat('en', {
  timeZone: 'UTC',
  dateStyle: 'full'
})
/** `2027-03-01` as a card names it: `Monday, March 1, 2027`. */
const long = (day: string): string => LONG.format(new Date(`${day}T12:00:00Z`))
const march = (day: number): string => `2027-03-${String(day).padStart(2, '0')}`

const USE = 'Use this range'
const ADD_WINDOW = 'Add date window'
const ADD_BLACKOUT = 'Add blackout dates'

/** Opens a dialog and picks a range in it, all but the closing tap. */
async function picked(
  page: JobPage,
  opener: string,
  from: number,
  to: number
): Promise<void> {
  await show(page, opener, true)
  await tap(page, opener, true)
  await tap(page, march(from))
  await tap(page, march(to))
}

/** Opens the blackout dialog and turns `All day` off. */
async function partOfADay(page: JobPage): Promise<void> {
  await show(page, ADD_BLACKOUT)
  await tap(page, ADD_BLACKOUT)
  await tap(page, 'All day')
  await control(page, 'Blackout start time')
}

const use = async (page: JobPage): Promise<void> => {
  await tap(page, USE)
}

/** What each screen calls its windows, in every accessible name. */
const LABELS = {
  division: 'Windows',
  practices: 'Date window',
  venue: 'Default hours',
  field: 'Field hours',
  league: 'League hours'
}
type Host = keyof typeof LABELS

const windowName = (host: Host, day: number): string =>
  `${LABELS[host]} from ${long(march(day))}`

/** A tap of a control of the page, brought into view first. */
const press = (
  label: string,
  name: string,
  more: Partial<MotionStep> = {}
): MotionStep => ({
  label,
  prepare: async page => {
    await show(page, name, true)
  },
  act: async page => {
    await tap(page, name, true)
  },
  ...more
})

const choose = (
  label: string,
  opener: string,
  from: number,
  to: number,
  more: Partial<MotionStep> = {}
): MotionStep => ({
  label,
  prepare: async page => {
    await picked(page, opener, from, to)
  },
  act: use,
  ...more
})

/** Makes a change whose save is then refused, once the change has settled. */
const refused = (step: MotionStep): MotionStep => ({
  ...step,
  prepare: async page => {
    await step.prepare?.(page)
    await page.evaluate(() => {
      window.refuseNext = true
    })
    await step.act(page)
    await page.evaluate(
      async () => await new Promise(resolve => setTimeout(resolve, 600))
    )
  },
  act: async page => {
    await page.evaluate(() => {
      window.refuse()
    })
  }
})

// Tall, so what is below a card is in view as the card comes or goes.
const TALL = { width: 402, height: 1800 }

/** The first step of a screen opens it, with `query` added to its address. */
const opening = (
  host: Host,
  step: MotionStep,
  viewport = TALL,
  query = ''
): MotionStep => ({
  ...step,
  prepare: async page => {
    await page.setViewport(viewport)
    await page.goto(`${url}?screen=${host}${query}`)
    await control(page, ADD_BLACKOUT)
    // The pin map, which has no key here, has given up loading.
    if (host === 'venue' || host === 'field')
      await page.waitForSelector('[data-testid="pin-map-retry"]')
    await step.prepare?.(page)
  }
})

/** Clicks a control where it is, in view or not, waiting for nothing. */
async function click(page: JobPage, name: string): Promise<void> {
  const node = await control(page, name, true)
  await node.evaluate(element => {
    element.click()
  })
}

const wait = async (page: JobPage, ms: number): Promise<void> => {
  await page.evaluate(
    async (time: number) =>
      await new Promise(resolve => setTimeout(resolve, time)),
    ms
  )
}

/**
 * A control pressed on a phone's page as long as it is in the app, scrolled to
 * its end, which the change then brings up.
 */
const atPageEnd = (
  host: Host,
  label: string,
  name: string,
  ignore?: MotionStep['ignore']
): MotionStep =>
  opening(
    host,
    {
      label: `${host}: ${label} at the page’s end`,
      ignore,
      prepare: async page => {
        await page.evaluate(() => {
          for (const node of Array.from(document.querySelectorAll('div')))
            if (/auto|scroll/.test(getComputedStyle(node).overflowY))
              node.scrollTop = node.scrollHeight
        })
      },
      act: async page => {
        await click(page, name)
      }
    },
    { width: 402, height: 874 },
    '&end'
  )

// A practice window's test id is its card's place, so a card that moves up or
// down a place takes another; the card itself does not change.
const PLACES = /^practice-block-\d+$/

// The edge of a card that grows or shrinks uncovers a row of its week's hours,
// or covers it, within one frame. Nothing pops: the card's own title, dates
// and Remove are sampled as it fades and moves.
const WEEK = [/^\d+[ap]$/, /^week-(end|block)-/]
// The same edge, passing the pill under a week's cards as they go together.
const PILL_UNDER = ['settings-pill-button', ADD_WINDOW]
// A row whose note comes grows, its words and Remove each sampled on their
// own; the box around them has no edge to see.
const NOTED = ['relationship-action-row']
// The title's column takes the room a shorter range leaves, its word unmoved.
const TITLE = ['Dates']

/** The six changes every screen makes: a window, a blackout, a timed blackout. */
function rows(host: Host): MotionStep[] {
  const ignore = [
    ...WEEK,
    ...(host === 'practices' ? [PLACES] : []),
    ...(host === 'venue' ? NOTED : [])
  ]
  return [
    opening(
      host,
      choose(`${host}: add a date window`, ADD_WINDOW, 22, 27, { ignore })
    ),
    press(`${host}: remove a date window`, `Remove ${windowName(host, 1)}`, {
      ignore
    }),
    choose(`${host}: add a blackout date`, ADD_BLACKOUT, 26, 26),
    press(
      `${host}: remove a blackout date`,
      `Remove blackout ${long(march(8))}`
    ),
    {
      label: `${host}: add a timed blackout`,
      prepare: async page => {
        await partOfADay(page)
        await tap(page, march(10))
      },
      act: use
    },
    press(
      `${host}: remove a timed blackout`,
      `Remove blackout ${long(march(10))}`
    )
  ]
}

/**
 * A window whose dates change keeps its card, whose controls' names hold
 * those dates: their words are sampled on their own.
 */
const REDATED = [/^Dates of /, /^Remove /, / from \w+, \w+ \d+, \d{4}/]

// The segmented pill slides its fill with Reduce Motion on too, wherever it is
// drawn; what these steps judge is the date controls beside it.
const PILL = ['segmented-pill-fill']

// Where a range takes two lines and one date takes one: a phone at its largest
// display size, and a narrow one.
const NARROW = [320, 360].map(width => ({ width, height: 1800 }))

/** The first step of the page of rows opens it. */
const openingRows = (step: MotionStep): MotionStep => ({
  ...step,
  prepare: async page => {
    await page.setViewport(TALL)
    await page.goto(`${url}?screen=rows`)
    await control(page, 'Dates of ', true)
    await step.prepare?.(page)
  }
})

const toNoEnd = (label: string): MotionStep => ({
  label,
  ignore: [...REDATED, ...NOTED, ...TITLE],
  prepare: async page => {
    const opener = `Dates of ${windowName('venue', 1)}`
    await show(page, opener, true)
    await tap(page, opener, true)
    await tap(page, march(2))
  },
  act: async page => {
    await tap(page, 'No end date')
  }
})

const STEPS: Record<Host | 'rows', MotionStep[]> = {
  division: [
    ...rows('division'),
    // March 15 and 22 are left.
    choose(
      'division: re-date a window past its neighbour',
      `Dates of ${windowName('division', 15)}`,
      29,
      31,
      { ignore: REDATED }
    ),
    choose('division: a refused overlap', ADD_WINDOW, 24, 25),
    choose('division: the next kept window', ADD_WINDOW, 8, 9),
    choose('division: the first range of a join', ADD_BLACKOUT, 15, 16),
    // March 12 to 13 and March 15 to 16 join over the 14th.
    choose('division: join two blackout ranges', ADD_BLACKOUT, 14, 14, {
      ignore: [/^Remove blackout /]
    }),
    {
      label: 'division: copy from another division',
      // The sheet slides off or fades in a dialog that stays whole until then.
      ignore: [...WEEK, '[dialog]'],
      prepare: async page => {
        await show(page, 'Copy from another division')
        await tap(page, 'Copy from another division')
        await tap(page, 'Demo Playoffs')
        await control(page, 'Replace game windows')
      },
      act: async page => {
        await tap(page, 'Replace game windows')
      }
    },
    press(
      'division: remove a copied window',
      `Remove ${windowName('division', 1)}`,
      { ignore: WEEK }
    ),
    press(
      'division: remove the last window',
      `Remove ${windowName('division', 22)}`,
      { ignore: WEEK }
    ),
    choose('division: add the first window', ADD_WINDOW, 1, 2, {
      ignore: WEEK
    }),
    {
      label: 'division: cancel the add dialog',
      prepare: async page => {
        await show(page, ADD_WINDOW)
        await tap(page, ADD_WINDOW)
        await control(page, USE)
      },
      act: async page => {
        await tap(page, 'Cancel')
      }
    }
  ],
  practices: [
    ...rows('practices'),
    atPageEnd(
      'practices',
      'remove the last blackout',
      `Remove blackout ${long(march(12))}`
    ),
    atPageEnd(
      'practices',
      'remove a date window',
      `Remove ${windowName('practices', 15)}`,
      [...WEEK, PLACES]
    ),
    opening('practices', {
      label: 'practices: remove a blackout date as it comes',
      prepare: async page => {
        await picked(page, ADD_BLACKOUT, 26, 27)
      },
      act: async page => {
        await tap(page, USE)
        await wait(page, 120)
        await click(page, `Remove blackout ${long(march(26))}`)
      }
    })
  ],
  venue: [
    // March 15 has no end: the window added after it says where it stops.
    ...rows('venue'),
    choose('venue: add a window before one', ADD_WINDOW, 1, 6),
    toNoEnd('venue: re-date a window to no end'),
    refused(
      press(
        'venue: a refused blackout removal',
        `Remove blackout ${long(march(12))}`
      )
    ),
    press('venue: the next kept removal', `Remove blackout ${long(march(26))}`),
    // Near the page's top, so the error line comes in view of the card.
    refused(
      press(
        'venue: a refused window removal',
        `Remove ${windowName('venue', 2)}`,
        { ignore: [...WEEK, ...NOTED] }
      )
    ),
    {
      label: 'venue: All day off',
      prepare: async page => {
        await show(page, ADD_BLACKOUT)
        await tap(page, ADD_BLACKOUT)
        await control(page, 'All day')
      },
      act: async page => {
        await tap(page, 'All day')
      }
    },
    {
      label: 'venue: choose a start time',
      // The blackout dialog is one again as the list over it goes.
      ignore: ['[dialog]'],
      prepare: async page => {
        await tap(page, 'Blackout start time')
        await show(page, '10:00 AM')
      },
      act: async page => {
        await tap(page, '10:00 AM')
      }
    },
    {
      label: 'venue: All day on',
      act: async page => {
        await tap(page, 'All day')
      }
    },
    opening('venue', {
      label: 'venue: remove a blackout date as another comes',
      prepare: async page => {
        await picked(page, ADD_BLACKOUT, 26, 27)
      },
      act: async page => {
        await tap(page, USE)
        await wait(page, 80)
        await click(page, `Remove blackout ${long(march(8))}`)
      }
    }),
    ...NARROW.map(size =>
      opening(
        'venue',
        toNoEnd(`venue: re-date a window to no end, ${size.width} wide`),
        size
      )
    )
  ],
  field: [
    ...rows('field'),
    press('field: its own hours to the venue’s', 'Venue hours', {
      ignore: [...PILL, ...WEEK]
    }),
    press('field: back to its own hours', 'Its own hours', {
      ignore: [...PILL, ...WEEK]
    }),
    choose('field: choose its own dates again', 'Dates: ', 3, 9, {
      prepare: async page => {
        for (let time = 0; time < 2; time++) {
          if (time > 0) {
            await tap(page, USE)
            await wait(page, 1200)
          }
          await picked(page, 'Dates: ', 3, 9)
        }
      }
    }),
    ...NARROW.flatMap(size => [
      opening(
        'field',
        press(
          `field: its own hours to the venue’s, ${size.width} wide`,
          'Venue hours',
          { ignore: [...PILL, ...WEEK] }
        ),
        size
      ),
      press(
        `field: back to its own hours, ${size.width} wide`,
        'Its own hours',
        { ignore: [...PILL, ...WEEK] }
      )
    ])
  ],
  league: [
    ...rows('league'),
    refused(
      press(
        'league: a refused save puts the window back',
        `Remove ${windowName('league', 22)}`,
        { ignore: WEEK }
      )
    ),
    press('league: Use league hours off', 'Use league hours', {
      ignore: [...WEEK, ...PILL_UNDER]
    }),
    press('league: Use league hours on', 'Use league hours', {
      ignore: [...WEEK, ...PILL_UNDER]
    }),
    atPageEnd(
      'league',
      'remove the last blackout',
      `Remove blackout ${long(march(12))}`
    )
  ],
  rows: [
    openingRows(
      choose('rows: choose the first dates', 'Dates of ', 3, 9, {
        ignore: TITLE
      })
    ),
    {
      label: 'rows: a count of another length',
      act: async page => {
        await page.evaluate(() => {
          window.setCount('2 · 1 pending')
        })
      }
    }
  ]
}

const asked = process.env.DATE_EDITOR_SCREENS?.split(',')

const job: MotionJob = {
  url: `${url}?screen=division`,
  viewport: TALL,
  // Past the wait for a save's answer, which can lock and unlock the page.
  quietMs: 450,
  stripAlways: true,
  steps: Object.entries(STEPS).flatMap(([host, steps]) =>
    asked == null || asked.includes(host) ? steps : []
  )
}

export default job
