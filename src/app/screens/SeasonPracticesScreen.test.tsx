import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import { addDays } from '../../common/calendarDates'
import {
  asPracticeSettings,
  type PracticeBlock,
  type PracticeSettings
} from '../../common/practiceSettings'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { mount, press, settle, text, unmount } from '../../test/gameFormDom'
import {
  chooseDateRange,
  hasLabel,
  tapLabel,
  tapText,
  venueDetail,
  venueField
} from '../../test/venueDom'
import {
  committedProps,
  dayHours,
  dayOn,
  keyboardScrolls,
  leaveWeek,
  toggleDay,
  typeTime,
  weekBusy,
  weekProps,
  weeksProps
} from '../../test/weekDom'
import { BlackoutRangeList } from '../components/BlackoutDatesEditor'
import { SeasonPracticesScreen } from './SeasonPracticesScreen'

const HOURS = 'Practice hours'

function fixture(initial = asPracticeSettings({})): {
  client: TeamStationClient
  read: () => PracticeSettings
} {
  let saved = initial
  const field = {
    id: 'field',
    name: 'Practice area',
    venueName: 'Example Park',
    deleted: false
  }
  const outside = venueField({ id: 'another', name: 'East field', sizes: [] })
  const venue = venueDetail({ fields: [outside] })
  const client = {
    practiceSettings: async () => ({
      ...saved,
      selectedFields: [
        { ...field, id: 'gone', name: 'Former field', deleted: true },
        { ...field, id: 'gone2', name: 'Retired field', deleted: true }
      ]
    }),
    scheduleSetup: async () => ({
      seasons: [
        { id: 'season', name: 'Spring', settings: { startsOn: '2027-02-02' } }
      ],
      fields: [field]
    }),
    savePracticeSettings: async (_id: string, next: PracticeSettings) => {
      saved = next
      return saved
    },
    venues: async () => [{ ...venue, group: 'yours', distanceKm: null }],
    venue: async () => venue
  } as unknown as TeamStationClient
  return { client, read: () => saved }
}
/** One practice window from Feb 2 to Feb 8, of Monday evenings. */
const ONE_WINDOW = asPracticeSettings({
  blocks: [
    {
      from: '2027-02-02',
      until: '2027-02-08',
      hours: [{ weekday: 1, start: '17:00', end: '21:00' }],
      weekdayPractices: 1,
      weekendPractices: 0
    }
  ]
})

/** Each settings save the client was asked for, by season. */
function recorded(
  client: TeamStationClient
): Array<[string, PracticeSettings]> {
  const sent: Array<[string, PracticeSettings]> = []
  const save = client.savePracticeSettings.bind(client)
  client.savePracticeSettings = async (id, next) => {
    sent.push([id, next])
    return await save(id, next)
  }
  return sent
}

/**
 * Holds the client's saves until the step it answers with, which lets them
 * answer as the server does: its own parse, all new objects.
 */
function holdSaves(client: TeamStationClient): () => Promise<void> {
  const save = client.savePracticeSettings.bind(client)
  let release: () => void = () => undefined
  let pending = Promise.resolve()
  const hold = (): void => {
    pending = new Promise<void>(resolve => {
      release = resolve
    })
  }
  hold()
  client.savePracticeSettings = async (id, next) => {
    await pending
    return structuredClone(await save(id, next))
  }
  return async () => {
    await act(async () => {
      release()
      await pending
    })
    hold()
    await settle(0)
  }
}

/** Each window's card: the one component given its block and actions. */
function cards(): Array<Record<string, unknown>> {
  return committedProps(
    HOURS,
    (_, props) => 'block' in props && 'update' in props && 'remove' in props
  )
}

/** The practice blackouts' list: its props as it last drew. */
function blackoutList(): Record<string, unknown> {
  const found = committedProps(
    HOURS,
    fiber => fiber.elementType === BlackoutRangeList
  )
  expect(found).length(1)
  return found[0]
}

/** The practice blackouts' header, by its title as the page shows it. */
function blackoutHeader(): HTMLElement {
  const title = [...document.querySelectorAll<HTMLElement>('div')].find(
    node =>
      node.children.length === 0 &&
      node.textContent === 'PRACTICE BLACKOUT DATES'
  )
  expect(title, 'the practice blackouts’ header').not.equals(undefined)
  return title!.parentElement!
}

/** The count beside the practice blackouts' header. */
function blackoutCount(): string | null | undefined {
  return blackoutHeader().querySelector('[data-testid="settings-pill-count"]')
    ?.textContent
}

async function show(client: TeamStationClient): Promise<void> {
  await mount(
    <SeasonPracticesScreen
      client={client}
      leagueId="league"
      seasonId="season"
    />
  )
}
describe('season practice settings', () => {
  afterEach(unmount)
  it('saves each section, keeps valid dates after a rejected overlap, and opens the saved settings again', async () => {
    const { client, read } = fixture()
    await show(client)
    expect(text()).includes('PRACTICE DATE WINDOWS')
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Prefer same night each week"]'
      )!.checked
    ).equals(true)
    await tapLabel('Prefer same night each week')
    await tapLabel('Practice area')
    await press('Practice length')
    await tapLabel('120 minutes')
    expect(read()).deep.includes({
      practiceMinutes: 120,
      fieldIds: ['field'],
      sameSlot: false
    })
    await tapText('Add date window')
    expect(text()).includes('DATE WINDOW 1')
    expect(read().blocks[0].from).equals('2027-02-02')
    await press('Date range')
    await chooseDateRange('2027-02-03', '2027-02-09')
    await tapLabel('Increase Weekday practices per week')
    await tapLabel('Increase Weekend practices per week')
    // A day turned on is open all day, saved after the idle.
    await toggleDay(HOURS, 'Monday')
    expect(dayHours(HOURS, 'Monday')).equals('12:00 AM to 12:00 AM')
    await settle(1600)
    await press('Add blackout dates')
    await chooseDateRange('2027-02-04', '2027-02-05')
    await press('Add blackout dates')
    await tapLabel('All day')
    await tapLabel('2027-02-06')
    await tapText('Use this range')
    expect(read().blocks[0]).deep.equals({
      from: '2027-02-03',
      until: '2027-02-09',
      hours: [{ weekday: 1, start: '00:00', end: '24:00' }],
      weekdayPractices: 2,
      weekendPractices: 1
    })
    expect(read().blackouts).deep.equals(['2027-02-04', '2027-02-05'])
    expect(read().timedBlackouts).deep.equals([
      { date: '2027-02-06', start: '09:00', end: '17:00' }
    ])
    await tapText('Add date window')
    expect(read().blocks[1].from).equals('2027-02-10')
    await press('Date range')
    await chooseDateRange('2027-02-03', '2027-02-10')
    expect(text()).includes('Practice date windows can’t overlap')
    expect(read().blocks[0].until).equals('2027-02-09')
    await unmount()
    await show(client)
    expect(dayOn(HOURS, 'Monday')).equals(true)
    expect(dayHours(HOURS, 'Monday')).equals('12:00 AM to 12:00 AM')
    expect(text()).includes('Feb 4 – Feb 5 · 2 days')
    expect(text()).includes('Feb 6, 9:00 AM – 5:00 PM')
    await tapLabel('Remove date window 2')
    expect(read().blocks).length(1)
    // The blackouts are the season's: a window going leaves them.
    expect(read().blackouts).length(2)
  })
  it('lists the season’s practice blackouts once, after its windows, with their count', async () => {
    const window = { hours: [], weekdayPractices: 1, weekendPractices: 0 }
    const { client, read } = fixture(
      asPracticeSettings({
        blocks: [
          { ...window, from: '2027-04-01', until: '2027-04-30' },
          { ...window, from: '2027-05-01', until: '2027-05-31' }
        ]
      })
    )
    await show(client)
    const blocks = [1, 2].map(n =>
      document.querySelector<HTMLElement>(
        `[data-testid="practice-block-${n}"]`
      )!
    )
    for (const block of blocks)
      expect(block.textContent).not.matches(/blackout/i)
    expect(
      blocks[1].compareDocumentPosition(blackoutHeader()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).greaterThan(0)
    expect(blackoutCount()).equals('0')
    expect(
      [...document.querySelectorAll('[role="button"]')].filter(
        node => node.textContent === 'Add blackout dates'
      )
    ).length(1)
    // The calendar opens on the season's first month, not a window's or today's.
    await press('Add blackout dates')
    expect(hasLabel('2027-02-02')).equals(true)
    expect(hasLabel('2027-04-15')).equals(false)
    await chooseDateRange('2027-02-26', '2027-03-03')
    expect(blackoutCount()).equals('6')
    await press('Add blackout dates')
    await tapLabel('All day')
    await tapLabel('2027-02-09')
    await tapText('Use this range')
    expect(blackoutCount()).equals('7')
    const span = { date: '2027-02-09', start: '09:00', end: '17:00' }
    expect(read()).deep.includes({
      blackouts: [
        '2027-02-26',
        '2027-02-27',
        '2027-02-28',
        '2027-03-01',
        '2027-03-02',
        '2027-03-03'
      ],
      timedBlackouts: [span]
    })
    expect(read().blocks.map(block => Object.keys(block).sort())).deep.equals(
      Array(2).fill([
        'from',
        'hours',
        'until',
        'weekdayPractices',
        'weekendPractices'
      ])
    )
    for (const block of blocks)
      expect(block.textContent).not.matches(/blackout/i)
    await press(
      'Remove blackout Friday, February 26, 2027 – Wednesday, March 3, 2027'
    )
    expect(read()).deep.includes({ blackouts: [], timedBlackouts: [span] })
    expect(blackoutCount()).equals('1')
    await press('Remove blackout Tuesday, February 9, 2027, 9:00 AM – 5:00 PM')
    expect(read().timedBlackouts).deep.equals([])
    expect(text()).includes('No blackout days.')
  })
  it('keeps a date window’s range row title whole beside its range', async () => {
    const { client } = fixture(
      asPracticeSettings({
        blocks: [
          {
            from: '2027-02-02',
            until: '2027-03-06',
            hours: [],
            weekdayPractices: 1,
            weekendPractices: 0
          }
        ]
      })
    )
    await show(client)
    const range = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="practice-block-1"] [role="button"] *'
      )
    ].find(
      node =>
        node.children.length === 0 &&
        node.textContent === formatDateRange('2027-02-02', '2027-03-06')
    )
    expect(range).not.equals(undefined)
    // The row's title column (ListRow's `flex: 1`) and the range split what
    // the row leaves them in half. A range taking up to 60% of the window's
    // inset card left the title too little and cut it on a phone.
    const column = getComputedStyle(range!.parentElement!.firstElementChild!)
    const value = getComputedStyle(range!)
    expect(value.flexGrow).equals(column.flexGrow)
    expect(value.flexBasis).equals(column.flexBasis)
    expect(Number(value.flexGrow)).greaterThan(0)
  })
  it('lists previously selected fields and adds a practice-only registry field outside the league', async () => {
    const { client, read } = fixture(
      asPracticeSettings({ fieldIds: ['gone', 'gone2', 'missing', 'field'] })
    )
    await show(client)
    await tapLabel('Former field')
    expect(read().fieldIds).deep.equals(['field'])
    expect(hasLabel('Retired field')).equals(false)
    await tapLabel('Practice area')
    expect(hasLabel('Former field')).equals(false)
    await press('Add a practice field from the registry')
    await settle()
    const venue = venueDetail()
    await press(`${venue.name}, ${venue.address}`)
    await settle()
    await press('East field, Practice only')
    expect(read().fieldIds).deep.equals(['another'])
    expect(hasLabel('East field')).equals(true)
    await tapLabel('East field')
    expect(read().fieldIds).deep.equals([])
  })
  it('serializes rapid edits, recovers from a rejected write and retries loading', async () => {
    const { client, read } = fixture()
    const load = client.practiceSettings.bind(client)
    client.practiceSettings = async () => {
      throw new Error('Connection lost')
    }
    await show(client)
    expect(text()).includes('Connection lost')
    client.practiceSettings = load
    await press('Retry')
    await tapText('Add date window')
    const save = client.savePracticeSettings.bind(client)
    let release: () => void = () => {}
    const pending = new Promise<void>(resolve => {
      release = resolve
    })
    client.savePracticeSettings = async (id, next) => {
      await pending
      return await save(id, next)
    }
    await tapLabel('Practice area')
    await tapLabel('Prefer same night each week')
    await tapLabel('Increase Weekday practices per week')
    await tapLabel('Increase Weekday practices per week')
    await act(async () => {
      release()
      await pending
    })
    expect(read()).deep.includes({ fieldIds: ['field'], sameSlot: false })
    expect(read().blocks[0].weekdayPractices).equals(3)
    client.savePracticeSettings = async () => {
      throw new Error('Could not save field')
    }
    await tapLabel('Practice area')
    expect(text()).includes('Could not save field')
    client.savePracticeSettings = save
    await tapLabel('Practice area')
    expect(read().fieldIds).deep.equals([])
  })
  it('keeps a window’s hours when its Date range moves it, and lands later hours on it', async () => {
    const monday = { weekday: 1, start: '17:00', end: '21:00' }
    const { client, read } = fixture(
      asPracticeSettings({
        blocks: [
          {
            from: '2027-02-02',
            until: '2027-02-08',
            hours: [monday],
            weekdayPractices: 1,
            weekendPractices: 0
          }
        ]
      })
    )
    await show(client)
    await press('Date range')
    await chooseDateRange('2027-02-03', '2027-02-09')
    expect(read().blocks[0]).deep.include({
      from: '2027-02-03',
      until: '2027-02-09',
      hours: [monday]
    })
    await toggleDay(HOURS, 'Tuesday')
    await typeTime(HOURS, 'Tuesday', 'starts', '5pm')
    await typeTime(HOURS, 'Tuesday', 'ends', '9pm')
    await leaveWeek()
    expect(read().blocks[0].hours).deep.equals([
      monday,
      { ...monday, weekday: 2 }
    ])
    // Moved again, it keeps them all.
    await press('Date range')
    await chooseDateRange('2027-02-04', '2027-02-10')
    expect(read().blocks).length(1)
    expect(read().blocks[0]).deep.include({
      from: '2027-02-04',
      until: '2027-02-10',
      hours: [monday, { ...monday, weekday: 2 }]
    })
  })
  it('passes each window’s week the screen’s scroll, and its saves in flight', async () => {
    const { client } = fixture(ONE_WINDOW)
    await show(client)
    expect(await keyboardScrolls(HOURS)).deep.equals([
      [
        document.querySelector(
          'input[aria-label="Practice hours: Monday starts"]'
        ),
        16,
        true
      ]
    ])
    expect(weekProps(HOURS).saving).equals(false)
    const save = client.savePracticeSettings.bind(client)
    let release: () => void = () => {}
    const pending = new Promise<void>(resolve => {
      release = resolve
    })
    client.savePracticeSettings = async (id, next) => {
      await pending
      return await save(id, next)
    }
    await typeTime(HOURS, 'Monday', 'ends', '8pm')
    await leaveWeek()
    expect(weekProps(HOURS).saving).equals(true)
    expect(weekBusy(HOURS)).equals(true)
    await act(async () => {
      release()
      await pending
    })
    await settle(0)
    expect(weekProps(HOURS).saving).equals(false)
    expect(weekBusy(HOURS)).equals(false)
    expect(dayHours(HOURS, 'Monday')).equals('5:00 PM to 8:00 PM')
  })
  it('draws no window’s week again when the screen draws for something else', async () => {
    const { client } = fixture(ONE_WINDOW)
    await show(client)
    const week = weekProps(HOURS)
    // The practice length's picker opens and closes over the screen.
    await tapLabel('Practice length')
    await tapText('Cancel')
    expect(weekProps(HOURS)).equals(week)
  })
  it('draws only the window an edit changed, and no card as its save goes and answers', async () => {
    const monday = { weekday: 1, start: '17:00', end: '21:00' }
    const { client, read } = fixture(
      asPracticeSettings({
        blocks: [
          {
            from: '2027-02-02',
            until: '2027-02-08',
            hours: [monday],
            weekdayPractices: 1,
            weekendPractices: 0
          },
          {
            from: '2027-02-09',
            until: '2027-02-15',
            hours: [monday],
            weekdayPractices: 1,
            weekendPractices: 0
          }
        ]
      })
    )
    await show(client)
    const save = client.savePracticeSettings.bind(client)
    let release: () => void = () => {}
    const pending = new Promise<void>(resolve => {
      release = resolve
    })
    // The answer is the server's parse: all new objects, equal to the sent.
    client.savePracticeSettings = async (id, next) => {
      await pending
      return structuredClone(await save(id, next))
    }
    const [first, second] = cards()
    const [firstWeek, secondWeek] = weeksProps(HOURS)
    // The first window's stepper: its card draws; the second's does not, and
    // its week draws only to read busy.
    await tapLabel('Increase Weekday practices per week')
    const sent = cards()
    expect(sent[0]).not.equals(first)
    expect(sent[1]).equals(second)
    const busy = weeksProps(HOURS)
    expect(busy.map(week => week.saving)).deep.equals([true, true])
    expect(busy[0].value).equals(firstWeek.value)
    expect(busy[1]).not.equals(secondWeek)
    expect(busy[1].value).equals(secondWeek.value)
    // The answer equals what the screen shows: it draws no card, and the
    // weeks draw only as they stop reading busy.
    await act(async () => {
      release()
      await pending
    })
    await settle(0)
    const answered = cards()
    expect(answered[0]).equals(sent[0])
    expect(answered[1]).equals(second)
    const idle = weeksProps(HOURS)
    expect(idle.map(week => week.saving)).deep.equals([false, false])
    expect(idle.map(week => week.value)).deep.equals([
      firstWeek.value,
      secondWeek.value
    ])
    expect(idle[0].value).equals(firstWeek.value)
    expect(idle[1].value).equals(secondWeek.value)
    expect(read().blocks.map(block => block.weekdayPractices)).deep.equals([
      2, 1
    ])
    // The second window's stepper draws its card alone, which keeps its
    // hours as they were, so its week does not draw.
    const [, secondStepper] = document.querySelectorAll<HTMLElement>(
      '[aria-label="Increase Weekend practices per week"]'
    )
    await act(async () => {
      secondStepper.click()
    })
    await settle(0)
    const edited = cards()
    expect(edited[0]).equals(sent[0])
    expect(edited[1]).not.equals(second)
    const [before, after] = [second.block, edited[1].block] as PracticeBlock[]
    expect(after.weekendPractices).equals(1)
    expect(after.hours).equals(before.hours)
    expect(weeksProps(HOURS)[1].value).equals(secondWeek.value)
    expect(read().blocks.map(block => block.weekendPractices)).deep.equals([
      0, 1
    ])
  })
  it('draws no window’s card for a practice blackout added or removed, and its week only to read busy', async () => {
    const { client, read } = fixture(
      asPracticeSettings({
        blocks: [
          ...ONE_WINDOW.blocks,
          { ...ONE_WINDOW.blocks[0], from: '2027-02-09', until: '2027-02-15' }
        ]
      })
    )
    await show(client)
    const answer = holdSaves(client)
    const drawn = cards()
    expect(drawn).length(2)
    const hours = weeksProps(HOURS).map(week => week.value)
    const keepsWindows = async (change: () => Promise<void>): Promise<void> => {
      await change()
      for (const saving of [true, false]) {
        const now = cards()
        expect(now).length(2)
        now.forEach((card, index) => {
          expect(card).equals(drawn[index])
        })
        const weeks = weeksProps(HOURS)
        expect(weeks.map(week => week.saving)).deep.equals([saving, saving])
        weeks.forEach((week, index) => {
          expect(week.value).equals(hours[index])
        })
        if (saving) await answer()
      }
    }
    await keepsWindows(async () => {
      await press('Add blackout dates')
      await chooseDateRange('2027-02-10', '2027-02-11')
    })
    await keepsWindows(async () => {
      await press('Add blackout dates')
      await tapLabel('All day')
      await tapLabel('2027-02-12')
      await tapText('Use this range')
    })
    expect(read()).deep.includes({
      blackouts: ['2027-02-10', '2027-02-11'],
      timedBlackouts: [{ date: '2027-02-12', start: '09:00', end: '17:00' }]
    })
    await keepsWindows(async () => {
      await press(
        'Remove blackout Wednesday, February 10, 2027 – Thursday, February 11, 2027'
      )
    })
    await keepsWindows(async () => {
      await press(
        'Remove blackout Friday, February 12, 2027, 9:00 AM – 5:00 PM'
      )
    })
    expect(read()).deep.includes({ blackouts: [], timedBlackouts: [] })
  })
  it('draws no blackout for an edit elsewhere or its save', async () => {
    const { client, read } = fixture(
      asPracticeSettings({
        ...ONE_WINDOW,
        // Two dozen rows: twenty single days and four parts of a day.
        blackouts: Array.from({ length: 20 }, (_, i) =>
          addDays('2027-03-01', i * 2)
        ),
        timedBlackouts: Array.from({ length: 4 }, (_, i) => ({
          date: addDays('2027-05-01', i),
          start: '18:00',
          end: '19:00'
        }))
      })
    )
    await show(client)
    const answer = holdSaves(client)
    const list = blackoutList()
    const rows = (): number =>
      document.querySelectorAll('[aria-label^="Remove blackout "]').length
    expect(rows()).equals(24)
    const edits: Array<() => Promise<void>> = [
      async () => {
        await tapLabel('Increase Weekday practices per week')
      },
      async () => {
        await tapLabel('Practice area')
      },
      async () => {
        await tapLabel('Practice length')
        await tapLabel('120 minutes')
      },
      async () => {
        await tapLabel('Prefer same night each week')
      },
      async () => {
        await toggleDay(HOURS, 'Tuesday')
        await leaveWeek()
        await settle(1600)
      },
      async () => {
        await tapText('Add date window')
      }
    ]
    for (const edit of edits) {
      const before = read()
      await edit()
      // Gone out, and not answered.
      expect(read()).equals(before)
      expect(weeksProps(HOURS)[0].saving).equals(true)
      expect(blackoutList()).equals(list)
      await answer()
      expect(read()).not.equals(before)
      expect(weeksProps(HOURS)[0].saving).equals(false)
      expect(blackoutList()).equals(list)
    }
    expect(read()).deep.includes({
      fieldIds: ['field'],
      practiceMinutes: 120,
      sameSlot: false
    })
    // Removing one draws the list, once: its save's answer says the same.
    await press('Remove blackout Monday, March 1, 2027')
    const removed = blackoutList()
    expect(removed).not.equals(list)
    expect(rows()).equals(23)
    await answer()
    expect(blackoutList()).equals(removed)
    expect(read().blackouts).length(19)
    expect(read().timedBlackouts).length(4)
  })
  it('saves a burst pending as the screen goes, typed or toggled', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    await show(client)
    // A typed time, its field still focused.
    await typeTime(HOURS, 'Monday', 'ends', '8pm')
    await unmount()
    await settle(0)
    expect(sent.map(([id, next]) => [id, next.blocks[0].hours])).deep.equals([
      ['season', [{ weekday: 1, start: '17:00', end: '20:00' }]]
    ])
    // A day turned off, within the idle.
    await show(client)
    await toggleDay(HOURS, 'Monday')
    await unmount()
    await settle(0)
    expect(sent).length(2)
    expect(read().blocks[0].hours).deep.equals([])
  })
  it('saves a burst asked once the screen has closed its session for another season', async () => {
    const { client } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    let open: (seasonId: string) => void = () => undefined
    function Host(): React.ReactElement {
      const [seasonId, setSeasonId] = useState('season')
      open = setSeasonId
      return (
        <SeasonPracticesScreen
          client={client}
          leagueId="league"
          seasonId={seasonId}
        />
      )
    }
    await mount(<Host />)
    await typeTime(HOURS, 'Monday', 'ends', '8pm')
    // The screen moves to another season with the field still focused: its
    // session closes before the week goes, and the save still goes out.
    await act(async () => {
      open('another')
    })
    await settle()
    expect(sent.map(([id, next]) => [id, next.blocks[0].hours])).deep.equals([
      ['season', [{ weekday: 1, start: '17:00', end: '20:00' }]]
    ])
  })
  it('drops a burst in a window removed while its field has the focus', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    await show(client)
    await typeTime(HOURS, 'Monday', 'ends', '8pm')
    await tapLabel('Remove date window 1')
    await settle(0)
    expect(sent.map(([, next]) => next.blocks)).deep.equals([[]])
    expect(read().blocks).deep.equals([])
  })
  it('drops the hours of a window removed from a start another window moved away from', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    await show(client)
    // Feb 2's window moves to Feb 9, and a new window's Date range puts it
    // on Feb 2.
    await press('Date range')
    await chooseDateRange('2027-02-09', '2027-02-15')
    await tapText('Add date window')
    const [, added] = document.querySelectorAll<HTMLElement>(
      '[aria-label="Date range"]'
    )
    await act(async () => {
      added.click()
    })
    await chooseDateRange('2027-02-02', '2027-02-08')
    expect(read().blocks.map(block => block.from)).deep.equals([
      '2027-02-02',
      '2027-02-09'
    ])
    // The new window's week is typed in, and the window removed with its
    // field still focused: its hours go with it, and Feb 9 keeps its own.
    await toggleDay(HOURS, 'Tuesday')
    await typeTime(HOURS, 'Tuesday', 'starts', '4pm')
    await tapLabel('Remove date window 1')
    await settle(0)
    expect(read().blocks).length(1)
    expect(read().blocks[0]).deep.include({
      from: '2027-02-09',
      hours: [{ weekday: 1, start: '17:00', end: '21:00' }]
    })
  })
  it('keeps hours typed before a window’s Date range moves it, with its new dates', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    await show(client)
    await typeTime(HOURS, 'Monday', 'ends', '8pm')
    // The tap on Date range leaves the typed field focused, as on a phone.
    await press('Date range')
    await chooseDateRange('2027-02-03', '2027-02-09')
    // The re-date first, then the week's burst as it goes, mapped onto the
    // window's new start.
    expect(
      sent.map(([, next]) => [next.blocks[0].from, next.blocks[0].hours])
    ).deep.equals([
      ['2027-02-03', [{ weekday: 1, start: '17:00', end: '21:00' }]],
      ['2027-02-03', [{ weekday: 1, start: '17:00', end: '20:00' }]]
    ])
    expect(read().blocks[0]).deep.include({
      from: '2027-02-03',
      until: '2027-02-09',
      hours: [{ weekday: 1, start: '17:00', end: '20:00' }]
    })
  })
})
