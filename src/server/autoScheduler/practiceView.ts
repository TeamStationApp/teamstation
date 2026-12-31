import { gameCalendarDay } from '../../common/gameTime'
import type { PracticeBookedOver } from '../../common/practicePreviews'
import type {
  PlannedPractice,
  PracticeInput
} from '../../common/practiceScheduler/types'
import type {
  OptionPractices,
  PracticeField,
  PreviewOptionPractices,
  SchedulePreview,
  SharedCoaches
} from '../../common/schedulePreviews'
import type { PracticeSnapshot } from './practiceInput'

// What a preview shows of its practices, worked out from what they were
// built from: for a practice preview as it is read, and for a schedule
// preview once, when its device's result is stored.

/**
 * For each placed practice that joins a published practice of its division,
 * at the same field and start, the teams of the practices it joins, at most
 * as many as its date window shares a slot with. Those
 * published practices are the input's field holds that name their team.
 */
export function joinedTeamIds(
  input: PracticeInput,
  practices: readonly PlannedPractice[]
): Record<string, string[]> {
  const published = new Map<string, string[]>()
  for (const { divisionId, teamId, fieldId, start } of input.fieldBusy) {
    if (divisionId === undefined || teamId === undefined) continue
    const key = JSON.stringify([divisionId, fieldId, start])
    const teams = published.get(key)
    if (teams === undefined) published.set(key, [teamId])
    else if (!teams.includes(teamId)) teams.push(teamId)
  }
  const divisions = new Map(
    input.divisions.map(division => [division.id, division])
  )
  const shareOf = ({ divisionId, startAt }: PlannedPractice): number => {
    const division = divisions.get(divisionId)
    if (division == null) return 0
    const day = gameCalendarDay(startAt, division.timezone)
    const block = division.settings.blocks.find(
      ({ from, until }) => from <= day && day <= until
    )
    return block?.shareTeams ?? 0
  }
  const joined: Record<string, string[]> = {}
  for (const practice of practices) {
    const holding = published.get(
      JSON.stringify([
        practice.divisionId,
        practice.fieldId,
        Date.parse(practice.startAt)
      ])
    )
    if (holding === undefined) continue
    const teams = holding
      .filter(team => team !== practice.teamId)
      .slice(0, shareOf(practice))
    if (teams.length > 0) joined[practice.key] = teams
  }
  return joined
}

/**
 * For each placed practice that overlaps another league's booking on its
 * field, that league and what it booked, from the stored snapshot. Soft
 * busy times on a field overlap one another (leagues book over each other),
 * so each field's are sorted by start with a running maximum end, and a
 * practice bisects for the last one starting before it ends: that prefix's
 * longest reaches past its start exactly when one of them overlaps it.
 */
export function bookedOver(
  snapshot: PracticeSnapshot,
  practices: readonly PlannedPractice[]
): Record<string, PracticeBookedOver> {
  const named = snapshot.softBookings ?? {}
  const byField = new Map<
    string,
    Array<{ start: number; reach: number; ref: string }>
  >()
  for (const busy of snapshot.input.softFieldBusy ?? []) {
    const list = byField.get(busy.fieldId) ?? []
    list.push({ start: busy.start, reach: busy.end, ref: busy.ref })
    byField.set(busy.fieldId, list)
  }
  for (const list of byField.values()) {
    list.sort((a, b) => a.start - b.start)
    // Each entry keeps the furthest end of its prefix and the time holding it.
    for (let index = 1; index < list.length; index++)
      if (list[index - 1].reach > list[index].reach) {
        list[index].reach = list[index - 1].reach
        list[index].ref = list[index - 1].ref
      }
  }
  const over: Record<string, PracticeBookedOver> = {}
  for (const practice of practices) {
    const list = byField.get(practice.fieldId)
    if (list == null) continue
    const start = Date.parse(practice.startAt)
    const end = Date.parse(practice.endAt)
    let low = 0
    let high = list.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (list[middle].start < end) low = middle + 1
      else high = middle
    }
    const last = list[low - 1]
    const booking = last == null ? undefined : named[last.ref]
    if (last != null && last.reach > start && booking != null)
      over[practice.key] = booking
  }
  return over
}

/** One league's practices in a schedule preview: what they are built from. */
export interface LeaguePractices extends PracticeSnapshot {
  leagueId: string
}

/**
 * What a schedule preview stores of its options' practices beside what they
 * were built from: all that its page shows, so a read works nothing out.
 */
export interface StoredPractices extends Pick<
  SchedulePreview,
  'practiceFields' | 'joinedTeams' | 'sharedCoaches'
> {
  options: PreviewOptionPractices[]
}

/**
 * For each league that keeps a head coach's teams apart, the lists of the
 * run's teams with one head coach, no coach named.
 */
function sharedCoachesOf(
  leagues: readonly LeaguePractices[],
  runTeams: ReadonlySet<string>
): SharedCoaches[] {
  return leagues.flatMap(({ input }) => {
    const byCoach = new Map<string, string[]>()
    for (const [team, coach] of Object.entries(input.headCoaches)) {
      if (!runTeams.has(team)) continue
      const teams = byCoach.get(coach)
      if (teams === undefined) byCoach.set(coach, [team])
      else teams.push(team)
    }
    const teams = [...byCoach.values()].filter(list => list.length > 1)
    return teams.length === 0
      ? []
      : [{ divisionIds: input.divisions.map(division => division.id), teams }]
  })
}

/**
 * An uploaded result's practices as they are stored, each under a key from
 * `keyOf`: with the teams each joins, the league each is booked over, and
 * the names and zone of every field they are on.
 */
export function storedPractices(
  leagues: readonly LeaguePractices[],
  options: readonly OptionPractices[],
  { runTeams, keyOf }: { runTeams: ReadonlySet<string>; keyOf: () => string }
): StoredPractices {
  const leagueOf = new Map(
    leagues.flatMap(league =>
      league.input.divisions.map(division => [division.id, league] as const)
    )
  )
  const used = new Set<string>()
  const joinedTeams = new Map<string, string>()
  const stored = options.map((option): PreviewOptionPractices => {
    if ('failed' in option) return { practicesFailed: true }
    const practices = option.practices.map(practice => ({
      ...practice,
      key: keyOf()
    }))
    const byLeague = new Map<LeaguePractices, PlannedPractice[]>()
    for (const practice of practices) {
      used.add(practice.fieldId)
      const league = leagueOf.get(practice.divisionId)!
      const own = byLeague.get(league)
      if (own === undefined) byLeague.set(league, [practice])
      else own.push(practice)
    }
    const joined: Record<string, string[]> = {}
    const over: Record<string, PracticeBookedOver> = {}
    for (const [league, own] of byLeague) {
      const found = joinedTeamIds(league.input, own)
      Object.assign(joined, found)
      Object.assign(over, bookedOver(league, own))
      for (const team of Object.values(found).flat())
        if (!runTeams.has(team))
          joinedTeams.set(team, league.teamNames[team] ?? 'Team')
    }
    return {
      practices,
      shortfalls: option.shortfalls,
      joinedTeamIds: joined,
      bookedOver: over
    }
  })
  const fields = new Map<string, PracticeField>()
  for (const league of leagues)
    for (const field of league.fields ?? [])
      if (used.has(field.id)) fields.set(field.id, field)
  return {
    options: stored,
    practiceFields: [...fields.values()],
    joinedTeams: [...joinedTeams].map(([id, name]) => ({ id, name })),
    sharedCoaches: sharedCoachesOf(leagues, runTeams)
  }
}
