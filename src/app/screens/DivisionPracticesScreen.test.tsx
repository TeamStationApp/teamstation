import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, isValidElement, useState } from 'react'
import { ActivityIndicator } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { addDays } from '../../common/calendarDates'
import {
  asPracticeSettings,
  type PracticeBlock,
  type PracticeSettings
} from '../../common/practiceSettings'
import { MAIN_FIELD } from '../../common/venues'
import { copyOf, standing, standingText } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { installFrameClock, runFrames } from '../../test/frameClock'
import {
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  errorComesAndGoes,
  loadErrorGoesWithRetry,
  onPhone,
  stackAround
} from '../../test/revealDom'
import {
  dividedRows,
  headerRowOf,
  lineColor,
  lineOf,
  sectionHeaders
} from '../../test/sectionHeadersDom'
import {
  addDateWindow,
  chooseDateRange,
  hasLabel,
  openDates,
  redate,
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
  weekProps
} from '../../test/weekDom'
import { Button } from '../components'
import { dateLabel } from '../components/BlackoutDatesEditor'
import { HeaderSlotProvider } from '../components/headerSlot'
import { Reveal, type RevealProps } from '../components/Reveal'
import { StepHeader } from '../components/StepHeader'
import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from '../components/WeekScheduleBlocks'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { DivisionPracticesScreen } from './DivisionPracticesScreen'

/** A field row's text: its check, its label and any detail. */
const rowText = (label: string): string | null =>
  document.querySelector(`[role="checkbox"][aria-label="${label}"]`)!
    .textContent

/** The name of the window from this day, and of its week. */
const windowFrom = (date: string): string =>
  `Date window from ${dateLabel(date)}`
const FEB_2 = windowFrom('2027-02-02')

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
      divisions: [
        {
          id: 'division',
          name: 'Spring',
          settings: { startsOn: '2027-02-02' },
          teams: [
            { id: 'hawks', name: 'Demo Hawks' },
            { id: 'owls', name: 'Demo Owls' }
          ]
        }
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

/** Each settings save the client was asked for, by division. */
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

/** The name of the page's first window, by its week. */
function firstWindow(): string {
  return document
    .querySelector('[data-testid="week-day-mon"]')!
    .getAttribute('aria-label')!
    .replace(/: Monday$/, '')
}

/** Each window's card: the one component given its window and actions. */
function cards(): Array<Record<string, unknown>> {
  return committedProps(
    firstWindow(),
    (_, props) => 'window' in props && 'update' in props && 'remove' in props
  )
}

/** The props of every window's week, in page order. */
function weeks(): WeekScheduleBlocksProps[] {
  return committedProps(
    firstWindow(),
    fiber => fiber.elementType === WeekScheduleBlocks
  ) as unknown as WeekScheduleBlocksProps[]
}

/** The practice blackouts' cards: the props each last drew with. */
function blackoutCards(): Array<Record<string, unknown>> {
  return committedProps(
    firstWindow(),
    (_, props) => 'spoken' in props && 'id' in props
  )
}

/** The practice blackouts' header, by its title as the page shows it. */
function blackoutHeader(): HTMLElement {
  return headerRowOf('Step 3: Blackout dates')
}

/** The count beside the practice blackouts' header. */
function blackoutCount(): string | null | undefined {
  return blackoutHeader().querySelector('[data-testid="settings-pill-count"]')
    ?.textContent
}

/** The blue pill that adds the first practice field, by what it reads. */
function addFieldPill(): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => node.textContent === 'Add Field'
  )
}

/** The share stepper's name: how many other teams may join a team's slot. */
const SHARE = 'Number of other teams to share practice time and field'

/** Whether the stepper's button with this name is disabled. */
const stepperEnd = (label: string): boolean =>
  document
    .querySelector(`[role="button"][aria-label="${label}"]`)!
    .getAttribute('aria-disabled') === 'true'

/** The screen under a header that draws what the screen hands up to it. */
function UnderHeader({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const [handoff, setHandoff] = useState<React.ReactNode>(null)
  return (
    <HeaderSlotProvider
      headerHeight={48}
      onHandoff={node => {
        setHandoff(node)
      }}
    >
      <div data-testid="header">{handoff}</div>
      {children}
    </HeaderSlotProvider>
  )
}

async function show(client: TeamStationClient): Promise<void> {
  await mount(
    <DivisionPracticesScreen
      client={client}
      leagueId="league"
      divisionId="division"
    />
  )
}
describe('division practice settings', () => {
  afterEach(unmount)
  it('saves each section, keeps valid dates after a rejected overlap, and opens the saved settings again', async () => {
    const { client, read } = fixture()
    await show(client)
    expect(text()).includes('Step 2: Date windows')
    await tapLabel('Example Park/Practice area')
    await addDateWindow('2027-02-03', '2027-02-09')
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Prefer same day each week"]'
      )!.checked
    ).equals(true)
    await tapLabel('Prefer same day each week')
    await press('Practice length')
    await tapLabel('120 minutes')
    expect(read().fieldIds).deep.equals(['field'])
    expect(read().blocks[0]).deep.includes({
      practiceMinutes: 120,
      sameSlot: false
    })
    // The division's year goes unsaid, as on its game windows.
    expect(
      document.querySelector('[data-testid="relationship-action-row"]')!
        .textContent
    ).equals('Feb 3 – Feb 9Remove')
    const first = windowFrom('2027-02-03')
    await tapLabel('Increase Weekday practices per week')
    await tapLabel('Increase Weekend practices per week')
    // A new window has every day on, all day; one turned off is saved after
    // the idle.
    expect(dayHours(first, 'Monday')).equals('12:00 AM to 12:00 AM')
    await toggleDay(first, 'Sunday')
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
      hours: [1, 2, 3, 4, 5, 6].map(weekday => ({
        weekday,
        start: '00:00',
        end: '24:00'
      })),
      weekdayPractices: 2,
      weekendPractices: 1,
      practiceMinutes: 120,
      sameSlot: false,
      shareTeams: 0
    })
    expect(read().blackouts).deep.equals(['2027-02-04', '2027-02-05'])
    expect(read().timedBlackouts).deep.equals([
      { date: '2027-02-06', start: '09:00', end: '17:00' }
    ])
    await addDateWindow('2027-02-10', '2027-02-16')
    expect(read().blocks[1]).deep.includes({
      from: '2027-02-10',
      until: '2027-02-16',
      weekdayPractices: 1,
      weekendPractices: 0
    })
    const second = windowFrom('2027-02-10')
    await redate(second, '2027-02-03', '2027-02-10')
    // Said once, under the windows.
    expect(text().split('Practice date windows can’t overlap.')).length(2)
    expect(read().blocks.map(block => [block.from, block.until])).deep.equals([
      ['2027-02-03', '2027-02-09'],
      ['2027-02-10', '2027-02-16']
    ])
    await unmount()
    await show(client)
    expect(dayOn(first, 'Sunday')).equals(false)
    expect(dayHours(first, 'Monday')).equals('12:00 AM to 12:00 AM')
    expect(text()).includes('Feb 4 – Feb 5 · 2 days')
    expect(text()).includes('Feb 6, 9:00 AM – 5:00 PM')
    await tapLabel(`Remove ${second}`)
    expect(read().blocks.map(block => block.from)).deep.equals(['2027-02-03'])
    // The blackouts are the division's: a window going leaves them.
    expect(read().blackouts).length(2)
  })
  it('lists the division’s practice blackouts once, after its windows, with their count', async () => {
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
    // The calendar opens on the division's first month, not a window's or today's.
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
        'practiceMinutes',
        'sameSlot',
        'shareTeams',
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
  it('says a division with no practice date windows can have no practices, in the blackout step’s empty style', async () => {
    const empty = 'No date windows. No practices can be scheduled.'
    const { client, read } = fixture()
    await show(client)
    expect(text()).includes(empty)
    // Drawn as the Blackout dates step's empty line beneath it.
    const line = lineOf(empty)
    const blackouts = lineOf('No blackout days.')
    expect(
      line.compareDocumentPosition(blackouts) & Node.DOCUMENT_POSITION_FOLLOWING
    ).greaterThan(0)
    for (const property of ['fontFamily', 'fontSize', 'color'] as const)
      expect(getComputedStyle(line)[property], property).equals(
        getComputedStyle(blackouts)[property]
      )
    // A window takes its place.
    await addDateWindow('2027-02-03', '2027-02-09')
    expect(read().blocks).length(1)
    expect(text()).not.includes(empty)
  })
  it('lists previously selected fields and adds a practice-only registry field outside the league', async () => {
    const { client, read } = fixture(
      asPracticeSettings({ fieldIds: ['gone', 'gone2', 'missing', 'field'] })
    )
    await show(client)
    await tapLabel('Example Park/Former field')
    expect(read().fieldIds).deep.equals(['field'])
    // The rows as they were have faded out.
    await settle(300)
    expect(hasLabel('Example Park/Retired field')).equals(false)
    await tapLabel('Example Park/Practice area')
    await settle(300)
    expect(hasLabel('Example Park/Former field')).equals(false)
    await press('Add a practice field from the registry')
    await settle()
    const venue = venueDetail()
    // Its one field is chosen with the venue.
    await press(`${venue.name}, ${venue.address}`)
    await settle()
    expect(read().fieldIds).deep.equals(['another'])
    expect(hasLabel('Example Park/East field')).equals(true)
    await tapLabel('Example Park/East field')
    expect(read().fieldIds).deep.equals([])
  })
  it('names the fields it adds with each save, so a field turned off since it read leaves it, and one it adds stays', async () => {
    const { client, read } = fixture({ ...ONE_WINDOW, fieldIds: ['field'] })
    // As the server answers: another admin turned the practice area off
    // since the screen read, so a save keeps it only when it names it added.
    const off = new Set(['field'])
    const named: Array<string[] | undefined> = []
    const save = client.savePracticeSettings.bind(client)
    client.savePracticeSettings = async (id, next, addedFieldIds) => {
      named.push(addedFieldIds)
      for (const added of addedFieldIds ?? []) off.delete(added)
      return await save(id, {
        ...next,
        fieldIds: next.fieldIds.filter(field => !off.has(field))
      })
    }
    await show(client)
    expect(rowText('Example Park/Practice area')).equals(
      '✓Example Park/Practice area'
    )
    await tapLabel('Prefer same day each week')
    expect(read().fieldIds).deep.equals([])
    expect(read().blocks[0].sameSlot).equals(false)
    // The screen takes the answer: the field reads off, once its check fades.
    await settle()
    expect(rowText('Example Park/Practice area')).equals(
      'Example Park/Practice area'
    )
    await press('Add a practice field from the registry')
    await settle()
    const venue = venueDetail()
    await press(`${venue.name}, ${venue.address}`)
    await settle()
    expect(read().fieldIds).deep.equals(['another'])
    // Turned on again on the screen, it is named, and stays.
    await tapLabel('Example Park/Practice area')
    await tapLabel('Prefer same day each week')
    expect(read().fieldIds).deep.equals(['another', 'field'])
    expect(named).deep.equals([[], ['another'], ['field'], []])
  })
  it('leaves the field priorities out of its saves, so one typed since it loaded stays', async () => {
    const { client } = fixture({ ...ONE_WINDOW, fieldRanks: { field: 5 } })
    const sent = recorded(client)
    await show(client)
    await tapLabel('Prefer same day each week')
    expect(sent).length(1)
    expect(sent[0][1]).not.property('fieldRanks')
  })

  it('does not name a field it held from before as added, when an answer leaving it out comes while a later edit waits', async () => {
    const { client, read } = fixture({ ...ONE_WINDOW, fieldIds: ['field'] })
    const named: Array<string[] | undefined> = []
    const gates: Array<() => void> = []
    const save = client.savePracticeSettings.bind(client)
    client.savePracticeSettings = async (id, next, addedFieldIds) => {
      named.push(addedFieldIds)
      await new Promise<void>(resolve => gates.push(resolve))
      // Turned off since the screen read, it is kept only when named.
      return await save(id, {
        ...next,
        fieldIds: next.fieldIds.filter(
          field => field !== 'field' || addedFieldIds?.includes(field) === true
        )
      })
    }
    const answer = async (index: number): Promise<void> => {
      await act(async () => {
        gates[index]()
      })
      await settle(0)
    }
    await show(client)
    await tapLabel('Prefer same day each week')
    await tapLabel('Prefer same day each week')
    // The first answer leaves the field out while the second save waits;
    // an edit then still does not name it.
    await answer(0)
    await tapLabel('Prefer same day each week')
    await answer(1)
    await answer(2)
    expect(named).deep.equals([[], [], []])
    expect(read().fieldIds).deep.equals([])
    await settle()
    expect(rowText('Example Park/Practice area')).equals(
      'Example Park/Practice area'
    )
  })
  it('names each field with its venue, or a venue’s only Main field by the venue alone', async () => {
    const { client, read } = fixture(
      asPracticeSettings({ fieldIds: ['gone', 'lot'] })
    )
    const setup = client.scheduleSetup.bind(client)
    client.scheduleSetup = async leagueId => {
      const loaded = await setup(leagueId)
      return {
        ...loaded,
        fields: [
          ...loaded.fields,
          {
            id: 'lot',
            name: MAIN_FIELD,
            venueId: 'ven_lot',
            venueName: 'Bayside Lot',
            byVenue: true,
            sizes: [],
            startsOn: null,
            endsOn: null,
            deleted: false,
            ours: false,
            ownerNames: []
          }
        ]
      }
    }
    const main = venueField({ id: 'main', name: MAIN_FIELD, sizes: [] })
    const park = venueDetail({ fields: [main] })
    client.venues = async () => [
      {
        ...park,
        pendingClaim: false,
        claimed: true,
        group: 'yours',
        league: false,
        distanceKm: null
      }
    ]
    client.venue = async () => park
    await show(client)
    // A live field's row is its label alone; a deleted one says so.
    expect(rowText('Bayside Lot')).equals('✓Bayside Lot')
    expect(rowText('Example Park/Practice area')).equals(
      'Example Park/Practice area'
    )
    expect(rowText('Example Park/Former field')).equals(
      '✓Example Park/Former fieldUnavailable'
    )
    await press('Add a practice field from the registry')
    await settle()
    await press(`${park.name}, ${park.address}`)
    await settle()
    expect(read().fieldIds).deep.equals(['gone', 'lot', 'main'])
    // The park's only field is still Main field, so the park names it.
    expect(rowText('Example Park')).equals('✓Example Park')
    expect(text()).not.includes(MAIN_FIELD)
  })
  it('is titled Schedule Practices, on the page and in the header it scrolls into', async () => {
    const { client } = fixture()
    await mount(
      <UnderHeader>
        <DivisionPracticesScreen
          client={client}
          leagueId="league"
          divisionId="division"
        />
      </UnderHeader>
    )
    expect(document.querySelector('[role="heading"]')!.textContent).equals(
      'Schedule Practices'
    )
    expect(text()).includes('Spring')
    expect(
      document.querySelector('[data-testid="header"]')!.textContent
    ).equals('Schedule Practices')
  })
  it('steps how many other teams share a practice slot, from 0 to 4, under the same day switch in its window’s card', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    await show(client)
    // The window's rows, after its dates and before its week.
    const lines = [
      ...document.querySelector('[data-testid="practice-block-1"]')!.children
    ]
      .map(row => row.textContent)
      .filter(line => line !== '')
    expect(lines.slice(2, 7)).deep.equals([
      'Weekday practices per week−1+',
      'Weekend practices per week−0+',
      'Practice length90 minuteschevron_right',
      'Prefer same day each week',
      `${SHARE}−0+`
    ])
    expect(hasLabel(`${SHARE}: 0`)).equals(true)
    expect(stepperEnd(`Decrease ${SHARE}`)).equals(true)
    expect(stepperEnd(`Increase ${SHARE}`)).equals(false)
    await tapLabel(`Increase ${SHARE}`)
    expect(read().blocks[0].shareTeams).equals(1)
    expect(
      sent.map(([, settings]) => settings.blocks[0].shareTeams)
    ).deep.equals([1])
    expect(stepperEnd(`Decrease ${SHARE}`)).equals(false)
    for (const shareTeams of [2, 3, 4]) {
      await tapLabel(`Increase ${SHARE}`)
      expect(read().blocks[0].shareTeams).equals(shareTeams)
    }
    expect(hasLabel(`${SHARE}: 4`)).equals(true)
    expect(stepperEnd(`Increase ${SHARE}`)).equals(true)
    // The + faded to its end, and the − back from its own.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 250))
    })
    expect(
      ['Increase', 'Decrease'].map(
        way =>
          document.querySelector<HTMLElement>(
            `[aria-label="${way} ${SHARE}"] > div`
          )!.style.opacity
      )
    ).deep.equals(['0.35', '1'])
    await tapLabel(`Increase ${SHARE}`)
    expect(sent).length(4)
    await tapLabel(`Decrease ${SHARE}`)
    expect(read().blocks[0]).deep.includes({ shareTeams: 3, sameSlot: true })
    expect(sent).length(5)
    // The saved share is what the screen opens with again.
    await unmount()
    await show(client)
    expect(hasLabel(`${SHARE}: 3`)).equals(true)
  })
  it('keeps each window its own length, same day and sharing, and gives one it adds those of the window before it', async () => {
    const { client, read } = fixture()
    await show(client)
    await addDateWindow('2027-03-01', '2027-03-31')
    const own = (index: number): unknown[] => {
      const { practiceMinutes, sameSlot, shareTeams } = read().blocks[index]
      return [practiceMinutes, sameSlot, shareTeams]
    }
    // None before it: the defaults.
    expect(own(0)).deep.equals([90, true, 0])
    await press('Practice length')
    await tapLabel('60 minutes')
    await tapLabel('Prefer same day each week')
    await tapLabel(`Increase ${SHARE}`)
    expect(own(0)).deep.equals([60, false, 1])
    await addDateWindow('2027-04-01', '2027-04-30')
    expect(own(1)).deep.equals([60, false, 1])
    // Each window's rows change that window alone.
    const second = async (label: string): Promise<void> => {
      await act(async () => {
        document
          .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)[1]
          .click()
      })
      await settle(0)
    }
    await second('Practice length')
    await tapLabel('150 minutes')
    await second('Prefer same day each week')
    await second(`Increase ${SHARE}`)
    expect(own(0)).deep.equals([60, false, 1])
    expect(own(1)).deep.equals([150, true, 2])
    // One added before them has no window before it.
    await addDateWindow('2027-02-10', '2027-02-20')
    expect(own(0)).deep.equals([90, true, 0])
    expect(own(2)).deep.equals([150, true, 2])
  })
  it('saves a team’s preferred times beside the windows, and says what a paste left out', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const said: unknown[][] = []
    await mount(
      <DivisionPracticesScreen
        client={client}
        leagueId="league"
        divisionId="division"
        onNotice={(...notice) => {
          said.push(notice)
        }}
      />
    )
    expect(text()).includes(
      'Preferences, not promises: the scheduler uses them when it can and cannot guarantee them.'
    )
    await tapLabel('Demo Hawks Tuesday: no preferred time')
    const allDay = { on: true, start: '00:00', end: '24:00' }
    expect(read().teamPreferences).deep.equals({
      hawks: [{ weekday: 2, ...allDay }]
    })
    expect(read().blocks).deep.equals(ONE_WINDOW.blocks)
    await tapLabel('Prefer Demo Hawks Tuesday')
    expect(read().teamPreferences.hawks[0].on).equals(false)
    const cell = document.querySelector<HTMLElement>(
      '[aria-label="Demo Owls Tuesday: no preferred time"]'
    )!
    cell.focus()
    const event = new window.Event('paste', { bubbles: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => '4-6\tx' }
    })
    await act(async () => {
      cell.dispatchEvent(event)
    })
    await settle(0)
    expect(read().teamPreferences.owls).deep.equals([
      { weekday: 2, on: true, start: '16:00', end: '18:00' }
    ])
    expect(said).deep.equals([
      ['1 pasted value is not a time and was left out.', 'error']
    ])
  })
  it('says a division with no teams has none, in place of the preferred times', async () => {
    const { client } = fixture()
    const setup = client.scheduleSetup.bind(client)
    client.scheduleSetup = async leagueId => {
      const loaded = await setup(leagueId)
      return {
        ...loaded,
        divisions: loaded.divisions.map(each => ({ ...each, teams: [] }))
      }
    }
    await show(client)
    expect(text()).includes('This division has no teams yet.')
    expect(document.querySelector('[data-testid="preferred-times"]')).equals(
      null
    )
  })
  it('numbers its four steps, and keeps the rows of its first two readable on a dark card, divided', async () => {
    const { client } = fixture({ ...ONE_WINDOW, fieldIds: ['gone'] })
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <DivisionPracticesScreen
          client={client}
          leagueId="league"
          divisionId="division"
        />
      </ScopedThemeProvider>
    )
    expect(sectionHeaders()).deep.equals([
      'Step 1: Select practice fields',
      'Step 2: Date windows',
      'Step 3: Blackout dates',
      'Step 4: Preferred practice times'
    ])
    // The one beside a pill wraps at a large text size.
    expect(
      propsOf<{ title: string; titleLines?: number }>(StepHeader).find(
        ({ title }) => title === 'Select practice fields'
      )?.titleLines
    ).equals(2)
    // The card's own dark text, not the screen's light text on a light card.
    for (const line of [
      'Example Park/Practice area',
      'Example Park/Former field',
      'Practice length',
      'Prefer same day each week',
      SHARE
    ])
      expect(lineColor(line), line).equals('rgb(31, 36, 24)')
    // Each card holds its rows itself, with a divider between each two.
    const fieldRow = document.querySelector(
      '[aria-label="Example Park/Practice area"]'
    )!
    expect(dividedRows(fieldRow)).equals(true)
    expect(
      fieldRow.parentElement!.querySelectorAll('[role="checkbox"]')
    ).length(2)
    const lengthRow = document.querySelector(
      '[role="button"][aria-label="Practice length"]'
    )!
    expect(dividedRows(lengthRow.parentElement!)).equals(true)
    // The first step adds from its header while it lists a field.
    expect(
      document.querySelectorAll('[data-testid="settings-pill-header-action"]')
    ).length(1)
    expect(addFieldPill()).equals(undefined)
  })
  it('offers its first practice field from a pill under the step, with no empty card', async () => {
    const { client, read } = fixture()
    const setup = client.scheduleSetup.bind(client)
    client.scheduleSetup = async leagueId => ({
      ...(await setup(leagueId)),
      fields: []
    })
    const load = client.practiceSettings.bind(client)
    client.practiceSettings = async divisionId => {
      const loaded = await load(divisionId)
      // A field gone from the registry and not chosen is not listed.
      return {
        ...loaded,
        selectedFields: loaded.selectedFields.filter(
          field => field.id === 'gone'
        )
      }
    }
    await show(client)
    expect(document.querySelector('[role="checkbox"]')).equals(null)
    expect(
      document.querySelector('[data-testid="settings-pill-header-action"]')
    ).equals(null)
    const pill = addFieldPill()!
    expect(pill.getAttribute('aria-label')).equals(
      'Add a practice field from the registry'
    )
    // Directly under its step's header.
    let header: Element = headerRowOf('Step 1: Select practice fields')
    while (!header.parentElement!.contains(pill)) header = header.parentElement!
    expect(header.nextElementSibling!.contains(pill)).equals(true)
    await press('Add a practice field from the registry')
    await settle()
    const venue = venueDetail()
    await press(`${venue.name}, ${venue.address}`)
    await settle()
    expect(read().fieldIds).deep.equals(['another'])
    // Listed, the field takes the pill's place, and the header adds the next.
    expect(hasLabel('Example Park/East field')).equals(true)
    expect(addFieldPill()).equals(undefined)
    expect(
      document.querySelectorAll('[data-testid="settings-pill-header-action"]')
    ).length(1)
  })
  it('spaces its sections evenly, and brings and takes a refused save’s error', async () => {
    const { client } = fixture(
      asPracticeSettings({ blackouts: ['2027-02-20'] })
    )
    const save = client.savePracticeSettings.bind(client)
    let refuse = true
    client.savePracticeSettings = async (id, next) => {
      if (refuse) throw new Error('Save refused')
      return await save(id, next)
    }
    await show(client)
    const page = stackAround(find('Add blackout dates')!)
    for (const section of page.children)
      expect(section.innerHTML).not.equals('')
    const remove = async (): Promise<void> => {
      await press('Remove blackout Saturday, February 20, 2027')
      await settle(0)
    }
    await errorComesAndGoes(
      'Save refused',
      async () => {
        await show(client)
      },
      remove,
      async () => {
        refuse = false
        await remove()
      }
    )
  })

  it('keeps a line for the division’s name, which fades in once it is read', async () => {
    const { client } = fixture()
    const load = client.practiceSettings.bind(client)
    let give: () => void = () => undefined
    client.practiceSettings = async id => {
      await new Promise<void>(resolve => {
        give = resolve
      })
      return await load(id)
    }
    const clock = installFrameClock()
    try {
      await show(client)
      const title = document.querySelector('[role="heading"]')!
      const line = (): string => standingText(title.parentElement!)
      expect(line()).equals('Schedule Practices\u00a0')
      await act(async () => {
        give()
      })
      await settle(20)
      expect(line()).equals('Schedule PracticesSpring')
      const name = standing('[dir="auto"]').find(
        node => node.textContent === 'Spring'
      )!
      expect(copyOf(name).opacity).lessThan(0.5)
      await runFrames(clock, 400)
      expect(copyOf(name).opacity).equals(1)
    } finally {
      clock.restore()
    }
  })

  it('says no more why it could not load once Retry has loaded it', async () => {
    const { client } = fixture()
    const load = client.practiceSettings.bind(client)
    let reads = 0
    client.practiceSettings = async id => {
      if (reads++ === 0) throw new Error('Connection lost')
      return await load(id)
    }
    await loadErrorGoesWithRetry(async () => {
      await show(client)
    })
  })

  it('draws Retry over the spinner, which its press would otherwise move, each with the gap before it', async () => {
    const { client } = fixture()
    client.practiceSettings = async () => await new Promise(() => undefined)
    await show(client)
    const drawn = propsOf<RevealProps>(Reveal).flatMap(
      ({ children, gapBefore }) =>
        isValidElement(children) &&
        (children.type === Button || children.type === ActivityIndicator)
          ? [[children.type, gapBefore]]
          : []
    )
    expect(drawn).deep.equals([
      [Button, 16],
      [ActivityIndicator, 16]
    ])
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
    await addDateWindow('2027-02-02', '2027-02-08')
    const save = client.savePracticeSettings.bind(client)
    let release: () => void = () => {}
    const pending = new Promise<void>(resolve => {
      release = resolve
    })
    client.savePracticeSettings = async (id, next) => {
      await pending
      return await save(id, next)
    }
    await tapLabel('Example Park/Practice area')
    await tapLabel('Prefer same day each week')
    await tapLabel('Increase Weekday practices per week')
    await tapLabel('Increase Weekday practices per week')
    await act(async () => {
      release()
      await pending
    })
    expect(read().fieldIds).deep.equals(['field'])
    expect(read().blocks[0]).deep.includes({
      sameSlot: false,
      weekdayPractices: 3
    })
    client.savePracticeSettings = async () => {
      throw new Error('Could not save field')
    }
    await tapLabel('Example Park/Practice area')
    expect(text()).includes('Could not save field')
    client.savePracticeSettings = save
    await tapLabel('Example Park/Practice area')
    expect(read().fieldIds).deep.equals([])
  })
  it('keeps a window’s hours when its Dates row moves it, and lands later hours on it', async () => {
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
    // Its calendar opens on its own dates, and offers no window without an end.
    await openDates(FEB_2)
    expect(hasLabel('2027-02-02')).equals(true)
    expect(text()).not.includes('No end date')
    await chooseDateRange('2027-02-03', '2027-02-09')
    expect(read().blocks[0]).deep.include({
      from: '2027-02-03',
      until: '2027-02-09',
      hours: [monday]
    })
    const moved = windowFrom('2027-02-03')
    await toggleDay(moved, 'Tuesday')
    await typeTime(moved, 'Tuesday', 'starts', '5pm')
    await typeTime(moved, 'Tuesday', 'ends', '9pm')
    await leaveWeek()
    expect(read().blocks[0].hours).deep.equals([
      monday,
      { ...monday, weekday: 2 }
    ])
    // Moved again, it keeps them all.
    await redate(moved, '2027-02-04', '2027-02-10')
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
    expect(await keyboardScrolls(FEB_2)).deep.equals([
      [
        document.querySelector(`input[aria-label="${FEB_2}: Monday starts"]`),
        16,
        true
      ]
    ])
    expect(weekProps(FEB_2).saving).equals(false)
    const save = client.savePracticeSettings.bind(client)
    let release: () => void = () => {}
    const pending = new Promise<void>(resolve => {
      release = resolve
    })
    client.savePracticeSettings = async (id, next) => {
      await pending
      return await save(id, next)
    }
    await typeTime(FEB_2, 'Monday', 'ends', '8pm')
    await leaveWeek()
    expect(weekProps(FEB_2).saving).equals(true)
    expect(weekBusy(FEB_2)).equals(true)
    await act(async () => {
      release()
      await pending
    })
    await settle(0)
    expect(weekProps(FEB_2).saving).equals(false)
    expect(weekBusy(FEB_2)).equals(false)
    expect(dayHours(FEB_2, 'Monday')).equals('5:00 PM to 8:00 PM')
  })
  it('draws no window’s week again when the screen draws for something else', async () => {
    const { client } = fixture(ONE_WINDOW)
    await show(client)
    const week = weekProps(FEB_2)
    // The practice length's picker opens and closes over the screen.
    await tapLabel('Practice length')
    await tapText('Cancel')
    expect(weekProps(FEB_2)).equals(week)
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
    const [firstWeek, secondWeek] = weeks()
    // The first window's stepper: its card draws; the second's does not, and
    // its week draws only to read busy.
    await tapLabel('Increase Weekday practices per week')
    const sent = cards()
    expect(sent[0]).not.equals(first)
    expect(sent[1]).equals(second)
    const busy = weeks()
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
    const idle = weeks()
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
    const [before, after] = [second.window, edited[1].window] as PracticeBlock[]
    expect(after.weekendPractices).equals(1)
    expect(after.hours).equals(before.hours)
    expect(weeks()[1].value).equals(secondWeek.value)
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
    const hours = weeks().map(week => week.value)
    const keepsWindows = async (change: () => Promise<void>): Promise<void> => {
      await change()
      for (const saving of [true, false]) {
        const now = cards()
        expect(now).length(2)
        now.forEach((card, index) => {
          expect(card).equals(drawn[index])
        })
        const both = weeks()
        expect(both.map(week => week.saving)).deep.equals([saving, saving])
        both.forEach((week, index) => {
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
    const list = blackoutCards()
    const rows = (): number =>
      document.querySelectorAll('[aria-label^="Remove blackout "]').length
    expect(rows()).equals(24)
    expect(list).length(24)
    const edits: Array<() => Promise<void>> = [
      async () => {
        await tapLabel('Increase Weekday practices per week')
      },
      async () => {
        await tapLabel('Example Park/Practice area')
      },
      async () => {
        await tapLabel('Practice length')
        await tapLabel('120 minutes')
      },
      async () => {
        await tapLabel('Prefer same day each week')
      },
      async () => {
        await toggleDay(FEB_2, 'Tuesday')
        await leaveWeek()
        await settle(1600)
      },
      async () => {
        await addDateWindow('2027-06-01', '2027-06-30')
      }
    ]
    for (const edit of edits) {
      const before = read()
      await edit()
      // Gone out, and not answered.
      expect(read()).equals(before)
      expect(weeks()[0].saving).equals(true)
      expect(blackoutCards()).ordered.members(list)
      await answer()
      expect(read()).not.equals(before)
      expect(weeks()[0].saving).equals(false)
      expect(blackoutCards()).ordered.members(list)
    }
    expect(read().fieldIds).deep.equals(['field'])
    expect(read().blocks[0]).deep.includes({
      practiceMinutes: 120,
      sameSlot: false
    })
    // Removing one draws no other card, and its save's answer, which says
    // the same, draws none.
    await press('Remove blackout Monday, March 1, 2027')
    const removed = blackoutCards()
    expect(removed).length(23)
    expect(removed.every(card => list.includes(card))).equals(true)
    expect(rows()).equals(23)
    await answer()
    expect(blackoutCards()).ordered.members(removed)
    expect(read().blackouts).length(19)
    expect(read().timedBlackouts).length(4)
  })
  it('saves a burst pending as the screen goes, typed or toggled', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    await show(client)
    // A typed time, its field still focused.
    await typeTime(FEB_2, 'Monday', 'ends', '8pm')
    await unmount()
    await settle(0)
    expect(sent.map(([id, next]) => [id, next.blocks[0].hours])).deep.equals([
      ['division', [{ weekday: 1, start: '17:00', end: '20:00' }]]
    ])
    // A day turned off, within the idle.
    await show(client)
    await toggleDay(FEB_2, 'Monday')
    await unmount()
    await settle(0)
    expect(sent).length(2)
    expect(read().blocks[0].hours).deep.equals([])
  })
  it('saves a burst asked once the screen has closed its session for another division', async () => {
    const { client } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    let open: (divisionId: string) => void = () => undefined
    function Host(): React.ReactElement {
      const [divisionId, setDivisionId] = useState('division')
      open = setDivisionId
      return (
        <DivisionPracticesScreen
          client={client}
          leagueId="league"
          divisionId={divisionId}
        />
      )
    }
    await mount(<Host />)
    await typeTime(FEB_2, 'Monday', 'ends', '8pm')
    // The screen moves to another division with the field still focused: its
    // session closes before the week goes, and the save still goes out.
    await act(async () => {
      open('another')
    })
    await settle()
    expect(sent.map(([id, next]) => [id, next.blocks[0].hours])).deep.equals([
      ['division', [{ weekday: 1, start: '17:00', end: '20:00' }]]
    ])
  })
  it('drops a burst in a window removed while its field has the focus', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    const sent = recorded(client)
    await show(client)
    await typeTime(FEB_2, 'Monday', 'ends', '8pm')
    await tapLabel(`Remove ${FEB_2}`)
    await settle(0)
    expect(sent.map(([, next]) => next.blocks)).deep.equals([[]])
    expect(read().blocks).deep.equals([])
  })
  it('drops the hours of a window removed from a start another window moved away from', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    await show(client)
    // Feb 2's window moves to Feb 9, and a new window takes Feb 2.
    await redate(FEB_2, '2027-02-09', '2027-02-15')
    await addDateWindow('2027-02-02', '2027-02-08')
    expect(read().blocks.map(block => block.from)).deep.equals([
      '2027-02-02',
      '2027-02-09'
    ])
    // The new window's week is typed in, and the window removed with its
    // field still focused: its hours go with it, and Feb 9 keeps its own.
    await typeTime(FEB_2, 'Tuesday', 'starts', '4pm')
    await tapLabel(`Remove ${FEB_2}`)
    await settle(0)
    expect(read().blocks).length(1)
    expect(read().blocks[0]).deep.include({
      from: '2027-02-09',
      hours: [{ weekday: 1, start: '17:00', end: '21:00' }]
    })
  })
  it('keeps hours typed before a window’s Dates row moves it, with its new dates', async () => {
    const undo = onPhone()
    try {
      const { client, read } = fixture(ONE_WINDOW)
      const sent = recorded(client)
      await show(client)
      await typeTime(FEB_2, 'Monday', 'ends', '8pm')
      // The tap on its Dates row leaves the typed field focused, as on a phone.
      await redate(FEB_2, '2027-02-03', '2027-02-09')
      await leaveWeek()
      // The re-date first, then what was typed, as the field in the same card
      // is left, mapped onto the window's new start.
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
    } finally {
      undo()
    }
  })
  it('rounds a window’s practice hours to the half hour', async () => {
    const { client, read } = fixture(ONE_WINDOW)
    await show(client)
    await typeTime(FEB_2, 'Monday', 'starts', '6:20 pm')
    await leaveWeek()
    expect(dayHours(FEB_2, 'Monday')).equals('6:30 PM to 9:00 PM')
    expect(read().blocks[0].hours).deep.equals([
      { weekday: 1, start: '18:30', end: '21:00' }
    ])
  })
})
