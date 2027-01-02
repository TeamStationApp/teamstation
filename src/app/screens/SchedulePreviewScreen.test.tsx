import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { TIME_LIMIT_CAUSE } from '../../common/autoScheduler/capacity'
import type {
  FairnessRow,
  PlannedGame,
  ScheduleOption
} from '../../common/autoScheduler/types'
import { foreignZoneName } from '../../common/eventTime'
import type {
  PlannedPractice,
  PracticeShortfall
} from '../../common/practiceScheduler/types'
import type {
  AddedGame,
  BuildSession,
  SchedulePreview
} from '../../common/schedulePreviews'
import { EngineFailureError } from '../../common/scheduler/wire'
import { MAIN_FIELD } from '../../common/venues'
import { countFormats } from '../../test/countFormats'
import {
  copyOf,
  firstStanding,
  leaves,
  standing,
  standingText
} from '../../test/fadingCopy'
import { innerProp, propsAbove, propsOf } from '../../test/fiberProps'
import { FRAME_MS, installFrameClock, runFrames } from '../../test/frameClock'
import {
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { holdTimers } from '../../test/heldTimers'
import { layOutEach, onPhone } from '../../test/revealDom'
import {
  chooseCalendarDate,
  hasLabel,
  tapLabel,
  tapText
} from '../../test/venueDom'
import { fakeWindowSize } from '../../test/windowSize'
import { Expanding } from '../components/Expanding'
import { ListRow, type ListRowProps } from '../components/ListRow'
import {
  PickerDialog,
  type PickerDialogProps
} from '../components/PickerDialog'
import { PickerScene, type PickerSceneProps } from '../components/PickerScene'
import { Reveal, type RevealProps } from '../components/Reveal'
import { PAGE_MS } from '../components/TabPages'
import {
  addRunLeague,
  removeRunLeague,
  schedulerRun
} from '../scheduling/schedulerRun'
import { type Brief, CalendarRows } from './previewRows'
import {
  boxTimeLabel,
  fairnessLine,
  GameBox,
  gameTimeLabel,
  SchedulePreviewScreen
} from './SchedulePreviewScreen'

/** Whether the Add game button is on the page. */
function addGameShown(): boolean {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].some(
    node => node.textContent === 'Add game'
  )
}

/** Whether the views are the very same ones. */
const same = (now: HTMLElement[], before: HTMLElement[]): boolean =>
  now.length === before.length &&
  now.every((node, index) => node === before[index])

/** What a view was last drawn with: the same object until it is drawn again. */
function drawnWith(node: HTMLElement): unknown {
  const key = Object.keys(node).find(name => name.startsWith('__reactProps'))!
  return (node as unknown as Record<string, unknown>)[key]
}

/** Whether Recalculate is drawn greyed out. */
function recalculateDisabled(): boolean {
  const button = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(node => node.textContent === 'Recalculate')
  expect(button, 'Recalculate').not.equals(undefined)
  return button!.getAttribute('aria-disabled') === 'true'
}

function game(key: string, overrides: Partial<PlannedGame> = {}): PlannedGame {
  return {
    key,
    divisionId: 'sea_a',
    homeTeamId: 'tem_hawks',
    awayTeamId: 'tem_owls',
    exhibition: false,
    fieldId: 'fld_one',
    size: '50/70',
    startAt: '2027-04-17T12:00:00.000Z',
    endAt: '2027-04-17T13:30:00.000Z',
    ...overrides
  }
}

function fairness(
  teamId: string,
  overrides: Partial<FairnessRow> = {}
): FairnessRow {
  return {
    teamId,
    divisionId: 'sea_a',
    regularGames: 4,
    mornings: 2,
    afternoons: 2,
    evenings: 1,
    weekdays: [0, 1, 0, 0, 0, 0, 4],
    shortestGapDays: 3,
    longestGapDays: 14,
    doubleheaders: 0,
    ...overrides
  }
}

function option(overrides: Partial<ScheduleOption> = {}): ScheduleOption {
  return {
    games: [
      game('g1'),
      game('g2', {
        homeTeamId: 'tem_foxes',
        awayTeamId: 'tem_otters',
        exhibition: true,
        startAt: '2027-04-24T12:00:00.000Z',
        endAt: '2027-04-24T13:30:00.000Z'
      })
    ],
    fairness: [
      fairness('tem_hawks'),
      fairness('tem_otters', {
        regularGames: 1,
        doubleheaders: 1,
        shortestGapDays: null,
        longestGapDays: null,
        weekdays: [0, 0, 0, 0, 0, 0, 0]
      })
    ],
    reasons: [],
    unmet: [],
    score: [0],
    ...overrides
  }
}

function previewOf(overrides: Partial<SchedulePreview> = {}): SchedulePreview {
  return {
    id: 'spv_one',
    leagueId: 'lea_a',
    mode: 'full',
    existing: 'replace',
    status: 'open',
    createdAt: '2026-10-22T12:00:00.000Z',
    options: [
      option({
        unmet: [
          {
            divisionId: 'sea_a',
            message:
              'every team gets 3 of the 4 requested regular-season games',
            cause: 'not enough 50/70 field time to give every team 4 games'
          }
        ]
      }),
      option({ reasons: ['Demo Hawks plays 4 of its 5 games on Saturdays'] })
    ],
    blocking: null,
    provenOptimal: true,
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    replacing: 2,
    publishedOption: null,
    publishedAt: null,
    published: [],
    teams: [
      { id: 'tem_hawks', name: 'Demo Hawks' },
      { id: 'tem_owls', name: 'Demo Owls' },
      { id: 'tem_foxes', name: 'Demo Foxes' },
      { id: 'tem_otters', name: 'Demo Otters' }
    ],
    divisions: [
      {
        id: 'sea_a',
        name: 'Demo Regular',
        // The division's stored zone, which no time is read in.
        timezone: 'UTC',
        gameMinutes: 90,
        startsOn: '2027-03-01',
        // Every active team, a flagged exhibition team included.
        participants: ['tem_hawks', 'tem_owls', 'tem_foxes', 'tem_otters']
      }
    ],
    fields: [
      {
        id: 'fld_one',
        name: 'Field 1',
        venueName: 'Example Park',
        byVenue: false,
        sizes: ['46/60', '50/70'],
        timezone: 'America/New_York'
      }
    ],
    ...overrides
  }
}

function fakeClient(
  first: SchedulePreview | Error,
  options: {
    failEdit?: boolean
    /** The device's recalculation, given the modal's session. */
    engine?: (session: BuildSession) => Promise<void>
    /** Where each game stands once published; else the second one waits. */
    published?: SchedulePreview['published']
    /** The practices an added game takes the place of. */
    displaced?: string[]
  } = {}
): {
  client: TeamStationClient
  edits: Array<{
    option: number
    rejectedGameKeys?: string[]
    addedGames?: AddedGame[]
  }>
  builds: unknown[]
  publishes: number[]
} {
  let current = first instanceof Error ? previewOf() : first
  let reads = 0
  /** As a write answers: without the options' practices, which the page has. */
  const answered = (): SchedulePreview => ({
    ...current,
    options: current.options.map(
      ({ practices, shortfalls, joinedTeamIds, bookedOver, ...rest }) => rest
    )
  })
  const record = {
    edits: [] as Array<{
      option: number
      rejectedGameKeys?: string[]
      addedGames?: AddedGame[]
    }>,
    builds: [] as unknown[],
    publishes: [] as number[],
    client: undefined as unknown as TeamStationClient
  }
  record.client = {
    schedulePreview: async () => {
      reads++
      if (first instanceof Error && reads === 1) throw first
      return current
    },
    editSchedulePreview: async (
      _id: string,
      edits: {
        option: number
        rejectedGameKeys?: string[]
        addedGames?: AddedGame[]
      }
    ) => {
      record.edits.push(edits)
      if (options.failEdit === true)
        throw new Error(
          'Another game on Field 1 at Example Park is too close to this one.'
        )
      // A published game stays listed, rejected, as the server has it.
      if (current.status === 'published') {
        const rejected = new Set(edits.rejectedGameKeys)
        current = {
          ...current,
          published: current.published.map(item =>
            rejected.has(item.gameKey) ? { ...item, state: 'rejected' } : item
          )
        }
        return answered()
      }
      current = {
        ...current,
        edits: {
          option: edits.option,
          rejectedGameKeys: [
            ...current.edits.rejectedGameKeys,
            ...(edits.rejectedGameKeys ?? [])
          ],
          addedGames: [
            ...current.edits.addedGames,
            ...(edits.addedGames ?? []).map((item, index) => ({
              key: `added:${index}`,
              ...item
            }))
          ],
          ...(edits.addedGames != null &&
            options.displaced != null && {
              displacedPracticeKeys: [
                ...(current.edits.displacedPracticeKeys ?? []),
                ...options.displaced
              ]
            })
        }
      }
      return answered()
    },
    buildSchedulePreview: async (
      _leagueId: string,
      request: unknown,
      session: BuildSession
    ) => {
      record.builds.push(request)
      await options.engine?.(session)
      return { ...current, id: 'spv_two' }
    },
    publishSchedulePreview: async (_id: string, chosen: number) => {
      record.publishes.push(chosen)
      current = {
        ...current,
        status: 'published',
        publishedOption: chosen,
        publishedAt: '2026-10-22T13:00:00.000Z',
        published: options.published ?? [
          { gameKey: 'g1', gameId: 'gam_1', state: 'scheduled' },
          { gameKey: 'g2', gameId: null, state: 'awaiting' }
        ]
      }
      return {
        preview: answered(),
        scheduled: 1,
        awaiting: 1,
        removed: 2
      }
    }
  } as unknown as TeamStationClient
  return record
}

async function show(
  client: TeamStationClient,
  opened: string[] = [],
  /** What it says in the app's toast. */
  said: string[] = []
): Promise<void> {
  await mount(
    <SchedulePreviewScreen
      client={client}
      leagueId="lea_a"
      previewId="spv_one"
      onOpenPreview={id => {
        opened.push(id)
      }}
      onNotice={notice => {
        said.push(notice)
      }}
    />
  )
  await settle(50)
}

describe('a schedule preview', () => {
  afterEach(unmount)
  // The viewer is in Pacific Time; Field 1 is in New York.
  const zone = process.env.TZ
  before(() => {
    process.env.TZ = 'America/Los_Angeles'
  })
  after(() => {
    if (zone == null) delete process.env.TZ
    else process.env.TZ = zone
  })

  it('shows a time in the viewer’s zone, naming the field’s zone and start there when it differs', () => {
    expect(
      foreignZoneName(
        '2027-07-01T16:00:00.000Z',
        'America/New_York',
        'America/Los_Angeles'
      )
    ).equals('EDT')
    expect(
      foreignZoneName(
        '2027-01-01T16:00:00.000Z',
        'America/New_York',
        'America/New_York'
      )
    ).equals('')
    const noon = { startAt: '2027-07-01T16:00:00.000Z', endAt: null }
    // A Los Angeles viewer of a New York field.
    expect(gameTimeLabel(noon, 'America/New_York')).equals(
      'Thursday, July 1, 9:00 AM – 12:00 PM · 12:00 PM EDT at the field'
    )
    // A field in the viewer's own zone, or none, adds nothing.
    const range = gameTimeLabel(noon, 'America/Los_Angeles')
    expect(range).equals('Thursday, July 1, 9:00 AM – 12:00 PM')
    expect(gameTimeLabel(noon, undefined)).equals(range)
    // A start on another day there names its weekday.
    expect(
      gameTimeLabel(
        { startAt: '2027-07-02T03:30:00.000Z', endAt: '2027-07-02T05:00:00Z' },
        'Asia/Tokyo'
      )
    ).equals(
      'Thursday, July 1, 8:30 PM – 10:00 PM · Fri 12:30 PM GMT+9 at the field'
    )
    // Read by a New York viewer, the same game names no zone.
    expect(gameTimeLabel(noon, 'America/New_York', 'America/New_York')).equals(
      'Thursday, July 1, 12:00 PM – 3:00 PM'
    )
  })

  it('draws the calendar once its pane is measured, at that width from the first', async () => {
    const own = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetWidth'
    )!
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 1400
    })
    // Every width the calendar is drawn at, the first render's included.
    const widths = new Set<string>()
    const seen = new MutationObserver(() => {
      const week = document.querySelector('[data-testid="preview-game"]')
      for (let at = week?.parentElement; at != null; at = at.parentElement)
        if (at.style.width.endsWith('px')) widths.add(at.style.width)
    })
    seen.observe(document.body, { childList: true, subtree: true })
    try {
      await show(fakeClient(previewOf()).client)
      expect(standing('[data-testid="preview-game"]').length).greaterThan(0)
      expect([...widths]).deep.equals(['1400px'])
    } finally {
      seen.disconnect()
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', own)
    }
  })

  it('reads a team’s fairness plainly', () => {
    expect(fairnessLine(fairness('tem_hawks'))).equals(
      '4 games · Mon 1, Sat 4 · 2 mornings, 2 afternoons, 1 evening · 3–14 days apart'
    )
    expect(
      fairnessLine(
        fairness('tem_otters', {
          regularGames: 3,
          weekdays: [0, 0, 0, 0, 0, 0, 0],
          shortestGapDays: null,
          longestGapDays: null,
          doubleheaders: 2
        })
      )
    ).equals(
      '3 games · no days · 2 mornings, 2 afternoons, 1 evening · 2 doubleheaders'
    )
  })

  it('reads a box’s time in the viewer’s zone, with the field’s when it differs', () => {
    const morning = {
      startAt: '2027-07-01T16:00:00.000Z',
      endAt: '2027-07-01T18:00:00.000Z'
    }
    // A Los Angeles viewer of a New York field.
    expect(boxTimeLabel(morning, 'America/New_York')).equals(
      '9 - 11 AM · 12 - 2 PM EDT at the field'
    )
    // The viewer's own zone, or no field, adds nothing.
    expect(boxTimeLabel(morning, 'America/Los_Angeles')).equals('9 - 11 AM')
    expect(boxTimeLabel(morning, undefined)).equals('9 - 11 AM')
    // Read by a New York viewer, the same game names no zone.
    expect(
      boxTimeLabel(morning, 'America/New_York', 'America/New_York')
    ).equals('12 - 2 PM')
    // The field's start on another day names its weekday.
    expect(
      boxTimeLabel(
        {
          startAt: '2027-07-02T03:30:00.000Z',
          endAt: '2027-07-02T05:00:00.000Z'
        },
        'Asia/Tokyo'
      )
    ).equals('8:30 - 10 PM · Fri 12:30 - 2 PM GMT+9 at the field')
    // With no end, each start alone.
    expect(
      boxTimeLabel({ ...morning, endAt: null }, 'America/New_York')
    ).equals('9 AM · 12 PM EDT at the field')
  })

  it('loads after a failure, and shows the options, their reasons and what couldn’t be met', async () => {
    const fake = fakeClient(new Error('down'))
    await show(fake.client)
    expect(text()).includes('could not load')
    await press('Retry')
    await settle(50)
    expect(text()).includes('Option 1 · Recommended')
    expect(text()).includes('replaces 2 upcoming games')
    expect(text()).includes(
      'Demo Regular: every team gets 3 of the 4 requested regular-season games.'
    )
    expect(text()).includes(
      'Why: not enough 50/70 field time to give every team 4 games.'
    )
    await tapText('Option 2')
    expect(text()).includes('Demo Hawks plays 4 of its 5 games on Saturdays')
    expect(standingText()).not.includes('What couldn’t be met'.toUpperCase())
  })

  it('fades the spinner over into the schedule or the reason it could not load', async () => {
    const { client } = fakeClient(previewOf())
    const read = client.schedulePreview.bind(client)
    let give: () => void = () => undefined
    let fail: () => void = () => undefined
    client.schedulePreview = async id => {
      await new Promise<void>((resolve, reject) => {
        give = resolve
        fail = () => {
          reject(new Error('down'))
        }
      })
      return await read(id)
    }
    await show(client)
    const spinner = firstStanding('[aria-label="Loading the preview"]')!
    expect(copyOf(spinner).opacity).equals(1)
    fail()
    await settle(20)
    const alert = firstStanding('[role="alert"]')!
    expect(copyOf(alert).opacity).lessThan(1)
    expect(copyOf(spinner).leaving).equals(true)
    await settle(400)
    await press('Retry')
    await settle(400)
    expect(alert.isConnected).equals(false)
    const again = firstStanding('[aria-label="Loading the preview"]')!
    give()
    await settle(20)
    const tabs = firstStanding('[aria-label="Preview sections"]')!
    expect(copyOf(tabs).opacity).lessThan(1)
    expect(again.closest('[aria-hidden="true"]')).not.equals(null)
    await settle(500)
    expect(firstStanding('[aria-label="Preview sections"]')).equals(tabs)
    expect(again.isConnected).equals(false)
  })

  it('slides All Events and Fairness past each other, the filters fading over', async () => {
    const undo = preferMotion(false)
    try {
      await show(fakeClient(previewOf()).client)
      const pages = (): Array<string | undefined> =>
        [...document.querySelectorAll<HTMLElement>('[data-page]')].map(
          page => page.dataset.page
        )
      expect(pages()).deep.equals(['all'])
      const filters = firstStanding('[aria-label="Teams"]')!
      await tapText('Fairness')
      expect(pages()).deep.equals(['all', 'fairness'])
      expect(leaves(filters)).equals(true)
      await settle(500)
      expect(pages()).deep.equals(['fairness'])
      expect(filters.isConnected).equals(false)
    } finally {
      undo()
    }
  })

  it('on a phone, turns to the rows that fill the screen under every week’s head, and draws the rest once it has landed', async () => {
    const was = Platform.OS
    const undo = [preferMotion(false), fakeWindowSize({ height: 100 })]
    const clock = installFrameClock()
    const drawn = (page: string, of: string): number =>
      standing(`[data-page="${page}"] [data-testid="preview-${of}"]`).length
    const rows = (page = 'all'): number => drawn(page, 'week-row')
    try {
      const preview = previewOf()
      const games = Array.from({ length: 6 }, (_, week) =>
        game(`w${week}`, {
          startAt: `2027-0${week < 3 ? 4 : 5}-${10 + (week % 3) * 7}T12:00:00.000Z`,
          endAt: `2027-0${week < 3 ? 4 : 5}-${10 + (week % 3) * 7}T13:30:00.000Z`
        })
      )
      await show(
        fakeClient({
          ...preview,
          options: [{ ...preview.options[0], games }]
        }).client
      )
      await runFrames(clock, 400)
      expect(rows()).equals(6)
      await tapText('Fairness')
      await runFrames(clock, 600)
      expect(rows()).equals(0)
      Platform.OS = 'ios'
      // From Fairness, or from another calendar.
      for (const [tab, page] of [
        ['All Events', 'all'],
        ['Games', 'games']
      ]) {
        await tapText(tab)
        const first = rows(page)
        expect(first, tab).within(1, 5)
        expect(drawn(page, 'week-head'), tab).equals(6)
        // A slow phone: by the clock the slide is over, by its frames it is not.
        await runFrames(clock, 100)
        await settle(PAGE_MS + 60)
        expect(rows(page), tab).equals(first)
        await runFrames(clock, 600)
        await settle(50)
        expect(rows(page), tab).equals(6)
      }
    } finally {
      Platform.OS = was
      clock.restore()
      for (const each of undo) each()
    }
  })

  describe('the weeks’ scrollers', () => {
    interface Scroller {
      node: HTMLElement
      /** Each place it was told to scroll to. */
      told: number[]
      /** It stands at `x`, as a swipe or its own glide took it there. */
      at: (x: number, wait?: number) => Promise<void>
      /** A finger starts to swipe it, which a phone tells of. */
      touched: () => Promise<void>
    }
    const scrollerAbove = (within: HTMLElement): Scroller => {
      let node = within
      while (!Object.hasOwn(node, 'scrollTo')) node = node.parentElement!
      const told: number[] = []
      const scrollTo = node.scrollTo.bind(node)
      node.scrollTo = (to?: ScrollToOptions | number) => {
        told.push((to as { x: number }).x)
        scrollTo(to as ScrollToOptions)
      }
      // It scrolls as far as 400.
      Object.defineProperty(node, 'scrollWidth', { value: 700 })
      Object.defineProperty(node, 'offsetWidth', { value: 300 })
      return {
        node,
        told,
        // The browser's end of a scroll is told 100 ms after its last.
        at: async (x, wait = 150) => {
          node.scrollLeft = x
          await act(async () => {
            node.dispatchEvent(new window.Event('scroll'))
          })
          await settle(wait)
        },
        touched: async () => {
          await act(async () => {
            innerProp<(event: unknown) => void>(within, 'onScrollBeginDrag')({})
          })
        }
      }
    }
    /** Each week's rows, and each week's day headers. */
    const shownWeeks = async (): Promise<{
      rows: Scroller[]
      heads: Scroller[]
    }> => {
      await show(fakeClient(previewOf()).client)
      const all = (id: string): Scroller[] =>
        [
          ...document.querySelectorAll<HTMLElement>(
            `[data-testid="preview-week"] [data-testid="${id}"]`
          )
        ].map(scrollerAbove)
      const rows = all('preview-week-row')
      const heads = all('preview-week-days')
      expect(rows).length(2)
      expect(heads).length(2)
      return { rows, heads }
    }

    it('tells every other week and header to follow a swiped week, and the swiped one nothing', async () => {
      const { rows, heads } = await shownWeeks()
      const [first, second] = rows
      await first.at(120)
      expect(first.told).deep.equals([])
      for (const each of [second, ...heads])
        expect(each.told).deep.equals([120])
      // The other one next, from where the first left it.
      await second.at(40)
      expect(second.told).deep.equals([120])
      for (const each of [first, ...heads]) expect(each.told.at(-1)).equals(40)
      expect(first.told).deep.equals([40])
    })

    describe('on a phone', () => {
      const GLIDE_QUIET_MS = 300
      const clock = Date.now
      let putBack = (): void => {}
      let now = 0
      let timers: ReturnType<typeof holdTimers>
      let first: Scroller
      let second: Scroller
      let heads: Scroller[]
      beforeEach(async () => {
        const weeks = await shownWeeks()
        ;[first, second] = weeks.rows
        heads = weeks.heads
        now = clock()
        Date.now = () => now
        timers = holdTimers(GLIDE_QUIET_MS)
        putBack = onPhone()
      })
      afterEach(() => {
        Date.now = clock
        timers.restore()
        putBack()
      })

      it('moves none for a week that tells of where it was sent, however late', async () => {
        await first.touched()
        for (const x of [120, 260, 300]) await first.at(x)
        now += 5000
        // The place between was never told of, and the last is told twice.
        for (const late of [120, 300, 300]) await second.at(late)
        expect(first.told).deep.equals([])
        await first.at(330)
        await second.at(330)
        expect(first.told).deep.equals([])
        for (const each of [second, ...heads])
          expect(each.told).deep.equals([120, 260, 300, 330])
      })

      it('sends the others to the edge, and no further, as the swiped one bounces', async () => {
        await first.touched()
        for (const x of [380, 430, 450, 410]) await first.at(x)
        for (const late of [380, 400]) await second.at(late)
        await first.at(400)
        expect(first.told).deep.equals([])
        for (const each of [second, ...heads])
          expect(each.told).deep.equals([380, 400])
      })

      it('follows a week that moves without a finger at once, though another was just swiped', async () => {
        await first.touched()
        await first.at(120)
        await second.at(120)
        await second.at(40)
        for (const head of heads) expect(head.told).deep.equals([120, 40])
        // The swiped one may glide still: it comes once it is quiet.
        expect(first.told).deep.equals([])
        await timers.end(GLIDE_QUIET_MS)
        expect(first.told).deep.equals([40])
        await first.at(40)
        expect(second.told).deep.equals([120])
        // It stands now, so it is sent at once.
        await second.at(70)
        expect(first.told).deep.equals([40, 70])
        for (const head of heads) expect(head.told).deep.equals([120, 40, 70])
      })

      it('lets a week glide to its end as another is swiped, then sends it to the others', async () => {
        await first.touched()
        await first.at(120)
        await second.touched()
        await second.at(40, 0)
        await first.at(200, 0)
        expect(first.told).deep.equals([])
        for (const head of heads) expect(head.told).deep.equals([120, 40])
        // Long after the other's last move too, it does not lead them away.
        now += 600
        await first.at(230)
        expect(first.told).deep.equals([])
        await timers.end(GLIDE_QUIET_MS)
        expect(first.told).deep.equals([40])
        expect(second.told).deep.equals([120])
        for (const head of heads) expect(head.told).deep.equals([120, 40])
      })

      it('waits anew each time a gliding week tells of a place', async () => {
        await first.touched()
        await first.at(120)
        await second.touched()
        await second.at(40, 0)
        // Holds the waits that start from here on, apart from the first.
        const later = holdTimers(GLIDE_QUIET_MS)
        try {
          for (const x of [200, 230]) await first.at(x)
          await timers.end(GLIDE_QUIET_MS)
          expect(first.told).deep.equals([])
          await later.end(GLIDE_QUIET_MS)
          expect(first.told).deep.equals([40])
        } finally {
          later.restore()
        }
      })

      it('sends a gliding week nowhere once it has gone', async () => {
        await first.touched()
        await first.at(120)
        await second.touched()
        await second.at(40, 0)
        await unmount()
        await timers.end(GLIDE_QUIET_MS)
        expect(first.told).deep.equals([])
      })

      it('leaves a gliding week be that a finger stops and swipes again', async () => {
        await first.touched()
        await first.at(120)
        await second.touched()
        await second.at(40, 0)
        await first.touched()
        await first.at(90)
        await timers.end(GLIDE_QUIET_MS)
        expect(first.told).deep.equals([])
        expect(second.told).deep.equals([120, 90])
      })
    })
  })

  it('lays the games out in weeks, a row for each game on the busiest day', async () => {
    const doubleheader = game('g3', {
      homeTeamId: 'tem_foxes',
      awayTeamId: 'tem_hawks',
      startAt: '2027-04-17T18:00:00.000Z',
      endAt: '2027-04-17T19:30:00.000Z'
    })
    const late = game('g4', {
      startAt: '2027-05-11T23:00:00.000Z',
      endAt: '2027-05-12T00:30:00.000Z'
    })
    const preview = previewOf()
    await show(
      fakeClient({
        ...preview,
        options: [
          {
            ...preview.options[0],
            games: [...preview.options[0].games, doubleheader, late]
          }
        ]
      }).client
    )
    // Week 1 starts on Monday, March 1, the division's first day; the weeks
    // with no game are left out and the rest keep their numbers.
    const weeks = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="preview-week"]')
    ]
    expect(
      weeks.map(
        week =>
          week.querySelector('[data-testid="preview-week-title"]')!.textContent
      )
    ).deep.equals([
      'Week 7 · Apr 12 – Apr 18',
      'Week 8 · Apr 19 – Apr 25',
      'Week 11 · May 10 – May 16'
    ])
    // A header per day, and a second row of boxes for Saturday's second game.
    expect(weeks[0].textContent).includes('Mon · Apr · 12')
    expect(weeks[0].textContent).includes('Sat · Apr · 17')
    // The title and the day headers are the week's head, apart from its rows.
    const weekHead = weeks[0].querySelector(
      '[data-testid="preview-week-head"]'
    )!
    expect(weekHead.textContent).includes('Week 7')
    expect(weekHead.textContent).includes('Sat · Apr · 17')
    expect(weekHead.querySelector('[data-testid="preview-game"]')).equals(null)
    const rows = [
      ...weeks[0].querySelectorAll('[data-testid="preview-week-row"]')
    ]
    expect(rows.length).equals(2)
    expect(
      rows[0].querySelectorAll('[data-testid="preview-game"]').length
    ).equals(1)
    expect(rows[1].textContent).includes('Demo Foxes')
    expect(rows[1].textContent).includes('Demo Hawks @')
    // Each box: the viewer's time with the field's, the field, home and away,
    // and no date of its own.
    const first = rows[0].querySelector<HTMLElement>(
      '[data-testid="preview-game"]'
    )!
    expect(first.textContent).includes(
      '5 - 6:30 AM · 8 - 9:30 AM EDT at the field'
    )
    expect(first.textContent).includes('XMPL PRK/Field 1 · 50/70')
    // The away team over the home team, names as they are, no Home or Away.
    expect(first.textContent).includes('Demo Owls @Demo Hawks')
    expect(first.textContent).not.includes('Home:')
    expect(first.textContent).not.includes('Apr')
    expect(first.textContent).not.includes('EXH')
    // An exhibition game is tagged.
    expect(weeks[1].textContent).includes('EXH')
    // EXH is at the bottom right, beside the home team.
    const exhibition = weeks[1].querySelector<HTMLElement>(
      '[aria-label="Exhibition"]'
    )!
    expect(exhibition.previousElementSibling!.textContent).equals('Demo Foxes')
    expect(
      exhibition.parentElement!.nextElementSibling!.getAttribute('aria-label')
    ).matches(/^Reject /)
    expect(weeks[1].textContent).includes('Demo Foxes')
    // A Tuesday 4 PM game in Los Angeles sits under Tuesday.
    expect(weeks[2].textContent).includes(
      '4 - 5:30 PM · 7 - 8:30 PM EDT at the field'
    )
  })

  it('filters by division, team and field, the rows following the division', async () => {
    const summer = game('g5', {
      divisionId: 'sea_b',
      homeTeamId: 'tem_bears',
      awayTeamId: 'tem_hawks',
      fieldId: 'fld_two',
      startAt: '2027-06-12T16:00:00.000Z',
      endAt: '2027-06-12T17:30:00.000Z'
    })
    const preview = previewOf()
    await show(
      fakeClient({
        ...preview,
        options: [
          {
            ...preview.options[0],
            games: [...preview.options[0].games, summer]
          }
        ],
        teams: [...preview.teams, { id: 'tem_bears', name: 'Demo Bears' }],
        divisions: [
          ...preview.divisions,
          {
            id: 'sea_b',
            name: 'Demo Summer',
            timezone: 'UTC',
            gameMinutes: 90,
            startsOn: '2027-06-01',
            participants: ['tem_bears', 'tem_hawks']
          }
        ],
        fields: [
          ...preview.fields,
          {
            id: 'fld_two',
            name: 'TB1',
            venueName: 'Meadow Fern Sports Complex',
            byVenue: false,
            sizes: ['46/60'],
            timezone: 'America/Los_Angeles'
          }
        ]
      }).client
    )
    const boxes = (): number => standing('[data-testid="preview-game"]').length
    const tabs = (row: string): string[] =>
      standing(`[aria-label="${row}"] [role="tab"]`).map(
        tab => tab.textContent!
      )
    expect(boxes()).equals(3)
    expect(tabs('Divisions')).deep.equals([
      'All divisions',
      'Demo Regular',
      'Demo Summer'
    ])
    expect(tabs('Teams')).deep.equals([
      'All teams',
      'Demo Bears',
      'Demo Foxes',
      'Demo Hawks',
      'Demo Otters',
      'Demo Owls'
    ])
    expect(tabs('Fields')).deep.equals([
      'All fields',
      'MFS/TB1',
      'XMPL PRK/Field 1'
    ])
    // A division offers its own teams, and only the fields its games use.
    await tapText('Demo Summer')
    expect(tabs('Teams')).deep.equals(['All teams', 'Demo Bears', 'Demo Hawks'])
    expect(tabs('Fields')).deep.equals(['All fields', 'MFS/TB1'])
    expect(boxes()).equals(1)
    // Its weeks count from its own first day, Tuesday, June 1.
    expect(text()).includes('Week 2 · Jun 7 – Jun 13')
    // A team and a field narrow it together.
    await tapText('All divisions')
    await tapText('Demo Hawks')
    expect(boxes()).equals(2)
    await tapText('XMPL PRK/Field 1')
    expect(boxes()).equals(1)
    // A division without the chosen field puts the field back to all.
    await tapText('Demo Summer')
    expect(boxes()).equals(1)
    expect(
      document.querySelector('[aria-label="Fields"] [aria-selected="true"]')!
        .textContent
    ).equals('All fields')
    // A team the division does not have goes back to all.
    await tapText('All divisions')
    await tapText('Demo Otters')
    await tapText('Demo Summer')
    expect(
      document.querySelector('[aria-label="Teams"] [aria-selected="true"]')!
        .textContent
    ).equals('All teams')
  })

  it('keeps a filter put back to all when its field gets a game again', async () => {
    const other = game('g5', {
      fieldId: 'fld_two',
      startAt: '2027-05-01T16:00:00.000Z',
      endAt: '2027-05-01T17:30:00.000Z'
    })
    const preview = previewOf()
    const fake = fakeClient({
      ...preview,
      options: [
        { ...preview.options[0], games: [preview.options[0].games[0], other] },
        { ...preview.options[1], games: [preview.options[1].games[0], other] }
      ],
      fields: [
        ...preview.fields,
        {
          id: 'fld_two',
          name: 'TB1',
          venueName: 'Meadow Fern Sports Complex',
          byVenue: false,
          sizes: ['46/60'],
          timezone: 'America/Los_Angeles'
        }
      ]
    })
    await show(fake.client)
    const chosenField = (): string =>
      document.querySelector('[aria-label="Fields"] [aria-selected="true"]')!
        .textContent!
    // Under a division the Fields row offers only the fields its games use.
    await tapText('Demo Regular')
    await tapText('MFS/TB1')
    expect(chosenField()).equals('MFS/TB1')
    // Rejecting the field's last game puts the row back to all fields.
    await tapLabel(
      document
        .querySelector<HTMLElement>('[aria-label^="Reject "]')!
        .getAttribute('aria-label')!
    )
    await tapText('Reject')
    await settle(20)
    expect(chosenField()).equals('All fields')
    // Another option that uses the field again offers it, at all fields.
    await tapText('Option 2')
    expect(
      [...document.querySelectorAll('[aria-label="Fields"] [role="tab"]')].map(
        tab => tab.textContent
      )
    ).includes('MFS/TB1')
    expect(chosenField()).equals('All fields')
  })

  it('does not reject while a publish is on its way', async () => {
    const fake = fakeClient(previewOf())
    let finish: () => void = () => undefined
    let refuse: (why: Error) => void = () => undefined
    const publish = fake.client.publishSchedulePreview.bind(fake.client)
    fake.client.publishSchedulePreview = async (id, chosen) => {
      await new Promise<void>((resolve, reject) => {
        finish = resolve
        refuse = reject
      })
      return await publish(id, chosen)
    }
    // With Reduce Motion on, a refusal fades the whole calendar over instead.
    const undoMotion = preferMotion(false)
    await show(fake.client)
    const press = async (): Promise<void> => {
      const button = standing('[role="button"]').find(
        node => node.textContent === 'Publish this option'
      )!
      await act(async () => {
        button.click()
      })
    }
    const reject = document.querySelector<HTMLElement>(
      '[aria-label^="Reject "]'
    )!
    const clock = installFrameClock(performance.now())
    /** How strong it is in each frame of the next 400 ms. */
    const strengths = async (): Promise<number[]> => {
      const seen: number[] = []
      for (let frame = 0; frame < 25; frame++) {
        await runFrames(clock, FRAME_MS)
        seen.push(Number(getComputedStyle(reject).opacity))
      }
      return seen
    }
    const between = (seen: number[]): number[] =>
      seen.filter(each => each > 0.41 && each < 0.99)
    try {
      await press()
      // Held at once, and eased to faint and back, as the buttons beside it.
      expect(reject.getAttribute('aria-disabled')).equals('true')
      const going = await strengths()
      expect(between(going)).lengthOf.least(3)
      expect(going[24]).closeTo(0.4, 0.001)
      await act(async () => {
        refuse(new Error('A field was booked since.'))
      })
      const coming = await strengths()
      expect(between(coming)).lengthOf.least(3)
      expect(coming[24]).closeTo(1, 0.001)
    } finally {
      clock.restore()
      undoMotion()
    }
    await press()
    expect(reject.getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      finish()
    })
    await settle(20)
    expect(text()).includes('Published schedule')
  })

  it('leaves room over and under a long value in Add game, and two lines in the least height', async () => {
    await show(fakeClient(previewOf()).client)
    await tapText('Add game')
    const row = document.querySelector<HTMLElement>('[aria-label^="Home: "]')!
    const { paddingTop, paddingBottom, minHeight } = getComputedStyle(row)
    expect([paddingTop, paddingBottom]).deep.equals(['6px', '6px'])
    // Two lines are 34 px high.
    expect(Number.parseFloat(minHeight)).least(34 + 12)
  })

  it('says when no game matches, and shows fairness one division at a time', async () => {
    const preview = previewOf()
    await show(
      fakeClient({
        ...preview,
        options: [
          {
            ...preview.options[0],
            games: [
              preview.options[0].games[0],
              game('g3', {
                homeTeamId: 'tem_foxes',
                awayTeamId: 'tem_otters',
                fieldId: 'fld_two'
              })
            ],
            fairness: [
              ...preview.options[0].fairness,
              fairness('tem_bears', { divisionId: 'sea_b' })
            ]
          }
        ],
        divisions: [
          ...preview.divisions,
          {
            id: 'sea_b',
            name: 'Demo Summer',
            timezone: 'UTC',
            gameMinutes: 90,
            startsOn: '2027-06-01',
            participants: ['tem_bears']
          }
        ],
        teams: [...preview.teams, { id: 'tem_bears', name: 'Demo Bears' }],
        fields: [
          ...preview.fields,
          { ...preview.fields[0], id: 'fld_two', name: 'Field 2' }
        ]
      }).client
    )
    await tapText('Demo Otters')
    await tapText('XMPL PRK/Field 1')
    expect(text()).includes('No events match these filters.')
    await tapText('Fairness')
    expect(addGameShown()).equals(false)
    expect(text()).not.includes('No events match')
    // The first division shows first, then another's pill shows only its rows.
    const rows = (): string[] =>
      standing('[aria-label*=": "]')
        .map(row => row.getAttribute('aria-label')!)
        .filter(row => !row.startsWith('Reject '))
    expect(rows()).deep.equals([
      `Demo Hawks: ${fairnessLine(fairness('tem_hawks'))}`,
      `Demo Otters: ${fairnessLine(preview.options[0].fairness[1])}`
    ])
    await tapText('Demo Summer')
    expect(rows()).deep.equals([
      `Demo Bears: ${fairnessLine(fairness('tem_bears'))}`
    ])
    await tapText('All Events')
    expect(addGameShown()).equals(true)
  })

  it('confirms a reject, then recalculates once there is an edit, and publishes', async () => {
    const fake = fakeClient(previewOf())
    const opened: string[] = []
    const said: string[] = []
    await show(fake.client, opened, said)
    // Drawn, and greyed out until an edit.
    expect(recalculateDisabled()).equals(true)
    const rejects = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reject "]')
    ]
    expect(rejects.length).equals(2)
    const label = rejects[0].getAttribute('aria-label')!
    expect(label).equals(
      'Reject Demo Owls at Demo Hawks, Saturday, April 17, 5:00 AM – 6:30 AM · 8:00 AM EDT at the field'
    )
    // A 44-point target drawn over the box's top right corner, inside it.
    const target = getComputedStyle(rejects[0])
    expect([
      target.position,
      target.top,
      target.right,
      target.width,
      target.height
    ]).deep.equals(['absolute', '0px', '0px', '44px', '44px'])
    expect(rejects[0].parentElement!.getAttribute('data-testid')).equals(
      'preview-game'
    )
    expect(rejects[0].parentElement!.lastElementChild).equals(rejects[0])
    // Cancel keeps the game.
    await tapLabel(label)
    expect(text()).includes('Reject this game?')
    // The game's field, named with its venue.
    expect(text()).includes(
      ', Example Park/Field 1. Recalculate places it again; everything else stays.'
    )
    await tapText('Cancel')
    await settle(20)
    expect(fake.edits).deep.equals([])
    expect(recalculateDisabled()).equals(true)
    // Reject removes it, and Recalculate can run.
    await tapLabel(label)
    await tapText('Reject')
    await settle(20)
    expect(fake.edits).deep.equals([{ option: 0, rejectedGameKeys: ['g1'] }])
    // In the toast: nothing on the page moves for it.
    expect(said).deep.equals(['Game rejected.'])
    expect(text()).not.includes('Game rejected.')
    // How many are left to place again stays said, beside Publish.
    expect(text()).includes(
      '1 game rejected. Recalculate to place them again; everything else stays.'
    )
    expect(standing('[aria-label^="Reject "]').length).equals(1)
    expect(recalculateDisabled()).equals(false)
    // Another option has no edit of its own.
    await tapText('Option 2')
    expect(recalculateDisabled()).equals(true)
    await tapText('Option 1 · Recommended')
    await tapText('Recalculate')
    await settle(20)
    expect(fake.builds).deep.equals([
      {
        mode: 'partial',
        fromPreviewId: 'spv_one',
        option: 0,
        practices: true
      }
    ])
    expect(opened).deep.equals(['spv_two'])
    await tapText('Publish this option')
    await settle(20)
    expect(fake.publishes).deep.equals([0])
    expect(text()).includes(
      '1 game scheduled, 1 game waiting for a team’s approval, 2 games replaced. Choose Send notifications in the Auto-Scheduler'
    )
    expect(text()).includes('Published schedule')
    expect(text()).includes('Waiting for approval')
    expect(hasLabel('Publish this option')).equals(false)
    // A published preview is not recalculated.
    expect(recalculateDisabled()).equals(true)
  })

  describe('as it is published', () => {
    const scheduled: SchedulePreview['published'] = [
      { gameKey: 'g1', gameId: 'gam_1', state: 'scheduled' },
      { gameKey: 'g2', gameId: 'gam_2', state: 'scheduled' }
    ]
    const boxes = (): string[] =>
      standing('[data-testid="preview-game"]').map(node => node.textContent!)
    const weeks = (): HTMLElement[] => standing('[data-testid="preview-week"]')
    let undo: () => void
    beforeEach(() => {
      undo = preferMotion(false)
    })
    afterEach(() => {
      undo()
    })

    it('leaves the calendar as it stands when every game is scheduled, no box saying so', async () => {
      await show(fakeClient(previewOf(), { published: scheduled }).client)
      const before = { boxes: boxes(), weeks: weeks() }
      expect(before.boxes.length).equals(2)
      await tapText('Publish this option')
      await settle(20)
      expect(text()).includes('Published schedule')
      expect(boxes()).deep.equals(before.boxes)
      // The same views, with no copy of them fading out.
      const now = document.querySelectorAll('[data-testid="preview-week"]')
      expect(now.length).equals(before.weeks.length)
      for (const [index, week] of before.weeks.entries())
        expect(now[index] === week).equals(true)
      expect(standing('[aria-label^="Reject "]').length).equals(2)
    })

    it('says in its box that a game waits for approval, and in no other', async () => {
      const line = (): HTMLElement =>
        [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
          node => node.textContent === 'Waiting for approval'
        )!
      const clock = installFrameClock()
      const undoLayout = layOutEach(node =>
        node.textContent === 'Waiting for approval' ? 18 : 40
      )
      try {
        await show(fakeClient(previewOf()).client)
        await runFrames(clock, 400)
        const games = standing('[data-testid="preview-game"]')
        const before = {
          boxes: boxes(),
          weeks: weeks(),
          drawn: games.map(drawnWith)
        }
        expect(before.boxes[1]).not.includes('Waiting for approval')
        await tapText('Publish this option')
        await settle(20)
        const [one, two] = boxes()
        expect(one).equals(before.boxes[0])
        expect(two).includes('Waiting for approval')
        // Every box stands where it stood, and the other is not drawn again.
        const now = standing('[data-testid="preview-game"]')
        expect([same(now, games), same(weeks(), before.weeks)]).deep.equals([
          true,
          true
        ])
        expect(drawnWith(games[0]) === before.drawn[0]).equals(true)
        expect(drawnWith(games[1]) === before.drawn[1]).equals(false)
        // Its line grows in, moving what is under it.
        const grows = line().parentElement!.parentElement!.style
        expect(Number(grows.opacity)).lessThan(0.5)
        expect(parseFloat(grows.height)).lessThan(9)
        await runFrames(clock, 400)
        expect([grows.opacity, grows.height]).deep.equals(['1', 'auto'])
      } finally {
        undoLayout()
        clock.restore()
      }
    })

    it('says in its box that a game was rejected after', async () => {
      await show(fakeClient(previewOf(), { published: scheduled }).client)
      const before = boxes()
      await tapText('Publish this option')
      await settle(400)
      const rows = standing('[data-testid="preview-week-row"]')
      const stood = weeks()
      await tapLabel(
        standing('[aria-label^="Reject "]')[0].getAttribute('aria-label')!
      )
      await tapText('Reject')
      await settle(20)
      const [one, two] = boxes()
      expect(one).includes('Rejected')
      expect(two).equals(before[1])
      // Its week fades to it where it stands; the other is left alone.
      expect(same(weeks(), stood)).equals(true)
      expect(rows.map(row => leaves(row))).deep.equals([true, false])
      // Only the other can still be rejected.
      expect(standing('[aria-label^="Reject "]').length).equals(1)
    })
  })

  it('cross-fades the line under its title as it is published', async () => {
    const line = (words: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === words
      )!
    const clock = installFrameClock()
    try {
      await show(fakeClient(previewOf({ replacing: 2 })).client)
      await runFrames(clock, 400)
      const before = 'Every team · replaces 2 upcoming games'
      expect(copyOf(line(before)).opacity).equals(1)
      await tapText('Publish this option')
      await settle(20)
      const now = `${before} · published Oct 22`
      expect(copyOf(line(before)).leaving).equals(true)
      expect(copyOf(line(now)).opacity).lessThan(0.5)
      await runFrames(clock, 400)
      expect(line(before)).equals(undefined)
      expect(copyOf(line(now)).opacity).equals(1)
    } finally {
      clock.restore()
    }
  })

  describe('as its line under the title takes another line to say it is published', () => {
    const OPTIONS = 'Option 1 · RecommendedOption 2'
    const NOTICE = 'release approval requests.'
    const replacing = (): TeamStationClient =>
      fakeClient(previewOf({ replacing: 2, options: [option(), option()] }))
        .client
    const says = (words: string) => (node: HTMLElement) =>
      node.textContent!.includes(words)

    it('eases what is under it one way with motion on, the notice coming as the options go', async () => {
      const heightOf = (node: HTMLElement): number => {
        const words = node.textContent!
        if (words.startsWith('Every team'))
          return words.includes('published') ? 38 : 19
        if (words === OPTIONS) return 70
        return words.startsWith('1 game scheduled') && words.endsWith(NOTICE)
          ? 73
          : 500
      }
      const clock = installFrameClock()
      const undo = [preferMotion(false), layOutEach(heightOf)]
      /** The height a box that eases is drawn at, by what is in it. */
      const drawn = (fits: (node: HTMLElement) => boolean): number => {
        const inner = [...document.querySelectorAll<HTMLElement>('div')].find(
          node =>
            fits(node) &&
            node.parentElement!.style.marginTop !== '' &&
            heightOf(node) < 500
        )
        const height = inner?.parentElement!.style.height ?? '0px'
        return height === 'auto' ? heightOf(inner!) : parseFloat(height)
      }
      try {
        await show(replacing())
        await runFrames(clock, 400)
        await tapText('Publish this option')
        await settle(20)
        const down: number[] = []
        for (let frame = 0; frame < 40; frame++) {
          down.push(
            drawn(says('Every team')) +
              drawn(says(OPTIONS)) +
              drawn(says(NOTICE))
          )
          await runFrames(clock, FRAME_MS)
        }
        expect(down[0]).closeTo(19 + 70, 0.1)
        expect(down.at(-1)).equals(38 + 73)
        for (const [frame, height] of down.entries())
          expect(height).least((down[frame - 1] ?? 0) - 0.1)
        // Little by little, on the way.
        expect(
          down.filter(height => height > 90 && height < 110).length
        ).greaterThan(2)
      } finally {
        for (const one of undo.reverse()) one()
        clock.restore()
      }
    })

    it('grows in the line that says a newer preview took its place', async () => {
      const undo = [preferMotion(false), layOutEach(() => 19)]
      const { client } = fakeClient(previewOf())
      client.publishSchedulePreview = async () => ({
        preview: previewOf({ status: 'discarded' }),
        scheduled: 0,
        awaiting: 0,
        removed: 0
      })
      try {
        await show(client)
        expect(text()).not.includes('replaced by a newer one')
        await tapText('Publish this option')
        const line = [
          ...document.querySelectorAll<HTMLElement>('div')
        ].findLast(
          node =>
            node.textContent === 'This preview was replaced by a newer one.' &&
            node.style.marginTop !== ''
        )!
        expect(parseFloat(line.style.height)).lessThan(19)
        await settle(400)
        expect(line.style.height).equals('auto')
      } finally {
        for (const one of undo.reverse()) one()
      }
    })
  })

  it('enables Recalculate for an added game, and says a failed reject in its sheet', async () => {
    const added = game('added:0', { startAt: '2027-05-08T14:00:00.000Z' })
    const fake = fakeClient(
      previewOf({
        edits: { option: 0, rejectedGameKeys: [], addedGames: [added] }
      }),
      { failEdit: true }
    )
    await show(fake.client)
    expect(recalculateDisabled()).equals(false)
    await tapLabel(
      document
        .querySelector<HTMLElement>('[aria-label^="Reject "]')!
        .getAttribute('aria-label')!
    )
    await tapText('Reject')
    await settle(20)
    expect(text()).includes('is too close to this one')
    expect(text()).includes('Reject this game?')
  })

  it('lists a game added after publishing with the published ones, to reject like them', async () => {
    const added = game('added:one', {
      homeTeamId: 'tem_owls',
      awayTeamId: 'tem_foxes',
      startAt: '2027-05-08T14:00:00.000Z',
      endAt: '2027-05-08T15:30:00.000Z'
    })
    const fake = fakeClient(
      previewOf({
        status: 'published',
        publishedOption: 0,
        publishedAt: '2026-10-22T13:00:00.000Z',
        edits: { option: 0, rejectedGameKeys: [], addedGames: [added] },
        published: [
          { gameKey: 'g1', gameId: 'gam_1', state: 'scheduled' },
          { gameKey: 'g2', gameId: 'gam_2', state: 'needsRescheduling' },
          { gameKey: 'added:one', gameId: 'gam_3', state: 'scheduled' }
        ]
      })
    )
    const said: string[] = []
    await show(fake.client, [], said)
    // An edit to a published preview does not make it recalculable.
    expect(recalculateDisabled()).equals(true)
    const rejects = [
      ...document.querySelectorAll<HTMLElement>('[aria-label^="Reject "]')
    ].map(element => element.getAttribute('aria-label')!)
    // A game already listed for rescheduling has no ✕.
    expect(rejects.length).equals(2)
    expect(text()).includes('Needs rescheduling')
    const owls = rejects.find(
      label => label.includes('Demo Owls') && label.includes('Demo Foxes')
    )
    expect(owls).not.equals(undefined)
    await tapLabel(owls!)
    expect(text()).includes('It is listed for rescheduling.')
    await tapText('Reject')
    await settle(20)
    expect(fake.edits).deep.equals([
      { option: 0, rejectedGameKeys: ['added:one'] }
    ])
    expect(said).deep.equals(['Game rejected. It is listed for rescheduling.'])
  })

  it('offers an added game only the fields its division selected', async () => {
    const base = previewOf()
    const fake = fakeClient(
      previewOf({
        divisions: [{ ...base.divisions[0], fieldIds: ['fld_one'] }],
        fields: [
          ...base.fields,
          { ...base.fields[0], id: 'fld_two', name: 'Field 2' }
        ]
      })
    )
    await show(fake.client)
    await tapText('Add game')
    await tapLabel('Field: Choose')
    expect(hasLabel('Example Park/Field 1')).equals(true)
    expect(hasLabel('Example Park/Field 2')).equals(false)
  })
  it('names a venue’s only Main field by the venue alone, in the boxes, the filter and the forms', async () => {
    const base = previewOf()
    await show(
      fakeClient(
        previewOf({
          fields: [
            {
              ...base.fields[0],
              name: MAIN_FIELD,
              venueName: 'Bayside Lot',
              byVenue: true
            }
          ]
        })
      ).client
    )
    expect(
      [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Fields"] [role="tab"]'
        )
      ].map(tab => tab.textContent)
    ).deep.equals(['All fields', 'BYSD LT'])
    expect(
      document.querySelector('[data-testid="preview-game"]')!.textContent
    ).includes('BYSD LT · ')
    expect(text()).not.includes(MAIN_FIELD)
    await tapLabel(
      document
        .querySelector<HTMLElement>('[aria-label^="Reject "]')!
        .getAttribute('aria-label')!
    )
    expect(text()).includes(', Bayside Lot. Recalculate places it again')
    await tapText('Cancel')
    await settle(20)
    await tapText('Add game')
    await tapLabel('Field: Choose')
    await press('Bayside Lot')
    expect(hasLabel('Field: Bayside Lot')).equals(true)
    expect(text()).includes('The date and start are local to Bayside Lot.')
    expect(text()).not.includes(MAIN_FIELD)
  })
  it('adds a game by hand, and says when it breaks a rule', async () => {
    const fake = fakeClient(previewOf(), { failEdit: true })
    await show(fake.client)
    await tapText('Add game')
    expect(text()).includes(
      'The date and start are local to the field you choose.'
    )
    await tapLabel('Home: Choose')
    await press('Demo Hawks')
    await tapLabel('Away: Choose')
    await press('Demo Owls')
    await tapLabel('Field: Choose')
    await press('Example Park/Field 1')
    expect(hasLabel('Field: Example Park/Field 1')).equals(true)
    await tapLabel('Size: Choose')
    await press('50/70')
    await tapLabel('Date: Choose')
    await chooseCalendarDate('2027-05-01')
    await tapLabel('Start: Choose')
    await tapLabel('Hour 10')
    await tapLabel('Minute 00')
    await tapLabel('Period AM')
    await tapText('Use time')
    // The note names the field the start is read at.
    expect(text()).includes(
      'The date and start are local to Field 1 at Example Park.'
    )
    expect(text()).not.includes('America/New_York')
    expect(text()).not.includes('Eastern Time')
    await tapLabel('Exhibition game')
    await tapLabel('Division: Demo Regular')
    await press('Demo Regular')
    // Choosing the division again clears its teams.
    await tapLabel('Home: Choose')
    await press('Demo Hawks')
    await tapLabel('Away: Choose')
    await press('Demo Owls')
    // The list it was chosen from has gone, with its own Cancel.
    await settle(400)
    await tapText('Add this game')
    await settle(20)
    expect(fake.edits).deep.equals([
      {
        option: 0,
        addedGames: [
          {
            divisionId: 'sea_a',
            homeTeamId: 'tem_hawks',
            awayTeamId: 'tem_owls',
            exhibition: true,
            fieldId: 'fld_one',
            size: '50/70',
            // 10:00 AM in New York, Field 1's zone, though the viewer is
            // in Los Angeles, where it would be 17:00Z.
            startAt: '2027-05-01T14:00:00.000Z',
            endAt: '2027-05-01T15:30:00.000Z'
          }
        ]
      }
    ])
    expect(text()).includes('is too close to this one')
    await tapText('Cancel')
    expect(hasLabel('Home: Demo Hawks')).equals(false)
  })

  it('shows no options and no Publish when no game fits, and a discarded preview', async () => {
    await show(
      fakeClient(
        previewOf({
          options: [],
          blocking: 'not enough 50/70 field time to give every team 30 games'
        })
      ).client
    )
    expect(text()).includes(
      'No schedule fits: not enough 50/70 field time to give every team 30 games.'
    )
    expect(text()).not.includes('Option 1')
    expect(text()).not.includes('Publish this option')
    expect(recalculateDisabled()).equals(true)
    await unmount()
    await show(
      fakeClient(
        previewOf({
          status: 'discarded',
          edits: { option: 0, rejectedGameKeys: ['g1'], addedGames: [] }
        })
      ).client
    )
    expect(text()).includes('replaced by a newer one')
    expect(text()).not.includes('Publish this option')
    // A discarded preview is not recalculated, edited or not.
    expect(recalculateDisabled()).equals(true)
  })

  it('recalculates in the modal, and says there when it fails', async () => {
    let session: BuildSession | undefined
    let fail = false
    let release = (): void => undefined
    const edited = previewOf({
      edits: { option: 0, rejectedGameKeys: ['g1'], addedGames: [] }
    })
    const fake = fakeClient(edited, {
      engine: async given => {
        session = given
        given.onProgress?.({ kind: 'phase', phase: 'context', ms: 30 })
        // The build runs until the test lets it finish.
        if (!fail)
          await new Promise<void>(resolve => {
            release = resolve
          })
        if (fail)
          throw new EngineFailureError('broken', 'The model is too large')
      }
    })
    const opened: string[] = []
    await show(fake.client, opened)
    await tapText('Recalculate')
    expect(text()).includes('Building schedule')
    expect(text()).includes('Fields and dates read (0.0 s)')
    release()
    await settle(50)
    expect(session).not.equals(undefined)
    expect(opened).deep.equals(['spv_two'])
    fail = true
    await tapText('Recalculate')
    await settle(50)
    expect(text()).includes('The schedule couldn’t be built')
    expect(text()).includes('The model is too large')
    expect(opened).deep.equals(['spv_two'])
  })

  it('says a division short at the time limit was not proven the best', async () => {
    const fake = fakeClient(
      previewOf({
        provenOptimal: false,
        options: [
          option({
            unmet: [
              {
                divisionId: 'sea_a',
                message:
                  'every team gets 3 of the 4 requested regular-season games',
                cause: TIME_LIMIT_CAUSE
              }
            ]
          })
        ]
      })
    )
    await show(fake.client)
    expect(text()).includes(
      'Demo Regular: every team gets 3 of the 4 requested regular-season games.'
    )
    expect(text()).includes(
      'Why: Not proven optimal: stopped at the time limit.'
    )
  })

  describe('of several divisions or leagues', () => {
    const crossover = game('g3', {
      homeTeamId: 'tem_hawks',
      awayTeamId: 'tem_rays',
      groupId: 'grp_majors',
      startAt: '2027-04-18T16:00:00.000Z',
      endAt: '2027-04-18T17:30:00.000Z'
    })
    const EAST = 'lea_e'

    /**
     * Demo Regular of one league and Majors of `leagues`' other, grouped, a
     * crossover between them.
     */
    function together(
      leagues: SchedulePreview['leagues'] = [
        { id: 'lea_a', name: 'Westside' },
        { id: EAST, name: 'Eastside' }
      ]
    ): SchedulePreview {
      const base = previewOf()
      const other = leagues.length > 1 ? EAST : 'lea_a'
      return previewOf({
        leagues,
        groups: [
          {
            id: 'grp_majors',
            name: 'Majors',
            divisionIds: ['sea_a', 'sea_e']
          }
        ],
        options: [
          option({
            games: [...base.options[0].games, crossover],
            fairness: [
              fairness('tem_hawks', {
                interleague: 3,
                crossHome: 2,
                crossAway: 1
              }),
              fairness('tem_rays', { divisionId: 'sea_e' })
            ],
            unmet: [
              {
                divisionId: 'sea_a',
                groupId: 'grp_majors',
                message: 'Majors: Demo Hawks got 2 of 3 interleague games',
                cause: 'not enough field time'
              }
            ]
          }),
          option({
            reasons: ['Demo Hawks plays 4 of its 5 games on Saturdays']
          })
        ],
        teams: [...base.teams, { id: 'tem_rays', name: 'Rays' }],
        // As they are stored: not by league.
        divisions: [
          {
            ...base.divisions[0],
            id: 'sea_e',
            name: 'Majors',
            leagueId: other,
            participants: ['tem_rays']
          },
          { ...base.divisions[0], leagueId: 'lea_a' }
        ]
      })
    }
    const pills = (): string[] =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-label="Divisions"] [role="tab"]'
        )
      ].map(tab => tab.textContent!)
    const boxes = (): string[] =>
      standing('[data-testid="preview-game"]').map(box => box.textContent!)
    const rejectGame = async (team: string): Promise<void> => {
      const target = standing('[aria-label^="Reject "]').find(node =>
        node.getAttribute('aria-label')!.includes(team)
      )!
      await tapLabel(target.getAttribute('aria-label')!)
      await tapText('Reject')
      await settle(20)
    }

    it('names each division’s league, the league it was built for first, in one strip', async () => {
      await show(fakeClient(together()).client)
      expect(pills()).deep.equals([
        'All divisions',
        'Demo Regular · Westside',
        'Majors · Eastside'
      ])
      expect(
        document.querySelectorAll(
          '[aria-label="Divisions"] [aria-selected="true"]'
        ).length
      ).equals(1)
      expect(
        boxes().every(box => box.includes('Demo Regular · Westside'))
      ).equals(true)
      expect(text()).includes('Interleague · vs Rays (Eastside)')
      // Its line names the group, not the division again.
      expect(text()).includes(
        'Majors: Demo Hawks got 2 of 3 interleague games.'
      )
      expect(text()).not.includes('Westside: Majors: Demo Hawks')
      // Filed in its home team's division, it is a game of both.
      await tapText('Majors · Eastside')
      expect(boxes().length).equals(1)
      expect(boxes()[0]).includes('Rays @')
      await tapText('Fairness')
      await tapText('Demo Regular · Westside')
      expect(standingText()).includes(' · 3 interleague · 2 home / 1 away')
    })

    it('keeps one league’s names, and calls a game of two of its divisions interdivision', async () => {
      await show(
        fakeClient(together([{ id: 'lea_a', name: 'Westside' }])).client
      )
      expect(pills()).deep.equals(['All divisions', 'Majors', 'Demo Regular'])
      expect(text()).includes('Interdivision · vs Rays (Majors)')
      expect(text()).not.includes('Westside')
    })

    it('cross-fades to another option’s sections and games, which take presses meanwhile', async () => {
      await show(fakeClient(together()).client)
      const unmet = document.querySelector('[data-testid="preview-unmet"]')!
      const week = document.querySelector('[data-testid="preview-week"]')!
      expect(document.querySelector('[data-testid="preview-reasons"]')).equals(
        null
      )
      await tapText('Option 2')
      expect(leaves(week)).equals(true)
      const reject = standing('[aria-label^="Reject "]')[0]
      await tapLabel(reject.getAttribute('aria-label')!)
      expect(text()).includes('Reject this game?')
      await tapText('Cancel')
      await settle(500)
      expect(week.isConnected).equals(false)
      expect(unmet.isConnected).equals(false)
      expect(
        document.querySelector('[data-testid="preview-reasons"]')!.textContent
      ).includes('Demo Hawks plays 4 of its 5 games on Saturdays')
      await tapText('Option 1 · Recommended')
      await settle(500)
      expect(document.querySelector('[data-testid="preview-reasons"]')).equals(
        null
      )
    })

    it('moves what is under the options', async () => {
      const button = (): HTMLElement =>
        standing('[role="button"]').find(
          node => node.textContent === 'Publish this option'
        )!
      const options = (): HTMLElement =>
        standing('[aria-label="Options"] [role="tab"]')[1]
      const undo = preferMotion(false)
      try {
        await show(fakeClient(together()).client)
        const before = button()
        const tab = options()
        await tapText('Option 2')
        expect(leaves(before)).equals(false)
        expect(button() === before).equals(true)
        // The pressed tab stays, so it keeps the focus.
        expect(options()).equals(tab)
      } finally {
        undo()
        await unmount()
      }
    })

    it('moves the pills of the row of teams for another division', async () => {
      const row = (label: string): HTMLElement =>
        standing(`[aria-label="${label}"]`)[0]
      const pills = (label: string): HTMLElement[] =>
        standing(`[aria-label="${label}"] [role="tab"]`)
      const undo = preferMotion(false)
      try {
        await show(fakeClient(together()).client)
        const teams = row('Teams')
        const every = pills('Teams').length
        const division = pills('Divisions')[1]
        await tapText(division.textContent!)
        expect(pills('Teams').length).lessThan(every)
        expect(leaves(teams)).equals(false)
        expect(row('Teams') === teams).equals(true)
        // The pressed pill stays, so it keeps the focus.
        expect(pills('Divisions')[1]).equals(division)
        // Another team brings no other teams: its own row stands.
        const own = row('Teams')
        await tapText(pills('Teams')[1].textContent!)
        expect(row('Teams')).equals(own)
      } finally {
        undo()
        await unmount()
      }
    })

    it('cross-fades the games for a pill, and for none that match', async () => {
      const preview = together()
      const [first, second] = preview.options
      const fake = fakeClient({
        ...preview,
        options: [
          {
            ...first,
            // The Foxes' on a field of its own.
            games: first.games.map(each =>
              each.key === 'g2' ? { ...each, fieldId: 'fld_two' } : each
            )
          },
          second
        ],
        fields: [
          ...preview.fields,
          { ...preview.fields[0], id: 'fld_two', name: 'Field 2' }
        ]
      })
      await show(fake.client)
      const shown = (): HTMLElement =>
        standing('[data-testid="preview-week"]')[0]
      const before = shown()
      await tapText('Demo Hawks')
      expect(leaves(before)).equals(true)
      await tapText('All teams')
      await settle(400)

      await tapText('Rays')
      await tapText('XMPL PRK/Field 2')
      expect(standingText()).includes('No events match these filters.')
      expect(shown()).equals(undefined)
      await settle(400)
      const none = [...document.querySelectorAll<HTMLElement>('div')].findLast(
        node => node.textContent === 'No events match these filters.'
      )!
      await tapText('All teams')
      expect(leaves(none)).equals(true)
      expect(shown()).not.equals(undefined)
      await tapText('All fields')
      await settle(400)
      // Its last game rejected, Rays has none, and no pill.
      await rejectGame('Rays')
      await settle(400)
      expect(
        standing('[aria-label="Teams"] [role="tab"]').map(
          node => node.textContent
        )
      ).not.includes('Rays')
    })

    it('keeps what a game’s box says from one pill to the next', async () => {
      await show(fakeClient(together()).client)
      const words = (): unknown[] =>
        propsOf<{ words: unknown }>(GameBox).map(box => box.words)
      const first = words()
      expect(first).length(3)
      await tapText('Demo Hawks')
      await settle(400)
      await tapText('All teams')
      await settle(400)
      const again = words()
      expect(again).length(3)
      expect(again.every((said, index) => said === first[index])).equals(true)
    })

    describe('as a game comes or goes, with motion on', () => {
      let undo: () => void
      beforeEach(() => {
        undo = preferMotion(false)
      })
      afterEach(() => {
        undo()
      })
      const weeks = (): HTMLElement[] => [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="preview-week"]'
        )
      ]
      const rows = (): HTMLElement[] =>
        standing('[data-testid="preview-week-row"]')

      it('fades the rejected game’s week alone, and draws no other again', async () => {
        await show(fakeClient(together()).client)
        const stood = weeks()
        const before = rows()
        const games = standing('[data-testid="preview-game"]')
        expect(games.length).equals(3)
        const drawn = games.map(drawnWith)
        // Its sheet comes, asks and goes without drawing a game.
        const target = standing('[aria-label^="Reject "]').find(node =>
          node.getAttribute('aria-label')!.includes('Rays')
        )!
        await tapLabel(target.getAttribute('aria-label')!)
        expect(text()).includes('Reject this game?')
        for (const [index, box] of games.entries())
          expect(drawnWith(box) === drawn[index]).equals(true)
        await tapText('Reject')
        await settle(20)
        expect(boxes().length).equals(2)
        expect(same(weeks(), stood)).equals(true)
        expect(before.map(row => leaves(row))).deep.equals([true, false])
        const last = games.at(-1)!
        expect(last.isConnected).equals(true)
        expect(drawnWith(last) === drawn.at(-1)).equals(true)
        await settle(400)
        expect(before[0].isConnected).equals(false)
        expect(rows()[1] === before[1]).equals(true)
      })

      it('takes a week out with its last game, and none with a game there', async () => {
        await show(fakeClient(together()).client)
        const [first, second] = weeks()
        await rejectGame('Demo Foxes')
        expect([leaves(first), leaves(second)]).deep.equals([false, true])
        await settle(500)
        expect(same(weeks(), [first])).equals(true)
      })
    })

    it('marks the league of a one-league preview changed for a run it is in', async () => {
      for (const several of [false, true]) {
        const { client } = fakeClient(several ? together() : previewOf())
        const run = (): number => schedulerRun(client, 'lea_x').marks
        addRunLeague(client, 'lea_x', {
          leagueId: 'lea_a',
          name: 'Westside',
          imageUrl: null,
          detail: ''
        })
        try {
          await show(client)
          expect(run()).equals(0)
          await tapText('Publish this option')
          await settle(20)
          expect(run()).equals(1)
        } finally {
          removeRunLeague(client, 'lea_x', 'lea_a')
          await unmount()
        }
      }
    })

    it('keeps an added game’s field only in a division that plays on it', async () => {
      const preview = together()
      const [majors, regular] = preview.divisions
      const other = { ...preview.fields[0], id: 'fld_two', name: 'Field 2' }
      await show(
        fakeClient({
          ...preview,
          divisions: [
            { ...majors, fieldIds: ['fld_two'] },
            { ...regular, fieldIds: ['fld_one', 'fld_two'] }
          ],
          fields: [...preview.fields, other]
        }).client
      )
      await tapText('Add game')
      const choose = async (field: string): Promise<void> => {
        await tapLabel(
          [...document.querySelectorAll('[aria-label^="Field: "]')]
            .at(-1)!
            .getAttribute('aria-label')!
        )
        await press(field)
        await tapLabel('Size: Choose')
        await press('50/70')
      }
      await choose('Example Park/Field 2')
      await tapLabel('Division: Demo Regular · Westside')
      await press('Majors · Eastside')
      expect(hasLabel('Field: Example Park/Field 2')).equals(true)
      expect(hasLabel('Size: 50/70')).equals(true)
      await tapLabel('Division: Majors · Eastside')
      await press('Demo Regular · Westside')
      await choose('Example Park/Field 1')
      await tapLabel('Division: Demo Regular · Westside')
      await press('Majors · Eastside')
      expect(hasLabel('Field: Choose')).equals(true)
      expect(hasLabel('Size: Choose')).equals(true)
    })

    const page = (): HTMLElement | undefined =>
      standing('[data-testid="add-game-choices"]')[0]
    /** The rows of the list that is up, each with its second line. */
    const listed = (): string[] =>
      [...page()!.querySelectorAll<HTMLElement>('[role="button"]')].map(
        node => {
          const by = node.getAttribute('aria-describedby')
          return [
            node.getAttribute('aria-label')!,
            ...(by == null ? [] : [document.getElementById(by)!.textContent!])
          ].join(', ')
        }
      )
    /** Chooses from the list that is up, which then leaves. */
    const choose = async (choice: string): Promise<void> => {
      const target = [
        ...page()!.querySelectorAll<HTMLElement>('[role="button"]')
      ].find((_node, index) => listed()[index] === choice)
      expect(target, `${choice} among ${listed().join(' | ')}`).not.equals(
        undefined
      )
      await act(async () => {
        target!.click()
      })
      await settle(400)
    }
    const pick = async (row: string, choice: string): Promise<void> => {
      await tapLabel(row)
      await choose(choice)
    }

    it('adds a game to a group: home any team of it, away one of its other divisions', async () => {
      const preview = together()
      const [majors, regular] = preview.divisions
      const fake = fakeClient({
        ...preview,
        divisions: [
          { ...majors, gameMinutes: 60, fieldIds: ['fld_one'] },
          { ...regular, fieldIds: ['fld_two'] }
        ],
        fields: [
          { ...preview.fields[0], sizes: ['50/70'] },
          { ...preview.fields[0], id: 'fld_two', name: 'Field 2' }
        ]
      })
      await show(fake.client)
      await tapText('Add game')
      await tapLabel('Division: Demo Regular · Westside')
      expect(listed()).deep.equals([
        'Demo Regular · Westside',
        'Majors · Eastside',
        'Majors, Demo Regular · Westside, Majors · Eastside'
      ])
      await tapLabel('Majors')
      await settle(400)
      expect(hasLabel('Division: Majors')).equals(true)
      await tapLabel('Home: Choose')
      expect(listed()).deep.equals([
        'Demo Hawks, Demo Regular · Westside',
        'Demo Owls, Demo Regular · Westside',
        'Demo Foxes, Demo Regular · Westside',
        'Demo Otters, Demo Regular · Westside',
        'Rays, Majors · Eastside'
      ])
      await choose('Demo Hawks, Demo Regular · Westside')
      await tapLabel('Away: Choose')
      expect(listed()).deep.equals(['Rays, Majors · Eastside'])
      await choose('Rays, Majors · Eastside')
      await tapLabel('Field: Choose')
      expect(listed()).deep.equals(['Example Park/Field 2'])
      await tapLabel('Example Park/Field 2')
      await settle(400)
      // Rays at home: no longer the visitor, and not on Westside's field.
      await pick('Home: Demo Hawks', 'Rays, Majors · Eastside')
      expect(hasLabel('Away: Choose')).equals(true)
      expect(hasLabel('Field: Choose')).equals(true)
      await pick('Away: Choose', 'Demo Owls, Demo Regular · Westside')
      await pick('Field: Choose', 'Example Park/Field 1')
      expect(hasLabel('Size: 50/70')).equals(true)
      await tapLabel('Date: Choose')
      await chooseCalendarDate('2027-05-01')
      await tapLabel('Start: Choose')
      await tapLabel('Hour 10')
      await tapLabel('Minute 00')
      await tapLabel('Period AM')
      await tapText('Use time')
      await tapText('Add this game')
      await settle(20)
      expect(fake.edits[0].addedGames).deep.equals([
        {
          divisionId: 'sea_e',
          homeTeamId: 'tem_rays',
          awayTeamId: 'tem_owls',
          exhibition: false,
          fieldId: 'fld_one',
          size: '50/70',
          startAt: '2027-05-01T14:00:00.000Z',
          // The home team's division plays an hour.
          endAt: '2027-05-01T15:00:00.000Z'
        }
      ])
    })

    it('keeps a visitor the new home team can still play', async () => {
      await show(fakeClient(together()).client)
      await tapText('Add game')
      await pick(
        'Division: Demo Regular · Westside',
        'Majors, Demo Regular · Westside, Majors · Eastside'
      )
      await pick('Home: Choose', 'Demo Hawks, Demo Regular · Westside')
      await pick('Away: Choose', 'Rays, Majors · Eastside')
      await pick('Home: Demo Hawks', 'Demo Owls, Demo Regular · Westside')
      expect(hasLabel('Away: Rays')).equals(true)
    })

    it('lists each row’s choices on a page that scrolls, and Cancel changes nothing', async () => {
      const undo = preferMotion(false)
      try {
        const preview = together()
        const many = Array.from({ length: 60 }, (_, index) => ({
          id: `tem_${index}`,
          name: `Demo Team ${index}`
        }))
        await show(
          fakeClient({
            ...preview,
            teams: [...preview.teams, ...many],
            divisions: preview.divisions.map(division => ({
              ...division,
              participants: [
                ...division.participants,
                ...many.map(({ id }) => id)
              ]
            }))
          }).client
        )
        await tapText('Add game')
        for (const row of [
          'Division: Demo Regular · Westside',
          'Home: Choose',
          'Away: Choose',
          'Field: Choose'
        ]) {
          await tapLabel(row)
          const up = page()!
          expect(up.closest('[data-testid="choice-scene-rows"]')).not.equals(
            null
          )
          if (row.startsWith('Home')) expect(listed()).length(64)
          await act(async () => {
            standing('[data-testid="add-game-choices-cancel"]')[0].click()
          })
          // It leaves as it came, still drawn, over the form as it was.
          expect(up.isConnected).equals(true)
          expect(hasLabel(row)).equals(true)
          await settle(500)
          expect(up.isConnected).equals(false)
        }
      } finally {
        undo()
      }
    })

    it('keeps the size sheet and the date and start dialogs drawn as they leave', async () => {
      const undo = preferMotion(false)
      try {
        await show(fakeClient(together()).client)
        await tapText('Add game')
        // No field, no sizes: its row opens nothing.
        await tapLabel('Size: Choose')
        expect(hasLabel('50/70')).equals(false)
        await pick('Field: Choose', 'Example Park/Field 1')
        await tapLabel('Size: Choose')
        const size = standing('[aria-label="50/70"]')[0]
        await act(async () => {
          size.click()
        })
        expect(size.isConnected).equals(true)
        expect(hasLabel('Size: 50/70')).equals(true)
        await settle(500)
        expect(size.isConnected).equals(false)
        // Add game's own dialog, then each one opened over it so far.
        for (const [row, css, kept] of [
          ['Date: Choose', '[aria-label="Year"]', [true, false]],
          ['Start: Choose', '[aria-label="Hour 10"]', [true, false, false]]
        ] as const) {
          await tapLabel(row)
          const inside = document.querySelector<HTMLElement>(css)!
          expect(inside, css).not.equals(null)
          await act(async () => {
            ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
              .findLast(node => node.textContent === 'Cancel')!
              .click()
          })
          expect(
            propsOf<PickerDialogProps>(PickerDialog).map(
              ({ visible }) => visible
            ),
            `${css}’s dialog, kept as it leaves`
          ).deep.equals(kept)
          expect(hasLabel(row)).equals(true)
          await settle(500)
          expect(document.querySelector(css)).equals(null)
        }
      } finally {
        undo()
      }
    })

    it('fades a value and the note under the rows to their new words', async () => {
      await show(fakeClient(together()).client)
      await tapText('Add game')
      const words = (text: string): HTMLElement =>
        [...document.querySelectorAll<HTMLElement>('div')].findLast(
          node => node.textContent === text
        )!
      const note = words(
        'The date and start are local to the field you choose.'
      )
      const value = document
        .querySelector('[aria-label="Field: Choose"]')!
        .querySelectorAll('div')
      const before = [...value].findLast(node => node.textContent === 'Choose')!
      await tapLabel('Field: Choose')
      await act(async () => {
        standing('[aria-label="Example Park/Field 1"]')[0].click()
      })
      expect(leaves(note)).equals(true)
      expect(leaves(before)).equals(true)
      await settle(400)
      expect(note.isConnected).equals(false)
    })

    it('adds a game against a team of a grouped division', async () => {
      const fake = fakeClient(together())
      const undo = preferMotion(false)
      try {
        const said: string[] = []
        await show(fake.client, [], said)
        await tapText('Add game')
        expect(hasLabel('Division: Demo Regular · Westside')).equals(true)
        await tapLabel('Home: Choose')
        // The home team is the division's own.
        expect(hasLabel('Rays, Majors · Eastside')).equals(false)
        await press('Demo Hawks')
        await tapLabel('Away: Choose')
        await press('Rays')
        await tapLabel('Field: Choose')
        await press('Example Park/Field 1')
        await tapLabel('Size: Choose')
        await press('50/70')
        await tapLabel('Date: Choose')
        await chooseCalendarDate('2027-05-01')
        await tapLabel('Start: Choose')
        await tapLabel('Hour 10')
        await tapLabel('Minute 00')
        await tapLabel('Period AM')
        await tapText('Use time')
        const before = standing('[data-testid="preview-week"]')
        expect(text()).includes('Publish this option')
        await tapText('Add this game')
        // Its form has gone, and nothing says that it publishes.
        expect(hasLabel('Home: Demo Hawks')).equals(false)
        expect(text()).includes('Publish this option')
        expect(said).deep.equals(['Game added.'])
        await settle(20)
        expect(fake.edits[0].addedGames?.[0]).includes({
          divisionId: 'sea_a',
          homeTeamId: 'tem_hawks',
          awayTeamId: 'tem_rays'
        })
        // Its week comes, under those that stand.
        const now = standing('[data-testid="preview-week"]')
        expect(now.length).equals(before.length + 1)
        expect(same(now.slice(0, -1), before)).equals(true)
      } finally {
        undo()
      }
    })
  })

  describe('of games and practices', () => {
    const at = (
      day: string,
      minutes = 90
    ): Pick<PlannedPractice, 'startAt' | 'endAt'> => {
      const startAt = `2027-04-${day}T22:00:00.000Z`
      const end = new Date(Date.parse(startAt) + minutes * 60_000)
      return { startAt, endAt: end.toISOString() }
    }
    const practice = (
      key: string,
      teamId: string,
      day: string,
      fieldId = 'fld_one'
    ): PlannedPractice => ({
      key,
      divisionId: 'sea_a',
      teamId,
      fieldId,
      ...at(day)
    })
    /** Hawks and Owls together on Tuesday, Foxes alone the week before. */
    const PRACTICES = [
      practice('p1', 'tem_hawks', '13'),
      practice('p2', 'tem_owls', '13'),
      practice('p3', 'tem_foxes', '06', 'fld_cage')
    ]
    function both(
      practices: Partial<SchedulePreview['options'][number]> = {},
      overrides: Partial<SchedulePreview> = {}
    ): SchedulePreview {
      const base = previewOf()
      return previewOf({
        options: [
          {
            ...option(),
            practices: PRACTICES,
            shortfalls: [],
            bookedOver: { p3: { league: 'Eastside', kind: 'practice' } },
            ...practices
          }
        ],
        // No first day: the weeks count from the first event.
        divisions: [{ ...base.divisions[0], startsOn: undefined }],
        practiceFields: [
          { ...base.fields[0] },
          {
            id: 'fld_cage',
            name: 'Cage',
            venueName: 'Demo Grove',
            byVenue: false,
            timezone: 'America/Los_Angeles'
          }
        ],
        ...overrides
      })
    }
    const chosen = (row: string): string =>
      standing(`[aria-label="${row}"] [aria-selected="true"]`)[0].textContent!
    const pills = (row: string): string[] =>
      standing(`[aria-label="${row}"] [role="tab"]`).map(
        node => node.textContent!
      )
    const boxes = (kind: 'game' | 'practice'): string[] =>
      standing(`[data-testid="preview-${kind}"]`).map(node => node.textContent!)
    const titles = (): string[] =>
      standing('[data-testid="preview-week-title"]').map(
        node => node.textContent!
      )
    const turnTo = async (tab: string): Promise<void> => {
      await tapText(tab)
      await settle(500)
    }
    const button = (label: string): HTMLElement =>
      standing('[role="button"]').find(node => node.textContent === label)!
    const opacityOf = (label: string): number => {
      const { opacity } = getComputedStyle(button(label))
      return opacity === '' ? 1 : Number(opacity)
    }

    let undo: () => void
    beforeEach(() => {
      undo = preferMotion(false)
    })
    afterEach(() => {
      undo()
    })

    it('opens on All Events, and has each kind on a tab of its own, a week with one number on all', async () => {
      await show(fakeClient(both()).client)
      expect(pills('Preview sections')).deep.equals([
        'All Events',
        'Games',
        'Practices',
        'Fairness'
      ])
      expect(chosen('Preview sections')).equals('All Events')
      const [first, second, third] = [
        'Week 1 · Apr 5 – Apr 11',
        'Week 2 · Apr 12 – Apr 18',
        'Week 3 · Apr 19 – Apr 25'
      ]
      expect(titles()).deep.equals([first, second, third])
      expect([boxes('game').length, boxes('practice').length]).deep.equals([
        2, 2
      ])
      await turnTo('Games')
      expect(titles()).deep.equals([second, third])
      expect([boxes('game').length, boxes('practice').length]).deep.equals([
        2, 0
      ])
      await turnTo('Practices')
      expect(titles()).deep.equals([first, second])
      // Two teams at one practice are in one box, the kind last; nothing in it
      // rejects.
      expect(boxes('practice')).deep.equals([
        '3 - 4:30 PMDEMO GROVE/CageDemo FoxesBooked over Eastside’s practicePractice',
        '3 - 4:30 PM · 6 - 7:30 PM EDT at the fieldXMPL PRK/Field 1Demo HawksDemo OwlsPractice'
      ])
      expect(standing('[aria-label^="Reject "]')).length(0)
      // In a row a game makes taller, the time takes one line, not the room
      // left over.
      const time = standing('[data-testid="preview-practice"]')[0]
      expect(getComputedStyle(time.firstElementChild!).flexGrow).not.equals('1')
    })

    it('shares the filter between the calendar tabs, its rows standing still, with what each tab’s events offer', async () => {
      await show(fakeClient(both()).client)
      const rows = standing('[aria-label="Teams"]')[0]
      const every = ['All teams', 'Demo Foxes', 'Demo Hawks']
      expect(pills('Teams')).deep.equals([...every, 'Demo Otters', 'Demo Owls'])
      expect(pills('Fields')).deep.equals([
        'All fields',
        'DEMO GROVE/Cage',
        'XMPL PRK/Field 1'
      ])
      await tapText('Demo Hawks')
      expect([boxes('game').length, boxes('practice').length]).deep.equals([
        1, 1
      ])
      await turnTo('Practices')
      expect(chosen('Teams')).equals('Demo Hawks')
      expect(boxes('practice')).length(1)
      expect(pills('Teams')).deep.equals([...every, 'Demo Owls'])
      expect(standing('[aria-label="Teams"]')[0] === rows).equals(true)
      await tapText('DEMO GROVE/Cage')
      expect(standingText()).includes('No practices match these filters.')
      await tapText('All fields')
      await turnTo('Games')
      expect(chosen('Teams')).equals('Demo Hawks')
      expect(boxes('game')).length(1)
      expect(pills('Fields')).deep.equals(['All fields', 'XMPL PRK/Field 1'])
      // Fairness has no filter, and leaves it as it was.
      await turnTo('Fairness')
      await turnTo('All Events')
      expect(chosen('Teams')).equals('Demo Hawks')
      // A team with no event on a tab goes back to all of them.
      await turnTo('Games')
      await tapText('Demo Otters')
      await turnTo('Practices')
      expect(chosen('Teams')).equals('All teams')
    })

    it('says so on a tab with none, and draws an option without practices as games only', async () => {
      const none = (words: string): boolean =>
        standingText().includes(`No ${words} in this schedule.`)
      await show(fakeClient(previewOf()).client)
      expect([boxes('game').length, boxes('practice').length]).deep.equals([
        2, 0
      ])
      expect(standing('[data-testid="preview-shortfall"]')).length(0)
      expect(text()).not.includes('could not be built')
      await turnTo('Practices')
      expect(none('practices')).equals(true)
      expect(standingText()).not.includes('Add game')
      await unmount()
      await show(fakeClient(both({ games: [] })).client)
      await turnTo('Games')
      expect(none('games')).equals(true)
      await unmount()
      await show(fakeClient(both({ games: [], practices: [] })).client)
      expect(none('events')).equals(true)
    })

    it('says what practices that broke leave, on every option, with the published ones that go', async () => {
      const failed = { ...option(), practicesFailed: true as const }
      await show(
        fakeClient(
          both({}, { options: [failed, failed], replacingPractices: 30 })
        ).client
      )
      const words =
        'The practices could not be built. Publishing this option removes 30 published practices and puts none in their place. You can publish the games, or build again.'
      expect(text()).includes(words)
      expect(text()).includes(
        'Every team · replaces 2 upcoming games and 30 practices'
      )
      await tapText('Option 2')
      await settle(400)
      expect(standingText()).includes(words)
      expect(boxes('practice')).length(0)
      await unmount()
      await show(
        fakeClient(
          both({}, { options: [failed], replacing: 0, replacingPractices: 0 })
        ).client
      )
      expect(text()).includes(
        'The practices could not be built. You can publish the games, or build again.'
      )
      expect(text()).not.includes('replaces')
    })

    /** Demo Regular, which practices alone, and two divisions that play. */
    function divisions(
      playsGames: Array<boolean | undefined>
    ): Pick<SchedulePreview, 'divisions' | 'groups'> {
      const [base] = previewOf().divisions
      const ids = ['sea_a', 'sea_b', 'sea_c']
      return {
        divisions: ids.map((id, index) => ({
          ...base,
          id,
          name: `Demo ${['Regular', 'Majors', 'Minors'][index]}`,
          playsGames: playsGames[index]
        })),
        groups: [
          { id: 'grp_all', name: 'Everyone', divisionIds: ids },
          { id: 'grp_two', name: 'Two', divisionIds: ids.slice(0, 2) }
        ]
      }
    }

    it('offers Fairness and Add game only the divisions that play games', async () => {
      await show(
        fakeClient(both({}, divisions([false, true, undefined]))).client
      )
      await tapText('Add game')
      // The form starts on the first it offers, and a group is of those alone.
      await tapLabel('Division: Demo Majors')
      const page = standing('[data-testid="add-game-choices"]')[0]
      expect(
        [...page.querySelectorAll('[role="button"]')].map(node =>
          node.getAttribute('aria-label')
        )
      ).deep.equals(['Demo Majors', 'Demo Minors', 'Everyone'])
      await unmount()
      await show(
        fakeClient(both({}, divisions([false, true, undefined]))).client
      )
      await turnTo('Fairness')
      expect(pills('Fairness divisions')).deep.equals([
        'Demo Majors',
        'Demo Minors'
      ])
    })

    it('has no Add game and an empty Fairness when no division plays games', async () => {
      await show(
        fakeClient(both({ games: [] }, divisions([false, false, false]))).client
      )
      for (const tab of ['All Events', 'Games', 'Practices', 'Fairness']) {
        await turnTo(tab)
        expect(addGameShown(), tab).equals(false)
      }
      expect(standing('[aria-label="Fairness divisions"]')).length(0)
      expect(standingText()).includes('No games in this schedule.')
      expect(button('Publish this option')).not.equals(undefined)
    })

    /** A preview with so many teams more, each short of practices. */
    const showShort = async (teams: number): Promise<void> => {
      const clubs = Array.from({ length: teams }, (_, index) => ({
        id: `tem_${index}`,
        name: `Club ${String(index).padStart(2, '0')}`
      }))
      const shortfalls: PracticeShortfall[] = clubs.flatMap(({ id }) =>
        Array.from({ length: 9 }, (_, week) => ({
          divisionId: 'sea_a',
          teamId: id,
          weekOf: new Date(Date.UTC(2027, 3, 5 + week * 7))
            .toISOString()
            .slice(0, 10),
          part: 'weekdays',
          wanted: 1,
          placed: 0,
          cause: 'noFieldTime',
          timeLimit: true
        }))
      )
      await show(
        fakeClient(
          both({ shortfalls }, { teams: [...previewOf().teams, ...clubs] })
        ).client
      )
    }

    it('has five lines of what a build stopped at its limit left out, and all of them in a scene to read', async () => {
      await showShort(100)
      const lines = (): string[] =>
        standing('[data-testid="preview-shortfall"]').map(
          node => node.textContent!
        )
      for (const tab of ['Games', 'Practices', 'Fairness', 'All Events']) {
        await turnTo(tab)
        expect(lines(), tab).length(5)
      }
      expect(lines()[0]).equals(
        'Club 00, Demo Regular: 9 practices short in 9 weeks, Apr 5 to May 31.Why: stopped at the build’s time limit.'
      )
      const all = button('Show all 100 shortfalls')
      // On the page's own background, not in the yellow card.
      expect(all.closest('[data-testid="preview-unmet"]')).equals(null)
      let undoLayout = layOutEach(() => 40)
      await tapText('Show all 100 shortfalls')
      undoLayout()
      const scene = document.querySelector<HTMLElement>(
        '[data-testid="preview-shortfalls"]'
      )!
      const read = (): number =>
        scene.textContent!.split('practices short in').length - 1
      expect(read()).equals(50)
      // Only Cancel and Show more take a press.
      expect(
        [...scene.querySelectorAll('[role="button"]')].map(
          node => node.textContent
        )
      ).deep.equals(['Cancel', 'Show more'])
      undoLayout = layOutEach(() => 40)
      try {
        const more = button('Show more')
        await act(async () => {
          more.click()
        })
        // The last row added grows in with the first: none stands at once.
        const rows = [...scene.querySelectorAll<HTMLElement>('*')].filter(
          node =>
            node.childElementCount === 0 && /^Club [59]/.test(node.textContent!)
        )
        expect(rows).length(20)
        for (const row of rows)
          expect(
            propsAbove<React.ComponentProps<typeof Expanding>>(
              row,
              Expanding
            )[0].appear,
            row.textContent!
          ).equals(true)
        // With the last of them it goes in its `Reveal`, not in one frame.
        expect(more.isConnected).equals(true)
        expect(propsAbove<RevealProps>(more, Reveal)[0].shown).equals(false)
        await settle(400)
        expect(more.isConnected).equals(false)
      } finally {
        undoLayout()
      }
      expect(read()).equals(100)
      // Cancel closes it by `visible`, kept drawn on its way out.
      const { visible } = propsOf<PickerSceneProps>(PickerScene)[0]
      expect(visible).equals(true)
      await act(async () => {
        ;[...scene.querySelectorAll<HTMLElement>('[role="button"]')]
          .find(node => node.textContent === 'Cancel')!
          .click()
      })
      expect(propsOf<PickerSceneProps>(PickerScene)[0].visible).equals(false)
      await tapText('Show all 100 shortfalls')
      expect(propsOf<PickerSceneProps>(PickerScene)[0].visible).equals(true)
    })

    it('draws only the lines Show more adds, and none of those there again', async () => {
      await showShort(150)
      await tapText('Show all 150 shortfalls')
      const lines = (): ListRowProps[] =>
        propsOf<ListRowProps>(ListRow).filter(({ title }) =>
          title.includes('practices short in')
        )
      const stood = lines()
      expect(stood).length(50)
      for (const count of [100, 150]) {
        await tapText('Show more')
        await settle(20)
        const now = lines()
        expect(now).length(count)
        // Drawn again, each would be given props of its own once more.
        expect(stood.every((props, index) => props === now[index])).equals(true)
      }
    })

    it('on a phone, never draws Show more in a scene whose one page holds every line', async () => {
      const putBack = onPhone()
      try {
        for (const teams of [6, 12, 50]) {
          await showShort(teams)
          // Nothing is laid out here, as in the scene's first frame on a phone.
          await tapText(`Show all ${teams} shortfalls`)
          const scene = document.querySelector<HTMLElement>(
            '[data-testid="preview-shortfalls"]'
          )!
          expect(
            scene.textContent!.split('practices short in').length - 1
          ).equals(teams)
          expect(scene.textContent, `${teams} lines`).not.includes('Show more')
          await unmount()
        }
      } finally {
        putBack()
      }
    })

    it('on a phone, keeps Show more until the rows it brings have a height to grow to', async () => {
      await showShort(100)
      const putBack = onPhone()
      try {
        await tapText('Show all 100 shortfalls')
        const more = (): HTMLElement | undefined =>
          [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
            node => node.textContent === 'Show more'
          )
        /** Off once it goes, drawn on its way out or not. */
        const stays = (): boolean => {
          const now = more()
          return (
            now != null &&
            propsAbove<RevealProps>(now, Reveal)[0].shown !== false
          )
        }
        await act(async () => {
          more()!.click()
        })
        expect(stays()).equals(true)
        // A second press before then changes nothing.
        await act(async () => {
          more()!.click()
        })
        expect(stays()).equals(true)
        const last = [...document.querySelectorAll<HTMLElement>('*')].find(
          node =>
            node.childElementCount === 0 &&
            node.textContent!.startsWith('Club 99')
        )!
        const { children } = propsAbove<React.ComponentProps<typeof Expanding>>(
          last,
          Expanding
        )[0]
        const rows = React.Children.toArray(children).find(
          (
            child
          ): child is React.ReactElement<{
            page: number
            onLaidOut: (page: number) => void
          }> =>
            React.isValidElement<{ onLaidOut?: unknown }>(child) &&
            child.props.onLaidOut != null
        )!
        await act(async () => {
          rows.props.onLaidOut(rows.props.page)
        })
        expect(stays()).equals(false)
      } finally {
        putBack()
      }
    })

    /** Fills in Add game's teams, field, size and date. */
    const fillGame = async (
      home: string,
      away: string,
      date: string
    ): Promise<void> => {
      await tapText('Add game')
      for (const [row, choice] of [
        ['Home', home],
        ['Away', away],
        ['Field', 'Example Park/Field 1'],
        ['Size', '50/70']
      ]) {
        await tapLabel(`${row}: Choose`)
        await press(choice)
      }
      await tapLabel('Date: Choose')
      await chooseCalendarDate(date)
    }
    const startAt = async (
      now: string,
      hour: number,
      period: string
    ): Promise<void> => {
      await tapLabel(`Start: ${now}`)
      await tapLabel(`Hour ${String(hour).padStart(2, '0')}`)
      await tapLabel('Minute 00')
      await tapLabel(`Period ${period}`)
      await tapText('Use time')
      await settle(400)
    }
    const warned = (): string[] =>
      standing('[data-testid="add-game-warnings"]').flatMap(card =>
        [...card.children].map(node => node.textContent!)
      )

    it('warns of the practices a game takes off, places it all the same, and says how many left', async () => {
      const fake = fakeClient(both(), { displaced: ['p1', 'p2'] })
      const said: string[] = []
      await show(fake.client, [], said)
      expect(recalculateDisabled()).equals(true)
      expect(opacityOf('Recalculate')).equals(0.5)
      await fillGame('Demo Hawks', 'Demo Foxes', '2027-04-13')
      expect(warned()).deep.equals([])
      expect(opacityOf('Add this game')).equals(0.5)
      await startAt('Choose', 6, 'PM')
      const goes = 'Adding it takes the practice off this schedule.'
      const time = '3 - 4:30 PM · 6 - 7:30 PM EDT at the field'
      expect(warned()).deep.equals([
        `This game overlaps an existing practice: Demo Hawks, ${time}. ${goes}`,
        `This game overlaps an existing practice: Demo Owls, ${time}. ${goes}`
      ])
      // The last value turned the button on, whatever is warned of.
      expect(opacityOf('Add this game')).closeTo(1, 0.001)
      await startAt('6:00 PM', 10, 'AM')
      expect(warned()).deep.equals([
        `Demo Hawks already practice that day, ${time}. ${goes}`
      ])
      // One cleared turns it off again, where it stands.
      await tapLabel('Division: Demo Regular')
      await press('Demo Regular')
      await settle(400)
      expect(warned()).deep.equals([])
      expect(opacityOf('Add this game')).closeTo(0.5, 0.001)
      await tapLabel('Home: Choose')
      await press('Demo Hawks')
      await tapLabel('Away: Choose')
      await press('Demo Foxes')
      await settle(400)
      const edit = fake.client.editSchedulePreview.bind(fake.client)
      let finish = (): void => undefined
      fake.client.editSchedulePreview = async (...given) => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return await edit(...given)
      }
      await tapText('Add this game')
      await settle(300)
      // On its way, all of them stand faint.
      for (const label of ['Add game', 'Publish this option', 'Recalculate'])
        expect(opacityOf(label), label).closeTo(0.5, 0.001)
      await act(async () => {
        finish()
      })
      await settle(60)
      for (const label of ['Add game', 'Publish this option', 'Recalculate'])
        expect(opacityOf(label), label).within(0.51, 0.999)
      await settle(400)
      for (const label of ['Add game', 'Publish this option', 'Recalculate'])
        expect(opacityOf(label), label).closeTo(1, 0.001)
      expect(said).deep.equals([
        'Game added. 2 practices left the schedule to make room for it.'
      ])
      // Over the page, not on it.
      expect(text()).not.includes('Game added.')
      expect(text()).includes(
        '2 practices left the schedule for a changed game. Recalculate places them again.'
      )
      expect(boxes('practice')).length(1)
      expect(boxes('practice')[0]).includes('Demo Foxes')
      // Published, they are still gone.
      await tapText('Publish this option')
      await settle(400)
      expect(boxes('practice')).length(1)
      expect(standingText()).not.includes('left the schedule')
    })

    it('counts only the practices this game took, and warns of none at a clear time or once published', async () => {
      const edits = {
        option: 0,
        rejectedGameKeys: [],
        addedGames: [],
        displacedPracticeKeys: ['p1']
      }
      const said: string[] = []
      await show(
        fakeClient(both({}, { edits }), { displaced: ['p2'] }).client,
        [],
        said
      )
      // A practice that left is enough to recalculate.
      expect(recalculateDisabled()).equals(false)
      expect(boxes('practice')[1]).not.includes('Demo Hawks')
      await fillGame('Demo Hawks', 'Demo Foxes', '2027-04-27')
      await startAt('Choose', 6, 'PM')
      expect(warned()).deep.equals([])
      await tapText('Add this game')
      await settle(20)
      expect(said).deep.equals([
        'Game added. 1 practice left the schedule to make room for it.'
      ])
      await unmount()
      await show(
        fakeClient(both({}, { status: 'published', publishedOption: 0 }))
          .client,
        [],
        said
      )
      await fillGame('Demo Hawks', 'Demo Foxes', '2027-04-13')
      await startAt('Choose', 6, 'PM')
      expect(warned()).deep.equals([])
      await tapText('Add this game')
      await settle(20)
      expect(said.at(-1)).equals('Game added and proposed.')
    })

    it('writes no practice’s box again for an edit, and those of a renamed team for its name', async () => {
      const fake = fakeClient(both())
      await show(fake.client)
      const before = boxes('practice')
      const counted = countFormats()
      const practiceTimes = (): string[] =>
        counted.written.filter(at =>
          PRACTICES.some(({ startAt, endAt }) => [startAt, endAt].includes(at))
        )
      try {
        await tapLabel(
          standing('[aria-label^="Reject "]')[0].getAttribute('aria-label')!
        )
        const moves =
          'the other games stay, and a practice in the way may move.'
        expect(text()).includes(
          `, Example Park/Field 1. Recalculate places it again; ${moves}`
        )
        await tapText('Reject')
        await settle(400)
        expect(text()).includes(
          `1 game rejected. Recalculate to place them again; ${moves}`
        )
        expect(boxes('game')).length(1)
        // The game left is written again, and neither practice.
        expect(counted.written).not.deep.equals([])
        expect(practiceTimes()).deep.equals([])
        expect(boxes('practice')).deep.equals(before)
        // A team renamed meanwhile is named as the answer has it.
        const publish = fake.client.publishSchedulePreview.bind(fake.client)
        fake.client.publishSchedulePreview = async (id, chosen) => {
          const result = await publish(id, chosen)
          const teams = result.preview.teams.map(team =>
            team.id === 'tem_owls' ? { ...team, name: 'Demo Herons' } : team
          )
          return { ...result, preview: { ...result.preview, teams } }
        }
        await tapText('Publish this option')
        await settle(400)
        expect(boxes('practice')[0]).equals(before[0])
        expect(boxes('practice')[1]).equals(
          before[1].replace('Demo Owls', 'Demo Herons')
        )
      } finally {
        counted.restore()
      }
    })

    it('says how many of both a publication put in and replaced', async () => {
      for (const [counts, words] of [
        [
          {
            scheduled: 24,
            awaiting: 0,
            removed: 10,
            practices: { scheduled: 60, removed: 12 }
          },
          '24 games and 60 practices scheduled, 10 games and 12 practices replaced. Choose Send'
        ],
        [{ scheduled: 0, awaiting: 0, removed: 0 }, '0 games scheduled. Choose']
      ] as const) {
        const fake = fakeClient(both())
        const publish = fake.client.publishSchedulePreview.bind(fake.client)
        fake.client.publishSchedulePreview = async (...given) => ({
          ...(await publish(...given)),
          ...counts
        })
        await show(fake.client)
        await tapText('Publish this option')
        await settle(50)
        expect(text()).includes(words)
        await unmount()
      }
    })

    describe('9,000 boxes long', () => {
      const PER_DAY = 143
      const day = (index: number): string =>
        new Date(Date.UTC(2027, 3, 5, 20) + index * 86_400_000).toISOString()
      const long = (): SchedulePreview => {
        const every = Array.from({ length: 63 * PER_DAY }, (_, index) => index)
        const start = (index: number): string =>
          day(Math.floor(index / PER_DAY))
        return both({
          // On each day the games in one half of its boxes, practices in the
          // other.
          games: every
            .filter(index => index % 2 === 0)
            .map(index =>
              game(`g${index}`, {
                startAt: start(index),
                endAt: start(index)
              })
            ),
          practices: every
            .filter(index => index % 2 === 1)
            .map(index => ({
              ...practice(`p${index}`, 'tem_hawks', '13'),
              divisionId: `sea_${index}`,
              startAt: start(index),
              endAt: start(index)
            })),
          bookedOver: {}
        })
      }
      /** How far down the page stands: a tab turned to, as far as the last. */
      let scrolled = 0
      const calendar = (): HTMLElement =>
        standing('[data-testid="preview-calendar"]')[0]
      const weeks = (): HTMLElement[] =>
        standing('[data-testid="preview-week"]')
      const rows = (): HTMLElement[] =>
        standing('[data-testid="preview-week-row"]')
      const scrollTo = async (to: number): Promise<void> => {
        scrolled = to
        await act(async () => {
          for (
            let node = calendar().parentElement;
            node != null;
            node = node.parentElement
          )
            node.dispatchEvent(new window.Event('scroll'))
        })
        await settle(150)
      }
      /** What each week and the calendar around them were last drawn with. */
      const eased = (): unknown[] =>
        weeks().flatMap(week => propsAbove<RevealProps>(week, Reveal))
      const still = (): void => {
        for (const week of weeks())
          for (
            let node: HTMLElement | null = week;
            node != null;
            node = node.parentElement
          )
            expect(['', 'auto']).includes(node.style.height)
      }

      beforeEach(() => {
        scrolled = 0
        // A tab turned to stands where the last was scrolled, until the screen
        // writes its own place to the page. The browser tells of that later.
        const isPage = (node: HTMLElement): boolean =>
          node.querySelector('[data-testid="preview-calendar"]') != null
        Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
          configurable: true,
          get(this: HTMLElement) {
            return isPage(this) ? scrolled : 0
          },
          set(this: HTMLElement, to: number) {
            if (!isPage(this) || to === scrolled) return
            scrolled = to
            setTimeout(() => {
              this.dispatchEvent(new window.Event('scroll'))
            }, 0)
          }
        })
        Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
          configurable: true,
          value(this: HTMLElement) {
            const scrolls = this.dataset.testid === 'preview-calendar'
            return new window.DOMRect(0, scrolls ? -scrolled : 0, 300, 40)
          }
        })
      })
      afterEach(() => {
        Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop')
      })

      it('draws no more than the rows near the screen on each tab, with every week’s head', async () => {
        await show(fakeClient(long()).client)
        for (const tab of ['All Events', 'Games', 'Practices']) {
          await turnTo(tab)
          expect(titles(), tab).length(9)
          expect(rows().length, tab).within(10, 60)
          expect(standing('[data-testid="preview-rows-below"]'), tab).length(9)
          for (const head of standing('[data-testid="preview-week-days"]'))
            expect(head.children, tab).length(7)
        }
      })

      it('reads no event’s day or time again as a tab or a pill is pressed', async () => {
        await show(fakeClient(long()).client)
        const counted = countFormats()
        try {
          for (const pressed of ['Games', 'Demo Hawks', 'Fairness']) {
            await turnTo(pressed)
            // A week's title writes two days of its own, at other hours.
            expect(
              counted.written.filter(at => at === day(0) || at === day(62)),
              pressed
            ).length(0)
          }
        } finally {
          counted.restore()
        }
      })

      it('starts where the page stands for another option or pill, and at the top for a tab, with no row drawn in vain', async () => {
        const preview = long()
        await show(
          fakeClient({
            ...preview,
            options: [preview.options[0], preview.options[0]]
          }).client
        )
        const above = (): string[] =>
          standing('[data-testid="preview-rows-above"]').map(
            node => node.style.height
          )
        const rowsIn = (node: Node): Node[] =>
          node instanceof window.HTMLElement
            ? [
                ...(node.dataset.testid === 'preview-week-row' ? [node] : []),
                ...node.querySelectorAll('[data-testid="preview-week-row"]')
              ]
            : []
        const isTab = (node: Node): boolean =>
          node instanceof window.HTMLElement &&
          (node.dataset.page != null ||
            node.querySelector('[data-page]') != null)
        /**
         * How many rows this drew only to take them away again. Those of a tab
         * that goes are not: it stands at its top too as it slides away.
         */
        const inVain = async (pressed: string): Promise<number> => {
          const before = new Set<Node>(rows())
          const taken = new Set<Node>()
          const take = (records: MutationRecord[]): void => {
            for (const { removedNodes } of records)
              for (const node of removedNodes)
                for (const row of isTab(node) ? [] : rowsIn(node))
                  if (!before.has(row)) taken.add(row)
          }
          const watch = new window.MutationObserver(take)
          watch.observe(document.body, { childList: true, subtree: true })
          await tapText(pressed)
          await settle(500)
          take(watch.takeRecords())
          watch.disconnect()
          expect(rows().length, pressed).within(10, 80)
          return taken.size
        }
        await scrollTo(40_000)
        const stood = above()
        expect(stood).not.deep.equals([])
        for (const pressed of ['Option 2', 'Demo Hawks']) {
          expect(await inVain(pressed), pressed).equals(0)
          expect(above(), pressed).deep.equals(stood)
        }
        expect(await inVain('Games')).equals(0)
        expect(scrolled).lessThan(200)
        expect(above()).deep.equals([])
      })

      it('eases nothing as a scroll draws rows, or as one is laid out at another height than its blank had', async () => {
        await show(fakeClient(long()).client)
        await settle(400)
        const before = eased()
        const stood = weeks()
        const [top] = rows()
        const unmoved = (when: string): void => {
          expect(same(weeks(), stood), when).equals(true)
          const now = eased()
          expect(now.length, when).equals(before.length)
          expect(
            now.every((props, index) => props === before[index]),
            when
          ).equals(true)
          still()
        }
        await scrollTo(40_000)
        expect(rows().length).within(10, 80)
        expect(top.isConnected).equals(false)
        expect(
          standing('[data-testid="preview-rows-above"]').length
        ).greaterThan(0)
        unmoved('scrolled')
        const blank = (): string =>
          standing('[data-testid="preview-rows-below"]').at(-1)!.style.height
        const was = blank()
        await act(async () => {
          for (const row of rows())
            (
              row as HTMLElement & {
                __reactLayoutHandler?: (event: unknown) => void
              }
            ).__reactLayoutHandler?.({
              nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 120 } }
            })
          await new Promise(resolve => setTimeout(resolve, 0))
        })
        expect(blank()).not.equals(was)
        unmoved('laid out')
        await scrollTo(0)
        expect(standing('[data-testid="preview-rows-above"]')).length(0)
        unmoved('scrolled back')
      })
    })
  })
})

describe('the rows of a calendar near the screen', () => {
  /** Ten weeks of thirty rows, at 100 each with their gap, under heads of 100. */
  const WEEKS = Array.from({ length: 10 }, (_, index) => ({
    monday: `week ${index}`,
    mark: 'as built',
    rows: Array.from({ length: 30 }, () => [])
  }))
  function calendar(
    brief?: Brief,
    before?: CalendarRows
  ): {
    rows: CalendarRows
    scrollTo: (to: number) => void
    parts: () => string[]
  } {
    let at = 0
    const rows = new CalendarRows(
      {
        rowHeight: 90,
        gap: 10,
        weekGap: 0,
        place: { past: () => at, watch: () => () => undefined }
      },
      brief,
      before
    )
    rows.show(WEEKS, 1000)
    return {
      rows,
      scrollTo: to => {
        at = to
        rows.scrolled()
      },
      parts: () =>
        WEEKS.flatMap(({ monday, mark }, index) => {
          const { from, to } = rows.partOf(monday, mark)!
          return to > from ? [`${index}: ${from}-${to}`] : []
        })
    }
  }

  /** Waits until a browser's calendar has heard of the rows laid out. */
  const heard = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 0))
  }

  it('draws those within two screens, and blanks as high as the rest', () => {
    const { rows, scrollTo, parts } = calendar()
    expect(parts()).deep.equals(['0: 0-29'])
    expect(rows.partOf('week 0', 'as built')).deep.equals({
      from: 0,
      to: 29,
      above: 0,
      below: 90
    })
    // Thirty rows and the gaps between them.
    expect(rows.partOf('week 9', 'as built')).deep.equals({
      from: 0,
      to: 0,
      above: 0,
      below: 2990
    })
    scrollTo(15_500)
    const near = parts()
    expect(near.length).within(2, 3)
    for (const { monday } of WEEKS) {
      const { from, to, above, below } = rows.partOf(monday, 'as built')!
      const drawn = (to - from) * 100
      const blanks = [above, below].filter(height => height > 0)
      // With a gap between it and what is beside it, a week keeps its height.
      expect(
        drawn + blanks.reduce((sum, height) => sum + height + 10, 0)
      ).equals(3000)
    }
  })

  it('tells only of a change, and keeps the part of a week that has none', async () => {
    const { rows, scrollTo } = calendar()
    scrollTo(500)
    let told = 0
    const stop = rows.subscribe(() => {
      told++
    })
    const last = rows.partOf('week 9', 'as built')
    scrollTo(530)
    expect(told).equals(0)
    scrollTo(9000)
    expect(told).equals(1)
    expect(rows.partOf('week 9', 'as built')).equals(last)
    // Rows laid out in one frame are taken together.
    for (let row = 0; row < 3; row++)
      rows.rowLaidOut('week 2', 'as built', row, 120)
    rows.headLaidOut('week 2', 50)
    await heard()
    expect(told).equals(2)
    // At the height it was taken to have, or gone, a row changes nothing.
    rows.rowLaidOut('week 2', 'as built', 0, 120)
    rows.rowLaidOut('week 2', 'gone', 5, 300)
    await heard()
    expect(told).equals(2)
    stop()
    scrollTo(20_000)
    expect(told).equals(2)
  })

  it('looks again once for all the rows laid out, each told of in a browser by a timer of its own, and on a phone at once', async () => {
    const { rows } = calendar()
    let told = 0
    rows.subscribe(() => {
      told++
    })
    for (const row of [0, 1, 2, 3])
      setTimeout(() => {
        // Far from the screen, where each makes its week's blank another.
        rows.rowLaidOut('week 5', 'as built', row, 200 + row)
      }, 0)
    await heard()
    await heard()
    expect(told).equals(1)
    told = 0
    const putBack = onPhone()
    try {
      rows.rowLaidOut('week 5', 'as built', 0, 400)
      rows.rowLaidOut('week 5', 'as built', 1, 400)
      expect(told).equals(0)
      await Promise.resolve()
      expect(told).equals(1)
    } finally {
      putBack()
    }
  })

  it('starts with one screen of rows as a phone turns to it, and fills in after', () => {
    const { rows, scrollTo, parts } = calendar('top')
    expect(parts()).deep.equals(['0: 0-9'])
    scrollTo(5000)
    expect(parts()).deep.equals(['0: 0-9'])
    scrollTo(0)
    rows.fill()
    expect(parts()).deep.equals(['0: 0-29'])
    // One shorter than the screen is all there.
    const short = calendar('top')
    short.rows.show([{ ...WEEKS[0], rows: [[], []] }], 1000)
    expect(short.rows.partOf('week 0', 'as built')).deep.equals({
      from: 0,
      to: 2,
      above: 0,
      below: 0
    })
  })

  it('takes the place of another on a page scrolled down with the rows in sight, and fills in after', async () => {
    const was = calendar()
    was.scrollTo(15_500)
    for (let row = 0; row < 10; row++)
      was.rows.rowLaidOut('week 5', 'as built', row, 90)
    // Its own place is not known until it is laid out.
    const { rows, scrollTo, parts } = calendar('sight', was.rows)
    // The sixth week begins at the screen's top: half a screen is ready over
    // it, and under it.
    expect(parts()).deep.equals(['4: 25-30', '5: 0-14'])
    for (const { monday } of WEEKS) {
      const { from, to, above, below } = rows.partOf(monday, 'as built')!
      const blanks = [above, below].filter(height => height > 0)
      expect(
        (to - from) * 100 + blanks.reduce((sum, height) => sum + height + 10, 0)
      ).equals(3000)
    }
    let told = 0
    rows.subscribe(() => {
      told++
    })
    // Laid out where the other stood, it draws nothing again.
    scrollTo(15_500)
    expect(told).equals(0)
    // Rows that come in sight meanwhile are drawn.
    scrollTo(17_000)
    expect(told).equals(1)
    expect(parts()).deep.equals(['5: 9-29'])
    scrollTo(15_500)
    rows.fill()
    // Those above wait until the page moves up, so that none moves it.
    const whole = was.parts()
    expect(whole[0]).equals('4: 5-30')
    expect(parts()).deep.equals(['4: 25-30', ...whole.slice(1)])
    rows.rowLaidOut('week 4', 'as built', 25, 120)
    await heard()
    expect(parts()[0]).equals('4: 25-30')
    scrollTo(15_600)
    expect(parts()[0]).equals('4: 25-30')
    scrollTo(15_499)
    expect(parts()[0]).equals('4: 5-30')
  })

  it('keeps the few rows too many it drew before it was laid out', () => {
    const { rows, scrollTo, parts } = calendar('sight', calendar().rows)
    expect(parts()).deep.equals(['0: 0-14'])
    let told = 0
    rows.subscribe(() => {
      told++
    })
    // It begins 300 down the screen.
    scrollTo(-300)
    expect(told).equals(0)
    expect(parts()).deep.equals(['0: 0-14'])
  })

  it('takes the place of another with the rows at its end, when the page is past it', () => {
    const was = calendar()
    was.scrollTo(29_000)
    const { rows } = calendar('sight', was.rows)
    rows.show(WEEKS.slice(0, 1), 1000)
    // The last screen of 3100, and half a one over it.
    expect(rows.partOf('week 0', 'as built')).deep.equals({
      from: 15,
      to: 30,
      above: 1490,
      below: 0
    })
  })

  it('takes the rows of the one before to be as high, and keeps its own heights', async () => {
    const was = calendar()
    for (let row = 0; row < 10; row++)
      was.rows.rowLaidOut('week 0', 'as built', row, 190)
    await heard()
    const { rows } = calendar('sight', was.rows)
    const { below } = was.rows.partOf('week 9', 'as built')!
    expect(below).equals(30 * 200 - 10)
    expect(rows.partOf('week 9', 'as built')!.below).equals(below)
    rows.rowLaidOut('week 0', 'as built', 0, 390)
    await heard()
    was.scrollTo(20_000)
    expect(was.rows.partOf('week 0', 'as built')!.above).equals(below)
  })
})
