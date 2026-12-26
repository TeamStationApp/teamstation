import React, { useState } from 'react'
import { AppRegistry } from 'react-native'

import {
  DateRangeRow,
  type StoredDateRange
} from '../../src/app/components/DateRangeRow'
import { ListCard } from '../../src/app/components/ListCard'
import { Screen } from '../../src/app/components/Screen'
import { SectionHeader } from '../../src/app/components/SectionHeader'
import { DivisionPracticesScreen } from '../../src/app/screens/DivisionPracticesScreen'
import { FieldScreen } from '../../src/app/screens/FieldScreen'
import { LeagueFieldTimesScreen } from '../../src/app/screens/LeagueFieldTimesScreen'
import { ScheduleDivisionScreen } from '../../src/app/screens/ScheduleDivisionScreen'
import { VenueScreen } from '../../src/app/screens/VenueScreen'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import type {
  LeagueFieldHoursCopy,
  TeamStationClient
} from '../../src/common/api'
import type {
  ScheduleSettings,
  ScheduleSetup,
  SetupDivision
} from '../../src/common/divisionScheduling'
import type { LeagueTimes } from '../../src/common/leagueTimesSummary'
import type { PracticeSettings } from '../../src/common/practiceSettings'
import type { VenueDetail, VenueField } from '../../src/common/venues'
import type { WindowPeriod } from '../../src/common/windowPeriods'

/**
 * The page `dateEditorRows.ts` checks: the five screens that edit date windows
 * and blackout dates, each over a client that holds one invented record,
 * chosen by the page's query (`?screen=venue`). A save answers after
 * `ANSWER_MS`; with `window.refuseNext = true` the next one waits instead for
 * `window.refuse()`, which refuses it. `?screen=rows` is a Dates row with a
 * calendar of its own under a count, as the settings pages draw them, and
 * `&end` ends the page where the app does (`bundle.mjs`).
 */
const ANSWER_MS = 400

declare global {
  interface Window {
    refuseNext?: boolean
    refuse: () => void
    setCount: (count: string) => void
  }
}

// Every calendar opens on March 2027, whatever the day the job runs on.
const RealDate = Date
const shift = RealDate.UTC(2027, 2, 1, 17) - RealDate.now()
class ShiftedDate extends RealDate {
  constructor(...given: unknown[]) {
    super(
      ...((given.length === 0
        ? [RealDate.now() + shift]
        : given) as unknown as [number])
    )
  }

  static now(): number {
    return RealDate.now() + shift
  }
}
window.Date = ShiftedDate as DateConstructor

/** A save's answer once it has been out for a while, or its refusal. */
async function answered<T>(make: () => T): Promise<T> {
  if (window.refuseNext === true) {
    window.refuseNext = false
    await new Promise<void>(resolve => {
      window.refuse = resolve
    })
    throw new Error('That could not be saved. Try again.')
  }
  await new Promise(resolve => setTimeout(resolve, ANSWER_MS))
  return structuredClone(make())
}

const EVENINGS = [2, 4].map(weekday => ({
  weekday,
  start: '17:30',
  end: '21:00'
}))
const SATURDAYS = [{ weekday: 6, start: '08:00', end: '18:00' }]

/** Two windows with a week between them. */
const WINDOWS: WindowPeriod[] = [
  { from: '2027-03-01', until: '2027-03-06', hours: EVENINGS },
  { from: '2027-03-15', until: '2027-03-20', hours: SATURDAYS }
]
/** Two ranges with two days between them. */
const BLACKOUTS = ['2027-03-08', '2027-03-09', '2027-03-12', '2027-03-13']

function divisionClient(): Partial<TeamStationClient> {
  const settings: ScheduleSettings = {
    fieldSize: '50/70',
    gameMinutes: 90,
    bufferMinutes: 10,
    regularGames: 4,
    exhibitionGames: 1,
    doubleheaders: 'ifNecessary',
    startsOn: '2027-03-01',
    endsOn: '2027-07-31',
    blackouts: BLACKOUTS,
    timedBlackouts: [],
    windows: WINDOWS
  }
  const division: SetupDivision = {
    id: 'division',
    name: 'Demo Regular',
    year: 2027,
    timezone: 'America/New_York',
    participants: 2,
    exhibitionTeams: 0,
    teams: [
      { id: 'hawks', name: 'Demo Hawks', exhibition: false },
      { id: 'owls', name: 'Demo Owls', exhibition: false }
    ],
    saved: true,
    settings
  }
  const other: SetupDivision = {
    ...division,
    id: 'other',
    name: 'Demo Playoffs',
    settings: {
      ...settings,
      windows: [
        { from: '2027-03-01', until: '2027-03-10', hours: SATURDAYS },
        { from: '2027-03-22', until: '2027-03-31', hours: EVENINGS }
      ]
    }
  }
  const setup: ScheduleSetup = {
    leagueId: 'league',
    divisionIds: ['division'],
    fieldIds: [],
    addedFieldIds: [],
    divisions: [division, other],
    fields: []
  }
  return {
    scheduleSetup: async () => setup,
    saveScheduleSettings: async (divisionId, next) =>
      await answered(() => ({ divisionId, saved: true, settings: next }))
  }
}

function practicesClient(): Partial<TeamStationClient> {
  const settings: PracticeSettings = {
    fieldIds: [],
    practiceMinutes: 90,
    sameSlot: true,
    shareTeams: 0,
    blocks: WINDOWS.map(({ from, until, hours }) => ({
      from,
      until: until!,
      hours,
      weekdayPractices: 1,
      weekendPractices: 0
    })),
    blackouts: BLACKOUTS,
    timedBlackouts: []
  }
  return {
    ...divisionClient(),
    practiceSettings: async () => ({ ...settings, selectedFields: [] }),
    savePracticeSettings: async (_divisionId, next) =>
      await answered(() => next)
  }
}

const FIELD: VenueField = {
  id: 'field',
  name: 'Field 1',
  sizes: ['50/70'],
  pin: null,
  startsOn: null,
  endsOn: null,
  windows: WINDOWS,
  hours: null,
  blackouts: BLACKOUTS,
  timedBlackouts: [],
  photoUrl: null,
  photoLargeUrl: null
}

function venueClient(windows: WindowPeriod[]): Partial<TeamStationClient> {
  let venue: VenueDetail = {
    id: 'venue',
    placeId: 'example-park',
    name: 'Example Park',
    address: '',
    timezone: 'America/New_York',
    sizeSwitchMinutes: 0,
    defaultWindows: windows,
    defaultHours: [],
    defaultBlackouts: BLACKOUTS,
    defaultTimedBlackouts: [],
    photoUrl: null,
    photoLargeUrl: null,
    owners: [
      { claimId: 'claim', leagueId: 'league', name: 'Demo League North' }
    ] as VenueDetail['owners'],
    claims: [],
    fields: [FIELD],
    rights: {
      canEdit: true,
      owns: true,
      claimLeagues: [],
      canClaim: false,
      canRequest: false,
      claimBlocked: null,
      leaveClaimIds: [],
      canRemoveOwners: false,
      decidableClaimIds: []
    },
    map: { latitude: 40, longitude: -75, googleMapsApiKey: undefined },
    uses: []
  }
  return {
    venue: async () => venue,
    updateVenue: async (_venueId, change) =>
      await answered(() => {
        venue = { ...venue, ...change }
        return venue
      }),
    updateField: async (_venueId, fieldId, change) =>
      await answered(() => {
        venue = {
          ...venue,
          fields: venue.fields.map(field =>
            field.id === fieldId ? { ...field, ...change } : field
          )
        }
        return venue
      }),
    leagueTimes: async () => leagueTimes([])
  }
}

const leagueTimes = (leagues: LeagueTimes['leagues']): LeagueTimes => ({
  fieldName: 'Field 1',
  venueName: 'Example Park',
  byVenue: false,
  fieldWindows: WINDOWS,
  leagues,
  viewerLeagues: []
})

function leagueClient(): Partial<TeamStationClient> {
  const copy: LeagueFieldHoursCopy = {
    fieldId: 'field',
    windows: WINDOWS,
    blackouts: BLACKOUTS,
    timedBlackouts: [],
    stored: true,
    usesFieldTimes: true
  }
  return {
    leagueTimes: async () =>
      leagueTimes([
        {
          leagueId: 'league',
          name: 'Demo League North',
          imageUrl: null,
          owner: false,
          canEdit: true,
          windows: copy.windows,
          blackouts: copy.blackouts,
          timedBlackouts: copy.timedBlackouts
        }
      ]),
    copyLeagueFieldHours: async () => copy,
    saveLeagueFieldHours: async (_leagueId, fieldId, change) =>
      await answered(() => ({
        fieldId,
        windows: change.windows ?? null,
        blackouts: change.blackouts ?? [],
        timedBlackouts: change.timedBlackouts ?? []
      }))
  }
}

const asClient = (methods: Partial<TeamStationClient>): TeamStationClient =>
  methods as TeamStationClient
const ignore = (): void => undefined

const NO_DATES: StoredDateRange = { startsOn: null, endsOn: null }

function Rows(): React.ReactElement {
  const [range, setRange] = useState<StoredDateRange>(NO_DATES)
  const [count, setCount] = useState('10')
  window.setCount = setCount
  return (
    <Screen>
      <SectionHeader title="Owners" note={count} />
      <ListCard>
        <DateRangeRow
          title="Dates"
          emptyText="Not set"
          accessibilityLabel="Dates of the owners"
          {...range}
          onChoose={setRange}
          onClear={
            range.startsOn == null
              ? undefined
              : () => {
                  setRange(NO_DATES)
                }
          }
        />
      </ListCard>
    </Screen>
  )
}

const SCREENS: Record<string, () => React.ReactElement> = {
  division: () => (
    <ScheduleDivisionScreen
      client={asClient(divisionClient())}
      leagueId="league"
      divisionId="division"
    />
  ),
  practices: () => (
    <DivisionPracticesScreen
      client={asClient(practicesClient())}
      leagueId="league"
      divisionId="division"
    />
  ),
  venue: () => (
    <VenueScreen
      // The second window has no end, so one added after it notes where it stops.
      client={asClient(
        venueClient([WINDOWS[0], { from: '2027-03-15', hours: SATURDAYS }])
      )}
      venueId="venue"
      onOpenField={ignore}
      onClaimed={ignore}
    />
  ),
  field: () => (
    <FieldScreen
      // The venue's windows are the ones the field starts with, so the same
      // cards lock and unlock as the field switches between them.
      client={asClient(venueClient(WINDOWS))}
      venueId="venue"
      fieldId="field"
    />
  ),
  league: () => (
    <LeagueFieldTimesScreen
      client={asClient(leagueClient())}
      venueId="venue"
      fieldId="field"
      leagueId="league"
    />
  ),
  rows: () => <Rows />
}

const query = new URLSearchParams(window.location.search)
if (query.has('end')) document.documentElement.dataset.pageEnd = ''
const name = query.get('screen') ?? ''
const screen = Object.hasOwn(SCREENS, name) ? SCREENS[name] : SCREENS.division
// Made once, so its client keeps what its saves answered.
const element = screen()

function Page(): React.ReactElement {
  return <ThemeProvider>{element}</ThemeProvider>
}

AppRegistry.registerComponent('screens', () => Page)
AppRegistry.runApplication('screens', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
