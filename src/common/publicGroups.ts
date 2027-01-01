import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  asValue,
  type Cleaner,
  type ObjectCleaner
} from 'cleaners'

import { asLiteral } from './asLiteral'
import { withEventMetadata } from './eventInfo'
import { asStoredGameRules, type StoredGameRules } from './gameRules/stored'
import { asHardHitMph } from './hardHit'
import { asLeagueAgeCutoff } from './leagueAge'
import { asLocality } from './locality'
import { asOfficialResult } from './officialResult'
import {
  asPlayerNamePrivacy,
  DEFAULT_PLAYER_NAME_PRIVACY
} from './playerNamePrivacy'
import { asPlayingTimeRules } from './playingTimeRules'
import { asRole } from './roles'
import { asSeasonRef, type SeasonRef } from './seasons'
import { asServedGameRules } from './servedGameRules'

const nullable =
  <T>(clean: (raw: unknown) => T) =>
  (raw: unknown): T | null =>
    raw == null ? null : clean(raw)
const cleanPublicGroup = asObject({
  id: asString,
  kind: asLiteral('league', 'division', 'team'),
  name: asString,
  imageUrl: nullable(asString),
  locality: nullable(asLocality),
  startsOn: asOptional(nullable(asString), null),
  endsOn: asOptional(nullable(asString), null),
  timezone: asOptional(asString, 'UTC'),
  external: asOptional(asBoolean, false),
  parentNames: asOptional(asArray(asString), []),
  /** A division's or team's parent league, so a picker can keep to one. */
  leagueId: asOptional(nullable(asString), null),
  /**
   * A division's league's picture, signed, which the division is drawn with when
   * it has none of its own; null for a team or a league, and absent on older
   * servers.
   */
  leaguePictureUrl: asOptional(nullable(asString), null),
  /**
   * A division's season; null for a division in no season, a league or a
   * team, and absent on older servers.
   */
  season: asOptional(nullable(asSeasonRef), null),
  /** True when a division's dates are its own rather than its season's. */
  datesOverridden: asOptional(asBoolean, false)
})
/**
 * A group as every public answer carries it. The cleaner always fills
 * `season` and `datesOverridden`; a group built by hand may leave them out.
 */
export type PublicGroup = Omit<
  ReturnType<typeof cleanPublicGroup>,
  'season' | 'datesOverridden'
> & {
  season?: SeasonRef | null
  datesOverridden?: boolean
  leagueAgeCutoff?: string | null
}
export const asPublicGroup: ObjectCleaner<PublicGroup> = cleanPublicGroup
/** The settings returned on group detail and on saving a group. */
export const asEditableGroup: Cleaner<PublicGroup> = asObject({
  ...asPublicGroup.shape,
  leagueAgeCutoff: asEither(asNull, asOptional(asLeagueAgeCutoff))
})
/**
 * A row of a public search or suggestion: a group, and for a team the divisions
 * it is in, newest first, and its staff as public short names, coaches first.
 * No other answer carries these, and absent means not loaded, not none.
 */
export const asSearchRow = asObject({
  ...asPublicGroup.shape,
  divisionNames: asOptional(asArray(asString)),
  staffNames: asOptional(asArray(asString))
})
export type SearchRow = PublicGroup & {
  divisionNames?: string[]
  staffNames?: string[]
}
export const asPublicGame = withEventMetadata(
  asObject({
    id: asString,
    homeTeam: asObject({ id: asString, name: asString }),
    awayTeam: asObject({ id: asString, name: asString }),
    divisionId: nullable(asString),
    startAt: asString,
    venue: nullable(asString),
    exhibition: asOptional(asBoolean, false),
    timezone: asOptional(asString, 'UTC'),
    videoCount: asOptional(asNumber, 0),
    pendingApproval: asOptional(asBoolean, false),
    pendingRequestId: asOptional(nullable(asString), null),
    homeTeamExternal: asOptional(asBoolean, false),
    awayTeamExternal: asOptional(asBoolean, false),
    status: asString,
    homeScore: nullable(asNumber),
    awayScore: nullable(asNumber),
    /** A final game's official result; its official scores are the scores above. */
    officialResult: asOptional(asOfficialResult, null),
    cancellationReason: nullable(asString),
    withdrawnByTeamId: nullable(asString),
    withdrawnByTeamName: asOptional(nullable(asString), null)
  })
)
export type PublicGame = ReturnType<typeof asPublicGame>
const cleanPublicStaff = asObject({
  /**
   * Their account, whose id picks their tile's colour (`personTint`); empty
   * from an older server, which sent none.
   */
  userId: asOptional(asString, ''),
  name: asString,
  roles: asArray(asString),
  avatarUrl: asOptional(nullable(asString), null),
  inheritedFrom: asOptional(
    nullable(
      asObject({
        level: asLiteral('division', 'league'),
        role: asRole
      })
    )
  )
})
function asPublicStaff(
  raw: unknown
): ReturnType<typeof cleanPublicStaff> & { isHeadCoach?: boolean } {
  const person = cleanPublicStaff(raw)
  if (typeof raw === 'object' && raw != null && 'isHeadCoach' in raw)
    return { ...person, isHeadCoach: asBoolean(raw.isHeadCoach) }
  return person
}
/** A level's stored Game Rules: null for none, undefined where not served. */
const storedOrLeftOut = (raw: unknown): StoredGameRules | null | undefined =>
  raw == null ? raw : asStoredGameRules(raw)

const cleanGroupDetail = asObject({
  group: asEditableGroup,
  parents: asArray(asPublicGroup),
  children: asArray(asPublicGroup),
  participatingDivisions: asArray(asPublicGroup),
  competingTeams: asArray(asPublicGroup),
  staff: asArray(asPublicStaff),
  games: asArray(asPublicGame),
  custodian: asOptional(nullable(asPublicGroup), null),
  /** Placeholder teams this group keeps; a league's only. */
  keptTeams: asOptional(asArray(asPublicGroup), []),
  /** For a league: which of its divisions each of its teams is in. */
  teamDivisions: asOptional(
    asArray(asObject({ teamId: asString, divisionIds: asArray(asString) })),
    []
  ),
  /**
   * For a league: how many teams play in each of its divisions, another
   * league's too. A division with none is left out. Absent on older servers.
   */
  divisionTeams: asOptional(
    asArray(asObject({ divisionId: asString, teams: asNumber }))
  ),
  /**
   * For a league: the calendar day (UTC) each team it lists was made, which
   * places a team in no dated division. Empty from older servers.
   */
  teamsCreated: asOptional(
    asArray(asObject({ teamId: asString, createdOn: asString })),
    []
  ),
  canViewPrivate: asOptional(asBoolean, false),
  /**
   * Anybody signed in who is not a member of this team, following it or
   * not: the team page shows names without pictures, the schedule and each
   * game's score, and says the figures and the video are for members. False
   * for members, for nobody signed in, and on every division and league.
   */
  nonMemberView: asBoolean,
  canManage: asBoolean,
  /**
   * An administrator, coach or assistant of this group: they open anybody on
   * its people list and give or take away every role there but Admin.
   */
  canManagePeople: asOptional(asBoolean),
  /**
   * Whether this viewer reads the group's people list with its photos: its
   * members and role holders. A division's and league's People tab is theirs.
   */
  canSeePeople: asOptional(asBoolean),
  /**
   * An administrator, coach, assistant or scorekeeper of this team: they add
   * and create its players. False on every division and league.
   */
  canManageRoster: asOptional(asBoolean, false),
  /**
   * A signed-in administrator of a division's league (never an API token):
   * they add the division to one of the league's seasons or take it out.
   * False on a league-less division, a team and a league, and absent on older
   * servers.
   */
  canChangeSeason: asOptional(asBoolean, false),
  /** What this level stores: null is Default, which inherits. */
  playerNamePrivacy: asOptional(asEither(asNull, asPlayerNamePrivacy), null),
  /** The format this level's players are shown in. */
  playerNamePrivacyFormat: asOptional(
    asPlayerNamePrivacy,
    DEFAULT_PLAYER_NAME_PRIVACY
  ),
  /** The closest levels whose value won; empty for no inheritance. */
  playerNamePrivacyInheritedFrom: asOptional(
    asArray(
      asObject({
        kind: asValue('league', 'division', 'team'),
        id: asString,
        name: asString
      })
    ),
    () => []
  ),
  /**
   * A division's or team's own Playing Time Rules, for its administrators
   * only: null is none on a division, and on a team follows its division's.
   */
  playingTimeRules: asOptional(nullable(asPlayingTimeRules), null),
  /**
   * A division's own hard-hit speed, in mph, for its administrators only: null
   * is the default (`DEFAULT_HARD_HIT_MPH`).
   */
  hardHitMph: asOptional(nullable(asHardHitMph), null),
  /**
   * For a team's administrators: the rules of the managing division it
   * follows, the latest-starting one that has rules, or null for none.
   */
  divisionPlayingTimeRules: asOptional(
    nullable(
      asObject({
        division: asObject({ id: asString, name: asString }),
        rules: asPlayingTimeRules
      })
    ),
    null
  ),
  /**
   * The Game Rules this level stores itself, for its administrators only:
   * null is none set here, so it follows its league, or Baseball. Left out
   * for a team in a league or a division, which sets none of its own.
   */
  gameRules: storedOrLeftOut,
  /** What a division's league stores, beside its `gameRules`. */
  leagueGameRules: storedOrLeftOut,
  /**
   * The Game Rules this group resolves to, with where each switch came from;
   * for a team, through the division it plays in. Left out when the answer
   * carries none, or none this app can read.
   */
  resolvedGameRules: asServedGameRules
})
export type GroupDetail = ReturnType<typeof cleanGroupDetail>

/** A group's detail; a Game Rules field the answer does not carry is left out. */
export function asGroupDetail(raw: unknown): GroupDetail {
  const detail = cleanGroupDetail(raw)
  if (detail.gameRules === undefined) delete detail.gameRules
  if (detail.leagueGameRules === undefined) delete detail.leagueGameRules
  if (detail.resolvedGameRules === undefined) delete detail.resolvedGameRules
  return detail
}

/**
 * A division or a league alone (`view=brief`): these three as `GroupDetail` has
 * them.
 */
export const asGroupBrief = asObject({
  group: asPublicGroup,
  parents: asArray(asPublicGroup),
  canSeePeople: asOptional(asBoolean, false)
})
export type GroupBrief = ReturnType<typeof asGroupBrief>

/** A team alone (`view=brief`): the same, and the divisions it plays in. */
export const asTeamBrief = asObject({
  ...asGroupBrief.shape,
  participatingDivisions: asArray(asPublicGroup)
})
export type TeamBrief = ReturnType<typeof asTeamBrief>
