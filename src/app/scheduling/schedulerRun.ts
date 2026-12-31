import { useCallback, useSyncExternalStore } from 'react'

import type { TeamStationClient } from '../../common/api'
import {
  type CrossGroup,
  type CrossSchedule,
  evenInterleagueGames,
  keepGroupDivisions,
  MAX_CROSS_GROUPS,
  MAX_RUN_LEAGUES,
  type ScheduleSettings,
  type ScheduleSetup
} from '../../common/divisionScheduling'
import { gameCalendarDay } from '../../common/gameTime'
import { localityLabel } from '../../common/locality'
import {
  currentSeason,
  readEverySeason,
  type SeasonSummary
} from '../../common/seasons'
import { TEAM_TINTS } from '../../common/teamTints'
import { everyPracticeSettingsSettled } from '../screens/practiceSettingsWrites'

/** A league added to another league's run. */
export interface RunLeague {
  leagueId: string
  /** Empty until its page is read. */
  name: string
  imageUrl: string | null
  /** Its city, or empty. */
  detail: string
  /** The season of it the run schedules; none until its current one is read. */
  seasonId: string | undefined
  /** Newest-ending first; none until they are read. */
  seasons?: SeasonSummary[]
  /** Its setup in that season; none until it is read. */
  setup?: ScheduleSetup
  /** Why its seasons or its setup could not be read; empty when they were. */
  error: string
}

/** What a league's next schedule takes in, as its Auto-Scheduler shows it. */
export interface RunState {
  /** Whether the run saved on the server has been read. */
  loaded: boolean
  /** The run's own league's season; undefined for every one. */
  seasonId: string | undefined
  /** The setup of the run's own league in it, as last read. */
  own?: ScheduleSetup
  /** The leagues added to it, in the order they were added. */
  leagues: readonly RunLeague[]
  groups: readonly CrossGroup[]
  countInBoth: boolean
  /** How many times one of its leagues was marked changed. */
  marks: number
  /** Why the run could not be saved; empty when it was. */
  error: string
  /** What to say of leagues that left the run by themselves; empty for none. */
  left: string
}

const EMPTY: RunState = {
  loaded: false,
  seasonId: undefined,
  leagues: [],
  groups: [],
  countInBoth: true,
  marks: 0,
  error: '',
  left: ''
}

/** How long the run rests after a change before it is saved. */
export const RUN_SAVE_MS = 600

interface Entry {
  state: RunState
  listeners: Set<() => void>
  /** The leagues whose settings another screen saved since they were read. */
  changed: Set<string>
  /** The latest read of each league, which alone is kept. */
  reads: Map<string, object>
  /** What was saved here of each league while a read of it was on its way. */
  kept: Map<string, Array<(setup: ScheduleSetup) => ScheduleSetup>>
  /** The groups' settings on their way into their divisions. */
  settling: Promise<unknown>
  /** Counts the changes made here, and whether any is still to be saved. */
  edits: number
  dirty: boolean
  timer?: ReturnType<typeof setTimeout>
  writing?: Promise<void>
  /** The leagues already said to have been left out, each said once. */
  told: Set<string>
  /**
   * The latest read of the run's own setup, for one season. It is over once
   * its answer is taken in, whatever it saves and reads on the way.
   */
  opening?: { seasonId: string | undefined; read: Promise<unknown> }
}

/** Every run read this session, by its client and its own league. */
const runs = new WeakMap<TeamStationClient, Map<string, Entry>>()

function entryOf(client: TeamStationClient, leagueId: string): Entry {
  const entries = runs.get(client) ?? new Map<string, Entry>()
  runs.set(client, entries)
  let entry = entries.get(leagueId)
  if (entry == null) {
    entry = {
      state: EMPTY,
      listeners: new Set(),
      changed: new Set(),
      reads: new Map(),
      kept: new Map(),
      settling: Promise.resolve(),
      told: new Set(),
      edits: 0,
      dirty: false
    }
    entries.set(leagueId, entry)
  }
  return entry
}

function show(entry: Entry, changes: Partial<RunState>): void {
  entry.state = { ...entry.state, ...changes }
  for (const listener of [...entry.listeners]) listener()
}

function showLeague(
  entry: Entry,
  leagueId: string,
  changes: Partial<RunLeague>
): void {
  show(entry, {
    leagues: entry.state.leagues.map(league =>
      league.leagueId === leagueId ? { ...league, ...changes } : league
    )
  })
}

/** The run of a league's next schedule, the same one on every screen of it. */
export function useSchedulerRun(
  client: TeamStationClient,
  leagueId: string
): RunState {
  const subscribe = useCallback(
    (listener: () => void) => {
      const { listeners } = entryOf(client, leagueId)
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    [client, leagueId]
  )
  const read = (): RunState => schedulerRun(client, leagueId)
  return useSyncExternalStore(subscribe, read, read)
}

/** The run as it is now. */
export function schedulerRun(
  client: TeamStationClient,
  leagueId: string
): RunState {
  return entryOf(client, leagueId).state
}

/** What is saved of a run; a league whose season is not read yet waits. */
function savedRun({ leagues, groups, countInBoth }: RunState): CrossSchedule {
  return {
    leagues: leagues.flatMap(({ leagueId, seasonId }) =>
      seasonId === undefined ? [] : [{ leagueId, seasonId }]
    ),
    groups: [...groups],
    countInBoth
  }
}

/** Saves the run as it is, and again while it changes. */
async function saveChanges(
  client: TeamStationClient,
  leagueId: string,
  entry: Entry
): Promise<void> {
  let error = ''
  while (entry.dirty && error === '') {
    const { edits } = entry
    entry.dirty = false
    try {
      // With the season on show: the server keeps the groups of the others.
      const { seasonId } = entry.state
      await client.saveCrossSchedule(leagueId, savedRun(entry.state), seasonId)
    } catch {
      // Sent again with the next change, one made meanwhile included, or when
      // the run is next read.
      entry.dirty = true
      if (entry.edits === edits)
        error = 'The leagues in this schedule could not be saved. Try again.'
    }
  }
  // Before anyone is told, so that a change made then starts its own save.
  entry.writing = undefined
  if (entry.state.error !== error) show(entry, { error })
}

/**
 * Saves what has changed, one save at a time. Before the saved run is read,
 * what is here of it would undo it: the change waits (`adopt`).
 */
async function write(
  client: TeamStationClient,
  leagueId: string,
  entry: Entry
): Promise<void> {
  clearTimeout(entry.timer)
  entry.timer = undefined
  if (!entry.state.loaded) return
  // It starts once `writing` is set, so its end always clears it.
  entry.writing ??= Promise.resolve().then(async () => {
    await saveChanges(client, leagueId, entry)
  })
  await entry.writing
}

/** Saves the run once it rests. */
function saveLater(
  client: TeamStationClient,
  leagueId: string,
  entry: Entry
): void {
  clearTimeout(entry.timer)
  entry.timer = setTimeout(() => {
    write(client, leagueId, entry).catch(() => undefined)
  }, RUN_SAVE_MS)
}

/** Shows a change made here, and saves the run once it rests. */
function change(
  client: TeamStationClient,
  leagueId: string,
  changes: Partial<RunState>
): void {
  const entry = entryOf(client, leagueId)
  entry.edits++
  entry.dirty = true
  show(entry, changes)
  saveLater(client, leagueId, entry)
}

/** Says that a league left the run by itself, on the screen that shows it. */
function tellLeft(entry: Entry, message: string): void {
  const { left } = entry.state
  show(entry, { left: left === '' ? message : `${left} ${message}` })
}

/** What the run had to say of the leagues that left it has been said. */
export function clearRunLeft(
  client: TeamStationClient,
  leagueId: string
): void {
  const entry = entryOf(client, leagueId)
  if (entry.state.left !== '') show(entry, { left: '' })
}

/** Groups without these divisions; one left with fewer than two dissolves. */
function groupsOf(
  groups: readonly CrossGroup[],
  keeps: (divisionId: string) => boolean
): readonly CrossGroup[] {
  if (groups.every(group => group.divisionIds.every(keeps))) return groups
  return groups
    .map(group => keepGroupDivisions(group, keeps))
    .filter(group => group.divisionIds.length > 1)
}

/**
 * Drops from the groups every division outside the run's seasons, once each
 * league's are read: a season can change after the run was saved.
 */
function keepRunDivisions(
  client: TeamStationClient,
  leagueId: string,
  entry: Entry
): void {
  const { groups, leagues, own } = entry.state
  if (own == null) return
  const inRun = new Set(own.divisions.map(division => division.id))
  for (const { setup } of leagues) {
    if (setup == null) return
    for (const division of setup.divisions) inRun.add(division.id)
  }
  const kept = groupsOf(groups, id => inRun.has(id))
  if (kept !== groups) change(client, leagueId, { groups: kept })
}

/**
 * Takes in the run the server answered, unless it is behind the one here. Its
 * groups are of one season's divisions: an answer for another season than the
 * run holds brings that season's, and none of the old one's are carried over.
 * The first answer brings the run whole: the one thing that can have changed
 * here before it, where games count, is kept over it and saved.
 */
function adopt(
  client: TeamStationClient,
  leagueId: string,
  seasonId: string | undefined,
  setup: ScheduleSetup,
  since: number
): void {
  const entry = entryOf(client, leagueId)
  const { leagues, loaded, seasonId: shown, countInBoth } = entry.state
  const found = setup.crossSchedule
  const behind =
    found == null ||
    (loaded && (entry.dirty || entry.edits !== since)) ||
    leagues.some(league => league.seasonId === undefined)
  show(entry, {
    loaded: true,
    seasonId,
    own: setup,
    ...(behind
      ? loaded && shown === seasonId
        ? {}
        : { groups: found?.groups ?? [] }
      : {
          leagues: found.leagues.map(({ leagueId: id, seasonId: season }) => {
            const held = leagues.find(league => league.leagueId === id)
            if (held == null)
              return {
                leagueId: id,
                name: '',
                imageUrl: null,
                detail: '',
                seasonId: season,
                error: ''
              }
            return held.seasonId === season
              ? held
              : { ...held, seasonId: season, setup: undefined }
          }),
          groups: found.groups,
          countInBoth: entry.dirty ? countInBoth : found.countInBoth
        })
  })
  if (!loaded && entry.dirty) saveLater(client, leagueId, entry)
  for (const id of setup.leftLeagueIds ?? []) {
    if (entry.told.has(id)) continue
    entry.told.add(id)
    const name = leagues.find(league => league.leagueId === id)?.name ?? ''
    tellLeft(
      entry,
      name === ''
        ? 'A league you don’t administer was left out of this schedule.'
        : `${name} left this schedule: you no longer administer it.`
    )
  }
  keepRunDivisions(client, leagueId, entry)
}

/** What `readSchedulerRun` does; a later read's answer alone is taken in. */
async function readRun(
  client: TeamStationClient,
  leagueId: string,
  entry: Entry,
  opening: NonNullable<Entry['opening']>,
  seasoned: Promise<boolean>
): Promise<ScheduleSetup | undefined> {
  const { seasonId } = opening
  const isLatest = (): boolean => entry.opening === opening
  try {
    let setup: ScheduleSetup | undefined
    for (;;) {
      // Counted first: one made while the rest is on its way may miss it.
      const since = entry.edits
      if (entry.dirty || entry.writing != null)
        await write(client, leagueId, entry)
      await entry.settling
      if (setup != null && !isLatest()) return setup
      const answer = client.scheduleSetup(leagueId, { seasonId })
      // Its failure counts only in a league that has a season.
      answer.catch(() => undefined)
      setup = (await seasoned) ? await answer : undefined
      if (setup == null || !isLatest()) return setup
      const { loaded, seasonId: shown } = entry.state
      // A change made here meanwhile is of the season on show, and is saved in
      // it. This answer was read before it, and a group of the added leagues'
      // divisions is in both seasons: the run is read again.
      if (loaded && shown !== seasonId && entry.edits !== since) continue
      adopt(client, leagueId, seasonId, setup, since)
      return setup
    }
  } finally {
    // Before those who wait for this read look for another.
    if (isLatest()) entry.opening = undefined
  }
}

/**
 * Reads the setup of the run's own league in its season, and the run saved
 * with it. A change still to be saved goes first, so the answer holds it. The
 * read does not wait for `seasoned`, whether the league has a season, but its
 * answer does: with none it is not taken in, and this resolves undefined.
 */
export async function readSchedulerRun(
  client: TeamStationClient,
  leagueId: string,
  seasonId: string | undefined,
  seasoned: Promise<boolean> = Promise.resolve(true)
): Promise<ScheduleSetup | undefined> {
  const entry = entryOf(client, leagueId)
  const opening = { seasonId, read: Promise.resolve<unknown>(undefined) }
  entry.opening = opening
  const read = readRun(client, leagueId, entry, opening, seasoned)
  opening.read = read
  return await read
}

/** Has the run read, for a screen of it opened by its address. */
export async function openSchedulerRun(
  client: TeamStationClient,
  leagueId: string,
  seasonId: string | undefined
): Promise<RunState> {
  const entry = entryOf(client, leagueId)
  const opening = entry.opening
  if (opening?.seasonId === seasonId && opening != null) await opening.read
  if (!entry.state.loaded) await readSchedulerRun(client, leagueId, seasonId)
  // The screen under this one may have read it too meanwhile: the answer of
  // the later read alone is taken in.
  while (!entry.state.loaded)
    await (entry.opening?.read ?? readSchedulerRun(client, leagueId, seasonId))
  return entry.state
}

const today = (): string =>
  gameCalendarDay(
    new Date().toISOString(),
    Intl.DateTimeFormat().resolvedOptions().timeZone
  )

/** The season of a league to schedule: the one held, else its current one. */
export function seasonToRun(
  seasons: readonly SeasonSummary[],
  held?: string
): string | undefined {
  return seasons.some(season => season.id === held)
    ? held
    : currentSeason(seasons, today())?.id
}

/** Names an added league, by a read of its own. */
async function nameLeague(
  client: TeamStationClient,
  entry: Entry,
  leagueId: string
): Promise<void> {
  try {
    const { group } = await client.leagueBrief(leagueId)
    showLeague(entry, leagueId, {
      name: group.name,
      imageUrl: group.imageUrl,
      detail: group.locality == null ? '' : localityLabel(group.locality)
    })
  } catch {
    // Read again with the league.
  }
}

/**
 * Reads a league of the run: its name, its seasons and its season's setup. One
 * left with no season leaves the run.
 */
async function readLeague(
  client: TeamStationClient,
  leagueId: string,
  entry: Entry,
  league: RunLeague
): Promise<void> {
  const id = league.leagueId
  const token = {}
  entry.reads.set(id, token)
  entry.kept.set(id, [])
  entry.changed.delete(id)
  const current = (): boolean => entry.reads.get(id) === token
  // Practice settings on their way land first, for the setup says who has
  // practice dates. What marked the league until then is in the answer.
  const readSetup = async (seasonId: string): Promise<ScheduleSetup> => {
    await everyPracticeSettingsSettled(client)
    if (!current()) throw new Error('Another read took its place')
    entry.changed.delete(id)
    return await client.scheduleSetup(id, { seasonId })
  }
  try {
    // Its season as the run holds it, read beside the rest.
    const asked = league.seasonId
    const early = asked === undefined ? undefined : readSetup(asked)
    early?.catch(() => undefined)
    // Nothing but what is said of it waits for its name: without one it is
    // still scheduled.
    const named =
      league.name === '' ? nameLeague(client, entry, id) : Promise.resolve()
    const seasons = league.seasons ?? (await readEverySeason(client, id))
    if (!current()) return
    // One it no longer has gives way to its current one.
    const seasonId = seasonToRun(seasons, asked)
    if (seasonId == null) {
      await named
      if (!current()) return
      const name =
        entry.state.leagues.find(item => item.leagueId === id)?.name ?? ''
      removeRunLeague(client, leagueId, id)
      tellLeft(
        entry,
        `${name === '' ? 'A league' : name} left this schedule: it has no season.`
      )
      return
    }
    showLeague(entry, id, { seasons })
    if (seasonId !== asked) {
      change(client, leagueId, {})
      showLeague(entry, id, { seasonId })
    }
    const setup =
      early != null && seasonId === asked
        ? await early
        : await readSetup(seasonId)
    if (!current()) return
    showLeague(entry, id, {
      setup: (entry.kept.get(id) ?? []).reduce(
        (read, change) => change(read),
        setup
      ),
      error: ''
    })
    keepRunDivisions(client, leagueId, entry)
  } catch {
    if (current()) {
      // What is on show of it is old: the next screen of the run reads it.
      entry.changed.add(id)
      showLeague(entry, id, {
        error: 'This league could not load. Try again.'
      })
    }
  } finally {
    if (current()) {
      entry.reads.delete(id)
      entry.kept.delete(id)
    }
  }
}

/**
 * Shows what a save here changed of an added league's setup, over the answer
 * of a read already on its way too.
 */
export function changeRunSetup(
  client: TeamStationClient,
  leagueId: string,
  addedId: string,
  change: (setup: ScheduleSetup) => ScheduleSetup
): void {
  const entry = entryOf(client, leagueId)
  entry.kept.get(addedId)?.push(change)
  const setup = entry.state.leagues.find(
    league => league.leagueId === addedId
  )?.setup
  if (setup != null) showLeague(entry, addedId, { setup: change(setup) })
}

/**
 * Reads the run's added leagues that need it: one not read yet, one whose
 * last read failed, whatever is on show of it, and one marked changed since.
 * With `fresh`, all of them.
 */
export function readRunLeagues(
  client: TeamStationClient,
  leagueId: string,
  { fresh = false }: { fresh?: boolean } = {}
): void {
  const entry = entryOf(client, leagueId)
  for (const league of entry.state.leagues) {
    const id = league.leagueId
    if (
      fresh ||
      entry.changed.has(id) ||
      (league.setup == null && !entry.reads.has(id))
    )
      readLeague(client, leagueId, entry, league).catch(() => undefined)
  }
}

/**
 * Another screen saved this league's settings: every run that takes it in
 * reads its setup again the next time its Auto-Scheduler is on show.
 */
export function markLeagueChanged(
  client: TeamStationClient,
  leagueId: string
): void {
  for (const entry of runs.get(client)?.values() ?? []) {
    if (!entry.state.leagues.some(league => league.leagueId === leagueId))
      continue
    entry.changed.add(leagueId)
    show(entry, { marks: entry.state.marks + 1 })
  }
}

/** Whether the run has room for one more league. */
export function hasRunRoom({ leagues }: RunState): boolean {
  return leagues.length < MAX_RUN_LEAGUES - 1
}

/** Adds a league to the run, in its current season; false when it is in. */
export function addRunLeague(
  client: TeamStationClient,
  leagueId: string,
  league: Pick<RunLeague, 'leagueId' | 'name' | 'imageUrl' | 'detail'>
): boolean {
  const { state } = entryOf(client, leagueId)
  if (
    league.leagueId === leagueId ||
    !hasRunRoom(state) ||
    state.leagues.some(item => item.leagueId === league.leagueId)
  )
    return false
  change(client, leagueId, {
    leagues: [...state.leagues, { ...league, seasonId: undefined, error: '' }]
  })
  readRunLeagues(client, leagueId)
  return true
}

/** Takes a league out of the run, and its divisions out of every group. */
export function removeRunLeague(
  client: TeamStationClient,
  leagueId: string,
  removedId: string
): void {
  const entry = entryOf(client, leagueId)
  const { leagues, groups } = entry.state
  const removed = leagues.find(league => league.leagueId === removedId)
  if (removed == null) return
  entry.reads.delete(removedId)
  entry.changed.delete(removedId)
  change(client, leagueId, {
    leagues: leagues.filter(league => league !== removed),
    groups: withoutLeague(groups, removed)
  })
  keepRunDivisions(client, leagueId, entry)
}

/** Schedules another season of an added league. */
export function chooseRunSeason(
  client: TeamStationClient,
  leagueId: string,
  chosenId: string,
  seasonId: string
): void {
  const entry = entryOf(client, leagueId)
  const { leagues, groups } = entry.state
  const chosen = leagues.find(league => league.leagueId === chosenId)
  if (chosen == null || chosen.seasonId === seasonId) return
  entry.reads.delete(chosenId)
  change(client, leagueId, {
    leagues: leagues.map(league =>
      league === chosen
        ? { ...league, seasonId, setup: undefined, error: '' }
        : league
    ),
    groups: withoutLeague(groups, chosen)
  })
  readRunLeagues(client, leagueId)
}

function withoutLeague(
  groups: readonly CrossGroup[],
  { setup }: RunLeague
): readonly CrossGroup[] {
  const gone = new Set(setup?.divisions.map(division => division.id))
  return groupsOf(groups, id => !gone.has(id))
}

/**
 * The season of an added league the run schedules, for a screen of it opened
 * by its address: undefined when the league is not in the run, or has none.
 */
export async function runSeasonOf(
  client: TeamStationClient,
  leagueId: string,
  addedId: string,
  runSeasonId: string | undefined
): Promise<string | undefined> {
  const { leagues } = await openSchedulerRun(client, leagueId, runSeasonId)
  const league = leagues.find(item => item.leagueId === addedId)
  if (league == null) return undefined
  return seasonToRun(
    league.seasons ?? (await readEverySeason(client, addedId)),
    league.seasonId
  )
}

/** What a new group's divisions play at. */
const NEW_GROUP_SETTINGS = {
  fieldSize: '46/60',
  gameMinutes: 120,
  bufferMinutes: 15
} as const satisfies Partial<ScheduleSettings>

/** What a group's divisions play at alike, kept in each one's settings. */
export type GroupSettings = Pick<
  ScheduleSettings,
  'fieldSize' | 'gameMinutes' | 'bufferMinutes'
>

/** Which league of the run a division is in; undefined for its own league. */
function addedLeagueOf(
  { leagues }: RunState,
  divisionId: string
): string | undefined {
  return leagues.find(
    ({ setup }) =>
      setup?.divisions.some(division => division.id === divisionId) === true
  )?.leagueId
}

/**
 * Writes what a group plays at into these divisions' settings, each as it is
 * stored now, whatever else of it another screen saved since it was read.
 */
async function writeMembers(
  client: TeamStationClient,
  leagueId: string,
  divisionIds: readonly string[],
  settingsOf: () => Promise<GroupSettings>
): Promise<void> {
  const added = new Set(
    divisionIds.flatMap(
      id => addedLeagueOf(schedulerRun(client, leagueId), id) ?? []
    )
  )
  try {
    const group = await settingsOf()
    await Promise.all(
      divisionIds.map(async id => {
        // Its field priorities are the priority table's own: left out, they
        // stay as stored.
        const { fieldRanks: _kept, ...settings } = (
          await client.scheduleSettings(id)
        ).settings
        await client.saveScheduleSettings(id, { ...settings, ...group })
      })
    )
  } finally {
    // One that failed may have written some of them.
    for (const id of added) markLeagueChanged(client, id)
  }
}

/** Waits until no group's settings are on their way into its divisions. */
export async function runGroupsSettled(
  client: TeamStationClient,
  leagueId: string
): Promise<void> {
  await entryOf(client, leagueId).settling
}

/** The first "Group N" no group of the run is called. */
function newGroupName(groups: readonly CrossGroup[]): string {
  const names = new Set(groups.map(group => group.name))
  let number = groups.length + 1
  while (names.has(`Group ${number}`)) number++
  return `Group ${number}`
}

/** An id no other group of the run has. */
function newGroupId(groups: readonly CrossGroup[]): string {
  let id: string
  do id = `grp_${Math.random().toString(36).slice(2, 12)}`
  while (groups.some(group => group.id === id))
  return id
}

/**
 * Groups divisions of the run: those in no group join the one another of them
 * is in, at the interleague games of its first division, or else make a new
 * one, in a colour no other group has and with none of those games. They are
 * grouped at once; the answer is that what the group plays at is in their
 * settings, and when that fails they are grouped no more.
 */
export async function groupRunDivisions(
  client: TeamStationClient,
  leagueId: string,
  divisionIds: readonly string[]
): Promise<void> {
  const entry = entryOf(client, leagueId)
  const { groups } = entry.state
  const isIn = (group: CrossGroup): boolean =>
    group.divisionIds.some(id => divisionIds.includes(id))
  const joined = groups.find(isIn)
  const joining = divisionIds.filter(
    id => !groups.some(group => group.divisionIds.includes(id))
  )
  if (joining.length < (joined == null ? 2 : 1)) return
  if (joined == null && groups.length === MAX_CROSS_GROUPS)
    throw new Error(
      `A schedule holds at most ${MAX_CROSS_GROUPS} division groups.`
    )
  const used = new Set(groups.map(group => group.tint))
  const free = TEAM_TINTS.filter(tint => !used.has(tint))
  change(client, leagueId, {
    groups:
      joined == null
        ? [
            ...groups,
            {
              id: newGroupId(groups),
              name: newGroupName(groups),
              tint: free[Math.floor(Math.random() * free.length)],
              divisionIds: joining,
              interleagueGames: evenInterleagueGames(joining, 0),
              exhibition: false
            }
          ]
        : groups.map(group =>
            group === joined
              ? {
                  ...group,
                  divisionIds: [...group.divisionIds, ...joining],
                  interleagueGames: {
                    ...group.interleagueGames,
                    ...evenInterleagueGames(
                      joining,
                      group.interleagueGames[group.divisionIds[0]]
                    )
                  }
                }
              : group
          )
  })
  const write = entry.settling.then(async () => {
    await writeMembers(client, leagueId, joining, async () => {
      if (joined == null) return NEW_GROUP_SETTINGS
      const { fieldSize, gameMinutes, bufferMinutes } = (
        await client.scheduleSettings(joined.divisionIds[0])
      ).settings
      return { fieldSize, gameMinutes, bufferMinutes }
    })
  })
  entry.settling = write.catch(() => undefined)
  try {
    await write
  } catch {
    change(client, leagueId, {
      groups: groupsOf(entry.state.groups, id => !joining.includes(id))
    })
    throw new Error('The divisions could not be grouped. Try again.')
  }
}

/** Takes a division out of its group, which goes with its last but one. */
export function ungroupRunDivision(
  client: TeamStationClient,
  leagueId: string,
  divisionId: string
): void {
  const { groups } = schedulerRun(client, leagueId)
  const kept = groupsOf(groups, id => id !== divisionId)
  if (kept !== groups) change(client, leagueId, { groups: kept })
}

/**
 * Changes what a group is called, or how its teams play each other: its
 * interleague games for the divisions named, the others' as they were.
 */
export function changeRunGroup(
  client: TeamStationClient,
  leagueId: string,
  groupId: string,
  changes: Partial<Pick<CrossGroup, 'name' | 'interleagueGames' | 'exhibition'>>
): void {
  change(client, leagueId, {
    groups: schedulerRun(client, leagueId).groups.map(group =>
      group.id === groupId
        ? keepGroupDivisions(
            {
              ...group,
              ...changes,
              interleagueGames: {
                ...group.interleagueGames,
                ...changes.interleagueGames
              }
            },
            () => true
          )
        : group
    )
  })
}

/** Whether a game between two divisions of the run counts in both. */
export function setRunCountInBoth(
  client: TeamStationClient,
  leagueId: string,
  countInBoth: boolean
): void {
  change(client, leagueId, { countInBoth })
}
