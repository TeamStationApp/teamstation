import { compareNames } from '../../common/nameOrder'
import type { GroupDetail, PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { divisionInSeason } from './seasonNames'

/** The teams the League page's Teams tab shows at first. */
export const TEAMS_FIRST = 5
/** The teams each More adds. */
export const TEAMS_MORE = 10

/** One team of the League page's Teams tab. */
export interface LeagueTeam {
  team: PublicGroup
  /** A child of the league, which can leave it; else a placeholder it keeps. */
  child: boolean
  /**
   * Its divisions in this league, newest start first, each named with its
   * season, and with its dates when another of them is named the same.
   */
  divisions: Array<{ id: string; label: string }>
}

/** By start date, newest first and those with none last, then by name. */
function newestFirst(a: PublicGroup, b: PublicGroup): number {
  const [first, second] = [a.startsOn ?? '', b.startsOn ?? '']
  if (first !== second) return first < second ? 1 : -1
  const name = compareNames(a.name, b.name)
  return name !== 0 ? name : a.id < b.id ? -1 : 1
}

function divisionLabels(
  divisions: readonly PublicGroup[]
): LeagueTeam['divisions'] {
  const named = divisions.map(division => ({
    division,
    label: divisionInSeason(division.name, division.season)
  }))
  const times = new Map<string, number>()
  for (const { label } of named) times.set(label, (times.get(label) ?? 0) + 1)
  return named.map(({ division, label }) => ({
    id: division.id,
    label:
      times.get(label) === 1
        ? label
        : `${label} · ${seasonPeriodLabel(division.startsOn ?? null, division.endsOn ?? null)}`
  }))
}

/**
 * The league's teams and the placeholder teams it keeps, each once, most
 * recent first: by the newest start date among a team's divisions in this
 * league, or the day it was made when none of them has one; those of the same
 * day by name. A placeholder in no division is among them: nothing else on
 * the League page opens it.
 */
export function leagueTeamRows(
  detail: Pick<
    GroupDetail,
    'children' | 'keptTeams' | 'teamDivisions' | 'teamsCreated'
  >
): LeagueTeam[] {
  const divisions = new Map(
    detail.children
      .filter(child => child.kind === 'division')
      .map(child => [child.id, child])
  )
  const playsIn = new Map(
    detail.teamDivisions.map(row => [row.teamId, row.divisionIds])
  )
  const createdOn = new Map(
    detail.teamsCreated.map(row => [row.teamId, row.createdOn])
  )
  const rows = new Map<string, LeagueTeam & { day: string }>()
  const add = (team: PublicGroup, child: boolean): void => {
    if (rows.has(team.id)) return
    const its = (playsIn.get(team.id) ?? [])
      .flatMap(id => divisions.get(id) ?? [])
      .sort(newestFirst)
    const newest = its[0]?.startsOn ?? ''
    rows.set(team.id, {
      team,
      child,
      divisions: divisionLabels(its),
      day: newest === '' ? (createdOn.get(team.id) ?? '') : newest
    })
  }
  for (const child of detail.children)
    if (child.kind === 'team') add(child, true)
  for (const kept of detail.keptTeams) add(kept, false)
  return [...rows.values()].sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? 1 : -1
    const name = compareNames(a.team.name, b.team.name)
    return name !== 0 ? name : a.team.id < b.team.id ? -1 : 1
  })
}
