import type { GroupDetail, PublicGroup } from '../../common/publicGroups'
import type { OrgsDivision, OrgsLeague } from './OrgsTab'

/**
 * What a team's Orgs tab lists, from its group read: its own parent league,
 * and every division it is in, managed or competing, each once. The read
 * names only what the viewer may see, so nothing else is hidden here.
 */
export function teamOrgs(detail: GroupDetail | undefined): {
  league: OrgsLeague | null
  divisions: OrgsDivision[]
} {
  if (detail == null) return { league: null, divisions: [] }
  const parent = detail.parents.find(group => group.kind === 'league')
  const seen = new Set<string>()
  const divisions: OrgsDivision[] = []
  const add = (group: PublicGroup): void => {
    if (group.kind !== 'division' || seen.has(group.id)) return
    seen.add(group.id)
    divisions.push({
      id: group.id,
      name: group.name,
      imageUrl: group.imageUrl,
      leagueId: group.leagueId ?? null,
      // A league division's first parent name is its league's.
      leagueName:
        group.leagueId == null ? null : (group.parentNames[0] ?? null),
      leaguePictureUrl: group.leaguePictureUrl ?? null,
      season: group.season ?? null,
      startsOn: group.startsOn ?? null
    })
  }
  detail.parents.forEach(add)
  detail.participatingDivisions.forEach(add)
  return {
    league:
      parent == null
        ? null
        : { id: parent.id, name: parent.name, imageUrl: parent.imageUrl },
    divisions
  }
}
