/**
 * UI MOCKUP ONLY (paul/schedulingUiMockup): the multi-league Auto-Scheduler's
 * state, held in memory on the device. Nothing here is saved to the server.
 * The person's own league is seeded from its real schedule setup; every other
 * league is invented.
 */
import { useSyncExternalStore } from 'react'

import type {
  Doubleheaders,
  GameWeekPart,
  ScheduleSetup
} from '../../../common/divisionScheduling'
import type { FieldSize } from '../../../common/venues'
import { TEAM_TINTS } from '../../components/teamTile'

export interface MockField {
  id: string
  name: string
  venueName: string
  sizes: FieldSize[]
}

export interface MockDivisionSettings {
  fieldSize: FieldSize
  gameMinutes: number
  bufferMinutes: number
  totalGames: number
  doubleheaders: Doubleheaders
  maxGamesOnWeekdays: number
  maxGamesOnWeekend: number
  preferGameOn: GameWeekPart
}

export interface MockDivision {
  id: string
  leagueId: string
  name: string
  teams: string[]
  selected: boolean
  /** The division's game fields; practice fields are `practiceFieldIds`. */
  fieldIds: string[]
  practiceFieldIds: string[]
  settings: MockDivisionSettings
  /** The season it belongs to; the run works inside one season per league. */
  seasonId: string
}

export interface MockSeason {
  id: string
  name: string
  /** Its dates, as the season list shows them. */
  dates: string
}

export interface MockLeague {
  id: string
  name: string
  shortName: string
  city: string
  imageUrl: string | null
  own: boolean
  divisions: MockDivision[]
  fields: MockField[]
  /** Newest first. */
  seasons: MockSeason[]
}

export interface MockGroup {
  id: string
  name: string
  tint: string
  divisionIds: string[]
  fieldSize: FieldSize
  gameMinutes: number
  bufferMinutes: number
  interleague: number
  exhibition: boolean
}

export type RankKind = 'games' | 'practices'

export interface MockState {
  ready: boolean
  ownLeagueId: string
  /** Every league the search can find, the person's own first. */
  leagues: MockLeague[]
  /** The leagues added in step 1, in the order added. */
  addedLeagueIds: string[]
  /** The season each league in the run schedules within, by league. */
  seasonByLeague: Record<string, string>
  groups: MockGroup[]
  ranks: Record<RankKind, Record<string, Record<string, number>>>
  avoidHeadCoachConflicts: boolean
  countInBoth: boolean
}

/** The defaults of a division nobody has set up, and of a new group. */
export const DEFAULT_SIZE: FieldSize = '46/60'
export const DEFAULT_GAME_MINUTES = 120
export const DEFAULT_BUFFER_MINUTES = 15

function defaults(totalGames = 12): MockDivisionSettings {
  return {
    fieldSize: DEFAULT_SIZE,
    gameMinutes: DEFAULT_GAME_MINUTES,
    bufferMinutes: DEFAULT_BUFFER_MINUTES,
    totalGames,
    doubleheaders: 'ifNecessary',
    maxGamesOnWeekdays: 1,
    maxGamesOnWeekend: 1,
    preferGameOn: 'weekend'
  }
}

const TEAM_NAMES = [
  'Rays',
  'Cubs',
  'Astros',
  'Padres',
  'Giants',
  'Dodgers',
  'Mariners',
  'Royals',
  'Twins',
  'Pirates',
  'Brewers',
  'Orioles'
]

function teams(prefix: string, count: number, offset: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `${prefix} ${TEAM_NAMES[(i + offset) % TEAM_NAMES.length]}`
  )
}

interface Invented {
  id: string
  name: string
  shortName: string
  city: string
  divisions: Array<[string, number, FieldSize]>
  fields: Array<[string, string, FieldSize[]]>
  /** Last fall's divisions, a smaller season before this spring's. */
  fall?: Array<[string, number, FieldSize]>
}

const INVENTED: Invented[] = [
  {
    id: 'mock-eastside',
    name: 'Eastside Little League',
    shortName: 'Eastside',
    city: 'Henderson, NV',
    divisions: [
      ['Majors', 8, '46/60'],
      ['AAA', 6, '46/60'],
      ['Minors', 8, '46/60 MP'],
      ['Juniors', 6, '50/70']
    ],
    fields: [
      ['Field 1', 'Arroyo Grande Park', ['46/60', '46/60 MP']],
      ['Field 2', 'Arroyo Grande Park', ['46/60']],
      ['Main field', 'Pecos Legacy Park', ['50/70', '46/60']]
    ]
  },
  {
    id: 'mock-northvalley',
    name: 'North Valley Baseball',
    shortName: 'North Valley',
    city: 'North Las Vegas, NV',
    divisions: [
      ['Majors', 6, '46/60'],
      ['Minors', 6, '46/60 MP'],
      ['Intermediate', 6, '50/70']
    ],
    fields: [
      ['North', 'Craig Ranch', ['46/60', '50/70']],
      ['South', 'Craig Ranch', ['46/60', '46/60 MP']]
    ]
  },
  {
    id: 'mock-riverside',
    name: 'Riverside Youth Baseball',
    shortName: 'Riverside',
    city: 'Las Vegas, NV',
    divisions: [
      ['10U', 8, '46/60'],
      ['12U', 8, '50/70'],
      ['14U', 6, '60/90']
    ],
    fields: [
      ['Diamond A', 'Freedom Park', ['46/60', '50/70']],
      ['Diamond B', 'Freedom Park', ['60/90']]
    ]
  },
  {
    id: 'mock-desertsun',
    name: 'Desert Sun Softball',
    shortName: 'Desert Sun',
    city: 'Las Vegas, NV',
    divisions: [
      ['Men’s C', 10, '60/90'],
      ['Men’s D', 8, '60/90'],
      ['Coed', 8, '60/90']
    ],
    fields: [
      ['Field 3', 'Sunset Park', ['60/90']],
      ['Field 4', 'Sunset Park', ['60/90']]
    ]
  },
  {
    id: 'mock-summerlin',
    name: 'Summerlin Little League',
    shortName: 'Summerlin',
    city: 'Las Vegas, NV',
    divisions: [
      ['Majors', 8, '46/60'],
      ['Minors', 8, '46/60 MP']
    ],
    fields: [['Field 1', 'Kellogg Zaher', ['46/60', '46/60 MP']]]
  }
]

const SPRING = { id: 'spring-2027', name: '2027 Spring', dates: 'Feb 15 – Jun 13, 2027' }
const FALL = { id: 'fall-2026', name: '2026 Fall', dates: 'Aug 31 – Nov 22, 2026' }

function invent(league: Invented): MockLeague {
  const fieldIdsFor = (size: FieldSize): string[] =>
    league.fields
      .map((field, i) => ({ id: `${league.id}-f${i}`, sizes: field[2] }))
      .filter(field => field.sizes.includes(size))
      .map(field => field.id)
  const fall = league.fall ?? league.divisions.slice(0, 2).map(
    ([name, count, size]): [string, number, FieldSize] => [`Fall ${name}`, count, size]
  )
  return {
    id: league.id,
    name: league.name,
    shortName: league.shortName,
    city: league.city,
    imageUrl: null,
    own: false,
    divisions: league.divisions.map(([name, count, size], index) => {
      const fieldIds = league.fields
        .map((field, i) => ({ id: `${league.id}-f${i}`, sizes: field[2] }))
        .filter(field => field.sizes.includes(size))
        .map(field => field.id)
      return {
        id: `${league.id}-d${index}`,
        leagueId: league.id,
        name,
        teams: teams(name, count, index * 3),
        selected: true,
        fieldIds,
        practiceFieldIds: fieldIds,
        settings: { ...defaults(12 + (index % 2) * 2), fieldSize: size },
        seasonId: `${league.id}-${SPRING.id}`
      }
    }).concat(
      fall.map(([name, count, size], index) => ({
        id: `${league.id}-fall${index}`,
        leagueId: league.id,
        name,
        teams: teams(name, count, index * 5),
        selected: true,
        fieldIds: fieldIdsFor(size),
        practiceFieldIds: fieldIdsFor(size),
        settings: { ...defaults(10), fieldSize: size },
        seasonId: `${league.id}-${FALL.id}`
      }))
    ),
    seasons: [
      { ...SPRING, id: `${league.id}-${SPRING.id}` },
      { ...FALL, id: `${league.id}-${FALL.id}` }
    ],
    fields: league.fields.map(([name, venueName, sizes], i) => ({
      id: `${league.id}-f${i}`,
      name,
      venueName,
      sizes
    }))
  }
}

/** A short name: the league's name without its last generic words. */
export function shortNameOf(name: string): string {
  const short = name
    .replace(/\b(little league|youth baseball|baseball|softball|league)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return short === '' ? name : short
}

/** A league's real season, with the divisions in it. */
export interface RealSeason {
  id: string
  name: string
  startsOn: string
  endsOn: string
  divisionIds: string[]
}

function shortDate(iso: string, year: boolean): string {
  const [y, m, d] = iso.split('-').map(Number)
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]
  return year ? `${month} ${d}, ${y}` : `${month} ${d}`
}

/**
 * The own league's seasons: its real ones; a division in none goes in a
 * season named for its name's year and term ("2027 Spring AA" in "2027
 * Spring"), so a league without seasons still has some to pick.
 */
function ownSeasons(
  leagueId: string,
  setup: ScheduleSetup,
  real: RealSeason[]
): { seasons: MockSeason[]; seasonOf: Map<string, string> } {
  const seasonOf = new Map<string, string>()
  const seasons: MockSeason[] = real.map(season => {
    for (const id of season.divisionIds) seasonOf.set(id, season.id)
    return {
      id: season.id,
      name: season.name,
      dates: `${shortDate(season.startsOn, false)} – ${shortDate(season.endsOn, true)}`
    }
  })
  for (const division of setup.divisions) {
    if (seasonOf.has(division.id)) continue
    const term = /^(\d{4} \S+)/.exec(division.name)?.[1] ?? `${division.year}`
    const id = `${leagueId}-derived-${term}`
    if (!seasons.some(season => season.id === id)) {
      const dates = division.divisionDates ?? {
        startsOn: division.settings.startsOn,
        endsOn: division.settings.endsOn
      }
      seasons.push({
        id,
        name: term,
        dates: `${shortDate(dates.startsOn, false)} – ${shortDate(dates.endsOn, true)}`
      })
    }
    seasonOf.set(division.id, id)
  }
  return { seasons, seasonOf }
}

/** The person's own league, from its real setup; invented without one. */
function ownLeague(
  leagueId: string,
  name: string,
  imageUrl: string | null,
  setup: ScheduleSetup | undefined,
  real: RealSeason[]
): MockLeague {
  if (setup == null || setup.divisions.length === 0) {
    const made = invent({ ...INVENTED[0], id: leagueId, name })
    return { ...made, shortName: shortNameOf(name), own: true, imageUrl }
  }
  const { seasons, seasonOf } = ownSeasons(leagueId, setup, real)
  const fields: MockField[] = setup.fields
    .filter(field => !field.deleted)
    .map(field => ({
      id: field.id,
      name: field.byVenue ? field.venueName : field.name,
      venueName: field.venueName,
      sizes: [...field.sizes]
    }))
  return {
    id: leagueId,
    name,
    shortName: shortNameOf(name),
    city: '',
    imageUrl,
    own: true,
    fields,
    seasons,
    divisions: setup.divisions.map(division => {
      const s = division.settings
      const fieldIds =
        (s.fieldIds ?? []).length > 0
          ? (s.fieldIds ?? [])
          : fields.filter(f => f.sizes.includes(s.fieldSize)).map(f => f.id)
      return {
        id: division.id,
        leagueId,
        name: division.name,
        teams:
          division.teams.length > 0
            ? division.teams.map(team => team.name)
            : teams(division.name, Math.max(division.participants, 4), 0),
        selected: setup.divisionIds.includes(division.id),
        fieldIds,
        practiceFieldIds: fieldIds,
        settings: {
          // A division nobody has set up shows the new defaults.
          fieldSize: division.saved ? s.fieldSize : DEFAULT_SIZE,
          gameMinutes: s.gameMinutes,
          bufferMinutes: s.bufferMinutes,
          totalGames: s.regularGames + s.exhibitionGames,
          doubleheaders: s.doubleheaders,
          maxGamesOnWeekdays: s.maxGamesOnWeekdays ?? 1,
          maxGamesOnWeekend: s.maxGamesOnWeekend ?? 1,
          preferGameOn: s.preferGameOn ?? 'weekend'
        },
        seasonId: seasonOf.get(division.id) ?? ''
      }
    })
  }
}

let state: MockState = {
  ready: false,
  ownLeagueId: '',
  leagues: [],
  addedLeagueIds: [],
  seasonByLeague: {},
  groups: [],
  ranks: { games: {}, practices: {} },
  avoidHeadCoachConflicts: true,
  countInBoth: true
}
const listeners = new Set<() => void>()

function set(next: MockState): void {
  state = next
  listeners.forEach(listener => {
    listener()
  })
}

export function update(change: (current: MockState) => MockState): void {
  set(change(state))
}

export function useMock(): MockState {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
    () => state
  )
}

/**
 * The season page the Auto-Scheduler was opened from: the own league's season
 * for the run. Only the added leagues' seasons are picked in the scheduler.
 */
let entry: { leagueId: string; seasonId: string } | undefined

export function enterFromSeason(leagueId: string, seasonId: string): void {
  entry = { leagueId, seasonId }
  const league = state.ready && state.ownLeagueId === leagueId ? leagueOf(state, leagueId) : undefined
  if (league?.seasons.some(season => season.id === seasonId) === true) {
    chooseSeason(leagueId, seasonId)
  }
}

/** Seeds the store for a league, once per league. */
export function seed(
  leagueId: string,
  name: string,
  imageUrl: string | null,
  setup: ScheduleSetup | undefined,
  real: RealSeason[] = []
): void {
  if (state.ready && state.ownLeagueId === leagueId) return
  const leagues = [
    ownLeague(leagueId, name, imageUrl, setup, real),
    ...INVENTED.map(invent)
  ]
  set({
    ready: true,
    ownLeagueId: leagueId,
    leagues,
    addedLeagueIds: [],
    // Each league starts on its current season: the one with the most
    // recent division, else its newest.
    seasonByLeague: Object.fromEntries(
      leagues.map(league => [
        league.id,
        league.own &&
        entry?.leagueId === league.id &&
        league.seasons.some(season => season.id === entry?.seasonId)
          ? entry.seasonId
          : currentSeason(league)
      ])
    ),
    groups: [],
    ranks: { games: {}, practices: {} },
    avoidHeadCoachConflicts: setup?.avoidHeadCoachConflicts ?? true,
    countInBoth: true
  })
}

/** The run's leagues: the person's own first, then those added. */
export function runLeagues(s: MockState): MockLeague[] {
  const own = s.leagues.find(league => league.id === s.ownLeagueId)
  const added = s.addedLeagueIds
    .map(id => s.leagues.find(league => league.id === id))
    .filter((league): league is MockLeague => league != null)
  return own == null ? added : [own, ...added]
}

/** The season a league starts on: its newest that holds a division. */
function currentSeason(league: MockLeague): string {
  const held = new Set(league.divisions.map(d => d.seasonId))
  return (league.seasons.find(season => held.has(season.id)) ?? league.seasons[0])?.id ?? ''
}

/** The divisions of a league's chosen season, the ones the run schedules. */
export function seasonDivisions(s: MockState, league: MockLeague): MockDivision[] {
  const season = s.seasonByLeague[league.id]
  return league.divisions.filter(d => d.seasonId === season)
}

export function seasonOf(s: MockState, league: MockLeague): MockSeason | undefined {
  return league.seasons.find(season => season.id === s.seasonByLeague[league.id])
}

/**
 * Moves a league onto another season. Its divisions of the old one leave
 * their groups, since the run no longer schedules them.
 */
export function chooseSeason(leagueId: string, seasonId: string): void {
  update(s => {
    const league = leagueOf(s, leagueId)
    const gone = new Set(
      league?.divisions.filter(d => d.seasonId !== seasonId).map(d => d.id) ?? []
    )
    return {
      ...s,
      seasonByLeague: { ...s.seasonByLeague, [leagueId]: seasonId },
      groups: s.groups
        .map(group => ({
          ...group,
          divisionIds: group.divisionIds.filter(id => !gone.has(id))
        }))
        .filter(group => group.divisionIds.length > 1)
    }
  })
}

/** Takes a league out of the run (a no-op for one not in it). */
export function removeLeague(leagueId: string): void {
  if (state.addedLeagueIds.includes(leagueId)) toggleLeague(leagueId)
}

/** Adds a league to the run (a no-op for one already in it). */
export function addLeague(leagueId: string): void {
  if (!state.addedLeagueIds.includes(leagueId)) toggleLeague(leagueId)
}

export function leagueOf(s: MockState, leagueId: string): MockLeague | undefined {
  return s.leagues.find(league => league.id === leagueId)
}

export function divisionOf(
  s: MockState,
  divisionId: string
): MockDivision | undefined {
  for (const league of s.leagues) {
    const found = league.divisions.find(d => d.id === divisionId)
    if (found != null) return found
  }
  return undefined
}

export function groupOf(
  s: MockState,
  divisionId: string
): MockGroup | undefined {
  return s.groups.find(group => group.divisionIds.includes(divisionId))
}

export function updateDivision(
  divisionId: string,
  change: (division: MockDivision) => MockDivision
): void {
  update(s => ({
    ...s,
    leagues: s.leagues.map(league => ({
      ...league,
      divisions: league.divisions.map(d => (d.id === divisionId ? change(d) : d))
    }))
  }))
}

export function toggleLeague(leagueId: string): void {
  update(s => {
    if (s.addedLeagueIds.includes(leagueId)) {
      const league = leagueOf(s, leagueId)
      const gone = new Set(league?.divisions.map(d => d.id) ?? [])
      return {
        ...s,
        addedLeagueIds: s.addedLeagueIds.filter(id => id !== leagueId),
        groups: s.groups
          .map(group => ({
            ...group,
            divisionIds: group.divisionIds.filter(id => !gone.has(id))
          }))
          .filter(group => group.divisionIds.length > 1)
      }
    }
    return { ...s, addedLeagueIds: [...s.addedLeagueIds, leagueId] }
  })
}

/** A colour no group of the run uses, picked at random. */
function freeTint(groups: MockGroup[]): string {
  const used = new Set(groups.map(group => group.tint))
  const free = TEAM_TINTS.filter(tint => !used.has(tint))
  const pool = free.length > 0 ? free : TEAM_TINTS
  return pool[Math.floor(Math.random() * pool.length)]
}

/**
 * Groups the chosen divisions. When one of them is already grouped, the
 * others join that group; otherwise a new group starts at the defaults.
 */
export function groupDivisions(divisionIds: string[]): void {
  update(s => {
    const existing = s.groups.find(group =>
      group.divisionIds.some(id => divisionIds.includes(id))
    )
    const written = (group: MockGroup): MockState['leagues'] =>
      s.leagues.map(league => ({
        ...league,
        divisions: league.divisions.map(d =>
          group.divisionIds.includes(d.id)
            ? {
                ...d,
                selected: true,
                settings: {
                  ...d.settings,
                  fieldSize: group.fieldSize,
                  gameMinutes: group.gameMinutes,
                  bufferMinutes: group.bufferMinutes
                }
              }
            : d
        )
      }))
    if (existing != null) {
      const joined: MockGroup = {
        ...existing,
        divisionIds: [...new Set([...existing.divisionIds, ...divisionIds])]
      }
      return {
        ...s,
        groups: s.groups.map(group => (group.id === existing.id ? joined : group)),
        leagues: written(joined)
      }
    }
    const first = divisionOf(s, divisionIds[0])
    const made: MockGroup = {
      id: `group-${Date.now()}`,
      name: first?.name ?? `Group ${s.groups.length + 1}`,
      tint: freeTint(s.groups),
      divisionIds,
      fieldSize: DEFAULT_SIZE,
      gameMinutes: DEFAULT_GAME_MINUTES,
      bufferMinutes: DEFAULT_BUFFER_MINUTES,
      interleague: 3,
      exhibition: false
    }
    return { ...s, groups: [...s.groups, made], leagues: written(made) }
  })
}

/** Takes a division out of its group; a group left with one is gone. */
export function ungroup(divisionId: string): void {
  update(s => ({
    ...s,
    groups: s.groups
      .map(group => ({
        ...group,
        divisionIds: group.divisionIds.filter(id => id !== divisionId)
      }))
      .filter(group => group.divisionIds.length > 1)
  }))
}

export function updateGroup(
  groupId: string,
  change: Partial<Omit<MockGroup, 'id' | 'divisionIds' | 'tint'>>
): void {
  update(s => {
    const groups = s.groups.map(group =>
      group.id === groupId ? { ...group, ...change } : group
    )
    const group = groups.find(item => item.id === groupId)
    if (group == null) return s
    return {
      ...s,
      groups,
      leagues: s.leagues.map(league => ({
        ...league,
        divisions: league.divisions.map(d => {
          if (!group.divisionIds.includes(d.id)) return d
          const fieldSize = group.fieldSize
          const sizeChanged = fieldSize !== d.settings.fieldSize
          // A new size drops the chosen fields of the old one, as a
          // division's own size change does.
          const fieldIds = sizeChanged
            ? d.fieldIds.filter(
                id =>
                  league.fields
                    .find(field => field.id === id)
                    ?.sizes.includes(fieldSize) === true
              )
            : d.fieldIds
          return {
            ...d,
            fieldIds,
            settings: {
              ...d.settings,
              fieldSize,
              gameMinutes: group.gameMinutes,
              bufferMinutes: group.bufferMinutes
            }
          }
        })
      }))
    }
  })
}

/** The fields a division may use: games by size and choice; practices by choice. */
export function usableFields(
  league: MockLeague,
  division: MockDivision,
  kind: RankKind
): MockField[] {
  if (kind === 'practices')
    return league.fields.filter(f => division.practiceFieldIds.includes(f.id))
  return league.fields.filter(
    f =>
      f.sizes.includes(division.settings.fieldSize) &&
      (division.fieldIds.length === 0 || division.fieldIds.includes(f.id))
  )
}

export function rankOf(
  s: MockState,
  kind: RankKind,
  divisionId: string,
  fieldId: string
): number {
  return s.ranks[kind][divisionId]?.[fieldId] ?? 1
}

/** Rounds to one decimal place. */
function tenth(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * Stores a typed number and applies the tie rule: the other divisions it
 * ties on that field move 0.1 lower, cascading; at the floor of 1 the typed
 * number rises instead. Answers the notice naming what moved, if anything.
 */
export function setRank(
  kind: RankKind,
  leagueId: string,
  divisionId: string,
  fieldId: string,
  typed: number
): string | undefined {
  let notice: string | undefined
  update(s => {
    const league = leagueOf(s, leagueId)
    if (league == null) return s
    const column = league.divisions
      .filter(d => d.selected && d.id !== divisionId)
      .filter(d => usableFields(league, d, kind).some(f => f.id === fieldId))
      .map(d => ({ id: d.id, name: d.name, value: rankOf(s, kind, d.id, fieldId) }))
    const field = league.fields.find(f => f.id === fieldId)
    let value = tenth(typed)
    const moved: Array<{ id: string; name: string; value: number }> = []
    const tryCascade = (start: number): boolean => {
      moved.length = 0
      const taken = new Map(column.map(c => [c.id, c.value]))
      let current = start
      for (;;) {
        const tied = column.filter(
          c => taken.get(c.id) === current && !moved.some(m => m.id === c.id)
        )
        if (tied.length === 0) return true
        const lower = tenth(current - 0.1)
        if (lower < 1) return false
        for (const c of tied) {
          taken.set(c.id, lower)
          moved.push({ id: c.id, name: c.name, value: lower })
        }
        current = lower
      }
    }
    // Ties among the others (all 1s after a reset) move together, so they
    // stay tied with each other.
    while (!tryCascade(value) && value < 99) value = tenth(value + 0.1)
    const ranks = { ...s.ranks[kind] }
    ranks[divisionId] = { ...ranks[divisionId], [fieldId]: value }
    for (const m of moved) ranks[m.id] = { ...ranks[m.id], [fieldId]: m.value }
    const label = field?.name ?? 'that field'
    if (moved.length > 0)
      notice = moved.map(m => `${m.name} moved to ${m.value} on ${label}`).join('. ')
    else if (value !== tenth(typed))
      notice = `Raised to ${value} on ${label}, the first free number`
    return { ...s, ranks: { ...s.ranks, [kind]: ranks } }
  })
  return notice
}

/** How many crossovers a group can't pair: the balance line's numbers. */
export function groupBalance(
  s: MockState,
  group: MockGroup
): { slots: number; even: boolean } {
  const slots = group.divisionIds.reduce(
    (sum, id) => sum + (divisionOf(s, id)?.teams.length ?? 0) * group.interleague,
    0
  )
  return { slots, even: slots % 2 === 0 }
}
