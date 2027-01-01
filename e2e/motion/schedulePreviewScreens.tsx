import React, { useState } from 'react'
import { AppRegistry } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { AutoSchedulerScreen } from '../../src/app/screens/AutoSchedulerScreen'
import { SchedulePreviewScreen } from '../../src/app/screens/SchedulePreviewScreen'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import type { TeamStationClient } from '../../src/common/api'
import type {
  FairnessRow,
  PlannedGame
} from '../../src/common/autoScheduler/types'
import type {
  ScheduleSettings,
  ScheduleSetup,
  SetupDivision
} from '../../src/common/divisionScheduling'
import { HttpError } from '../../src/common/errors'
import { displacedBy } from '../../src/common/practiceScheduler/planned'
import type {
  PlannedPractice,
  PracticeShortfall
} from '../../src/common/practiceScheduler/types'
import type {
  AddedGame,
  BuildSession,
  PreviewRequest,
  SchedulePreview
} from '../../src/common/schedulePreviews'

/**
 * The pages `schedulePreview.ts` checks: a schedule's preview and the
 * Auto-Scheduler, over an invented league and a client that answers from
 * memory as the server does. `?page=scheduler` is the Auto-Scheduler, and
 * `?neither` has its division set to no games and no practice dates. With
 * `?slow` the server takes a while to answer a publish and an added game.
 */
const query = new URLSearchParams(window.location.search)

/** How long an answer takes with `?slow`. */
const SLOW_MS = 1500
const answering = async (): Promise<void> => {
  if (query.has('slow'))
    await new Promise(resolve => setTimeout(resolve, SLOW_MS))
}

const DIVISIONS = [
  { id: 'majors', name: 'Majors', teams: ['Foxes', 'Owls', 'Hawks', 'Bears'] },
  {
    id: 'minors',
    name: 'Minors',
    teams: ['Otters', 'Herons', 'Comets', 'Terns']
  }
]
const FIELDS = ['Field 1', 'Field 2']
const WEEKS = 4
/** Monday, March 1, 2027. */
const FIRST = Date.UTC(2027, 2, 1)
const HOUR = 3_600_000
const DAY = 24 * HOUR
const instant = (week: number, day: number, hour: number): string =>
  new Date(FIRST + (week * 7 + day) * DAY + hour * HOUR).toISOString()

/** Two games a week in each division, on Saturday; `shift` moves them. */
const gamesOf = (shift: number): PlannedGame[] =>
  Array.from({ length: WEEKS }, (_, week) =>
    DIVISIONS.flatMap(({ id, teams }, d) =>
      [0, 1].map(n => {
        const others = [1, 2, 3].map(step => (step + week) % 3)
        const away = 1 + others[0]
        const rest = [1, 2, 3].filter(team => team !== away)
        const [home, visitor] = n === 0 ? [0, away] : rest
        return {
          key: `g${shift}-${week}-${d}-${n}`,
          divisionId: id,
          homeTeamId: teams[home],
          awayTeamId: teams[visitor],
          exhibition: false,
          fieldId: FIELDS[d],
          size: '46/60' as const,
          startAt: instant(week, 5, 9 + shift + 2 * n),
          endAt: instant(week, 5, 10.5 + shift + 2 * n)
        }
      })
    )
  ).flat()

/** A practice a week for each team, two teams an evening. */
const practicesOf = (shift: number): PlannedPractice[] =>
  Array.from({ length: WEEKS }, (_, week) =>
    DIVISIONS.flatMap(({ id, teams }, d) =>
      teams.map((teamId, n) => ({
        key: `p${shift}-${week}-${teamId}`,
        divisionId: id,
        teamId,
        fieldId: FIELDS[d],
        startAt: instant(week, (n + shift) % 4, 17),
        endAt: instant(week, (n + shift) % 4, 18)
      }))
    )
  ).flat()

const shortfallsOf = (count: number): PracticeShortfall[] =>
  DIVISIONS.flatMap(({ id, teams }) =>
    teams.map(teamId => ({ divisionId: id, teamId }))
  )
    .slice(0, count)
    .map(team => ({
      ...team,
      weekOf: '2027-03-01',
      part: 'weekdays' as const,
      wanted: 2,
      placed: 1,
      cause: 'noFieldTime' as const
    }))

const FAIRNESS: FairnessRow[] = DIVISIONS.flatMap(({ id, teams }) =>
  teams.map(teamId => ({
    teamId,
    divisionId: id,
    regularGames: WEEKS,
    mornings: 2,
    afternoons: 2,
    evenings: 0,
    weekdays: [0, 0, 0, 0, 0, 0, WEEKS],
    shortestGapDays: 7,
    longestGapDays: 7,
    doubleheaders: 0
  }))
)

/** Three options: seven practice shortfalls, two, and none. */
let stored: SchedulePreview = {
  id: 'spv_one',
  leagueId: 'lea_a',
  mode: 'full',
  existing: 'replace',
  status: 'open',
  createdAt: '2027-02-01T12:00:00.000Z',
  options: [7, 2, 0].map((short, index) => ({
    games: gamesOf(index),
    practices: practicesOf(index),
    shortfalls: shortfallsOf(short),
    fairness: FAIRNESS,
    reasons: [],
    unmet: [],
    score: [index]
  })),
  blocking: null,
  provenOptimal: true,
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  replacing: 6,
  replacingPractices: 12,
  publishedOption: null,
  publishedAt: null,
  published: [],
  teams: DIVISIONS.flatMap(({ teams }) => teams).map(id => ({ id, name: id })),
  divisions: DIVISIONS.map(({ id, name, teams }) => ({
    id,
    name,
    timezone: 'UTC',
    gameMinutes: 90,
    bufferMinutes: 15,
    startsOn: '2027-03-01',
    playsGames: !query.has('practices-only'),
    participants: teams
  })),
  fields: FIELDS.map(id => ({
    id,
    name: id,
    venueName: 'Example Park',
    byVenue: false,
    sizes: ['46/60', '50/70'],
    timezone: 'UTC'
  })),
  practiceFields: FIELDS.map(id => ({
    id,
    name: id,
    venueName: 'Example Park',
    byVenue: false,
    timezone: 'UTC'
  }))
}
if (query.has('practices-only'))
  stored = {
    ...stored,
    options: stored.options
      .slice(0, 1)
      .map(option => ({ ...option, games: [], fairness: [] }))
  }

/** The practices of an option that these added games take the place of. */
const displacedKeys = (option: number, games: AddedGame[]): string[] => [
  ...new Set(
    games.flatMap(game =>
      displacedBy(game, stored.options[option].practices ?? [], {
        buffers: { majors: 15, minors: 15 },
        fieldZones: { 'Field 1': 'UTC', 'Field 2': 'UTC' },
        sharedCoaches: []
      }).map(({ practice }) => practice.key)
    )
  )
]

const SETTINGS: ScheduleSettings = {
  fieldSize: '46/60',
  fieldIds: FIELDS,
  gameMinutes: 90,
  bufferMinutes: 15,
  regularGames: query.has('neither') ? 0 : 8,
  exhibitionGames: 0,
  doubleheaders: 'ifNecessary',
  startsOn: '2027-03-01',
  endsOn: '2027-03-28',
  blackouts: [],
  windows: [
    {
      from: '2027-03-01',
      hours: [{ weekday: 6, start: '09:00', end: '17:00' }]
    }
  ]
}
const DIVISION: SetupDivision = {
  id: 'majors',
  name: 'Majors',
  year: 2027,
  timezone: 'UTC',
  participants: 4,
  teams: [],
  saved: true,
  settings: SETTINGS
}
const SETUP: ScheduleSetup = {
  leagueId: 'lea_a',
  divisionIds: ['majors'],
  fieldIds: FIELDS,
  addedFieldIds: [],
  divisions: [DIVISION],
  fields: FIELDS.map(id => ({
    id,
    name: id,
    venueId: 'ven_demo',
    venueName: 'Example Park',
    byVenue: false,
    sizes: ['46/60'],
    startsOn: null,
    endsOn: null,
    deleted: false,
    ours: true,
    ownerNames: ['Demo League']
  }))
}

/** As a write answers: without the options' practices, which the page has. */
const answered = (): SchedulePreview => ({
  ...stored,
  options: stored.options.map(
    ({ practices, shortfalls, joinedTeamIds, bookedOver, ...rest }) => rest
  )
})

const client = {
  schedulePreview: async () => stored,
  editSchedulePreview: async (
    _id: string,
    change: {
      option: number
      rejectedGameKeys?: string[]
      addedGames?: AddedGame[]
    }
  ) => {
    await answering()
    const { edits } = stored
    const gone = new Set(change.rejectedGameKeys)
    const added = [
      ...edits.addedGames.filter(({ key }) => !gone.has(key)),
      ...(change.addedGames ?? []).map(game => ({
        ...game,
        key: `added:${game.startAt}`
      }))
    ]
    const displaced = displacedKeys(change.option, added)
    stored = {
      ...stored,
      edits: {
        option: change.option,
        rejectedGameKeys: [
          ...edits.rejectedGameKeys,
          ...[...gone].filter(key => !key.startsWith('added:'))
        ],
        addedGames: added,
        ...(displaced.length > 0 && { displacedPracticeKeys: displaced })
      }
    }
    return answered()
  },
  publishSchedulePreview: async (_id: string, option: number) => {
    await answering()
    const { games, practices = [] } = stored.options[option]
    stored = {
      ...stored,
      status: 'published',
      publishedOption: option,
      publishedAt: '2027-02-02T12:00:00.000Z',
      published: games.map(({ key }) => ({
        gameKey: key,
        gameId: key,
        state: 'scheduled'
      }))
    }
    return {
      preview: answered(),
      scheduled: games.length,
      awaiting: 0,
      removed: 6,
      practices: { scheduled: practices.length, removed: 12 }
    }
  },
  venues: async () => [],
  seasons: async () => ({
    seasons: [
      {
        id: 'szn_a',
        name: 'Spring',
        startsOn: '2027-03-01',
        endsOn: '2027-03-28',
        timezone: 'UTC',
        leagueId: 'lea_a',
        divisions: []
      }
    ],
    more: false
  }),
  leagueBrief: async () => ({
    group: { name: 'Demo League', imageUrl: null, locality: null }
  }),
  scheduleSetup: async () => SETUP,
  saveScheduleSetup: async () => SETUP,
  saveScheduleSettings: async (
    divisionId: string,
    settings: ScheduleSettings
  ) => ({ divisionId, saved: true, settings }),
  latestSchedulePreview: async () => null,
  gamesToReschedule: async () => [
    {
      previewId: 'spv_old',
      gameKey: 'g1',
      gameId: 'g1',
      divisionId: 'majors',
      homeTeamId: 'Foxes',
      awayTeamId: 'Owls',
      homeTeamName: 'Foxes',
      awayTeamName: 'Owls',
      startAt: instant(1, 5, 9),
      endAt: instant(1, 5, 10.5),
      timezone: 'UTC',
      exhibition: false,
      fieldId: 'Field 1',
      reason: 'cancelled'
    }
  ],
  // The first build asks; one that is answered, or a recalculation, stays in
  // its practices.
  buildSchedulePreview: async (
    _league: string,
    { existing, fromPreviewId }: PreviewRequest,
    { onProgress, signal }: BuildSession = {}
  ) => {
    if (existing == null && fromPreviewId == null)
      throw new HttpError('conflict', 'These divisions already have events', {
        existingGames: 6,
        existingPractices: 12
      })
    onProgress?.({ kind: 'phase-start', phase: 'practices' })
    return await new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        reject(new Error('canceled'))
      })
    })
  }
} as unknown as TeamStationClient

const nothing = (): void => undefined

function Page(): React.ReactElement {
  const [id, setId] = useState('spv_one')
  return query.get('page') === 'scheduler' ? (
    <AutoSchedulerScreen
      client={client}
      leagueId="lea_a"
      leagueName="Demo League"
      onBack={nothing}
      onOpenLeagueSearch={nothing}
      onOpenLeague={nothing}
      onOpenSeasons={nothing}
      onOpenGroups={nothing}
      onFieldManager={nothing}
      onOpenDivision={nothing}
      onOpenDivisionPage={nothing}
      onOpenRanks={nothing}
      onOpenPreview={nothing}
    />
  ) : (
    <SchedulePreviewScreen
      client={client}
      leagueId="lea_a"
      previewId={id}
      onOpenPreview={setId}
      onNotice={nothing}
    />
  )
}

// The schedule's first day is today, whenever this runs: a date picker opens on it.
const RealDate = Date
const ahead = RealDate.parse('2027-03-01T12:00:00.000Z') - RealDate.now()
window.Date = new Proxy(RealDate, {
  construct: (target, args) =>
    Reflect.construct(
      target,
      args.length === 0 ? [target.now() + ahead] : args
    ) as Date,
  get: (target, key) =>
    key === 'now' ? () => target.now() + ahead : Reflect.get(target, key)
})

AppRegistry.registerComponent('screens', () => () => (
  <ThemeProvider>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <Page />
    </GestureHandlerRootView>
  </ThemeProvider>
))
AppRegistry.runApplication('screens', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
