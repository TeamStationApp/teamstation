import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type {
  ScheduleSettings,
  ScheduleSetup,
  SetupDivision,
  SetupField
} from '../../common/divisionScheduling'
import type { PracticeSettings } from '../../common/practiceSettings'
import { MAIN_FIELD } from '../../common/venues'
import { copyOf, firstStanding } from '../../test/fadingCopy'
import {
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  boxIn,
  errorComesAndGoes,
  layOutEach,
  loadErrorGoesWithRetry,
  onPhone,
  stackAround,
  visibleOf
} from '../../test/revealDom'
import { headerRowOf, lineOf } from '../../test/sectionHeadersDom'
import {
  addDateWindow,
  chooseDateRange,
  datesRow,
  hasLabel,
  openDates,
  redate,
  tapLabel,
  tapText,
  venueDetail,
  venueField
} from '../../test/venueDom'
import {
  dayHours,
  dayOn,
  keyboardScrolls,
  setHours,
  toggleDay,
  typeTime,
  weekBusy,
  weekProps
} from '../../test/weekDom'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { SceneShownProvider } from '../components/sceneShown'
import { ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import {
  savePracticeDraft,
  waitForPracticeSettings
} from './practiceSettingsWrites'
import { ScheduleDivisionScreen } from './ScheduleDivisionScreen'

const DIVISION: SetupDivision = {
  id: 'sea_a',
  name: 'Demo Regular',
  year: 2027,
  timezone: 'America/New_York',
  participants: 1,
  teams: [
    { id: 'tem_hawks', name: 'Demo Hawks' },
    { id: 'tem_owls', name: 'Demo Owls' }
  ],
  saved: false,
  settings: {
    fieldSize: '50/70',
    gameMinutes: 90,
    bufferMinutes: 10,
    regularGames: 4,
    exhibitionGames: 1,
    doubleheaders: 'ifNecessary',
    startsOn: '2027-03-01',
    endsOn: '2027-07-31',
    blackouts: [],
    windows: []
  }
}

/** The week a window is added with. */
const ALL_DAY = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
  weekday,
  start: '00:00',
  end: '24:00'
}))
const EVENINGS = [{ weekday: 2, start: '17:30', end: '21:00' }]
const LATER = [{ weekday: 2, start: '18:00', end: '21:00' }]

/** divisionA's two periods: from Mar 1, and from Jun 1. */
const PERIODS = [
  { from: '2027-03-01', hours: EVENINGS },
  { from: '2027-06-01', hours: LATER }
]

/** The league's playoffs: Mar 1 to May 31, at the UTC default. */
const PLAYOFFS: SetupDivision = {
  ...DIVISION,
  id: 'sea_p',
  name: 'Demo Playoffs',
  timezone: 'UTC',
  teams: [],
  participants: 0,
  settings: { ...DIVISION.settings, endsOn: '2027-05-31' }
}

const PLAYOFFS_WITH_WINDOWS: SetupDivision = {
  ...PLAYOFFS,
  settings: {
    ...PLAYOFFS.settings,
    windows: [{ from: '2027-03-01', until: '2027-05-31', hours: LATER }]
  }
}

function fakeClient(
  division: SetupDivision | null | Error,
  options: { others?: SetupDivision[] } = {}
): {
  client: TeamStationClient
  saves: ScheduleSettings[]
  /** Anything a save sent beyond the division and its settings. */
  extras: unknown[][]
} {
  let reads = 0
  const record = {
    saves: [] as ScheduleSettings[],
    extras: [] as unknown[][],
    client: undefined as unknown as TeamStationClient
  }
  record.client = {
    scheduleSetup: async (): Promise<ScheduleSetup> => {
      reads++
      if (division instanceof Error && reads === 1) throw division
      return {
        leagueId: 'lea_a',
        divisionIds: [],
        fieldIds: [],
        addedFieldIds: [],
        divisions: [
          ...(options.others ?? []),
          ...(division == null
            ? []
            : [division instanceof Error ? DIVISION : division])
        ],
        fields: []
      }
    },
    saveScheduleSettings: async (
      divisionId: string,
      settings: ScheduleSettings,
      ...extra: unknown[]
    ) => {
      record.saves.push(settings)
      record.extras.push(extra)
      return { divisionId, saved: true, settings }
    }
  } as unknown as TeamStationClient
  return record
}

/** One write the screen sent, answered or refused when the test says. */
interface Held<Body> {
  body: Body
  answer: (failure?: Error) => Promise<void>
}

/**
 * A client whose division loads at once and whose settings saves wait for the
 * test; a save answers the settings it was sent.
 */
function heldClient(
  division: SetupDivision,
  others: SetupDivision[] = []
): {
  client: TeamStationClient
  saves: Array<Held<ScheduleSettings>>
} {
  const saves: Array<Held<ScheduleSettings>> = []
  const hold = async <Body, Answer>(
    list: Array<Held<Body>>,
    body: Body,
    answer: Answer
  ): Promise<Answer> =>
    await new Promise((resolve, reject) => {
      list.push({
        body,
        answer: async failure => {
          await act(async () => {
            if (failure != null) reject(failure)
            else resolve(answer)
          })
          await settle(0)
        }
      })
    })
  const { client } = fakeClient(division, { others })
  client.saveScheduleSettings = async (divisionId, settings) =>
    await hold(saves, settings, { divisionId, saved: true, settings })
  return { client, saves }
}

/** The division's one window, from March 1, of Tuesday evenings. */
const TUESDAYS: SetupDivision = {
  ...DIVISION,
  settings: {
    ...DIVISION.settings,
    windows: [{ from: '2027-03-01', until: '2027-07-31', hours: EVENINGS }]
  }
}

/** The week of the window from March 1. */
const WEEK = 'Windows from Monday, March 1, 2027'

/** A day of the window from March 1: its times, or Closed. */
const day = (name: string): string =>
  dayOn(WEEK, name) ? dayHours(WEEK, name) : 'Closed'

/**
 * Turns a closed day of the window from March 1 open, types 5:00 PM to
 * 9:00 PM into it and leaves the week, so its save is asked.
 */
async function openDay(name: string): Promise<void> {
  await setHours(WEEK, name, '5pm', '9pm')
}

const evening = (weekday: number): (typeof EVENINGS)[number] => ({
  weekday,
  start: '17:00',
  end: '21:00'
})

/** The notices the screen shown last handed the shell's toast, in order. */
let notices: string[] = []

const show = async (
  client: TeamStationClient,
  divisionId = 'sea_a'
): Promise<void> => {
  notices = []
  await mount(
    <ScheduleDivisionScreen
      client={client}
      leagueId="lea_a"
      divisionId={divisionId}
      onNotice={message => {
        notices.push(message)
      }}
    />
  )
  await settle(50)
}

describe('a division of the next schedule', () => {
  afterEach(unmount)
  // The viewer is in Pacific Time.
  const zone = process.env.TZ
  before(() => {
    process.env.TZ = 'America/Los_Angeles'
  })
  after(() => {
    if (zone == null) delete process.env.TZ
    else process.env.TZ = zone
  })

  it('selects division fields explicitly, and disables one of another size than the division’s', async () => {
    const fields: SetupField[] = [
      {
        id: 'fld_one',
        name: 'Field 1',
        venueId: 'ven_demo',
        venueName: 'Example Park',
        byVenue: false,
        sizes: ['50/70'],
        startsOn: null,
        endsOn: null,
        deleted: false,
        ours: true,
        ownerNames: []
      },
      {
        id: 'fld_two',
        name: 'Field 2',
        venueId: 'ven_demo',
        venueName: 'Example Park',
        byVenue: false,
        sizes: ['60/90'],
        startsOn: null,
        endsOn: null,
        deleted: false,
        ours: true,
        ownerNames: []
      }
    ]
    const record = fakeClient(DIVISION)
    const original = record.client.scheduleSetup.bind(record.client)
    record.client.scheduleSetup = async id => ({
      ...(await original(id)),
      fields: [
        ...fields,
        { ...fields[0], id: 'fld_practice', name: 'Practice area', sizes: [] }
      ]
    })
    await show(record.client)
    expect(text()).not.includes('Practice area')
    expect(text()).includes('Division Scheduling Constraints')
    expect(text()).includes('Step 3: Select fields to use')
    const incompatible = document.querySelector(
      '[aria-label="Example Park/Field 2"]'
    )!
    expect(incompatible.getAttribute('aria-disabled')).equals('true')
    await tapLabel('Example Park/Field 2')
    expect(record.saves).length(0)
    await tapLabel('Example Park/Field 1')
    expect(record.saves.at(-1)?.fieldIds).deep.equals(['fld_one'])
    expect(record.saves.at(-1)).includes({ fieldSize: '50/70' })
  })

  it('adds a registry field to the list, selects it only when its size matches and removes it without deleted fields', async () => {
    const record = fakeClient(DIVISION)
    const chosen = venueField({
      id: 'fld_harbor',
      name: 'Harbor Diamond',
      sizes: ['50/70']
    })
    const venue = venueDetail({
      fields: [
        chosen,
        venueField({ id: 'fld_practice', name: 'Practice area', sizes: [] })
      ]
    })
    record.client.venues = async () => [
      {
        ...venue,
        placeId: 'demo',
        group: 'unclaimed',
        league: false,
        distanceKm: null,
        claimed: false,
        pendingClaim: false
      }
    ]
    record.client.venue = async () => venue
    let added: string[] = []
    let listed: string[] | undefined
    record.client.saveScheduleSetup = async (_id, choice) => {
      added = choice.addedFieldIds ?? []
      listed = choice.fieldIds
      return {
        ...(await record.client.scheduleSetup('lea_a')),
        fieldIds: ['fld_gone'],
        addedFieldIds: added,
        fields: [
          {
            ...chosen,
            id: 'fld_gone',
            name: 'Gone Field',
            venueId: venue.id!,
            venueName: venue.name,
            byVenue: false,
            deleted: true,
            ours: true,
            ownerNames: []
          },
          {
            ...chosen,
            venueId: venue.id!,
            venueName: venue.name,
            byVenue: false,
            deleted: false,
            ours: false,
            ownerNames: []
          }
        ]
      }
    }
    await show(record.client)
    await tapLabel('Add a field from the registry')
    await settle()
    // The venue offers one field with a size, so its tap adds that field.
    await press(`${venue.name}, ${venue.address}`)
    await settle()
    expect(text()).not.includes('Practice area')
    expect(added).deep.equals(['fld_harbor'])
    expect(record.saves.at(-1)?.fieldIds).deep.equals(['fld_harbor'])
    await tapLabel(`Remove ${venue.name}/Harbor Diamond from the list`)
    await settle()
    expect(added).deep.equals([])
    expect(listed).deep.equals([])
    expect(record.saves.at(-1)?.fieldIds).deep.equals([])
  })

  it('repairs multiple deleted, incompatible and missing selections in one save', async () => {
    const record = fakeClient({
      ...DIVISION,
      settings: {
        ...DIVISION.settings,
        fieldIds: ['stale', 'stale2', 'incompatible', 'missing', 'valid']
      }
    })
    const original = record.client.scheduleSetup.bind(record.client)
    const stale: SetupField = {
      id: 'stale',
      name: 'Old Field',
      venueId: 'venue',
      venueName: 'Park',
      byVenue: false,
      sizes: ['50/70'],
      startsOn: null,
      endsOn: null,
      deleted: true,
      ours: true,
      ownerNames: []
    }
    record.client.scheduleSetup = async id => ({
      ...(await original(id)),
      fields: [
        stale,
        { ...stale, id: 'stale2', name: 'Old Field 2' },
        {
          ...stale,
          id: 'incompatible',
          name: 'Large Field',
          sizes: ['60/90'],
          deleted: false
        },
        { ...stale, id: 'valid', name: 'Current Field', deleted: false }
      ]
    })
    const save = record.client.saveScheduleSettings.bind(record.client)
    record.client.saveScheduleSettings = async (id, settings) => {
      if (settings.fieldIds?.some(field => field !== 'valid') === true)
        throw new Error('Choose available fields of the required size')
      return await save(id, settings)
    }
    await show(record.client)
    expect(
      document
        .querySelector('[aria-label="Park/Old Field"]')!
        .getAttribute('aria-disabled')
    ).equals('true')
    await tapLabel('Remove unavailable selection Park/Old Field')
    await settle()
    expect(record.saves.at(-1)?.fieldIds).deep.equals(['valid'])
    expect(hasLabel('Remove unavailable selection Park/Old Field')).equals(
      false
    )
    expect(hasLabel('Remove unavailable selection Park/Old Field 2')).equals(
      false
    )
    expect(hasLabel('Remove unavailable selection Park/Large Field')).equals(
      false
    )
  })

  it('leaves the weekly maximums and preferred days to the Auto-Scheduler’s table', async () => {
    await show(fakeClient(DIVISION).client)
    expect(text()).not.includes('Max games on weekdays')
    expect(text()).not.includes('Max games on weekend')
    expect(text()).not.includes('Prefer game on')
  })

  it('keeps its period rows readable on a dark shared card', async () => {
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <ScheduleDivisionScreen
          client={
            fakeClient({
              ...DIVISION,
              settings: { ...DIVISION.settings, windows: PERIODS }
            }).client
          }
          leagueId="lea_a"
          divisionId="sea_a"
        />
      </ScopedThemeProvider>
    )
    await settle(50)
    const [title] = datesRow(WEEK).querySelectorAll<HTMLElement>('[dir="auto"]')
    expect(title.textContent).equals('Dates')
    expect(getComputedStyle(title).color).equals('rgb(31, 36, 24)')
  })

  it('loads after a failure, and says when the division has left the league', async () => {
    await show(fakeClient(new Error('down')).client)
    expect(text()).includes('could not load')
    await press('Retry')
    await settle(50)
    expect(text()).includes('Times are local to each field.')
    await unmount()
    await show(fakeClient(null).client)
    expect(text()).includes('no longer part of the league')
  })

  it('fades the spinner, the reason it could not load and the division into each other', async () => {
    const { client } = fakeClient(DIVISION)
    const read = client.scheduleSetup.bind(client)
    let give: () => void = () => undefined
    let fail: () => void = () => undefined
    client.scheduleSetup = async (...asked) => {
      await new Promise<void>((resolve, reject) => {
        give = resolve
        fail = () => {
          reject(new Error('down'))
        }
      })
      return await read(...asked)
    }
    await show(client)
    const spinner = firstStanding('[aria-label="Loading the division"]')!
    expect(copyOf(spinner).opacity).equals(1)
    fail()
    await settle(20)
    const alert = firstStanding('[role="alert"]')!
    expect(copyOf(alert).opacity).lessThan(1)
    expect(copyOf(spinner).leaving).equals(true)
    await settle(400)
    await press('Retry')
    await settle(400)
    const again = firstStanding('[aria-label="Loading the division"]')!
    give()
    await settle(20)
    expect(copyOf(again).leaving).equals(true)
    const title = firstStanding('[role="heading"]')!
    expect(copyOf(title).opacity).lessThan(1)
    await settle(400)
    expect(again.isConnected).equals(false)
    expect(copyOf(title).opacity).equals(1)
  })

  it('says no more why it could not load once Retry has loaded it', async () => {
    await loadErrorGoesWithRetry(async () => {
      await show(fakeClient(new Error('down')).client)
    })
  })

  it('adds window periods with end dates, sets their hours, and removes one', async () => {
    const fake = fakeClient(DIVISION)
    await show(fake.client)
    const empty = 'No date windows. No games can be scheduled.'
    expect(text()).includes(empty)
    // Drawn as the Blackout dates step's empty line beneath it.
    const line = getComputedStyle(lineOf(empty))
    const blackouts = getComputedStyle(
      lineOf('No blackout days. Games may be played any day of the division.')
    )
    for (const property of ['fontFamily', 'fontSize', 'color'] as const)
      expect(line[property], property).equals(blackouts[property])
    await addDateWindow('2027-03-01', '2027-07-31')
    await settle(20)
    // Every day is on, all day, until its hours are set.
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-03-01', until: '2027-07-31', hours: ALL_DAY }
    ])
    expect(text()).not.includes(empty)
    expect(day('Saturday')).equals('12:00 AM to 12:00 AM')
    // A day turned off is saved after the idle.
    await toggleDay(WEEK, 'Saturday')
    await settle(1600)
    const open = ALL_DAY.filter(hours => hours.weekday !== 6)
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-03-01', until: '2027-07-31', hours: open }
    ])
    expect(notices.at(-1)).equals('Time windows saved.')
    // A window over another is refused, and splits nothing.
    await addDateWindow('2027-06-01', '2027-07-31')
    await settle(20)
    expect(text()).includes('Periods of game windows can’t overlap.')
    expect(fake.saves).length(2)
    await redate(WEEK, '2027-03-01', '2027-05-31')
    await addDateWindow('2027-06-01', '2027-07-31')
    await settle(20)
    expect(text()).not.includes('can’t overlap')
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-03-01', until: '2027-05-31', hours: open },
      { from: '2027-06-01', until: '2027-07-31', hours: ALL_DAY }
    ])
    await tapLabel('Remove Windows from Monday, March 1, 2027')
    await settle(20)
    expect(fake.saves.at(-1)?.windows.map(period => period.from)).deep.equals([
      '2027-06-01'
    ])
  })

  it('refuses a window added inside a dated one', async () => {
    const dated = [
      { from: '2027-03-01', until: '2027-05-31', hours: EVENINGS },
      PERIODS[1]
    ]
    const fake = fakeClient({
      ...DIVISION,
      settings: { ...DIVISION.settings, windows: dated }
    })
    await show(fake.client)
    await addDateWindow('2027-04-15', '2027-05-31')
    await settle(20)
    expect(text()).includes('Periods of game windows can’t overlap.')
    expect(fake.saves).deep.equals([])
    expect(notices).deep.equals([])
    expect(text()).includes('Mar 1 – May 31')
    expect(text()).includes('From Jun 1')
    expect(text()).not.includes('Apr 15')
  })

  it('moves a period’s end, and has no way to leave one without an end', async () => {
    const bounded = [
      { from: '2027-03-01', until: '2027-05-31', hours: EVENINGS },
      { from: '2027-06-01', until: '2027-07-31', hours: LATER }
    ]
    const fake = fakeClient({
      ...DIVISION,
      settings: { ...DIVISION.settings, windows: bounded }
    })
    await show(fake.client)
    expect(text()).includes('Mar 1 – May 31')
    expect(text()).includes('Jun 1 – Jul 31')
    await openDates(WEEK)
    // Its calendar opens on the window's own dates.
    expect(hasLabel('2027-03-01')).equals(true)
    expect(text().split('Mar 1, 2027 – May 31, 2027')).length(3)
    // A division's window always ends.
    expect(text()).not.includes('No end date')
    await chooseDateRange('2027-03-01', '2027-05-20')
    await settle(20)
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-03-01', until: '2027-05-20', hours: EVENINGS },
      bounded[1]
    ])
    expect(text()).includes('Mar 1 – May 20')
    expect(text()).includes('Mar 1, 2027 – May 20, 2027')
    expect(notices).deep.equals(['Time windows saved.'])
    // An end date on or after the next period's start is refused here.
    await redate(WEEK, '2027-03-01', '2027-06-01')
    await settle(20)
    expect(fake.saves).length(1)
    expect(text()).includes('Periods of game windows can’t overlap.')
    // The last period's calendar opens on its own first month.
    await openDates('Windows from Tuesday, June 1, 2027')
    expect(hasLabel('2027-06-01')).equals(true)
    await tapText('Cancel')
    expect(fake.saves).length(1)
  })

  it('moves a period’s start within its end, and names a date outside the division’s year with its year', async () => {
    const fake = fakeClient({
      ...DIVISION,
      settings: {
        ...DIVISION.settings,
        endsOn: '2028-01-31',
        windows: [
          PERIODS[0],
          { from: '2027-12-20', until: '2028-01-10', hours: LATER }
        ]
      }
    })
    await show(fake.client)
    expect(text()).includes('Dec 20 – Jan 10, 2028')
    expect(text()).includes('From Mar 1')
    await redate(WEEK, '2027-03-08', '2027-12-19')
    await settle(20)
    expect(
      fake.saves
        .at(-1)
        ?.windows.map(({ from, until, hours }) => [from, until, hours])
    ).deep.equals([
      ['2027-03-08', '2027-12-19', EVENINGS],
      ['2027-12-20', '2028-01-10', LATER]
    ])
    expect(notices).deep.equals(['Time windows saved.'])
    expect(text()).includes('Mar 8 – Dec 19')
  })

  it('adds a window to the division’s own last day', async () => {
    const fake = fakeClient({
      ...DIVISION,
      divisionDates: { startsOn: '2027-03-01', endsOn: '2027-08-31' },
      settings: {
        ...DIVISION.settings,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        windows: [{ from: '2027-03-01', until: '2027-05-31', hours: EVENINGS }]
      }
    })
    await show(fake.client)
    await addDateWindow('2027-06-15', '2027-08-31')
    await settle(20)
    expect(fake.saves.at(-1)?.windows.at(-1)).deep.includes({
      from: '2027-06-15',
      until: '2027-08-31'
    })
  })

  it('offers a copy from another division centred under the pill that adds a window', async () => {
    await show(fakeClient(TUESDAYS, { others: [PLAYOFFS_WITH_WINDOWS] }).client)
    const [pill, copy] = ['Add date window', 'Copy from another division'].map(
      label =>
        [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
          node => node.textContent === label
        )!
    )
    const row = copy.parentElement!
    expect(getComputedStyle(row).alignItems).equals('center')
    // Its row heads what follows the editor, whose last part is the pill.
    const group = row.parentElement!
    const editor = group.previousElementSibling!
    expect(group.firstElementChild).equals(row)
    expect(editor.lastElementChild!.contains(pill)).equals(true)
  })

  it('replaces a short window with a longer copy, bounded by the division’s own dates', async () => {
    const target = {
      ...DIVISION,
      divisionDates: { startsOn: '2027-03-01', endsOn: '2027-06-30' },
      settings: {
        ...DIVISION.settings,
        startsOn: '2027-04-01',
        endsOn: '2027-04-14',
        windows: [{ from: '2027-04-01', until: '2027-04-14', hours: EVENINGS }]
      }
    }
    const source = {
      ...DIVISION,
      id: 'sea_source',
      name: 'Demo Summer',
      settings: {
        ...DIVISION.settings,
        startsOn: '2027-04-01',
        endsOn: '2027-07-31',
        windows: [
          { from: '2027-04-01', until: '2027-05-31', hours: EVENINGS },
          { from: '2027-06-01', until: '2027-07-31', hours: LATER }
        ]
      }
    }
    const fake = fakeClient(target, { others: [source] })
    await show(fake.client)
    await tapText('Copy from another division')
    await tapLabel('Demo Summer')
    await tapLabel('Replace game windows')
    await settle(20)
    // Not cut at the window it replaces, only at the division's last day.
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-04-01', until: '2027-05-31', hours: EVENINGS },
      { from: '2027-06-01', until: '2027-06-30', hours: LATER }
    ])
  })

  it('copies the game windows of another of the league’s divisions, moved to this one', async () => {
    const empty = { ...DIVISION, id: 'sea_none', name: 'Demo Fall' }
    const spring = {
      ...DIVISION,
      settings: {
        ...DIVISION.settings,
        windows: [{ ...PERIODS[0], until: '2027-05-20' }, PERIODS[1]]
      }
    }
    const older = {
      ...DIVISION,
      id: 'sea_old',
      name: 'Demo Spring',
      year: 2026,
      settings: {
        ...DIVISION.settings,
        startsOn: '2026-03-01',
        endsOn: '2026-07-31',
        windows: [{ from: '2026-04-01', hours: EVENINGS }]
      }
    }
    const fake = fakeClient(PLAYOFFS, { others: [older, empty, spring] })
    await show(fake.client, 'sea_p')
    await tapText('Copy from another division')
    // Only the other divisions with windows, newest first.
    const sheet = text().slice(text().indexOf('Copy game windows from'))
    expect(sheet.indexOf('Demo Regular')).lessThan(sheet.indexOf('Demo Spring'))
    expect(sheet).includes('2027 · 2 periods')
    expect(sheet).includes('2026 · 1 period')
    expect(sheet).not.includes('Demo Fall')
    await tapLabel('Demo Regular')
    await settle(20)
    // The divisions start together, and the June period starts after the
    // playoffs end, so only the first is copied.
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-03-01', until: '2027-05-20', hours: EVENINGS }
    ])
    expect(fake.extras.at(-1)).deep.equals([])
    expect(notices).deep.equals(['Game windows copied from Demo Regular.'])
    expect(text()).includes('Mar 1 – May 20')
    // Over windows the division has, the copy asks first.
    await tapText('Copy from another division')
    await tapLabel('Demo Spring')
    expect(text()).includes('Replace this division’s game windows?')
    expect(text()).includes(
      'Demo Spring’s windows take the place of this division’s 1 period.'
    )
    await tapText('Cancel')
    expect(fake.saves).length(1)
    expect(text()).includes('Mar 1 – May 20')
    await tapText('Copy from another division')
    await tapLabel('Demo Spring')
    await tapLabel('Replace game windows')
    await settle(20)
    // A year apart, the April 1 period lands on April 1 here.
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-04-01', hours: EVENINGS }
    ])
    expect(text()).includes('From Apr 1')
  })

  it('asks to replace in the sheet the source was picked in, never in a second sheet', async () => {
    // iOS won't present a modal while another is leaving, so the question
    // takes the place of the list in the same, still-presented sheet.
    const playoffs = {
      ...PLAYOFFS,
      settings: { ...PLAYOFFS.settings, windows: [PERIODS[1]] }
    }
    const regular = {
      ...DIVISION,
      settings: { ...DIVISION.settings, windows: [PERIODS[0]] }
    }
    const fake = fakeClient(playoffs, { others: [regular] })
    await show(fake.client, 'sea_p')
    const sheets = (): Element[] => [
      ...document.querySelectorAll('[aria-label="Close"]')
    ]
    expect(sheets()).length(0)
    await tapText('Copy from another division')
    expect(sheets()).length(1)
    const sheet = sheets()[0]
    await tapLabel('Demo Regular')
    expect(text()).includes('Replace this division’s game windows?')
    // The old title fades out over the new one.
    await settle(300)
    expect(text()).not.includes('Copy game windows from')
    // The same sheet, never unmounted, and no other beside it.
    expect(sheets()).length(1)
    expect(sheets()[0]).equals(sheet)
    expect(sheet.isConnected).equals(true)
    expect(fake.saves).length(0)
    await tapLabel('Replace game windows')
    // It slides out before it goes.
    await settle(300)
    expect(sheets()).length(0)
    expect(fake.saves.at(-1)?.windows).deep.equals([
      { from: '2027-03-01', hours: EVENINGS }
    ])
    // Cancel at the question closes the sheet and keeps what was there.
    await tapText('Copy from another division')
    await tapLabel('Demo Regular')
    await tapText('Cancel')
    await settle(300)
    expect(sheets()).length(0)
    expect(fake.saves).length(1)
    // So does a tap on the screen behind it.
    await tapText('Copy from another division')
    await tapLabel('Demo Regular')
    await tapLabel('Close')
    await settle(300)
    expect(sheets()).length(0)
    expect(text()).not.includes('Replace this division’s game windows?')
    expect(fake.saves).length(1)
  })

  it('says when another division’s windows all fall after this one ends, and saves nothing', async () => {
    const late = {
      ...DIVISION,
      settings: { ...DIVISION.settings, windows: [PERIODS[1]] }
    }
    const fake = fakeClient(PLAYOFFS, { others: [late] })
    await show(fake.client, 'sea_p')
    await tapText('Copy from another division')
    await tapLabel('Demo Regular')
    await settle(20)
    expect(text()).includes(
      'Demo Regular’s windows all fall after this division ends.'
    )
    expect(fake.saves).deep.equals([])
    // With no other division's windows to copy, there is no button.
    await unmount()
    await show(fakeClient(PLAYOFFS, { others: [DIVISION] }).client, 'sea_p')
    expect(text()).not.includes('Copy from another division')
  })

  it('says times are local to each field, whatever zone the division holds, and saves no zone', async () => {
    for (const timezone of ['America/New_York', 'UTC']) {
      const fake = fakeClient({ ...DIVISION, timezone })
      await show(fake.client)
      expect(text(), timezone).includes('Times are local to each field.')
      for (const named of [
        'UTC',
        'Coordinated Universal Time',
        'Eastern Time',
        'Pacific Time',
        'time zone'
      ])
        expect(text(), timezone).not.includes(named)
      await addDateWindow('2027-03-01', '2027-07-31')
      await settle(20)
      await press('Add blackout dates')
      await chooseDateRange('2027-04-17', '2027-04-17')
      await settle(20)
      expect(fake.saves, timezone).length(2)
      for (const saved of fake.saves)
        expect(saved, timezone).not.have.property('timezone')
      expect(fake.extras, timezone).deep.equals([[], []])
      await unmount()
    }
  })

  it('saves timed division blackouts alongside the existing whole-day closures', async () => {
    const fake = fakeClient({
      ...DIVISION,
      settings: {
        ...DIVISION.settings,
        blackouts: ['2027-04-11'],
        timedBlackouts: [{ date: '2027-04-04', start: '09:00', end: '13:00' }]
      }
    })
    await show(fake.client)
    await press('Remove blackout Sunday, April 4, 2027, 9:00 AM – 1:00 PM')
    await settle(20)
    expect(fake.saves.at(-1)?.timedBlackouts).deep.equals([])
    expect(fake.saves.at(-1)?.blackouts).deep.equals(['2027-04-11'])
  })

  it('leaves the field priorities out of its saves, so one typed since it loaded stays', async () => {
    const fake = fakeClient({
      ...DIVISION,
      settings: { ...DIVISION.settings, fieldRanks: { fld_a: 5 } }
    })
    await show(fake.client)
    await press('Add blackout dates')
    await chooseDateRange('2027-04-02', '2027-04-05')
    await settle(20)
    expect(fake.saves).length(1)
    expect(fake.saves[0]).not.property('fieldRanks')
  })

  it('sets blackout days', async () => {
    const fake = fakeClient(DIVISION)
    await show(fake.client)
    // A range is added as its dates, and listed as one range.
    await press('Add blackout dates')
    await chooseDateRange('2027-04-02', '2027-04-05')
    await settle(20)
    expect(fake.saves.at(-1)?.blackouts).deep.equals([
      '2027-04-02',
      '2027-04-03',
      '2027-04-04',
      '2027-04-05'
    ])
    expect(text()).includes('Apr 2 – Apr 5 · 4 days')
    expect(notices).deep.equals(['Blackout days saved.'])
  })

  it('sends one windows save at a time, joining those asked meanwhile, and shows each change at once', async () => {
    const { client, saves } = heldClient(TUESDAYS)
    await show(client)
    await openDay('Saturday')
    await openDay('Sunday')
    await openDay('Monday')
    expect(saves).length(1)
    expect(saves[0].body.windows[0].hours).deep.equals([
      ...EVENINGS,
      evening(6)
    ])
    expect(day('Monday')).equals('5:00 PM to 9:00 PM')
    expect(text()).includes('Step 1: Date windows1')
    expect(weekProps(WEEK).saving).equals(true)
    expect(weekBusy(WEEK)).equals(true)
    await saves[0].answer()
    // The two asked meanwhile go as one save after it.
    expect(saves).length(2)
    expect(saves[1].body.windows[0].hours).deep.equals([
      evening(0),
      evening(1),
      ...EVENINGS,
      evening(6)
    ])
    await saves[1].answer()
    // Each answer's notice goes to the shell's toast, over the page: no line
    // of the screen's own moves the week while it is worked in.
    expect(notices).deep.equals(['Time windows saved.', 'Time windows saved.'])
    expect(text()).not.includes('Time windows saved.')
    expect(day('Sunday')).equals('5:00 PM to 9:00 PM')
    expect(weekProps(WEEK).saving).equals(false)
    expect(weekBusy(WEEK)).equals(false)
  })

  it('keeps a field ticked during a windows save, whichever answers last', async () => {
    const { client, saves } = heldClient(TUESDAYS)
    const loaded = client.scheduleSetup.bind(client)
    client.scheduleSetup = async id => ({
      ...(await loaded(id)),
      fields: FIELDS
    })
    await show(client)
    await openDay('Saturday')
    // A windows save sets no busy: the fields stay usable.
    expect(
      named('Example Park/Field 1').getAttribute('aria-disabled')
    ).not.equals('true')
    await tapLabel('Example Park/Field 1')
    // One write at a time, each built on the last one's answer.
    expect(saves).length(1)
    await saves[0].answer()
    expect(saves[1].body.fieldIds).deep.equals(['fld_one'])
    expect(saves[1].body.windows).deep.equals(saves[0].body.windows)
    await saves[1].answer()
    expect(notices).deep.equals(['Time windows saved.', 'Fields saved.'])
    expect(day('Saturday')).equals('5:00 PM to 9:00 PM')
    expect(named('Example Park/Field 1').getAttribute('aria-checked')).equals(
      'true'
    )
  })

  it('still sends a windows save waiting when the screen closes', async () => {
    const { client, saves } = heldClient(TUESDAYS)
    await show(client)
    await openDay('Saturday')
    await openDay('Sunday')
    // The screen's own effect cleanup runs: it is no longer active.
    await unmount()
    await saves[0].answer()
    expect(saves).length(2)
    expect(saves[1].body.windows[0].hours).deep.equals([
      evening(0),
      ...EVENINGS,
      evening(6)
    ])
    await saves[1].answer()
    expect(saves).length(2)
  })

  it('asks a copy from another division through the windows’ queue, over a change still waiting, and remounts the editor', async () => {
    const summer: SetupDivision = {
      ...DIVISION,
      id: 'sea_summer',
      name: 'Demo Summer',
      settings: {
        ...DIVISION.settings,
        windows: [{ from: '2027-03-01', until: '2027-07-31', hours: LATER }]
      }
    }
    const { client, saves } = heldClient(TUESDAYS, [summer])
    await show(client)
    const copy = async (): Promise<void> => {
      await tapText('Copy from another division')
      await tapLabel('Demo Summer')
      await tapLabel('Replace game windows')
    }
    await openDay('Saturday')
    await openDay('Sunday')
    const dates = datesRow(WEEK)
    await copy()
    // The copy takes the place of the change still waiting, shown at once
    // in an editor drawn anew.
    expect(saves).length(1)
    expect(dates.isConnected).equals(false)
    expect(day('Tuesday')).equals('6:00 PM to 9:00 PM')
    expect(day('Sunday')).equals('Closed')
    await saves[0].answer()
    expect(saves[1].body.windows).deep.equals(summer.settings.windows)
    // Refused, it leaves the windows as last saved, with its error.
    await saves[1].answer(new Error('Copy refused'))
    // The failure stays on the page, and no notice goes with it.
    expect(text()).includes('Copy refused')
    expect(notices).deep.equals(['Time windows saved.'])
    expect(day('Saturday')).equals('5:00 PM to 9:00 PM')
    expect(day('Tuesday')).equals('5:30 PM to 9:00 PM')
    expect(weekProps(WEEK).saving).equals(false)
    await copy()
    await saves[2].answer()
    expect(notices.at(-1)).equals('Game windows copied from Demo Summer.')
    expect(day('Tuesday')).equals('6:00 PM to 9:00 PM')
    expect(day('Saturday')).equals('Closed')
  })

  it('brings a copy’s windows in new cards as the old leave, the sheet keeping its words as it goes', async () => {
    const summer: SetupDivision = {
      ...DIVISION,
      id: 'sea_summer',
      name: 'Demo Summer',
      settings: {
        ...DIVISION.settings,
        windows: [{ from: '2027-03-01', until: '2027-07-31', hours: LATER }]
      }
    }
    const undo = [preferMotion(false), layOutEach(() => 60)]
    try {
      const { client, saves } = heldClient(TUESDAYS, [summer])
      await show(client)
      const live = (): HTMLElement => {
        const remove = [
          ...document.querySelectorAll(`[aria-label="Remove ${WEEK}"]`)
        ].find(node => node.closest('[aria-hidden="true"]') == null)!
        const pill = find('Add date window')!
        let editor = remove.parentElement!
        while (!editor.contains(pill)) editor = editor.parentElement!
        return boxIn(editor, remove)
      }
      const old = live()
      await tapText('Copy from another division')
      await tapLabel('Demo Summer')
      const replace = find('Replace game windows')!
      await act(async () => {
        replace.click()
      })
      expect(visibleOf(ChoiceSheet)).deep.equals([false])
      expect(text()).includes('Replace this division’s game windows?')
      await act(async () => {
        replace.click()
      })
      expect(saves).length(1)
      const copied = live()
      expect(copied).not.equals(old)
      expect(old.getAttribute('aria-hidden')).equals('true')
      await settle(400)
      expect(old.isConnected).equals(false)
      // Refused, the windows come back in cards of their own.
      await saves[0].answer(new Error('Copy refused'))
      expect(live()).not.equals(copied)
      await settle(400)
      expect(copied.isConnected).equals(false)
      expect(day('Tuesday')).equals('5:30 PM to 9:00 PM')
    } finally {
      await unmount()
      for (const one of undo.reverse()) one()
    }
  })

  it('spaces its sections evenly, and brings and takes a refused save’s error', async () => {
    const { client, saves } = heldClient({
      ...TUESDAYS,
      settings: { ...TUESDAYS.settings, blackouts: ['2027-04-04'] }
    })
    await show(client)
    const page = stackAround(find('Add blackout dates')!)
    expect(getComputedStyle(page).paddingBottom).equals('96px')
    for (const section of page.children)
      expect(section.innerHTML).not.equals('')
    const remove = async (failure?: Error): Promise<void> => {
      await press('Remove blackout Sunday, April 4, 2027')
      await saves.at(-1)!.answer(failure)
    }
    await errorComesAndGoes(
      'Save refused',
      async () => {
        await show(client)
      },
      async () => {
        await remove(new Error('Save refused'))
      },
      async () => {
        await remove()
      }
    )
  })

  it('keeps the look of its date controls while a blackout save is out, their presses doing nothing', async () => {
    const { client, saves } = heldClient({
      ...TUESDAYS,
      settings: { ...TUESDAYS.settings, blackouts: ['2027-04-04'] }
    })
    await show(client)
    const controls = (): HTMLElement[] => [
      find(`Remove ${WEEK}`)!,
      datesRow(WEEK),
      find('Add date window')!,
      find('Add blackout dates')!
    ]
    const before = controls()
    await press('Remove blackout Sunday, April 4, 2027')
    expect(saves).length(1)
    expect(controls()).deep.equals(before)
    for (const control of before) {
      expect(control.getAttribute('aria-disabled')).equals('true')
      expect(['', '1']).includes(getComputedStyle(control).opacity)
      await act(async () => {
        control.click()
      })
    }
    expect(saves).length(1)
    expect(hasLabel('Use this range')).equals(false)
    await saves[0].answer()
    expect(controls()).deep.equals(before)
    expect(before[0].getAttribute('aria-disabled')).not.equals('true')
  })

  it('drops a time still being typed when a copy replaces the windows, then and on leaving', async () => {
    const undo = onPhone()
    const focus = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'focus'
    )!
    try {
      // A phone's sheet takes no focus, as the browser's does once it is up.
      HTMLElement.prototype.focus = function (this: HTMLElement, options) {
        const inSheet =
          this.closest('[aria-modal]') ?? this.querySelector('[aria-modal]')
        if (inSheet == null)
          (focus.value as typeof this.focus).call(this, options)
      }
      const summer: SetupDivision = {
        ...DIVISION,
        id: 'sea_summer',
        name: 'Demo Summer',
        settings: {
          ...DIVISION.settings,
          windows: [{ from: '2027-03-01', until: '2027-07-31', hours: LATER }]
        }
      }
      const { client, saves } = heldClient(TUESDAYS, [summer])
      await show(client)
      // A phone's order: the press on Copy leaves the typed field focused.
      await typeTime(WEEK, 'Tuesday', 'ends', '10pm')
      await tapText('Copy from another division')
      await tapLabel('Demo Summer')
      await tapLabel('Replace game windows')
      expect(day('Tuesday')).equals('6:00 PM to 9:00 PM')
      expect(saves.map(save => save.body.windows)).deep.equals([
        summer.settings.windows
      ])
      await saves[0].answer()
      expect(notices).deep.equals(['Game windows copied from Demo Summer.'])
      await unmount()
      await settle(0)
      expect(saves).length(1)
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'focus', focus)
      undo()
    }
  })

  it('passes the week the screen’s scroll', async () => {
    await show(fakeClient(TUESDAYS).client)
    expect(await keyboardScrolls(WEEK)).deep.equals([
      [
        document.querySelector(`input[aria-label="${WEEK}: Monday starts"]`),
        16,
        true
      ]
    ])
  })

  it('saves the week’s burst pending as the screen goes, typed or toggled', async () => {
    const fake = fakeClient(TUESDAYS)
    // A typed time, its field still focused.
    await show(fake.client)
    await typeTime(WEEK, 'Tuesday', 'ends', '10pm')
    await unmount()
    await settle(0)
    expect(fake.saves.map(save => save.windows[0].hours)).deep.equals([
      [{ weekday: 2, start: '17:30', end: '22:00' }]
    ])
    // A day turned off, within the idle.
    await show(fake.client)
    await toggleDay(WEEK, 'Tuesday')
    await unmount()
    await settle(0)
    expect(fake.saves).length(2)
    expect(fake.saves[1].windows[0].hours).deep.equals([])
  })

  it('drops a burst in a window removed while its field has the focus', async () => {
    const fake = fakeClient(TUESDAYS)
    await show(fake.client)
    await typeTime(WEEK, 'Tuesday', 'ends', '10pm')
    await tapLabel('Remove Windows from Monday, March 1, 2027')
    await settle(20)
    expect(fake.saves.map(save => save.windows)).deep.equals([[]])
  })
})

/** Two fields of the league's, one of the division's size and one larger. */
const FIELDS: SetupField[] = [
  {
    id: 'fld_one',
    name: 'Field 1',
    venueId: 'ven_demo',
    venueName: 'Example Park',
    byVenue: false,
    sizes: ['50/70'],
    startsOn: null,
    endsOn: null,
    deleted: false,
    ours: true,
    ownerNames: []
  },
  {
    id: 'fld_two',
    name: 'Field 2',
    venueId: 'ven_demo',
    venueName: 'Example Park',
    byVenue: false,
    sizes: ['60/90'],
    startsOn: null,
    endsOn: null,
    deleted: false,
    ours: true,
    ownerNames: []
  }
]

/** A practice field with no size, which the division's list leaves out. */
const PRACTICE_AREA: SetupField = {
  ...FIELDS[0],
  id: 'fld_practice',
  name: 'Practice area',
  sizes: []
}

/**
 * The field another venue was made with, its only one: no size, so the
 * division's list leaves it out too, and named by its venue alone.
 */
const MAIN: SetupField = {
  ...FIELDS[0],
  id: 'fld_main',
  name: MAIN_FIELD,
  venueId: 'ven_lot',
  venueName: 'Bayside Lot',
  byVenue: true,
  sizes: [],
  ours: false
}

/**
 * The division's practice settings, with `windows` practice date windows, each
 * of 60 minutes and with `shareTeams` other teams to a practice slot.
 */
const practices = (windows: number, shareTeams = 0): PracticeSettings => ({
  fieldIds: [],
  blocks: Array.from({ length: windows }, (_, index) => ({
    from: `2027-0${3 + index}-01`,
    until: `2027-0${3 + index}-28`,
    hours: EVENINGS,
    weekdayPractices: 1,
    weekendPractices: 0,
    practiceMinutes: 60,
    sameSlot: false,
    shareTeams
  })),
  blackouts: [],
  timedBlackouts: [],
  teamPreferences: {}
})

/** What the practices row reads for `practices`: a line for each window. */
const practiceLines = (windows: number, slot = ''): string =>
  [
    `Schedule practices, ${windows} date window${windows === 1 ? '' : 's'}`,
    ...['Mar 1 – Mar 28', 'Apr 1 – Apr 28', 'May 1 – May 28', 'Jun 1 – Jun 28']
      .slice(0, windows)
      .map(dates => `${dates}: 60 minutes${slot}`)
  ].join('\n')

/** One practice settings read the screen asked, answered when the test says. */
interface HeldRead {
  answer: (settings: PracticeSettings | Error) => Promise<void>
}

/**
 * A client whose division loads at once with the fields given, and whose
 * practice settings hold what was last saved. Reads answer at once unless
 * `holdReads` is set, and each practice save waits for the test.
 */
function practicesClient(
  windows: number,
  fields: SetupField[] = []
): {
  client: TeamStationClient
  stored: PracticeSettings
  reads: number
  holdReads: boolean
  failReads: boolean
  held: HeldRead[]
  saves: Array<Held<PracticeSettings>>
} {
  const { client } = fakeClient(DIVISION)
  const loaded = client.scheduleSetup.bind(client)
  client.scheduleSetup = async id => ({ ...(await loaded(id)), fields })
  const record = {
    client,
    stored: practices(windows),
    reads: 0,
    holdReads: false,
    failReads: false,
    held: [] as HeldRead[],
    saves: [] as Array<Held<PracticeSettings>>
  }
  client.practiceSettings = async () => {
    record.reads++
    const settings = record.holdReads
      ? await new Promise<PracticeSettings>((resolve, reject) => {
          record.held.push({
            answer: async answer => {
              await act(async () => {
                if (answer instanceof Error) reject(answer)
                else resolve(answer)
              })
              await settle(0)
            }
          })
        })
      : record.stored
    if (record.failReads) throw new Error('down')
    return { ...settings, selectedFields: [] }
  }
  client.savePracticeSettings = async (_divisionId, settings) =>
    await new Promise((resolve, reject) => {
      record.saves.push({
        body: settings,
        answer: async failure => {
          await act(async () => {
            if (failure != null) reject(failure)
            else {
              record.stored = settings
              resolve(settings)
            }
          })
          await settle(0)
        }
      })
    })
  return record
}

/** Shows or covers the screen, as a screen pushed over it and popped does. */
let setShown: (shown: boolean) => void = () => undefined

function Revealing({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const [shown, set] = React.useState(true)
  setShown = set
  return <SceneShownProvider value={shown}>{children}</SceneShownProvider>
}

/** Schedule Practices pushed over the screen. */
const cover = async (): Promise<void> => {
  await act(async () => {
    setShown(false)
  })
}

/** Schedule Practices popped, the screen shown again. */
const uncover = async (): Promise<void> => {
  await act(async () => {
    setShown(true)
  })
  await settle(0)
}

/** The screen as the app opens it, with its way to Schedule Practices. */
const showSteps = async (
  client: TeamStationClient,
  onOpenPractices: () => void = () => undefined,
  dark = false
): Promise<void> => {
  const screen = (
    <Revealing>
      <ScheduleDivisionScreen
        client={client}
        leagueId="lea_a"
        divisionId="sea_a"
        onOpenPractices={onOpenPractices}
      />
    </Revealing>
  )
  await mount(
    dark ? (
      <ScopedThemeProvider theme={tsDark}>{screen}</ScopedThemeProvider>
    ) : (
      screen
    )
  )
  await settle(50)
}

/** The step headers, top to bottom. */
const steps = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')]
    .map(node => node.textContent ?? '')
    .filter(words => /^Step \d+: /.test(words))

/** Step 4's row's accessible name: its title, then what it says if anything. */
const practicesRow = (): string | null | undefined =>
  find('Schedule practices')?.getAttribute('aria-label')

/** The colour of the text reading `words` inside `control`. */
const colourIn = (control: Element, words: string): string =>
  getComputedStyle(
    [...control.querySelectorAll<HTMLElement>('*')].find(
      node => node.childElementCount === 0 && node.textContent === words
    )!
  ).color

/** The control named `name`. */
const named = (name: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!

/**
 * Whether a hairline divider sits between each two of the rows named, which
 * share one card: a theme scope around the rows inside the card would leave
 * the card one child, and no divider.
 */
const divided = (names: string[]): boolean => {
  const rows = names.map(named)
  let card = rows[0].parentElement!
  while (!rows.every(row => card.contains(row))) card = card.parentElement!
  const inCard = rows.map(row => {
    let child = row
    while (child.parentElement !== card) child = child.parentElement!
    return child
  })
  return inCard.slice(1).every((row, index) => {
    const between = row.previousElementSibling as HTMLElement | null
    return (
      between?.previousElementSibling === inCard[index] &&
      between.childElementCount === 0 &&
      getComputedStyle(between).height === '1px'
    )
  })
}

describe('a division’s steps', () => {
  afterEach(unmount)

  it('numbers its four steps in order, and opens the division’s practices from the last', async () => {
    let opened = 0
    await showSteps(practicesClient(1).client, () => {
      opened++
    })
    expect(steps()).deep.equals([
      'Step 1: Date windows',
      'Step 2: Blackout dates',
      'Step 3: Select fields to use',
      'Step 4: Schedule practices'
    ])
    // The size is chosen on the Auto-Scheduler's table, and no team only
    // plays exhibition games.
    expect(document.querySelector('[role="radio"]')).equals(null)
    expect(text()).not.matches(/exhibition/i)
    expect(find('Practices')).equals(undefined)
    await press('Schedule practices')
    expect(opened).equals(1)
  })

  it('has no practices step, and reads no practices, with no way to them', async () => {
    const record = practicesClient(1)
    await show(record.client)
    expect(steps()).deep.equals([
      'Step 1: Date windows',
      'Step 2: Blackout dates',
      'Step 3: Select fields to use'
    ])
    expect(find('Schedule practices')).equals(undefined)
    expect(record.reads).equals(0)
  })

  it('adds a field with a pill under an empty list, and with the header’s action over a list', async () => {
    await show(practicesClient(0, [PRACTICE_AREA, MAIN]).client)
    // The practice area and the sizeless Main field draw no row, so the list
    // has none.
    expect(text()).not.includes('Practice area')
    expect(text()).not.includes('Bayside Lot')
    expect(text()).not.includes(MAIN_FIELD)
    const adds = document.querySelectorAll(
      '[aria-label="Add a field from the registry"]'
    )
    expect(adds).length(1)
    expect(adds[0].textContent).equals('Add Field')
    // The pill sits directly under the header, with no empty card between
    // it and what follows, the page's end.
    const header = headerRowOf('Step 3: Select fields to use')
    expect(header.querySelector('[role="button"]')).equals(null)
    const section = boxIn(stackAround(header), header)
    expect(section.nextElementSibling!.contains(adds[0])).equals(true)
    expect(section.nextElementSibling!.nextElementSibling).equals(null)
    await unmount()
    await show(practicesClient(0, [...FIELDS, PRACTICE_AREA]).client)
    const action = document.querySelectorAll(
      '[aria-label="Add a field from the registry"]'
    )
    expect(action).length(1)
    expect(action[0].textContent).equals('Add field')
    expect(
      headerRowOf('Step 3: Select fields to use').contains(action[0])
    ).equals(true)
    expect(text()).not.includes('Add Field')
  })

  it('names a venue’s only Main field by the venue alone, in its row and its removes', async () => {
    const record = fakeClient({
      ...DIVISION,
      settings: { ...DIVISION.settings, fieldIds: ['fld_one', 'fld_main'] }
    })
    const loaded = record.client.scheduleSetup.bind(record.client)
    record.client.scheduleSetup = async id => ({
      ...(await loaded(id)),
      addedFieldIds: ['fld_main'],
      // Given a size the division does not use, so it stays chosen, unavailable.
      fields: [FIELDS[0], { ...MAIN, sizes: ['60/90'] }]
    })
    await show(record.client)
    expect(named('Bayside Lot').getAttribute('aria-disabled')).equals('true')
    expect(hasLabel('Remove unavailable selection Bayside Lot')).equals(true)
    expect(hasLabel('Remove Bayside Lot from the list')).equals(true)
    expect(text()).not.includes(MAIN_FIELD)
    // A field beside others at its venue names both.
    expect(named('Example Park/Field 1').getAttribute('aria-checked')).equals(
      'true'
    )
  })

  it('unchecks a chosen field in the card', async () => {
    const record = fakeClient({
      ...DIVISION,
      settings: { ...DIVISION.settings, fieldIds: ['fld_one'] }
    })
    const loaded = record.client.scheduleSetup.bind(record.client)
    record.client.scheduleSetup = async id => ({
      ...(await loaded(id)),
      fields: FIELDS
    })
    await show(record.client)
    expect(named('Example Park/Field 1').getAttribute('aria-checked')).equals(
      'true'
    )
    await tapLabel('Example Park/Field 1')
    await settle(20)
    expect(record.saves.map(save => save.fieldIds)).deep.equals([[]])
    expect(notices).deep.equals(['Fields saved.'])
  })

  it('counts the division’s practice date windows in Step 4’s row', async () => {
    const counted: Array<string | null | undefined> = []
    for (const windows of [0, 1, 3]) {
      await showSteps(practicesClient(windows).client)
      counted.push(practicesRow())
      await unmount()
    }
    expect(counted).deep.equals([
      'Schedule practices, No date windows yet',
      practiceLines(1),
      practiceLines(3)
    ])
  })

  it('says each window’s practice length in Step 4’s row, and how many teams a slot holds in one whose teams share', async () => {
    const record = practicesClient(2)
    const [first, second] = practices(2, 1).blocks
    record.stored = {
      ...record.stored,
      blocks: [first, { ...second, practiceMinutes: 120, shareTeams: 0 }]
    }
    await showSteps(record.client)
    const words = [
      '2 date windows',
      'Mar 1 – Mar 28: 60 minutes, 2 teams per slot',
      'Apr 1 – Apr 28: 120 minutes'
    ].join('\n')
    expect(practicesRow()).equals(`Schedule practices, ${words}`)
    expect(find('Schedule practices')!.textContent).includes(words)
  })

  it('shows Step 4’s title alone while its read is out and after it fails, and reads again on each reveal', async () => {
    const record = practicesClient(1)
    record.holdReads = true
    await showSteps(record.client)
    expect(record.reads).equals(1)
    expect(practicesRow()).equals('Schedule practices')
    await record.held[0].answer(practices(1))
    expect(practicesRow()).equals(practiceLines(1))
    // A read that fails.
    record.holdReads = false
    record.failReads = true
    await cover()
    await uncover()
    expect(record.reads).equals(2)
    expect(practicesRow()).equals('Schedule practices')
    // A reveal reads again.
    record.failReads = false
    record.stored = practices(3)
    await cover()
    await uncover()
    expect(record.reads).equals(3)
    expect(practicesRow()).equals(practiceLines(3))
  })

  it('keeps the newer read’s count over an older one that answers after it, and changes nothing once gone', async () => {
    const record = practicesClient(1)
    record.holdReads = true
    await showSteps(record.client)
    await cover()
    await uncover()
    expect(record.held).length(2)
    await record.held[1].answer(practices(3))
    expect(practicesRow()).equals(practiceLines(3))
    await record.held[0].answer(practices(1))
    expect(practicesRow()).equals(practiceLines(3))
    // A read out as the screen goes answers into nothing.
    await cover()
    await uncover()
    await unmount()
    await record.held[2].answer(practices(2))
    expect(text()).equals('')
  })

  it('counts from the answer of a practice save still on its way, without reading again', async () => {
    const record = practicesClient(0)
    await showSteps(record.client)
    expect(practicesRow()).equals('Schedule practices, No date windows yet')
    // Schedule Practices pops with its save still out.
    await cover()
    const saving = savePracticeDraft(record.client, 'sea_a', practices(2, 1))
    await uncover()
    expect(record.reads).equals(1)
    expect(practicesRow()).equals('Schedule practices')
    await record.saves[0].answer()
    await saving
    expect(record.reads).equals(1)
    expect(practicesRow()).equals(practiceLines(2, ', 2 teams per slot'))
  })

  it('reads nothing for a screen left while a practice save was on its way', async () => {
    const record = practicesClient(1)
    await showSteps(record.client)
    await cover()
    const saving = savePracticeDraft(record.client, 'sea_a', practices(2))
    saving.catch(() => undefined)
    await uncover()
    await unmount()
    await record.saves[0].answer(
      new Error('Practice settings could not be saved')
    )
    expect(record.reads).equals(1)
    // The failure is still there for the next reader.
    let thrown: unknown
    await waitForPracticeSettings(record.client, ['sea_a']).catch(
      (failure: unknown) => {
        thrown = failure
      }
    )
    expect((thrown as Error).message).equals(
      'Practice settings could not be saved'
    )
  })

  it('shows the stored count after a practice save fails, and leaves the failure for the next reader', async () => {
    const record = practicesClient(1)
    await showSteps(record.client)
    await cover()
    const saving = savePracticeDraft(record.client, 'sea_a', practices(4))
    saving.catch(() => undefined)
    await uncover()
    await record.saves[0].answer(
      new Error('Practice settings could not be saved')
    )
    expect(record.reads).equals(2)
    expect(practicesRow()).equals(practiceLines(1))
    let thrown: unknown
    await waitForPracticeSettings(record.client, ['sea_a']).catch(
      (failure: unknown) => {
        thrown = failure
      }
    )
    expect((thrown as Error).message).equals(
      'Practice settings could not be saved'
    )
  })

  it('keeps its field and practices rows readable on a dark shared card', async () => {
    await showSteps(practicesClient(1, FIELDS).client, undefined, true)
    const readable = 'rgb(31, 36, 24)'
    expect(
      colourIn(named('Example Park/Field 1'), 'Example Park/Field 1')
    ).equals(readable)
    expect(colourIn(find('Schedule practices')!, 'Schedule practices')).equals(
      readable
    )
  })

  it('draws a divider between each two rows of the field card', async () => {
    await showSteps(practicesClient(1, FIELDS).client)
    expect(divided(['Example Park/Field 1', 'Example Park/Field 2'])).equals(
      true
    )
  })

  it('shrinks a removed field’s row out as it was, the rows and the step below moving with it, and grows an added one in', async () => {
    const undo = [preferMotion(false), layOutEach(() => 60)]
    try {
      const record = practicesClient(0, FIELDS)
      const loaded = record.client.scheduleSetup.bind(record.client)
      let fields = [FIELDS[0], { ...FIELDS[0], ...MAIN, sizes: ['50/70'] }]
      record.client.scheduleSetup = async id => ({
        ...(await loaded(id)),
        addedFieldIds: ['fld_main'],
        fields: fields as SetupField[]
      })
      record.client.saveScheduleSetup = async () => {
        fields = [FIELDS[0]]
        return await record.client.scheduleSetup('lea_a')
      }
      await showSteps(record.client)
      const row = named('Bayside Lot')
      const card = named('Example Park/Field 1').parentElement!
      await tapLabel('Remove Bayside Lot from the list')
      await settle(60)
      // Still drawn, shorter each frame, and out of a reader's way.
      expect(row.isConnected).equals(true)
      let box: HTMLElement = row
      while (box.getAttribute('aria-hidden') !== 'true')
        box = box.parentElement!
      expect(parseFloat(box.style.height)).within(0, 59.9)
      expect(card.isConnected).equals(true)
      await settle(400)
      expect(row.isConnected).equals(false)
      expect(named('Example Park/Field 1')).not.equals(null)
    } finally {
      for (const one of undo.reverse()) one()
    }
  })
})
