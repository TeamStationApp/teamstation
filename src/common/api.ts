import {
  asArray,
  asBoolean,
  asEither,
  asNumber,
  asObject,
  asOptional,
  asString,
  asTuple,
  asUnknown,
  asValue,
  type Cleaner,
  type ObjectCleaner
} from 'cleaners'

import {
  type AccountPicture,
  type AccountSettings,
  asAccountEmailPending,
  asAccountSettings
} from './accountSettings'
import { asAdvancedBattingLine, asAdvancedPitchingLine } from './advancedStats'
import {
  type AgeView,
  type AppleRange,
  asAgeView,
  asPersonAge,
  type PersonAge
} from './age'
import {
  API_KEY_AREAS,
  type ApiKey,
  type ApiKeyCreate,
  asApiKey,
  asApiKeys
} from './apiKeys'
import { asLiteral } from './asLiteral'
import { asChatBoxCursor } from './chatHistory'
import { CHAT_KINDS_HEADER, NEWER_CHAT_KINDS } from './chatKinds'
import { type Approval, asApproval, asBuildsLink } from './distribution'
import {
  asCrossSchedule,
  asDivisionScheduleSettings,
  asScheduleSetup,
  asSetupField,
  type CrossSchedule,
  type DivisionScheduleSettings,
  type ScheduleSettings,
  type ScheduleSetup,
  type ScheduleSetupChoice,
  type SetupField
} from './divisionScheduling'
import {
  type ApiError,
  asApiError,
  HttpError,
  isAgeRequired,
  isUpdateRequired
} from './errors'
import {
  asEventInfo,
  asEventLocation,
  asRsvp,
  type EventInfo,
  type Rsvp,
  type TeamEventInput,
  withEventMetadata
} from './eventInfo'
import {
  asEventPlaces,
  type EventPlace,
  type EventPlaceKind
} from './eventPlaces'
import { DEFAULT_FENCE_DISTANCE_FT } from './fenceDistance'
import {
  asGameScheduleProposal,
  asGameScheduling,
  type GameProposal,
  type GameScheduleProposal
} from './gameApprovals'
import {
  asGamePlan,
  asPlanColumnCell,
  type GamePlan,
  type PlanColumnCell
} from './gamePlan'
import { asGameRecap, type GameRecap } from './gameRecap'
import { asGameRulesForGame, type GameRulesForGame } from './gameRules/forGame'
import type { HomeRunAnswer, StoredGameRules } from './gameRules/stored'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from './gameSocket'
import type { GameStatistics, StatisticsQuery } from './gameStatistics'
import {
  asGroupRef,
  type CreateGroup,
  type GroupKind,
  type GroupRef,
  isRecord
} from './groupCreation'
import {
  asParentPreview,
  type ParentAction,
  type ParentPreview
} from './groupLinks'
import { asGuests } from './guests'
import { asCount, asCurrentPlay, asGumboPlay, asIsoTime } from './gumboPlay'
import type { HardHitChoice } from './hardHit'
import type { LeaguePlayerRegistration } from './leagueAge'
import { leagueAssessmentClient } from './leagueAssessmentClient'
import { leagueDraftClient } from './leagueDraftClient'
import {
  asLeagueFieldWindows,
  type LeagueFieldWindows
} from './leagueFieldWindows'
import { asLeagueTimes, type LeagueTimes } from './leagueTimesSummary'
import { asLocality, type Locality } from './locality'
import {
  asModelSettingsAnswer,
  type ModelSettingsAnswer,
  type StoredModelSettings
} from './modelSettings'
import {
  asNodeAccounts,
  type NodeAccount,
  type NodeAccountChange
} from './nodeAdministration'
import {
  asNodeSettings,
  asScoreboardOverlay,
  asSponsorSettings,
  type NodeSettings,
  type NodeSettingsSave,
  type ScoreboardOverlay,
  type SponsorSettings
} from './nodeSettings'
import {
  asNotification,
  asNotificationPage,
  type Notification,
  type PlayerAddTold,
  type RelationshipRequestInput
} from './notifications'
import { type AnalyticsSink, observeApi } from './observability/apiEvents'
import {
  asForfeitAnswer,
  asGameForfeit,
  asOfficialResult,
  type ForfeitAnswer,
  type ForfeitBody,
  type GameForfeit
} from './officialResult'
import { asOnboarding, type Onboarding } from './onboarding'
import { calibratePasswordCosts } from './passwordCalibration'
import {
  asArgonParameters,
  asClientHash,
  asNewPasswordParameters,
  checkNewPassword,
  clientHashesOf,
  clientParameters,
  type ClientPasswordCosts,
  normalizedParameters,
  type PasswordKdf,
  type ResetAuthorization
} from './passwordProtocol'
import type { AvailablePicture } from './pictureCatalog'
import type { PlanSameDay } from './planWarnings'
import {
  asPlayerNamePrivacy,
  type PlayerNamePrivacy
} from './playerNamePrivacy'
import type {
  ExistingRosterPlayer,
  NewRosterPlayer,
  PersonSettings,
  PlayerSettings
} from './playerSettings'
import { asStatSplit, asStatSplitBy } from './playerStatSplits'
import { asPlayingTimeRules, type PlayingTimeRules } from './playingTimeRules'
import {
  asPracticePreparation,
  asPracticePreview,
  type PracticePreview
} from './practicePreviews'
import { asPracticeSettings, type PracticeSettings } from './practiceSettings'
import {
  asEditableGroup,
  asGroupBrief,
  asGroupDetail,
  asPublicGame,
  asPublicGroup,
  asSearchRow,
  asTeamBrief,
  type GroupBrief,
  type GroupDetail,
  type PublicGame,
  type PublicGroup,
  type SearchRow,
  type TeamBrief
} from './publicGroups'
import { asReplayBoxScore } from './replay/replayBoxSchema'
import { asRole, asRoleFlag, type Role, type RoleFlag } from './roles'
import type { ClearReview, ClearSelection } from './scheduleClearing'
import { asPreparedPreview } from './schedulePreviews'
import {
  type AddedGame,
  asGameToReschedule,
  asLatestPreview,
  asPublication,
  asSchedulePreview,
  type BuildSession,
  type GameToReschedule,
  type LatestPreview,
  type PreviewRequest,
  type Publication,
  type SchedulePreview
} from './schedulePreviews'
import { EngineFailureError } from './scheduler/wire'
import { asScoreboardState, type ScoreboardState } from './scoreboard'
import {
  cleanAction,
  type Problem,
  SCORING_FEATURES,
  type ScoringAction
} from './scoring/actions'
import { asScoringAuthorship } from './scoring/authorship'
import type { BoardLine } from './scoring/boardLineTypes'
import {
  asDefaultLineup,
  asSideLineups,
  type DefaultLineup,
  type Lineup,
  type LineupChange,
  type LineupPerson,
  type SideLineups
} from './scoring/lineupHistory'
import { asSwapEffect } from './scoring/playsLost'
import { withReaderNames } from './scoring/readerNames'
import type { ReopenEffect } from './scoring/reopenEffect'
import {
  asSaidRosterCommand,
  type SaidRosterCommand
} from './scoring/rosterCommands'
import {
  asScoringMutation,
  type ScoringMutation
} from './scoring/scoringMutation'
import type {
  LineupRecovery,
  SaveChange,
  SaveHandoff,
  SessionLog,
  StoredGame
} from './scoring/session'
import {
  ALL_POSITIONS,
  EMPTY_SPOT,
  type Position,
  type Side
} from './scoring/state'
import { SCORING_FEATURE_HEADER } from './scoring/teamRecord'
import { SEARCH_RESULTS_MAX } from './search/types'
import {
  asSeasonDetail,
  asSeasonPage,
  asSeasonPlayer,
  asSeasonPlayerPage,
  asSeasonPlayersSaved,
  asSeasonRef,
  type CreateSeason,
  type CreateSeasonPlayer,
  type SeasonDetail,
  type SeasonPage,
  type SeasonPlayer,
  type SeasonPlayerChanges,
  type SeasonPlayerPage,
  type SeasonPlayersSaved,
  type SeasonRef,
  type UpdateSeason
} from './seasons'
import {
  asGameRulesAnswer,
  asTeamRulesAnswer,
  type GameRulesAnswer,
  type TeamRulesAnswer
} from './servedGameRules'
import { type ServerSentEvent, serverSentEvents } from './serverSentEvents'
import type {
  GameSponsors,
  SampleVideo,
  SponsoredRow,
  SponsoredTextColor,
  SponsorMediaPurpose,
  SponsorRowsQuery,
  SponsorState,
  UploadedSponsorMedia
} from './sponsors/types'
import {
  asGameSponsors,
  asSampleVideo,
  asSponsoredRows,
  asSponsorState,
  asUploadedSponsorMedia
} from './sponsors/wire'
import { asStatFlags, BASEBALL_STAT_FLAGS, type StatFlags } from './statFlags'
import {
  asTvLoginPreview,
  asTvLoginRequest,
  type TvLoginPreview,
  type TvLoginRequest,
  type TvPlatform
} from './tvLogin'
import {
  asOptionalUmpireAvailability,
  asUmpireAvailabilityAnswer,
  asUmpireColumn,
  asUmpireCommitments,
  asUmpireDivisions,
  asUmpireGameRow,
  asUmpireLeaderboard,
  asUmpireLeagues,
  asUmpireLevel,
  asUmpireLevels,
  asUmpireNotificationSettings,
  asUmpirePeople,
  asUmpireSchedule,
  asUmpireScheduleHead,
  asUmpireSettings,
  asUmpireTypes,
  withoutAbsentAvailability
} from './umpireCleaners'
import type { UmpireEdit } from './umpireEdits'
import type {
  UmpireAvailability,
  UmpireCertification,
  UmpireDivision,
  UmpireLevel,
  UmpireNotificationSettings,
  UmpirePerson,
  UmpireSettings,
  UmpireType,
  UmpireTypeCount
} from './umpires'
import type {
  UmpireColumn,
  UmpireGameRow,
  UmpireLeaderboard,
  UmpireLeaderboardQuery,
  UmpireLeague,
  UmpireSchedule
} from './umpireSchedule'
import type { UmpireSortKey } from './umpireSort'
import { asUnrostered } from './unroster'
import { asGumboId, asUserId } from './userId'
import {
  type ActivityRow,
  asActivityRow,
  asDirectoryPeople,
  asPersonAdministration,
  type DirectoryPerson,
  type PersonAdministration
} from './userManagement'
import {
  asPlaceUse,
  asVenueDetail,
  asVenueSummary,
  asVenueUse,
  type PlaceUse,
  type VenueDetail,
  type VenueSummary,
  type VenueUse
} from './venues'
import { asWalkUpSong, type WalkUpSong } from './walkUpSong'
import type { WallTimeline } from './wallTimeline'

/**
 * The client the app talks to the server through.
 *
 * Every response is cleaned here, not just on the server: the two ends check
 * the same shapes, so a server that starts sending something else fails loudly
 * in one place instead of making a screen render nonsense.
 */

/** The API sends `null` for an absent value, which `asOptional` will not take. */
const asNullable = <T>(cleaner: Cleaner<T>): Cleaner<T | null> =>
  asEither(asLiteral(null), cleaner)

/**
 * A key that may be missing, and whose value may be null when it is there.
 * `asOptional` turns a null into the fallback, which loses the difference.
 */
const asAbsentOr =
  <T>(cleaner: Cleaner<T>): Cleaner<T | undefined> =>
  raw =>
    raw === undefined ? undefined : cleaner(raw)

export const asTeamSummary = asObject({
  latestVideoAt: asOptional(asString),
  videoRelationship: asOptional(
    asLiteral('member', 'following', 'admin', 'other')
  ),
  videoDivision: asOptional(
    asNullable(asObject({ name: asString, leagueName: asNullable(asString) }))
  ),
  id: asString,
  name: asString,
  shortName: asNullable(asString),
  logoPath: asNullable(asString),
  /**
   * Signed and short-lived. The app never builds one: only the server knows
   * where a picture lives and who may see it.
   */
  logoUrl: asOptional(asNullable(asString), null),
  /**
   * The team's record in its most recent division, counted from its finished
   * games' scores.
   *
   * Per division, never across all time: divisions overlap, so a child on a spring
   * team and an all-stars team at once would have one combined record that
   * means nothing. Null for a team that has not played — `0–0` is a claim
   * about games that were played, and there were none.
   */
  record: asOptional(
    asNullable(
      asObject({
        w: asNumber,
        l: asNumber,
        t: asNumber,
        divisionName: asNullable(asString)
      })
    ),
    null
  ),
  /**
   * `full` for a team and the compatible `external` token for a placeholder.
   * Placeholder identity is independent of division membership and exhibition
   * game classification. Older servers omit this field and default to full.
   */
  divisionCategory: asOptional(
    asLiteral('inSeason', 'exhibition', 'unscheduled'),
    'unscheduled'
  ),
  canViewPrivate: asOptional(asBoolean, false),
  /** Optional compatibility fields sent by older team-list servers. */
  access: asOptional(asLiteral('member', 'fan')),
  following: asOptional(asBoolean),
  onTeam: asOptional(asBoolean),
  kind: asOptional(asEither(asLiteral('full'), asLiteral('external')), 'full')
})
type TeamSummaryFromList = ReturnType<typeof asTeamSummary>
export type TeamSummary = Omit<
  TeamSummaryFromList,
  | 'access'
  | 'following'
  | 'onTeam'
  | 'videoDivision'
  | 'latestVideoAt'
  | 'videoRelationship'
> &
  Partial<
    Pick<
      TeamSummaryFromList,
      | 'access'
      | 'following'
      | 'onTeam'
      | 'videoDivision'
      | 'latestVideoAt'
      | 'videoRelationship'
    >
  >

/** A team somebody may follow, from `GET /teams/search` or `/me/follows`. */
export const asFollowableTeam = asObject({
  id: asString,
  name: asString,
  logoUrl: asNullable(asString),
  /** The divisions it plays in, each titled `<league> <division>`. */
  divisions: asArray(asObject({ id: asString, title: asString })),
  following: asBoolean
})
export type FollowableTeam = ReturnType<typeof asFollowableTeam>

/**
 * One game on a team's schedule, as a fan may read it: when, who, where.
 * Never a status, a score, a poster or a video.
 */
export const asScheduleEntry = asObject({
  gameId: asString,
  startsAt: asString,
  homeTeam: asObject({ id: asString, name: asString }),
  awayTeam: asObject({ id: asString, name: asString }),
  venue: asNullable(asString)
})
export type ScheduleEntry = ReturnType<typeof asScheduleEntry>

/** One of a team's staff, with the roles they hold directly on the team. */
const cleanStaffEntry = asObject({
  userId: asUserId,
  shortName: asString,
  avatarUrl: asNullable(asString),
  roles: asArray(asRole)
})
export interface StaffEntry extends ReturnType<typeof cleanStaffEntry> {
  isHeadCoach?: boolean
}
export const asStaffEntry: Cleaner<StaffEntry> = raw => {
  const entry: StaffEntry = cleanStaffEntry(raw)
  if (isRecord(raw) && raw.isHeadCoach !== undefined)
    entry.isHeadCoach = asBoolean(raw.isHeadCoach)
  return entry
}

/** The audience a chat is kept to, or `dm`. */
export const asChatKind = asLiteral(
  'teamStaff',
  'teamMembers',
  'teamFans',
  'divisionStaff',
  'divisionAllStaff',
  'divisionAnnouncements',
  'leagueOrg',
  'leagueUmpires',
  'dm'
)
export type ChatKindName = ReturnType<typeof asChatKind>

/**
 * A list of rows that each name a chat kind, keeping only the rows of kinds
 * this build reads: a kind from a newer server is left out, never a failure
 * of the whole list.
 */
function ofKnownKinds<T>(
  cleaner: (raw: unknown) => T,
  kindOf: (row: Record<string, unknown>) => unknown
): (raw: unknown) => T[] {
  const known = (kind: string): boolean => {
    try {
      asChatKind(kind)
      return true
    } catch {
      return false
    }
  }
  return raw =>
    asArray(asUnknown)(raw)
      .filter(row => {
        const kind = kindOf(
          typeof row === 'object' && row != null
            ? (row as Record<string, unknown>)
            : {}
        )
        // Only a kind this build has never heard of; a missing or malformed
        // one fails in the cleaner, as a broken answer should.
        return typeof kind !== 'string' || known(kind)
      })
      .map(cleaner)
}

/**
 * Somebody else who was in a DM with the caller, for its name: a current
 * member, or one who left (`left`) while the caller was in it.
 */
export const asChatDmPerson = asObject({
  userId: asUserId,
  shortName: asString,
  left: asBoolean,
  avatarUrl: asOptional(asNullable(asString), null)
})
export type ChatDmPerson = ReturnType<typeof asChatDmPerson>

/**
 * One chat the caller is in, from `GET /chat/conversations`. `title` is null
 * for a DM, which the app names from its members. `locked`: the caller holds
 * no key for the latest epoch; `noHolder`: no current member does.
 */
export const asChatPreferences = asObject({
  pinned: asOptional(asBoolean, false),
  muted: asOptional(asBoolean, false),
  manualUnread: asOptional(asBoolean, false),
  manualUnreadRevision: asOptional(asNumber, 0)
})
export type ChatPreferences = ReturnType<typeof asChatPreferences>
export const asChatPin = asObject({ messageId: asString, pinnedAt: asString })
export type ChatPin = ReturnType<typeof asChatPin>

export const asChatConversation = asObject({
  id: asString,
  kind: asChatKind,
  title: asNullable(asString),
  scope: asNullable(
    asObject({ type: asLiteral('team', 'division', 'league'), id: asString })
  ),
  /**
   * The scope's own name, as its chats are titled (a team, a division title,
   * a league); null for a DM. The list groups chats by it.
   */
  scopeName: asNullable(asString),
  /** The scope's own identity; absent on older servers and for DMs. */
  avatarName: asOptional(asNullable(asString), null),
  avatarUrl: asOptional(asNullable(asString), null),
  /**
   * A division chat's league, whose colour its tile takes, and the league's
   * signed picture, drawn when the division has none; null for the rest and
   * absent on older servers.
   */
  leagueId: asOptional(asNullable(asString), null),
  leaguePictureUrl: asOptional(asNullable(asString), null),
  lastSeq: asNumber,
  /** When the newest message was posted, ISO; null before the first. */
  lastMessageAt: asNullable(asString),
  lastPostAt: asOptional(asNullable(asString), null),
  lastPostId: asOptional(asNullable(asString), null),
  lastPostSeq: asOptional(asNumber, 0),
  preferences: asOptional(asChatPreferences, {
    pinned: false,
    muted: false,
    manualUnread: false,
    manualUnreadRevision: 0
  }),
  unread: asNumber,
  canPost: asBoolean,
  canModerate: asBoolean,
  locked: asBoolean,
  noHolder: asBoolean,
  closed: asBoolean,
  memberCount: asNumber,
  /**
   * For a DM, everyone else who was ever in it with the caller, current and
   * former, so the app can still name it once the others have all left;
   * empty for a scope chat.
   */
  people: asOptional(asArray(asChatDmPerson), [])
})
export type ChatConversation = ReturnType<typeof asChatConversation>

/** One member of a chat, from `GET /chat/conversations/:id/members`. */
const cleanChatMember = asObject({
  userId: asUserId,
  shortName: asString,
  /**
   * The public name, when `shortName` is full only because of the reader:
   * what the reader writes to others, such as a mention's label.
   */
  compactName: asOptional(asString),
  avatarUrl: asNullable(asString),
  /** How they stand in the chat, such as "Coach · Guardian". */
  label: asString,
  /**
   * Their affiliation line, as the reader may see it: `Guardian of …`,
   * `Guardians: …` and their teams, joined by ` · `; empty when nothing is
   * visible.
   */
  affiliations: asOptional(asString, ''),
  isModerator: asBoolean,
  isApprover: asBoolean,
  /** Has an identity and is not waiting for reset approval here. */
  eligible: asBoolean,
  hasIdentity: asBoolean,
  /** Their current identity public key, base64url. */
  identityKey: asNullable(asString),
  /** Their current per-user key generation. */
  generation: asNullable(asNumber)
})
export type ChatMember = Omit<
  ReturnType<typeof cleanChatMember>,
  'compactName'
> & {
  compactName?: string
}
export const asChatMember: Cleaner<ChatMember> = cleanChatMember

/**
 * One row of a chat's hash-chained membership log. `prevHash` and `hash` are
 * base64url; `at` is the milliseconds the hash covers.
 */
export const asChatLogRow = asObject({
  seq: asNumber,
  event: asLiteral('join', 'leave', 'identityReset', 'closed'),
  userId: asUserId,
  actorUserId: asNullable(asUserId),
  reason: asNullable(asString),
  prevHash: asString,
  hash: asString,
  at: asNumber
})
export type ChatLogRow = ReturnType<typeof asChatLogRow>

/** Somebody the caller may name in a DM, from `GET /chat/dm-candidates`. */
const cleanChatPerson = asObject({
  userId: asUserId,
  shortName: asString,
  /**
   * The public name, when `shortName` is full only because of the reader:
   * what the reader writes to others, such as a mention's label.
   */
  compactName: asOptional(asString),
  avatarUrl: asNullable(asString),
  /**
   * Their affiliation line, as the reader may see it: `Guardian of …`,
   * `Guardians: …` and their teams, joined by ` · `; empty when nothing is
   * visible.
   */
  affiliations: asOptional(asString, '')
})
export type ChatPerson = Omit<
  ReturnType<typeof cleanChatPerson>,
  'compactName'
> & {
  compactName?: string
}
export const asChatPerson: Cleaner<ChatPerson> = cleanChatPerson

/**
 * How a reader can message somebody: a DM with them (`direct`), or, for a
 * player who cannot sign in, through their guardians or coaches (`proxies`).
 */
export type MessageReach = 'direct' | 'proxies'

/** Whom to message for a player who cannot sign in (`GET /chat/dm-proxies`). */
export const asDmProxies = asObject({
  player: asObject({ userId: asUserId, shortName: asString }),
  kind: asLiteral('guardians', 'coaches'),
  /** No account to sign in with, or one, under 13; an older server says neither. */
  why: asOptional(asLiteral('noAccount', 'tooYoung'), 'noAccount'),
  people: asArray(asChatPerson)
})
export type DmProxies = ReturnType<typeof asDmProxies>

const asDmReach = asObject({
  reach: asEither(asLiteral(null), asLiteral('direct', 'proxies'))
})

export const asChatBlock = asObject({
  userId: asUserId,
  shortName: asString,
  avatarUrl: asEither(asString, asValue(null)),
  userIds: asArray(asUserId),
  createdAt: asString
})
export type ChatBlock = ReturnType<typeof asChatBlock>

/**
 * An adult who may be included beside a player, from `GET
 * /chat/included-adults`, with a label such as "Guardian" or "Coach · Hawks".
 */
export const asIncludedAdult = asObject({
  userId: asUserId,
  shortName: asString,
  /**
   * The public name, when `shortName` is full only because of the reader:
   * what the reader writes to others, such as a mention's label.
   */
  compactName: asOptional(asString),
  label: asString
})
export type IncludedAdult = Omit<
  ReturnType<typeof asIncludedAdult>,
  'compactName'
> & {
  compactName?: string
}

/** How far one member has read, from `GET /chat/conversations/:id/reads`. */
export const asChatRead = asObject({ userId: asUserId, seq: asNumber })
export type ChatRead = ReturnType<typeof asChatRead>

/** A chat device platform. */
export const asChatPlatform = asLiteral('web', 'ios', 'android')
export type ChatPlatform = ReturnType<typeof asChatPlatform>

/**
 * One of the caller's chat devices, from `GET /chat/devices`. Keys are
 * base64url. `linked`: holds the current per-user key generation and is not
 * revoked; `current`: bound to this session.
 */
export const asChatDevice = asObject({
  id: asString,
  name: asString,
  platform: asChatPlatform,
  boxPublicKey: asString,
  signPublicKey: asString,
  createdAt: asString,
  lastSeenAt: asString,
  revokedAt: asNullable(asString),
  linked: asBoolean,
  current: asBoolean
})
export type ChatDevice = ReturnType<typeof asChatDevice>

/** What a new device registers: its name, platform and public keys (base64url). */
export interface ChatDeviceRegistration {
  name: string
  platform: ChatPlatform
  boxPublicKey: string
  signPublicKey: string
}

/** A nonce to sign, with the session it binds to. */
export const asChatResumeChallenge = asObject({
  nonce: asString,
  sessionId: asString,
  expiresAt: asString
})
export type ChatResumeChallenge = ReturnType<typeof asChatResumeChallenge>

/**
 * A new identity (enrolment or reset): its device-made `cid_` id, public key,
 * and PUK generation 1 with the identity's signature and this device's box.
 * Bytes are base64url.
 */
export interface ChatIdentityPublication {
  identityId: string
  identityPublicKey: string
  pukPublicKey: string
  pukSignature: string
  box: string
}

export const asChatEnrolment = asObject({
  identityId: asString,
  generation: asNumber,
  grantRequests: asNumber
})
export type ChatEnrolment = ReturnType<typeof asChatEnrolment>

export const asChatReset = asObject({
  identityId: asString,
  generation: asNumber,
  revokedDeviceIds: asArray(asString)
})
export type ChatReset = ReturnType<typeof asChatReset>

/** PUK generation n+1, boxed to exactly the linked devices. Bytes are base64url. */
export interface ChatPukPublication {
  generation: number
  publicKey: string
  signature: string
  previousKeysBox: string
  boxes: Array<{ deviceId: string; box: string }>
}

const asChatIdentityKey = asObject({
  id: asString,
  publicKey: asString,
  createdAt: asString
})

/** `GET /chat/me/keys`: the caller's identity, generations and this device's boxes. */
export const asChatMyKeys = asObject({
  deviceId: asNullable(asString),
  linked: asBoolean,
  identity: asNullable(asChatIdentityKey),
  generations: asArray(
    asObject({
      generation: asNumber,
      publicKey: asString,
      signature: asString,
      previousKeysBox: asNullable(asString),
      box: asNullable(asString)
    })
  ),
  pukNeedsRotation: asBoolean
})
export type ChatMyKeys = ReturnType<typeof asChatMyKeys>

/** `GET /chat/users/:userId/keys`: another user's current identity and PUK. */
export const asChatUserKeys = asObject({
  userId: asUserId,
  identity: asNullable(asChatIdentityKey),
  puk: asNullable(
    asObject({ generation: asNumber, publicKey: asString, signature: asString })
  )
})
export type ChatUserKeys = ReturnType<typeof asChatUserKeys>

/** `GET /chat/identities/:identityId`: any identity, current or replaced. */
export const asChatIdentity = asObject({
  id: asString,
  userId: asUserId,
  publicKey: asString,
  createdAt: asString,
  replacedAt: asNullable(asString)
})
export type ChatIdentity = ReturnType<typeof asChatIdentity>

/** A link request as the new device sees it; `box` once approved. */
export const asChatLink = asObject({
  id: asString,
  newDeviceId: asString,
  createdAt: asString,
  expiresAt: asString,
  approved: asBoolean,
  expired: asBoolean,
  declined: asOptional(asBoolean),
  approvedByDeviceId: asNullable(asString),
  box: asNullable(asString)
})
export type ChatLink = Omit<ReturnType<typeof asChatLink>, 'declined'> & {
  declined?: boolean
}

/** An open link request as the user's linked devices see it. */
export const asChatPendingLink = asObject({
  id: asString,
  newDevice: asObject({
    id: asString,
    name: asString,
    platform: asChatPlatform,
    boxPublicKey: asString
  }),
  createdAt: asString,
  expiresAt: asString
})
export type ChatPendingLink = ReturnType<typeof asChatPendingLink>

/** The approval: the identity key boxed to the new device, and every PUK generation. */
export interface ChatLinkApproval {
  box: string
  pukBoxes: Array<{ generation: number; box: string }>
}

/** One epoch of a chat, from `GET /chat/conversations/:id/epochs`. */
export const asChatEpoch = asObject({
  epoch: asNumber,
  createdByUserId: asUserId,
  identityId: asString,
  previousKeyBox: asNullable(asString),
  chainBreak: asBoolean,
  signature: asString,
  createdAt: asString
})
export type ChatEpoch = ReturnType<typeof asChatEpoch>

/** A chat's epochs after `after`, and the caller's boxes from `after` on. */
const cleanChatEpochs = asObject({
  historyRecoveryVersion: asOptional(asLiteral(1)),
  freshEpochsEnabled: asOptional(asBoolean),
  nextBoxesCursor: asOptional(asChatBoxCursor),
  hasMoreBoxes: asOptional(asBoolean),
  latest: asNumber,
  needsRotation: asBoolean,
  noHolder: asBoolean,
  epochs: asArray(asChatEpoch),
  boxes: asArray(
    asObject({
      epoch: asNumber,
      identityId: asString,
      pukGeneration: asNumber,
      box: asString,
      grantedByUserId: asNullable(asUserId)
    })
  )
})
type ChatEpochsOptional =
  | 'historyRecoveryVersion'
  | 'freshEpochsEnabled'
  | 'nextBoxesCursor'
  | 'hasMoreBoxes'
export type ChatEpochs = Omit<
  ReturnType<typeof cleanChatEpochs>,
  ChatEpochsOptional
> &
  Partial<Pick<ReturnType<typeof cleanChatEpochs>, ChatEpochsOptional>>
export function asChatEpochs(raw: unknown): ChatEpochs {
  const result = cleanChatEpochs(raw)
  if (result.historyRecoveryVersion === undefined)
    delete result.historyRecoveryVersion
  if (result.freshEpochsEnabled === undefined) delete result.freshEpochsEnabled
  if (result.nextBoxesCursor === undefined) delete result.nextBoxesCursor
  if (result.hasMoreBoxes === undefined) delete result.hasMoreBoxes
  return result
}

/** Epoch n+1, signed, boxed to the eligible members. Bytes are base64url. */
export interface ChatEpochPublication {
  mode?: 'continue' | 'fresh'
  epoch: number
  previousKeyBox: string | null
  signature: string
  boxes: Array<{ userId: string; pukGeneration: number; box: string }>
}

export const asChatEpochMade = asObject({
  epoch: asNumber,
  chainBreak: asBoolean,
  boxed: asNumber,
  grantRequests: asNumber
})
export type ChatEpochMade = ReturnType<typeof asChatEpochMade>

/** An open grant request, from `GET /chat/grants`. */
export const asChatGrantRequest = asObject({
  id: asNumber,
  conversationId: asString,
  epoch: asNumber,
  userId: asUserId,
  identityId: asString,
  identityKey: asString,
  pukGeneration: asNumber,
  pukPublicKey: asString,
  pukSignature: asString,
  identityReset: asBoolean,
  canApprove: asBoolean,
  openedAt: asString
})
export type ChatGrantRequest = ReturnType<typeof asChatGrantRequest>

/** One box filling a grant request: the latest epoch's key (HPKE `grant`). */
export interface ChatGrantBox {
  conversationId: string
  epoch: number
  userId: string
  identityId: string
  pukGeneration: number
  box: string
}

export const asChatGrantsPosted = asObject({
  filled: asNumber,
  skipped: asArray(
    asObject({
      conversationId: asString,
      userId: asUserId,
      identityId: asString,
      pukGeneration: asNumber,
      reason: asLiteral('notOpen', 'staleEpoch')
    })
  )
})
export type ChatGrantsPosted = ReturnType<typeof asChatGrantsPosted>

/** Fixed historical segment goal and the prefix already distributed. */
export const asChatHistoryRequest = asObject({
  id: asChatBoxCursor,
  conversationId: asString,
  segmentStartEpoch: asNumber,
  targetEpoch: asNumber,
  coveredThroughEpoch: asNumber,
  userId: asUserId,
  identityId: asString,
  identityKey: asString,
  pukGeneration: asNumber,
  pukPublicKey: asString,
  pukSignature: asString,
  requiresApproval: asBoolean,
  canApprove: asBoolean,
  openedAt: asString
})
export type ChatHistoryRequest = ReturnType<typeof asChatHistoryRequest>
export const asChatHistoryRequests = asObject({
  requests: asArray(asChatHistoryRequest),
  nextCursor: asNullable(asChatBoxCursor)
})
export type ChatHistoryRequests = ReturnType<typeof asChatHistoryRequests>
export interface ChatHistoryGrantBox extends ChatGrantBox {
  requestId: string
  targetEpoch: number
  approveHistory?: boolean
}
export const asChatHistoryGrantsPosted = asObject({
  filled: asNumber,
  results: asArray(
    asObject({
      requestId: asChatBoxCursor,
      status: asLiteral('completed', 'partial', 'alreadyCovered', 'skipped'),
      coveredThroughEpoch: asNumber
    })
  )
})
export type ChatHistoryGrantsPosted = ReturnType<
  typeof asChatHistoryGrantsPosted
>

/** What the server sees of a message: its envelope `kind`. */
export const asChatEnvelopeKind = asLiteral(
  'post',
  'reaction',
  'edit',
  'delete',
  'moderatorDelete'
)
export type ChatEnvelopeKind = ReturnType<typeof asChatEnvelopeKind>

/** One message, from `GET …/messages`; `ciphertext` is empty once cleared. */
export const asChatMessage = asObject({
  id: asString,
  conversationId: asString,
  seq: asNumber,
  epoch: asNumber,
  senderUserId: asUserId,
  senderIdentityId: asString,
  kind: asChatEnvelopeKind,
  targetIds: asNullable(asArray(asString)),
  nonce: asString,
  ciphertext: asString,
  signature: asString,
  attachmentIds: asArray(asString),
  clearedAt: asNullable(asString),
  createdAt: asString
})
export type ChatMessage = ReturnType<typeof asChatMessage>

/**
 * An encrypted attachment still arriving (`completed: false`, with the parts
 * `missing`, numbered from 0, each `partSize` bytes but the last), or a
 * finished one (`completed: true`; `url`, a presigned GET good for 10
 * minutes, and `expiresAt` only when read). `digest` is the blob's SHA-256,
 * base64url.
 */
export const asChatAttachment = asEither(
  asObject({
    id: asString,
    conversationId: asString,
    size: asNumber,
    completed: asValue(false),
    partSize: asNumber,
    parts: asNumber,
    missing: asArray(asNumber)
  }),
  asObject({
    id: asString,
    conversationId: asString,
    size: asNumber,
    digest: asString,
    completed: asValue(true),
    url: asOptional(asString),
    expiresAt: asOptional(asString)
  })
)
export type ChatAttachment = ReturnType<typeof asChatAttachment>

/** What a part's upload answers: how many have landed, and what is left. */
export const asChatAttachmentParts = asObject({
  received: asNumber,
  parts: asNumber,
  missing: asArray(asNumber)
})
export type ChatAttachmentParts = ReturnType<typeof asChatAttachmentParts>

/**
 * A message to post, sealed and signed by the device. `targetIds` only on
 * the two deletes, `attachmentIds` only on posts. Bytes are base64url.
 */
export interface ChatMessageEnvelope {
  id: string
  epoch: number
  kind: ChatEnvelopeKind
  senderIdentityId: string
  targetIds?: string[]
  attachmentIds?: string[]
  previewAttachmentId?: string
  nonce: string
  ciphertext: string
  signature: string
}

/** A reported message, as site administrators see it. */
export const asChatReport = asObject({
  id: asString,
  conversation: asObject({
    id: asString,
    kind: asChatKind,
    title: asNullable(asString)
  }),
  messageId: asString,
  reporter: asObject({ userId: asUserId, shortName: asString }),
  sender: asObject({ userId: asUserId, shortName: asString }),
  kind: asChatEnvelopeKind,
  sentAt: asString,
  plaintext: asString,
  verified: asBoolean,
  createdAt: asString,
  resolvedAt: asNullable(asString)
})
export type ChatReport = ReturnType<typeof asChatReport>

/**
 * A team on a division's list: `exhibition` is set, and true, when the
 * division's admin flagged it as an exhibition team. Older servers omit it.
 */
export type DivisionTeamSummary = TeamSummary & { exhibition?: true }
function asDivisionTeamSummary(raw: unknown): DivisionTeamSummary {
  const team = asTeamSummary(raw)
  return isRecord(raw) && raw.exhibition === true
    ? { ...team, exhibition: true }
    : team
}

export const asGameSummary = withEventMetadata(
  asObject({
    id: asString,
    homeTeamId: asString,
    awayTeamId: asString,
    homeTeamName: asString,
    awayTeamName: asString,
    divisionId: asNullable(asString),
    startAt: asNullable(asString),
    venue: asNullable(asString),
    exhibition: asOptional(asBoolean, false),
    timezone: asOptional(asString, 'UTC'),
    pendingApproval: asOptional(asBoolean, false),
    pendingRequestId: asOptional(asNullable(asString), null),
    cancellationReason: asOptional(asNullable(asString), null),
    withdrawnByTeamId: asOptional(asNullable(asString), null),
    withdrawnByTeamName: asOptional(asNullable(asString), null),
    status: asString,
    homeScore: asNullable(asNumber),
    awayScore: asNullable(asNumber),
    /**
     * A final game's official result, a forfeit or a double forfeit. In a
     * list its official scores are already the scores above; a game's own
     * detail carries the played ones there. Older servers send none.
     */
    officialResult: asOptional(asOfficialResult, null),
    ingestStatus: asString,
    videoCount: asNumber,
    /** The longest video of the game, for the length on a thumbnail. */
    durationSec: asOptional(asNullable(asNumber), null),
    /** A frame of the game's video, signed and short-lived. */
    posterUrl: asOptional(asNullable(asString), null)
  })
)
export type GameSummary = ReturnType<typeof asGameSummary>

export const asVideoSummary = asObject({
  id: asString,
  /**
   * How many cameras the recording holds. One unless something said otherwise.
   * A count, not a type: a game's videos are otherwise independent.
   */
  numCameras: asOptional(asNumber, 1),
  kind: asString,
  title: asString,
  status: asString,
  /**
   * Bytes are arriving on a stream of this video.
   *
   * A video stays `live` after its camera drops, so the recording can resume
   * on the same row. This says whether anything is sending right now. An
   * older server omits it, which means nothing is.
   */
  receiving: asOptional(asBoolean, false),
  storage: asString,
  startAt: asNullable(asString),
  /** This recording's own clock correction, for switching angle in step. */
  syncOffsetSec: asOptional(asNumber, 0),
  durationSec: asNullable(asNumber),
  width: asNullable(asNumber),
  height: asNullable(asNumber),
  codecs: asNullable(asString),
  /** A frame of this video, signed and short-lived. */
  posterUrl: asOptional(asNullable(asString), null)
})
export type VideoSummary = ReturnType<typeof asVideoSummary>

export const asLineScoreSide = asObject({
  /**
   * Runs in each half the side batted in, first inning first. A half with no
   * plays has no entry, so the innings say which inning each is. A side that
   * batted in no half holds its total as its one entry.
   */
  runs: asArray(asNumber),
  r: asNumber,
  /** Null when the plays cannot say — which is not the same as none. */
  h: asNullable(asNumber),
  e: asNullable(asNumber),
  /**
   * Walks, and the batters of this side who struck out, and its home runs.
   *
   * Optional because a game ingested before they were counted has a line score
   * without them, and `null` there means "not counted" rather than "none" —
   * the card draws nothing rather than claiming a no-hitter.
   *
   * A side's **defensive** strikeouts are not stored: they are the other
   * side's `k`, and counting the same thing twice is how two numbers that must
   * agree end up disagreeing.
   */
  bb: asOptional(asNullable(asNumber), null),
  k: asOptional(asNullable(asNumber), null),
  hr: asOptional(asNullable(asNumber), null),
  hbp: asOptional(asNullable(asNumber), null)
})

export type LineScoreSide = ReturnType<typeof asLineScoreSide>

/**
 * One inning of a game's line score, by its number: each side's runs in it,
 * absent for a half with no plays, which `runs` above leaves out.
 */
export const asGameLineInning = asObject({
  num: asNumber,
  away: asObject({ runs: asOptional(asNumber) }),
  home: asObject({ runs: asOptional(asNumber) })
})

export interface GameLineInning {
  num: number
  away: { runs?: number }
  home: { runs?: number }
}

const asGameLineSides = asObject({
  away: asLineScoreSide,
  home: asLineScoreSide
})

/**
 * A game's line score: each side's runs and totals, and the innings by
 * number, first inning first. A line score stored before they were kept has
 * none, and its `runs` stand alone.
 */
function asGameLine(raw: unknown): {
  away: LineScoreSide
  home: LineScoreSide
  innings?: GameLineInning[]
} {
  const sides = asGameLineSides(raw)
  const innings = asOptional(asArray(asGameLineInning))(
    (raw as { innings?: unknown }).innings
  )
  if (innings == null) return sides
  // A half with no plays has no runs: no key, as the server leaves it out.
  const side = (one: { runs?: number }): { runs?: number } =>
    one.runs == null ? {} : { runs: one.runs }
  return {
    ...sides,
    innings: innings.map(inning => ({
      num: inning.num,
      away: side(inning.away),
      home: side(inning.home)
    }))
  }
}

const asGameDetailFields = withEventMetadata(
  asObject({
    umpires: asOptional(
      asEither(
        asObject({
          positions: asArray(
            asObject({
              slot: asString,
              typeId: asString,
              typeName: asString,
              ordinal: asNumber,
              required: asBoolean,
              person: asEither(
                asObject({
                  userId: asString,
                  name: asString,
                  avatarUrl: asOptional(asNullable(asString)),
                  openable: asOptional(asBoolean)
                }),
                asLiteral(null)
              )
            })
          ),
          leagueId: asOptional(asString)
        }),
        asLiteral(null)
      ),
      null
    ),
    guests: asGuests,
    unrostered: asUnrostered,
    guestPlayers: asOptional(
      asObject({
        away: asArray((raw: unknown): RosterEntry => asRosterEntry(raw)),
        home: asArray((raw: unknown): RosterEntry => asRosterEntry(raw))
      }),
      () => ({ away: [], home: [] })
    ),
    id: asString,
    homeTeamId: asString,
    awayTeamId: asString,
    /** The game's play generation; an older server sends none. */
    generation: asOptional(asNumber, 0),
    homeTeamName: asString,
    awayTeamName: asString,
    divisionId: asNullable(asString),
    startAt: asNullable(asString),
    venue: asNullable(asString),
    exhibition: asOptional(asBoolean, false),
    timezone: asOptional(asString, 'UTC'),
    pendingApproval: asOptional(asBoolean, false),
    pendingRequestId: asOptional(asNullable(asString), null),
    cancellationReason: asOptional(asNullable(asString), null),
    withdrawnByTeamId: asOptional(asNullable(asString), null),
    withdrawnByTeamName: asOptional(asNullable(asString), null),
    status: asString,
    homeScore: asNullable(asNumber),
    awayScore: asNullable(asNumber),
    /**
     * A final game's official result, a forfeit or a double forfeit. In a
     * list its official scores are already the scores above; a game's own
     * detail carries the played ones there. Older servers send none.
     */
    officialResult: asOptional(asOfficialResult, null),
    /**
     * Whether the game has a written recap to open (`gameRecap`): it is final
     * and holds a play to tell of. An older server sends none.
     */
    hasRecap: asOptional(asBoolean, false),
    ingestStatus: asString,
    ingestMessage: asNullable(asString),
    /** `teamstation` once TeamStation scores the game, and nothing else may. */
    scoringOwner: asOptional(
      asNullable(asLiteral('external', 'teamstation')),
      null
    ),
    /** Each side's record in this game's division, `12–3`. */
    awayRecord: asOptional(asNullable(asString), null),
    homeRecord: asOptional(asNullable(asString), null),
    /** Each side's mark, signed and short-lived. */
    awayLogoUrl: asOptional(asNullable(asString), null),
    homeLogoUrl: asOptional(asNullable(asString), null),
    /**
     * Runs, hits and errors per side, counted from the plays.
     *
     * The runs come from the same shared counter the final score does, so the
     * two cannot disagree. An error is charged to the side that made it, which
     * is the fielding side.
     */
    linescore: asOptional(asNullable(asGameLine), null),
    /**
     * Feet from home plate to the fence the game is played to: its own, its
     * division's or its league's, fixed once the game has plays. A server from
     * before fences had sizes sends none, and every game there is played to
     * the default.
     */
    fenceDistanceFt: asOptional(asNumber, DEFAULT_FENCE_DISTANCE_FT),
    /**
     * Whether this viewer may score the game: a scorekeeper of either team,
     * which every administrator of it is. A server from before the role flags
     * sends none, and the app offers no Score Game it would refuse.
     */
    canScore: asOptional(asBoolean, false),
    /**
     * Whether this viewer may DJ the game: a songkeeper or scorekeeper of
     * either team, which every administrator of it is. Absent from an older
     * server, and false.
     */
    canDj: asOptional(asBoolean, false),
    /**
     * Whether this viewer may forfeit the game for a team, or undo its
     * forfeit; `gameForfeit` says which. Absent from an older server, and
     * false.
     */
    canForfeit: asOptional(asBoolean, false),
    /** Assigned roles, including division/league inheritance, without implied privileges. UI only. */
    assignedRoles: asOptional(
      asObject({ away: asArray(asRole), home: asArray(asRole) }),
      () => ({ away: [], home: [] })
    ),
    /**
     * The sides whose team this viewer coaches or assists, which every
     * administrator of it does, and so whose lineup they may save.
     * Absent from an older server, and none.
     */
    coachSides: asOptional(asArray(asLiteral('away', 'home')), []),
    /**
     * The game's scoreboard: whether it is open, and whether this caller runs
     * the game and so may override it. Null when the server cannot tell, which
     * leaves the Score Game screen's Scoreboard option unavailable, and from a
     * server from before scoreboards.
     */
    scoreboard: asOptional(
      asNullable(asObject({ open: asBoolean, mayOverride: asBoolean })),
      null
    ),
    /**
     * Whether this caller is not a member of either team, including signed-out viewers: `linescore`
     * then carries each side's runs alone, `canScore` and `canDj` are false,
     * and the box score and playback answer `membersOnly`. False for members.
     */
    nonMemberView: asBoolean,
    /**
     * Whether anything TeamStation scored is stored for this game, so it can
     * be replayed. False from a server from before replays.
     */
    replayable: asOptional(asBoolean, false),
    videos: asArray(asVideoSummary)
  })
)
export type GameDetail = ReturnType<typeof asGameDetailFields> & {
  /**
   * The rules the game is played under: the locked ones once it has stored
   * anything scored, else what it resolves to today. Absent from a server
   * from before Game Rules, from a detail that does not clean, and from a
   * game a phone swapped whose `swappedRules` it did not have; a reader that
   * folds then takes `BASEBALL_GAME_RULES`, and the app posts no rules for it.
   */
  rules?: GameRulesForGame
  /**
   * The rules with home and away the other way round, which the phone gives
   * the game when it swaps them with no connection. Only a reader who may
   * score it is served them, and only where either order is a softball game.
   */
  swappedRules?: GameRulesForGame
}

/** A game's detail; its rules are left out when absent or not valid. */
export function asGameDetail(raw: unknown): GameDetail {
  const detail = asGameDetailFields(raw)
  const { rules, swappedRules } = raw as {
    rules?: unknown
    swappedRules?: unknown
  }
  const own = asGameRulesForGame(rules)
  const other = asGameRulesForGame(swappedRules)
  return {
    ...detail,
    ...(own == null ? {} : { rules: own }),
    ...(other == null ? {} : { swappedRules: other })
  }
}

export const asHighlight = asObject({
  eventId: asString,
  atBatIndex: asNumber,
  title: asString,
  startOffsetSec: asNumber,
  playOffsetSec: asNumber,
  /** Where it stops; absent from a server from before the setting. */
  endOffsetSec: asOptional(asNumber),
  eventType: asNullable(asString),
  isScoringPlay: asBoolean,
  /** One frame of the video at the moment of the play. */
  stillUrl: asString,
  /**
   * The play in a sentence, for the panel under the video: TeamStation's own
   * reading of it, written by the server when it answers. The list draws
   * `title`; only that panel draws this.
   */
  description: asOptional(asNullable(asString), null),
  tag: asOptional(asNullable(asString), null)
})
export type Highlight = Omit<
  ReturnType<typeof asHighlight>,
  'tag' | 'endOffsetSec'
> & {
  tag?: string | null
  endOffsetSec?: number
}

export const asHighlightsResponse = asObject({
  withheld: asNullable(asString),
  /** Plays left out because nobody could be named on them. */
  droppedCount: asOptional(asNumber, 0),
  highlights: asArray(asHighlight)
})
export type HighlightsResponse = Omit<
  ReturnType<typeof asHighlightsResponse>,
  'highlights'
> & { highlights: Highlight[] }

export type TvHighlight = Highlight & { preferred: boolean }
const asTvHighlights = asObject({
  highlights: asArray((raw: unknown): TvHighlight => ({
    ...asHighlight(raw),
    ...asObject({ preferred: asBoolean })(raw)
  }))
})

const asRates = asObject({
  avg: asOptional(asNumber),
  obp: asOptional(asNumber),
  slg: asOptional(asNumber),
  ops: asOptional(asNumber),
  sbPct: asOptional(asNumber),
  /** Modified batting average, where the games' rules count it. */
  mba: asOptional(asNumber)
})

/**
 * A player's batting against one opponent division, as the game was locked:
 * only where his softball games span more than one.
 */
const asOpponentDivisionSplit = asObject({
  divisionId: asString,
  divisionName: asNullable(asString),
  /** The latest game's start. */
  startAt: asNullable(asString),
  ab: asNumber,
  h: asNumber,
  roe: asNullable(asNumber),
  mba: asNullable(asNumber)
})
export type OpponentDivisionSplit = ReturnType<typeof asOpponentDivisionSplit>

const asPitchingRates = asObject({
  /** Earned runs per game; absent for a pitcher with no outs. */
  era: asOptional(asNumber),
  whip: asOptional(asNumber),
  baa: asOptional(asNumber),
  sbPct: asOptional(asNumber)
})

const asBattingRowFields = asObject({
  /** The ids this line goes by in the game's plays, on a box score. */
  gumboIds: asOptional(asArray(asNumber), () => []),
  /** Null on a withdrawn line: a placeholder in the game, nobody to open. */
  userId: asNullable(asUserId),
  /**
   * Whether the line opens its player's page for this viewer: false for a
   * withdrawn line, and for a pool player the viewer could not already see.
   * Absent from older servers and from team tables, which is true.
   */
  openable: asOptional(asBoolean, true),
  /** First name, last initial. Never the whole name. */
  shortName: asOptional(asString),
  teamId: asNullable(asString),
  /**
   * On a box score: the division this line counts in, its team's in the
   * game's season (M3's rule), which its `divisionAvg` and the Player screen
   * it opens both read. Null where the game is in no division; absent from
   * older servers and from team tables.
   */
  countedDivisionId: asOptional(asNullable(asString), null),
  /** Games this line is the sum of. */
  g: asOptional(asNumber, 0),
  pa: asNumber,
  ab: asNumber,
  h: asNumber,
  singles: asNumber,
  doubles: asNumber,
  triples: asNumber,
  hr: asNumber,
  bb: asNumber,
  k: asNumber,
  /** Runs scored, which belongs to whoever crossed the plate. */
  r: asOptional(asNumber, 0),
  hbp: asNumber,
  rbi: asNumber,
  sb: asOptional(asNumber, 0),
  cs: asOptional(asNumber, 0),
  sf: asOptional(asNumber, 0),
  /** Sacrifice bunts. */
  sh: asOptional(asNumber, 0),
  kl: asOptional(asNullable(asNumber), null),
  roe: asOptional(asNullable(asNumber), null),
  fc: asOptional(asNullable(asNumber), null),
  pik: asOptional(asNullable(asNumber), null),
  /** Home runs over the limit, each an at-bat and an out. */
  hrx: asOptional(asNumber, 0),
  /** The split by the opponent's division, on the division and team tables. */
  byOpponentDivision: asOptional(asArray(asOpponentDivisionSplit)),
  rates: asRates,
  /**
   * This player's average for the division so far, up to and including this
   * game — not the afternoon's. Null where they have no at-bats to average.
   */
  divisionAvg: asOptional(asNullable(asNumber), null),
  /** A withdrawn line's: the gumbo id of the batter it stands in for. */
  standsFor: asOptional(asNullable(asNumber), null),
  /**
   * The advanced figures, where they were asked for. Null where none of the
   * line's games has been counted yet, and from a server older than them.
   */
  advanced: asOptional(asNullable(asAdvancedBattingLine), null)
})
type CleanBattingRow = ReturnType<typeof asBattingRowFields>
/**
 * A batting line. The counts and the split the rules added are optional
 * here, though a cleaned line always has them, so a line written by hand
 * (an empty line, a total, a test's) need not name them.
 */
export type BattingRow = Omit<
  CleanBattingRow,
  'hrx' | 'byOpponentDivision' | 'advanced' | 'rates'
> &
  Partial<Pick<CleanBattingRow, 'hrx' | 'byOpponentDivision' | 'advanced'>> & {
    rates: Omit<CleanBattingRow['rates'], 'mba'> & { mba?: number }
  }
export const asBattingRow: Cleaner<BattingRow> = asBattingRowFields

/**
 * One pitcher's line, earned runs and all.
 *
 * An earned run is not a figure a play-by-play can produce — telling one from
 * an unearned one means replaying the inning without the mistakes — so these
 * come from the stat lines the stats engine writes. `rates.era` is earned runs
 * per game, a game being the division's or its league's ERA innings, six where
 * neither sets one.
 */
const asPitchingRowFields = asObject({
  /** The ids this line goes by in the game's plays, on a box score. */
  gumboIds: asOptional(asArray(asNumber), () => []),
  /** Null on a withdrawn line: a placeholder in the game, nobody to open. */
  userId: asNullable(asUserId),
  /**
   * Whether the line opens its player's page for this viewer: false for a
   * withdrawn line, and for a pool player the viewer could not already see.
   * Absent from older servers and from team tables, which is true.
   */
  openable: asOptional(asBoolean, true),
  shortName: asOptional(asString),
  teamId: asNullable(asString),
  /** On a box score: the division this line counts in, as a batting line's. */
  countedDivisionId: asOptional(asNullable(asString), null),
  /** `5.2`, the way it is always written. */
  ip: asString,
  g: asOptional(asNumber, 0),
  outs: asNumber,
  bf: asNumber,
  h: asNumber,
  hr: asNumber,
  hbp: asNumber,
  r: asNumber,
  er: asOptional(asNumber, 0),
  bb: asNumber,
  k: asNumber,
  gs: asOptional(asNullable(asNumber), null),
  pitches: asOptional(asNullable(asNumber), null),
  strikes: asOptional(asNullable(asNumber), null),
  kl: asOptional(asNullable(asNumber), null),
  lob: asOptional(asNullable(asNumber), null),
  bk: asOptional(asNullable(asNumber), null),
  pik: asOptional(asNullable(asNumber), null),
  cs: asOptional(asNullable(asNumber), null),
  sb: asOptional(asNullable(asNumber), null),
  wp: asOptional(asNullable(asNumber), null),
  /** Illegal pitches. */
  ilp: asOptional(asNullable(asNumber), null),
  /**
   * His pitch count at the first pitch to the last batter he threw to. Only
   * on one pitcher's line in one game: null on any other, and where the
   * game's pitches are not recorded.
   */
  lbfp: asOptional(asNullable(asNumber), null),
  rates: asPitchingRates,
  /** The advanced figures, as a batting line's. */
  advanced: asOptional(asNullable(asAdvancedPitchingLine), null)
})
type CleanPitchingRow = ReturnType<typeof asPitchingRowFields>
/** A pitching line, some fields optional here as `BattingRow`'s are. */
export type PitchingRow = Omit<CleanPitchingRow, 'ilp' | 'lbfp' | 'advanced'> &
  Partial<Pick<CleanPitchingRow, 'ilp' | 'lbfp' | 'advanced'>>
export const asPitchingRow: Cleaner<PitchingRow> = asPitchingRowFields

/**
 * One player's figures, and what there is to narrow them to.
 *
 * The filter comes back with the answer because the two are the same question:
 * these are the divisions, teams and years this player has figures for, and the
 * totals are whichever of those rows were asked for. A career is the unfiltered
 * answer, which is what the page opens on unless the reader arrived from a game.
 */
export const asPlayerStats = asObject({
  userId: asUserId,
  filter: asObject({
    divisionId: asNullable(asString),
    teamId: asNullable(asString),
    year: asNullable(asNumber)
  }),
  games: asNumber,
  /** Null where this player has never batted under the chosen filter. */
  batting: asNullable(asBattingRow),
  pitching: asNullable(asPitchingRow),
  options: asObject({
    divisions: asArray(
      asObject({
        divisionId: asString,
        name: asString,
        year: asNullable(asNumber)
      })
    ),
    teams: asArray(asObject({ teamId: asString, name: asString })),
    years: asArray(asNumber)
  }),
  /** The columns the chosen games' rules call for. */
  statFlags: asStatFlags,
  /** The batting split by opponent division class, when it spans two. */
  byOpponentDivision: asOptional(asArray(asOpponentDivisionSplit)),
  /**
   * The rows the totals are the sum of, newest first: a team each for a
   * career, a game each under a division, a team or a year. Absent from a
   * server older than the page, which then shows the totals alone.
   */
  splits: asOptional(
    asObject({
      by: asStatSplitBy,
      batting: asArray(asObject({ split: asStatSplit, line: asBattingRow })),
      pitching: asArray(asObject({ split: asStatSplit, line: asPitchingRow }))
    })
  )
})
export type PlayerStats = Omit<
  ReturnType<typeof asPlayerStats>,
  'splits' | 'statFlags' | 'byOpponentDivision'
> &
  Partial<
    Pick<
      ReturnType<typeof asPlayerStats>,
      'splits' | 'statFlags' | 'byOpponentDivision'
    >
  >

export const asDivisionStats = asObject({
  divisionId: asString,
  statFlags: asStatFlags,
  batting: asArray(asBattingRow),
  pitching: asArray(asPitchingRow)
})
export type DivisionStats = Omit<
  ReturnType<typeof asDivisionStats>,
  'statFlags'
> &
  Partial<Pick<ReturnType<typeof asDivisionStats>, 'statFlags'>>

export const asGameStatsStatus = asEither(
  asObject({ status: asLiteral('none') }),
  asObject({
    status: asEither(
      asLiteral('pending'),
      asLiteral('built'),
      asLiteral('incomplete'),
      asLiteral('failed')
    ),
    detail: asNullable(asString),
    builtAt: asNullable(asString)
  })
)
export type GameStatsStatusResponse = ReturnType<typeof asGameStatsStatus>

export const asBoxScore = asObject({
  batting: asArray(asBattingRow),
  pitching: asArray(asPitchingRow),
  // Optional so older servers without the stats builder still clean.
  stats: asOptional(asGameStatsStatus),
  /** The columns the game's rules call for. */
  statFlags: asStatFlags,
  /** Each team's own line: runs charged to it, and its automatic outs. */
  teamLines: asOptional(
    asArray(
      asObject({
        teamId: asString,
        r: asNumber,
        er: asNumber,
        autoOuts: asNumber
      })
    ),
    () => []
  )
})
type CleanBoxScore = ReturnType<typeof asBoxScore>
/** A box score; the flags and Team lines are optional here, as `BattingRow`'s counts are. */
export type BoxScore = Omit<CleanBoxScore, 'statFlags' | 'teamLines'> &
  Partial<Pick<CleanBoxScore, 'statFlags' | 'teamLines'>>
export type TeamLine = CleanBoxScore['teamLines'][number]

/**
 * A team's table and the columns its games call for. A server older than
 * the flags ignores `withFlags` and answers the bare array, which reads as
 * Baseball's columns.
 */
function asStatsTable<T>(
  asRow: Cleaner<T>
): Cleaner<{ lines: T[]; statFlags: StatFlags }> {
  const asLines = asArray(asRow)
  const asTable = asObject({ lines: asLines, statFlags: asStatFlags })
  return raw =>
    Array.isArray(raw)
      ? { lines: asLines(raw), statFlags: { ...BASEBALL_STAT_FLAGS } }
      : asTable(raw)
}
export const asBattingStatsTable = asStatsTable(asBattingRow)
export const asPitchingStatsTable = asStatsTable(asPitchingRow)
export interface StatsTable<T> {
  lines: T[]
  statFlags: StatFlags
}

/** How a player bats and throws. Null is `nobody has said`, not `neither`. */
export const asBats = asEither(
  asLiteral(null),
  asLiteral('left'),
  asLiteral('right'),
  asLiteral('switch')
)
export const asThrows = asEither(
  asLiteral(null),
  asLiteral('left'),
  asLiteral('right')
)

/**
 * A roster's sections, in the order they are listed: administrators, staff
 * (coach, assistant, scorekeeper, songkeeper, videographer), players, the
 * players' guardians, the other members (of the team, or of its division or
 * league), and the people who follow the team.
 */
export const asRosterSection = asLiteral(
  'admin',
  'staff',
  'player',
  'family',
  'spectator',
  'follower'
)
export type RosterSection = ReturnType<typeof asRosterSection>

const cleanRosterEntry = asObject({
  /** Only sent for an explicitly authorized roster-management read. */
  nameDetails: asOptional(
    asObject({
      firstName: asNullable(asString),
      lastName: asNullable(asString),
      displayName: asString
    })
  ),
  bats: asOptional(asBats, null),
  throws: asOptional(asThrows, null),
  userId: asUserId,
  gumboId: asOptional(asNullable(asGumboId), null),
  /**
   * The name as this reader reads it: the full name for somebody the reader
   * may read in full (`mayViewFullNames`), and otherwise the public name, first
   * name and last initial unless the team has chosen another format.
   */
  shortName: asString,
  /** The format of `shortName`, unless it is the built-in one. */
  nameFormat: asOptional(asPlayerNamePrivacy),
  /**
   * The public name, when `shortName` is full only because of the reader:
   * what a compact surface such as the scoring field draws.
   */
  compactName: asOptional(asString),
  /** The format of `compactName`, unless it is the built-in one. */
  compactFormat: asOptional(asPlayerNamePrivacy),
  avatarUrl: asOptional(asNullable(asString), null),
  jersey: asNullable(asString),
  positions: asArray(asString),
  isPlayer: asBoolean,
  /**
   * The signed-in person, including a merged id of theirs. Absent means no.
   */
  self: asOptional(asBoolean, false),
  /**
   * A guest who already existed, added for this game only: their name and
   * hands are their own, and only their jersey and positions are the game's.
   */
  pool: asOptional(asBoolean),
  /**
   * Held only through an add their side may still reject: their name and
   * hands are their own until it can no longer be.
   */
  ownIdentity: asOptional(asBoolean),
  role: asString,
  /** The section they are listed under: the first of these that fits. */
  section: asRosterSection,
  /** The flags they were given on the team or above it, in flag order. */
  staffRoles: asArray(asRoleFlag),
  isHeadCoach: asOptional(asBoolean),
  /**
   * For somebody listed for a role given above the team, the highest level
   * that gives it ("League admin", "Division coach"), and for a spectator
   * who is a member through the team's division or league, that level with
   * `member` ("Division spectator"); null for the team's own.
   */
  inheritedFrom: asNullable(
    asObject({
      level: asLiteral('division', 'league'),
      role: asEither(asRole, asLiteral('member'))
    })
  ),
  /** Their walk-up song on this team, or null for none. */
  walkUpSong: asOptional(asNullable(asWalkUpSong), null),
  /**
   * On a division's or league's people list, the teams a player plays on
   * there; absent from a team's roster, where the team is the page.
   */
  teamNames: asOptional(asArray(asString)),
  /**
   * Under a family member, the players on this list they are a guardian of,
   * by the names the list gives them; absent for everybody else.
   */
  guardianOf: asOptional(asArray(asString)),
  /**
   * Their affiliation line, as the reader may see it: `Guardian of …`,
   * `Guardians: …` and their teams, joined by ` · `; empty when nothing is
   * visible.
   */
  affiliations: asOptional(asString, '')
})
export type RosterEntry = Omit<
  ReturnType<typeof cleanRosterEntry>,
  | 'teamNames'
  | 'guardianOf'
  | 'nameFormat'
  | 'compactName'
  | 'compactFormat'
  | 'pool'
  | 'ownIdentity'
  | 'isHeadCoach'
> & {
  isHeadCoach?: boolean
  teamNames?: string[]
  guardianOf?: string[]
  nameFormat?: PlayerNamePrivacy
  compactName?: string
  compactFormat?: PlayerNamePrivacy
  pool?: boolean
  ownIdentity?: boolean
}
export const asRosterEntry: (raw: unknown) => RosterEntry = cleanRosterEntry

const asStoredGame = asObject({
  scoringAuthorship: asOptional(asScoringAuthorship),
  scoringMutation: asOptional(asNullable(asScoringMutation)),
  plays: asArray(
    asObject({ id: asString, gameId: asString, gumbo: asGumboPlay })
  ),
  currentPlay: asOptional(asNullable(asCurrentPlay), null),
  playsDigest: asOptional(asNullable(asString), null),
  priorPlaysDigest: asOptional(asNullable(asString), null),
  namesDigest: asOptional(asNullable(asString), null),
  lineupsDigest: asOptional(asNullable(asString), null),
  generation: asOptional(asNullable(asNumber), null),
  swap: asSwapEffect,
  modelNames: asOptional(asObject(asString)),
  halves: asOptional(asArray(asString)),
  readerNames: asOptional(asObject(asString))
})

/** A game's plays as a session reads them, with the digests that were sent. */
/** A game's plays as `GET /games/:gameId/events` answers them, kept or read. */
export const asStoredGameAnswer: Cleaner<StoredGame> = raw =>
  storedGameOf(asStoredGame(raw))

function storedGameOf(stored: ReturnType<typeof asStoredGame>): StoredGame {
  // The game's players as this reader reads them; its plays as everyone does.
  const { plays, currentPlay } = withReaderNames(
    {
      plays: stored.plays.map(row => row.gumbo),
      currentPlay: stored.currentPlay
    },
    stored.readerNames
  )
  return {
    ...(stored.scoringAuthorship == null
      ? {}
      : { scoringAuthorship: stored.scoringAuthorship }),
    ...(stored.scoringMutation == null
      ? {}
      : { scoringMutation: stored.scoringMutation }),
    plays,
    currentPlay,
    ...(stored.playsDigest == null ? {} : { playsDigest: stored.playsDigest }),
    ...(stored.priorPlaysDigest == null
      ? {}
      : { priorPlaysDigest: stored.priorPlaysDigest }),
    ...(stored.namesDigest == null ? {} : { namesDigest: stored.namesDigest }),
    ...(stored.lineupsDigest == null
      ? {}
      : { lineupsDigest: stored.lineupsDigest }),
    ...(stored.generation == null ? {} : { generation: stored.generation }),
    ...(stored.swap === undefined ? {} : { swap: stored.swap }),
    ...(stored.modelNames == null ? {} : { modelNames: stored.modelNames }),
    ...(stored.halves == null || stored.halves.length === 0
      ? {}
      : { halves: stored.halves }),
    ...(stored.readerNames == null ? {} : { readerNames: stored.readerNames })
  }
}

/**
 * A game's plays as a session reads them, from an events document as the
 * server answers `GET /games/:id/events` (or the phone keeps it).
 */
export function storedGameOfEvents(raw: unknown): StoredGame {
  return storedGameOf(asStoredGame(raw))
}

/**
 * What a session reads of a save's answer: the digests and the generation
 * the game was left with, each only when the answer has it.
 */
export interface PostedEdits {
  scoringMutation?: ScoringMutation
  superseded?: boolean
  playsDigest?: string
  priorPlaysDigest?: string
  lineupsDigest?: string
  generation?: number
}

const asPostedFields = asObject({
  scoringMutation: asOptional(asNullable(asScoringMutation)),
  superseded: asOptional(asBoolean),
  playsDigest: asOptional(asNullable(asString)),
  priorPlaysDigest: asOptional(asNullable(asString)),
  lineupsDigest: asOptional(asNullable(asString)),
  generation: asOptional(asNullable(asNumber))
})

/**
 * A live post's answer as a session reads it, whichever shape it has: a
 * live post's edits (`{ edits, currentPlay, … }`, as `?answer=edits` asks),
 * or every stored play as a post asking for no `answer`, an older server or
 * a phone's queue answers (a `StoredGame`),
 * or a bare `{ plays, currentPlay }` with no digests, as a mocked server or
 * the phone's own copy of a queued post may give. It keeps the digests and
 * the generation, each only when present and not null. Throws on anything
 * that is not an object.
 */
export function asPostedEdits(raw: unknown): PostedEdits {
  const posted = asPostedFields(raw)
  return {
    ...(posted.scoringMutation == null
      ? {}
      : { scoringMutation: posted.scoringMutation }),
    ...(posted.superseded === undefined
      ? {}
      : { superseded: posted.superseded }),
    ...(posted.playsDigest == null ? {} : { playsDigest: posted.playsDigest }),
    ...(posted.priorPlaysDigest == null
      ? {}
      : { priorPlaysDigest: posted.priorPlaysDigest }),
    ...(posted.lineupsDigest == null
      ? {}
      : { lineupsDigest: posted.lineupsDigest }),
    ...(posted.generation == null ? {} : { generation: posted.generation })
  }
}

/**
 * The body of the live post a session's save is: the change, as TeamStation
 * scored it. The device's names stay on the device.
 */
export function liveEventsBody(change: SaveChange): Record<string, unknown> {
  return {
    mode: 'live',
    ...(change.scoringHistory == null
      ? {}
      : { scoringHistory: change.scoringHistory }),
    ...(change.scoringBase === undefined
      ? {}
      : { scoringBase: change.scoringBase }),
    ...(change.scoringMutation == null
      ? {}
      : { scoringMutation: change.scoringMutation }),
    source: { system: 'teamstation' },
    plays: change.plays,
    remove: change.remove,
    ...(change.currentPlay === undefined
      ? {}
      : { currentPlay: change.currentPlay }),
    ...(change.fenceDistanceFt === undefined
      ? {}
      : { fenceDistanceFt: change.fenceDistanceFt }),
    ...(change.rules === undefined ? {} : { rules: change.rules }),
    ...(change.lineupsBase === undefined
      ? {}
      : { lineupsBase: change.lineupsBase }),
    ...(change.generation === undefined
      ? {}
      : { generation: change.generation })
  }
}

/** What a reopen's caller was shown it does, and the plays it was shown. */
export interface ReopenConfirmed {
  effect: ReopenEffect
  playsDigest: string
  generation: number
}

const asReopenAnswer = asObject({
  status: asString,
  /** The play generation the reopened game is scored on. */
  generation: asNumber,
  /** False when the game was not final, and nothing was written. */
  reopened: asBoolean
})
export type ReopenAnswer = ReturnType<typeof asReopenAnswer>

/** The sides a swap is asked from, and the plays a reset confirmed. */
export interface SwapSidesRead {
  homeTeamId: string
  awayTeamId: string
  generation?: number
  playsDigest?: string
}

/** A swap's answer; an older server sends only the sides. */
const asSwapSidesAnswer = asObject({
  homeTeamId: asString,
  awayTeamId: asString,
  generation: asOptional(asNumber, 0),
  /**
   * The new sides' lineups digest as the swap committed, which the first
   * save on the swapped lineups is built on. An older server sends none.
   */
  lineupsDigest: asOptional(asString),
  reset: asOptional(asObject({ atBats: asNumber, innings: asNumber }), () => ({
    atBats: 0,
    innings: 0
  }))
})
export type SwapSidesAnswer = Omit<
  ReturnType<typeof asSwapSidesAnswer>,
  'lineupsDigest'
> & { lineupsDigest?: string }

/**
 * A replay step as the announcer reads it: its key, and how many of its
 * actions the sentence is for, since a step grows as the scorer goes on.
 */
export interface NarrationStepRef {
  key: string
  count: number
}

/**
 * A game's stored plays and the at-bat in progress, from what `GET /events`
 * answers or a game socket's `plays` change carries. Throws on anything else.
 */
export function parseStoredGame(raw: unknown): StoredGame {
  return storedGameOf(asStoredGame(raw))
}

/**
 * A team this player has played for, in which division, and their number and
 * positions there: null and empty on a team they only have stats for.
 * `current` is whether they play on it now; a team they left is false.
 */
export const asPlayerTeam = asObject({
  teamId: asString,
  teamName: asString,
  logoUrl: asNullable(asString),
  divisionId: asNullable(asString),
  divisionName: asNullable(asString),
  divisionYear: asNullable(asNumber),
  jersey: asNullable(asString),
  positions: asArray(asString),
  current: asBoolean
})
export type PlayerTeam = ReturnType<typeof asPlayerTeam>

/**
 * One person, for their own page.
 *
 * `name` is the person's full name for a reader who may read it
 * (`mayViewFullNames`: a guardian, the player, the staff of a team they play
 * on, a people manager of a level whose people list holds them), and the
 * public short form — `Jordan P` — for everybody else. The halves are
 * fetched separately, by `playerName`, when somebody who may change them
 * opens the name field.
 *
 * No jersey number on the person: a number belongs to a player *on a team*,
 * and travels only in a `teams` row of `PlayerDetail`, beside its team.
 */
export const asPlayerName = asObject({
  userId: asUserId,
  displayName: asString,
  firstName: asNullable(asString),
  lastName: asNullable(asString)
})
export type PlayerName = ReturnType<typeof asPlayerName>

export const asPlayerDetail = asObject({
  userId: asUserId,
  gumboId: asOptional(asNullable(asGumboId), null),
  name: asString,
  /** Whether to offer this person the name field. A parent or an admin. */
  canEditName: asOptional(asBoolean, false),
  /**
   * Teams that hold them only by an add their side may still reject: what is
   * the person's is not offered for those.
   */
  openAddTeams: asOptional(asArray(asString), []),
  /**
   * How the viewer may invite a guardian of this person: `guardian`, as one
   * of their guardians, with no sending team; `team`, from a team the viewer
   * coaches that the person plays on, while they have no guardian; `null`,
   * not at all.
   */
  guardianInviteAs: asOptional(asNullable(asLiteral('guardian', 'team')), null),
  avatarUrl: asOptional(asNullable(asString), null),
  bats: asOptional(asBats, null),
  throws: asOptional(asThrows, null),
  /**
   * `YYYY-MM`, or null when nobody has set it. Absent for anybody who may
   * not set it: only site administrators and the player's guardians see it.
   */
  birthMonth: asOptional(asNullable(asString)),
  /** Beside `birthMonth`: the band it and `is_adult` give. */
  ageBand: asOptional(asLiteral('unknown', 'under13', 'minor', 'adult')),
  /** Whether the caller may clear it: a site administrator. */
  mayClearAge: asOptional(asBoolean, false),
  teams: asArray(asPlayerTeam)
})
export type PlayerDetail = ReturnType<typeof asPlayerDetail>

/** How a player bats and throws, as `PUT /players/:userId/settings` stored it. */
export const asPersonSettingsAnswer = asObject({
  userId: asUserId,
  bats: asBats,
  throws: asThrows
})
export type PersonSettingsAnswer = ReturnType<typeof asPersonSettingsAnswer>

/** A player's guardian or adult family member. */
export const asGuardian = asObject({
  userId: asUserId,
  name: asString,
  email: asNullable(asString),
  kind: asLiteral('guardian', 'family')
})
export type Guardian = ReturnType<typeof asGuardian>
export type RelativeKind = Guardian['kind']

/** What linking a relative answers: the list now, and any invitation sent. */
export const asAddedGuardian = asObject({
  guardians: asArray(asGuardian),
  invited: asOptional(
    asObject({
      inviteId: asString,
      email: asString,
      code: asString,
      invitedAt: asString
    })
  )
})
export type AddedGuardian = ReturnType<typeof asAddedGuardian>

/**
 * One highlight of one player, for their own page.
 *
 * The team is the one they were on **at that moment**, which is the credit's
 * own team rather than wherever they play now: a child who moved clubs sees
 * both down one list, each play against the shirt they were wearing.
 */
export const asPlayerHighlight = asObject({
  tag: asOptional(asNullable(asString), null),
  eventId: asString,
  gameId: asString,
  videoId: asString,
  teamId: asNullable(asString),
  teamName: asNullable(asString),
  /** `Run scored`, `Strikeout pitching`, `Single`. Never their own name. */
  outcome: asString,
  /** The line under the video, which names who did it. */
  title: asString,
  /** When the play happened, corrected — not when the scorekeeper tapped. */
  playAt: asString,
  startOffsetSec: asNumber,
  playOffsetSec: asNumber,
  /** Where it stops; absent from a server from before the setting. */
  endOffsetSec: asOptional(asNumber),
  stillUrl: asString
})
export type PlayerHighlight = Omit<
  ReturnType<typeof asPlayerHighlight>,
  'tag' | 'endOffsetSec'
> & { tag?: string | null; endOffsetSec?: number }

export const asPlayerHighlights = asObject({
  highlights: asArray(asPlayerHighlight),
  /** Ask for the next page from here. Null when this is the last one. */
  nextBefore: asNullable(asString),
  /** Plays of theirs on this page that no recording covers. */
  withoutVideo: asOptional(asNumber, 0)
})
export type PlayerHighlights = Omit<
  ReturnType<typeof asPlayerHighlights>,
  'highlights'
> & { highlights: PlayerHighlight[] }

export const asStandingsRow = asObject({
  teamId: asString,
  teamName: asString,
  w: asNumber,
  l: asNumber,
  t: asNumber,
  runsFor: asNumber,
  runsAgainst: asNumber,
  played: asNumber,
  winningPct: asNullable(asNumber),
  runDifferential: asNumber,
  logoUrl: asOptional(asNullable(asString), null),
  teamKind: asOptional(asLiteral('full', 'external'), 'full'),
  gamesBehind: asOptional(asNullable(asNumber), null),
  streak: asOptional(asNullable(asString), null),
  home: asOptional(asObject({ w: asNumber, l: asNumber, t: asNumber }), () => ({
    w: 0,
    l: 0,
    t: 0
  })),
  away: asOptional(asObject({ w: asNumber, l: asNumber, t: asNumber }), () => ({
    w: 0,
    l: 0,
    t: 0
  }))
})
export type StandingsRow = ReturnType<typeof asStandingsRow>

export const asPlayback = asObject({
  videoId: asString,
  storage: asString,
  /** `null` when the row exists but its files do not. */
  url: asNullable(asString),
  expiresAt: asNullable(asString),
  durationSec: asNullable(asNumber),
  unavailable: asBoolean,
  /** Publication is still pending, including after the stream has ended. */
  pending: asOptional(asBoolean),
  /**
   * The video's sample-entry tag (`hvc1`, `avc1`), which the player asks this
   * browser about. An older server leaves it out, and its videos are HEVC.
   */
  codecs: asOptional(asNullable(asString))
})
export type Playback = Omit<
  ReturnType<typeof asPlayback>,
  'pending' | 'codecs'
> & {
  pending?: boolean
  codecs?: string | null
}

const cleanDivisionSummary = asObject({
  id: asString,
  /** Null until somebody creates a league and moves this division into it. */
  leagueId: asNullable(asString),
  name: asString,
  year: asNumber,
  term: asNullable(asString),
  ageGroup: asNullable(asString),
  teams: asNumber,
  games: asNumber,
  videos: asNumber,
  /**
   * The division's mark, from the organisation it was imported from. Signed and
   * short-lived, like every other picture the app is given.
   */
  logoUrl: asOptional(asNullable(asString), null),
  /**
   * The league's picture, signed, which the division is drawn with when it has
   * none of its own; null without a league. Absent on older servers.
   */
  leaguePictureUrl: asOptional(asNullable(asString), null),
  /**
   * The league's name, which only `GET /me/home` sends: null from any other
   * read, without a league, and from an older server.
   */
  leagueName: asOptional(asNullable(asString), null),
  /** Its season; null for a division in no season, and absent on older servers. */
  season: asOptional(asNullable(asSeasonRef), null),
  /** The end date that applies to it; null from an older server. */
  endsOn: asOptional(asNullable(asString), null)
})
/**
 * The cleaner always fills `leagueName`, `season` and `endsOn`; a summary
 * built by hand may leave them out.
 */
export type DivisionSummary = Omit<
  ReturnType<typeof cleanDivisionSummary>,
  'leagueName' | 'season' | 'endsOn'
> & {
  leagueName?: string | null
  season?: SeasonRef | null
  endsOn?: string | null
}
export const asDivisionSummary: ObjectCleaner<DivisionSummary> =
  cleanDivisionSummary

const asHomeMemberTeam = asObject({
  ...asTeamSummary.shape,
  direct: asBoolean,
  source: asLiteral('member')
})
const asHomeFollow = asObject({
  ...asPublicGroup.shape,
  direct: asBoolean,
  source: asLiteral('follow')
})
const asHomeMemberDivision = asObject({
  ...asDivisionSummary.shape,
  direct: asBoolean,
  source: asLiteral('member')
})
const asHomeSource = asObject({ source: asLiteral('member', 'follow') })

/** One team on Home: a member summary, or a follow's public group. */
export const asHomeTeam = (raw: unknown): HomeTeam => {
  const source = asHomeSource(raw).source
  return source === 'follow' ? asHomeFollow(raw) : asHomeMemberTeam(raw)
}
export type HomeTeam = ReturnType<typeof asHomeMemberTeam | typeof asHomeFollow>

/** One division on Home: a member summary, or a follow's public group. */
export const asHomeDivision = (raw: unknown): HomeDivision => {
  const source = asHomeSource(raw).source
  return source === 'follow' ? asHomeFollow(raw) : asHomeMemberDivision(raw)
}
export type HomeDivision = ReturnType<
  typeof asHomeMemberDivision | typeof asHomeFollow
>

/** One league on Home. Membership and follow both use the public group. */
export const asHomeLeague = asObject({
  ...asPublicGroup.shape,
  direct: asBoolean,
  source: asLiteral('member', 'follow')
})
export type HomeLeague = ReturnType<typeof asHomeLeague>

/** A season on Home's Seasons list. */
export const asHomeSeason = asObject({
  id: asString,
  name: asString,
  leagueId: asNullable(asString),
  /** Its league's name, which its row's emblem is drawn for. */
  leagueName: asNullable(asString),
  leaguePictureUrl: asNullable(asString),
  /** How many of the user's divisions it holds. */
  divisions: asNumber
})
export type HomeSeason = ReturnType<typeof asHomeSeason>

const cleanHomeLists = asObject({
  teams: asArray(asHomeTeam),
  /**
   * The seasons that hold the divisions the user is in, not those only
   * followed: newest first, as the server sorts them.
   */
  seasons: asOptional(asArray(asHomeSeason), []),
  divisions: asArray(asHomeDivision),
  leagues: asArray(asHomeLeague)
})
/** The cleaner always fills `seasons`; lists built by hand may leave it out. */
export type HomeLists = Omit<ReturnType<typeof cleanHomeLists>, 'seasons'> & {
  seasons?: HomeSeason[]
}
export const asHomeLists: ObjectCleaner<HomeLists> = cleanHomeLists

/** A league, division or team the person belongs to directly (`GET /me/affiliations`). */
export const asAccountAffiliationGroup = asObject({
  kind: asLiteral('league', 'division', 'team'),
  id: asString,
  group: asPublicGroup,
  roles: asArray(asRole),
  headCoach: asOptional(asBoolean, false),
  player: asOptional(asBoolean, false),
  member: asOptional(asBoolean, false),
  following: asOptional(asBoolean, false)
})
export type AccountAffiliationGroup = ReturnType<
  typeof asAccountAffiliationGroup
>

/** A player the person is a guardian of, with the teams they play on now. */
export const asAccountAffiliationPlayer = asObject({
  userId: asString,
  name: asString,
  avatarUrl: asOptional(asEither(asString, asValue(null)), null),
  teamNames: asOptional(asArray(asString), [])
})
export type AccountAffiliationPlayer = ReturnType<
  typeof asAccountAffiliationPlayer
>

export const asAccountAffiliations = asObject({
  groups: asArray(asAccountAffiliationGroup),
  players: asOptional(asArray(asAccountAffiliationPlayer), [])
})
export type AccountAffiliations = ReturnType<typeof asAccountAffiliations>

export const asDivisionGame = withEventMetadata(
  asObject({
    id: asString,
    homeTeamId: asString,
    awayTeamId: asString,
    homeTeamName: asString,
    awayTeamName: asString,
    /** Placeholder identities have no roster of their own. */
    homeTeamExternal: asBoolean,
    awayTeamExternal: asBoolean,
    divisionId: asNullable(asString),
    startAt: asNullable(asString),
    venue: asNullable(asString),
    exhibition: asOptional(asBoolean, false),
    timezone: asOptional(asString, 'UTC'),
    pendingApproval: asOptional(asBoolean, false),
    pendingRequestId: asOptional(asNullable(asString), null),
    cancellationReason: asOptional(asNullable(asString), null),
    withdrawnByTeamId: asOptional(asNullable(asString), null),
    withdrawnByTeamName: asOptional(asNullable(asString), null),
    status: asString,
    homeScore: asNullable(asNumber),
    awayScore: asNullable(asNumber),
    /**
     * A final game's official result, a forfeit or a double forfeit. In a
     * list its official scores are already the scores above; a game's own
     * detail carries the played ones there. Older servers send none.
     */
    officialResult: asOptional(asOfficialResult, null),
    ingestStatus: asString,
    videoCount: asNumber,
    /** The longest video of the game, for the length on a thumbnail. */
    durationSec: asOptional(asNullable(asNumber), null),
    /** A frame of the game's video, signed and short-lived. */
    posterUrl: asOptional(asNullable(asString), null),
    /** Each side's mark, signed and short-lived; null for a side without one. */
    homeLogoUrl: asOptional(asNullable(asString), null),
    awayLogoUrl: asOptional(asNullable(asString), null),
    /** Being played, and being streamed, right now. */
    isLive: asOptional(asBoolean, false),
    /** Other services' ids for the game, as its importers recorded them. */
    externalIds: asOptional(asArray(asString), () => [])
  })
)
export type DivisionGame = ReturnType<typeof asDivisionGame>

export type VideoGame = DivisionGame & {
  latestVideoId: string
  latestVideoAt: string
}
export const asVideoGame: Cleaner<VideoGame> = raw => ({
  ...asDivisionGame(raw),
  ...asObject({ latestVideoId: asString, latestVideoAt: asString })(raw)
})
export interface VideoCollectionOptions {
  team?: string
  participant?: string
  q?: string
  offset?: number
  limit?: number
  sort?: 'date' | 'upload'
}
function videoCollectionQuery(options: VideoCollectionOptions): string {
  return [
    'hasVideo=1',
    ...Object.entries(options)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
  ].join('&')
}

/**
 * What a paged list's hero and notes read, counted over the list's whole
 * filter leaving out `when` and `hasVideo`, so they hold with one page loaded
 * and across a screen's pills.
 */
export const asListCounts = asObject({
  total: asNumber,
  upcoming: asNumber,
  /** Rows with a video, and the videos they hold between them. */
  withVideo: asNumber,
  videos: asNumber,
  /** The first `divisionId` of the list, newest first. */
  newestDivisionId: asNullable(asString)
})
export type ListCounts = ReturnType<typeof asListCounts>

/** One page of a list, as every `paged=1` read answers. */
export interface Page<T> {
  items: T[]
  /** Null at the end. */
  nextCursor: string | null
  /** On any page with rows before it, and null otherwise. */
  prevCursor: string | null
  /** The row `around` opened on. */
  anchorId: string | null
  /** On a first page only. */
  counts: ListCounts | null
}

function pageShape<T>(asItem: Cleaner<T>): {
  [Key in keyof Page<T>]: Cleaner<Page<T>[Key]>
} {
  return {
    items: asArray(asItem),
    nextCursor: asNullable(asString),
    prevCursor: asNullable(asString),
    anchorId: asNullable(asString),
    counts: asNullable(asListCounts)
  }
}

export function asPage<T>(asItem: Cleaner<T>): Cleaner<Page<T>> {
  return asObject(pageShape(asItem))
}

export const asActivityPage: Cleaner<ActivityPage> = asObject({
  ...pageShape(asActivityRow),
  recordedSince: asOptional(asNullable(asString))
})

/**
 * The umpire schedule a page at a time. `positions` are the columns of the
 * whole filtered list, so a table's columns and headers hold as rows arrive.
 */
export type UmpireSchedulePage = Omit<UmpireSchedule, 'games'> &
  Page<UmpireGameRow> & { positions: UmpireColumn[] }

const asUmpireSchedulePage: Cleaner<UmpireSchedulePage> = asObject({
  ...asUmpireScheduleHead,
  ...pageShape(asUmpireGameRow),
  positions: asArray(asUmpireColumn)
})

/** What `paged=1` reads of a schedule take. */
export interface GamesPageQuery {
  when?: 'past' | 'upcoming' | 'all'
  order?: 'asc' | 'desc'
  /** Only games with a video. */
  hasVideo?: boolean
  /** Open on the list's next game, in `asc` order. Not with `cursor`. */
  around?: 'next'
  /**
   * From the `nextCursor` or `prevCursor` of the same list. It carries the
   * list's order, so `order` may be left out, and one that disagrees is a 400.
   */
  cursor?: string
  limit?: number
}

/**
 * How a page of the umpire schedule opens: on the next game (`next`) or on
 * one game by its id (the next game when that game is not listed), or from
 * a cursor of the same read.
 */
export interface UmpirePageAsk {
  around?: 'next' | string
  cursor?: string
  limit?: number
}

/** A page of seasons: how many, past how many. */
export interface SeasonPaging {
  limit?: number
  offset?: number
}

/** The read of a page of a league's seasons. */
export function seasonsPath(leagueId: string, page: SeasonPaging = {}): string {
  const params = new URLSearchParams({ league: leagueId })
  if (page.limit != null) params.set('limit', String(page.limit))
  if (page.offset != null) params.set('offset', String(page.offset))
  return `/seasons?${params.toString()}`
}

/** The read of a season's page. */
export function seasonPath(id: string): string {
  return `/seasons/${encodeURIComponent(id)}`
}

/** The read of a league's, division's or team's page. */
export function groupPath(ref: GroupRef): string {
  const collection =
    ref.kind === 'league'
      ? 'leagues'
      : ref.kind === 'division'
        ? 'divisions'
        : 'teams'
  return `/${collection}/${encodeURIComponent(ref.id)}`
}

/** The read of an event's Info section, for one team's attendance or none. */
export function eventInfoPath(eventId: string, teamId?: string): string {
  return `/events/${encodeURIComponent(eventId)}/info${teamId == null ? '' : `?teamId=${encodeURIComponent(teamId)}`}`
}

function gamesPageParams(query: GamesPageQuery): string {
  const params = ['paged=1']
  if (query.when != null && query.when !== 'all')
    params.push(`when=${query.when}`)
  if (query.order != null) params.push(`order=${query.order}`)
  if (query.hasVideo === true) params.push('hasVideo=1')
  if (query.around != null) params.push(`around=${query.around}`)
  if (query.cursor != null)
    params.push(`cursor=${encodeURIComponent(query.cursor)}`)
  if (query.limit != null) params.push(`limit=${query.limit}`)
  return params.join('&')
}

/** A schedule query as the server takes it: one value to a repeated key. */
function umpireScheduleParams(query: string): URLSearchParams {
  const params = new URLSearchParams(query)
  for (const key of ['days', 'levels']) {
    const values = params.getAll(key).flatMap(value => value.split(','))
    params.delete(key)
    for (const value of values) if (value !== '') params.append(key, value)
  }
  return params
}

/** A player a roster manager may add, as the search card draws them. */
export interface RosterCandidate {
  userId: string
  gumboId: number | null
  externalIds: string[]
  shortName: string
  /** The format of `shortName`, unless it is the built-in one. */
  nameFormat?: PlayerNamePrivacy
  /**
   * The public name, when `shortName` is full only because of the reader:
   * what the field, the board strip and the lineup QR draw.
   */
  compactName?: string
  /** The format of `compactName`, unless it is the built-in one. */
  compactFormat?: PlayerNamePrivacy
  shortParts: { first: string; last: string }
  avatarUrl: string | null
  bats: 'left' | 'right' | 'switch' | null
  throws: 'left' | 'right' | null
  teams: Array<{ teamId: string; name: string }>
  /** Their affiliation line, as the reader may see it; empty for nothing. */
  affiliations: string
  tier: 'mine' | 'division' | 'league' | 'other'
}
const cleanRosterCandidate = asObject({
  userId: asString,
  gumboId: asNullable(asNumber),
  externalIds: asArray(asString),
  shortName: asString,
  nameFormat: asOptional(asPlayerNamePrivacy),
  compactName: asOptional(asString),
  compactFormat: asOptional(asPlayerNamePrivacy),
  shortParts: asObject({ first: asString, last: asString }),
  avatarUrl: asNullable(asString),
  bats: asBats,
  throws: asThrows,
  teams: asArray(asObject({ teamId: asString, name: asString })),
  affiliations: asOptional(asString, ''),
  tier: asEither(
    asLiteral('mine'),
    asLiteral('division'),
    asLiteral('league'),
    asLiteral('other')
  )
})
export const asRosterCandidate: Cleaner<RosterCandidate> = cleanRosterCandidate

/**
 * A player a search found, with the typed words, folded, that found him
 * (`matched`): the search keeps only somebody every typed word finds, so
 * these are every word typed. Absent when nothing typed found him.
 */
export type FoundRosterCandidate = RosterCandidate & { matched?: string[] }
const cleanFoundWords = asObject({ matched: asOptional(asArray(asString)) })
export const asFoundRosterCandidate: Cleaner<FoundRosterCandidate> = raw => {
  const candidate = asRosterCandidate(raw)
  const { matched } = cleanFoundWords(raw)
  return matched == null || matched.length === 0
    ? candidate
    : { ...candidate, matched }
}

/** A page of the people who may be added to a season, by name. */
export const asSeasonCandidatePage = asObject({
  items: asArray(asFoundRosterCandidate),
  nextCursor: asNullable(asString)
})
export type SeasonCandidatePage = ReturnType<typeof asSeasonCandidatePage>

/**
 * The most rows one roster search answers, as the search engine shows them:
 * there are no further pages.
 */
export const ROSTER_CANDIDATE_MAX = SEARCH_RESULTS_MAX

/**
 * An existing player's add: their entry, with the notice their side was sent
 * when there was one, or the request their side must accept first.
 */
export type ExistingPlayerAnswer =
  | {
      entry: RosterEntry
      noticeId: string | null
      /** Who that notice went to. */
      told?: PlayerAddTold
      /** They were on the roster already: nothing was added. */
      unchanged?: boolean
    }
  | { pendingRequestId: string }
const asTold = asOptional(asValue('guardians', 'player', 'coaches'))
export function asExistingPlayerAnswer(raw: unknown): ExistingPlayerAnswer {
  const held = raw as {
    pending?: { requestId?: unknown }
    notice?: { requestId?: unknown; told?: unknown }
    unchanged?: unknown
  }
  if (held?.pending != null)
    return { pendingRequestId: asString(held.pending.requestId) }
  return {
    entry: asRosterEntry(raw),
    noticeId:
      held?.notice?.requestId == null ? null : asString(held.notice.requestId),
    told: asTold(held?.notice?.told),
    unchanged: held?.unchanged === true
  }
}

/** A person another service knows, and which of the asked ids are theirs. */
const cleanUserMatch = asObject({
  recentVideoTeams: asOptional(
    asArray(asObject({ id: asString, name: asString }))
  ),
  userId: asUserId,
  gumboId: asOptional(asNullable(asGumboId), null),
  externalIds: asArray(asString),
  /** `Jordan P`, the short name in its format alone. */
  shortName: asOptional(asString),
  /** Their picture, signed and short-lived; null when they have none. */
  avatarUrl: asOptional(asNullable(asString), null)
})
/** Preserve the response shape for callers which did not request video details. */
export const asUserMatch = (
  raw: unknown
): ReturnType<typeof cleanUserMatch> => {
  const match = cleanUserMatch(raw)
  if (match.recentVideoTeams === undefined) delete match.recentVideoTeams
  return match
}
export type UserMatch = Omit<
  ReturnType<typeof asUserMatch>,
  'recentVideoTeams'
> & { recentVideoTeams?: Array<{ id: string; name: string }> }

/**
 * How each of the ingest's refusals begins, as its `lastError` reads: a codec
 * it cannot store, a codec other than the one the recording began with, a
 * picture outside 720p–1080p, pictures with no sequence header to decode them
 * by, and H.264 in a color format few devices play.
 */
export const STREAM_REFUSAL_PREFIXES = [
  'TeamStation takes H.264 and HEVC.',
  'What happened? This stream has already been started with',
  'TeamStation takes 720p to 1080p.',
  'TeamStation cannot read this stream.',
  'TeamStation takes H.264 in 8-bit 4:2:0 color.'
] as const

/** Whether a `lastError` is one of the ingest's refusals. */
export function isStreamRefusal(lastError: string | null | undefined): boolean {
  return (
    lastError != null &&
    STREAM_REFUSAL_PREFIXES.some(prefix => lastError.startsWith(prefix))
  )
}

/**
 * A live stream's own state, as the ingest last reported it.
 *
 * `label` never carries a stream key — the ingest strips it before the status
 * is written down — so this whole object is safe on a screen and in a log.
 */
export const asLiveOutputStatus = asObject({
  kind: asString,
  label: asString,
  state: asString,
  lastError: asOptional(asString),
  bytesWritten: asNumber,
  bytesPerSecond: asNumber,
  /** How much video this output has written. The HLS leg's real measure. */
  recordedSec: asOptional(asNumber),
  restartCount: asNumber
})
export type LiveOutputStatus = ReturnType<typeof asLiveOutputStatus>

export const asLiveStatus = asObject({
  liveStreamId: asString,
  ingress: asObject<{
    lastReceivedAt?: number | null
    publishing: boolean
    receivingPackets: boolean
    bytesReceived: number
    bytesPerSecond: number
  }>({
    lastReceivedAt: asAbsentOr(asNullable(asNumber)),
    publishing: asBoolean,
    receivingPackets: asBoolean,
    bytesReceived: asNumber,
    bytesPerSecond: asNumber
  }),
  outputs: asArray(asLiveOutputStatus)
})
export type LiveStatus = ReturnType<typeof asLiveStatus>

/** What an external camera says it is. */
export const asCameraSource = asLiteral('rtmp', 'gopro', 'mevo', 'mevoStudio')
export type CameraSource = ReturnType<typeof asCameraSource>

/**
 * Whether a camera's video can be deleted (`discard`): it was ended, and the
 * ingest has closed its recording. A camera ended a moment ago keeps
 * `publishing` until the ingest notices, and is refused until then. The one
 * rule for the server's check and the phone's delete buttons.
 */
export function canDeleteCameraVideo(stream: {
  state: string
  closesAt: Date | string | null
}): boolean {
  if (stream.state === 'publishing') return false
  return (
    stream.state === 'ended' ||
    stream.state === 'revoked' ||
    stream.closesAt != null
  )
}

/**
 * A game's live stream.
 *
 * `url` is present only in the reply to a request that asked for it by name —
 * creating the stream, revealing it, rotating it. Every other reply carries
 * `keyPrefix` and nothing that can publish.
 */
const cleanLiveStream = asObject({
  id: asString,
  gameId: asString,
  /** Whose camera it is. */
  userId: asUserId,
  /** What the reader calls them: whole only for whom they may read in full. */
  ownerName: asString,
  /** Which of that person's four, and what they call it. */
  slot: asNumber,
  label: asString,
  keyPrefix: asString,
  state: asString,
  opensAt: asString,
  /** When somebody ended it. Null while it is still good: it has no clock. */
  closesAt: asNullable(asString),
  videoId: asOptional(asNullable(asString), null),
  lastError: asOptional(asNullable(asString), null),
  status: asOptional(asNullable(asLiveStatus), null),
  /**
   * What the device holding it is, in words: `iPhone 13 Pro`, `iPad Pro`.
   * Null for a browser's or streaming software's stream. On every item of a
   * game's list, and on a single device stream.
   */
  deviceModel: asAbsentOr(asNullable(asString)),
  /**
   * The install holding it, on the owner's own streams only, so a device can
   * tell which of its angles are its own.
   */
  deviceId: asAbsentOr(asNullable(asString)),
  /** How far the phone's own recording has got. */
  localRecording: asOptional(asLiteral('none', 'recorded', 'uploaded')),
  /** When it was made. On every item of a game's list, as what follows is. */
  createdAt: asAbsentOr(asString),
  /** What an external camera is. Null for a phone, Director or the website. */
  source: asAbsentOr(asNullable(asCameraSource)),
  /** When video first reached it. Null until then. */
  publishedAt: asAbsentOr(asNullable(asString)),
  /** When the ingest finished it. */
  endedAt: asAbsentOr(asNullable(asString)),
  /** How long `playableVideoId` runs, in seconds. */
  durationSec: asAbsentOr(asNullable(asNumber)),
  /**
   * The video to play for this camera: the newest finished upload when it is
   * visible, otherwise its live video when that is. Null when neither is.
   */
  playableVideoId: asAbsentOr(asNullable(asString)),
  /** The owner's picture. */
  ownerPicture: asAbsentOr(asNullable(asString)),
  /**
   * Only ever in the reply to a request that asked for it by name, and only
   * ever to the person the key belongs to.
   */
  url: asOptional(asString)
})
type CleanedLiveStream = ReturnType<typeof cleanLiveStream>
/**
 * The device fields are absent from a browser stream's own answers, and the
 * list's own fields from every answer that is not a list.
 */
type AbsentLiveStreamField =
  | 'deviceModel'
  | 'deviceId'
  | 'localRecording'
  | 'createdAt'
  | 'source'
  | 'publishedAt'
  | 'endedAt'
  | 'durationSec'
  | 'playableVideoId'
  | 'ownerPicture'
export type LiveStream = Omit<CleanedLiveStream, AbsentLiveStreamField> &
  Partial<Pick<CleanedLiveStream, AbsentLiveStreamField>>
export const asLiveStream: (raw: unknown) => LiveStream = cleanLiveStream

/**
 * What a person may do about filming one game. `teamId` is the team a request
 * goes to: the home team for one of its members, otherwise the away team.
 */
export const asStreamAccess = asObject({
  canFilm: asBoolean,
  /** A member who cannot film, on a game not yet past in its own time. */
  canRequest: asBoolean,
  /** Their request to film `teamId` is waiting. */
  requested: asBoolean,
  teamId: asString
})
export type StreamAccess = ReturnType<typeof asStreamAccess>

/** What a device sends with a camera name to get its own stream. */
export interface DeviceStreamOptions {
  /** The install id. With it, asking again returns the same stream. */
  deviceId: string
  deviceModel?: string
  /** A phone that keeps its own recording of this stream. */
  recordsLocally?: boolean
  /** The stream a redial already holds: 410 if somebody ended it. */
  heldStreamId?: string
}

/** What an external camera says it is. Such a stream is tied to the account. */
export interface CameraSourceOptions {
  source: CameraSource
}

/**
 * Everything pointed at one game, split by whether it is yours.
 *
 * `mine` carries what a person may act on; `others` says who else is streaming
 * this game and what their camera is doing, and never carries a key. That
 * division is the point of the whole shape: a key publishes video as somebody,
 * so it is theirs and not the team's.
 */
export const asGameLiveStreams = asObject({
  gameId: asString,
  mine: asArray(asLiveStream),
  others: asArray(asLiveStream),
  /**
   * How many more cameras this person may add to this game: the smaller of the
   * room left under their own limit and the game's, counting active cameras.
   */
  canAdd: asNumber,
  maxCameras: asNumber,
  /** How many more cameras the game has room for, whoever adds them. */
  gameCanAdd: asOptional(asNumber),
  /** How many cameras a game may have active at once, whoever holds them. */
  maxGameCameras: asOptional(asNumber),
  /** The stream ids this person deleted, so a phone can drop their copies. */
  discarded: asOptional(asArray(asString), [])
})
export type GameLiveStreams = ReturnType<typeof asGameLiveStreams>

/** What Revoke answers with: whether the camera went, and what is left. */
export const asRevokedLiveStream = asObject({
  /** False when it had published, so it is only ended and keeps its video. */
  removed: asBoolean,
  streams: asGameLiveStreams
})
export type RevokedLiveStream = ReturnType<typeof asRevokedLiveStream>

/** What a delete answers with: which video went, and what left the Space. */
export const asDeletedVideo = asObject({
  id: asString,
  removedFromSpace: asOptional(asNumber, 0)
})
export type DeletedVideo = ReturnType<typeof asDeletedVideo>

/**
 * A game TS Director can be pointed at.
 *
 * The icons are the two teams' marks, which the picker draws on either side of
 * the row; the names read `<away> at <home>`, the way the game is spoken of.
 */
export const asDirectorEvent = asObject({
  gameId: asString,
  startAt: asString,
  venue: asNullable(asString),
  homeTeamName: asString,
  awayTeamName: asString,
  homeLogoUrl: asNullable(asString),
  awayLogoUrl: asNullable(asString),
  /** `none` until the game has been given a stream. */
  liveState: asString
})
export type DirectorEvent = ReturnType<typeof asDirectorEvent>

/** What a Director gets when it takes a game: the URL, key and all. */
export const asDirectorClaim = asObject({
  gameId: asString,
  url: asString,
  opensAt: asNullable(asString),
  closesAt: asNullable(asString)
})
export type DirectorClaim = ReturnType<typeof asDirectorClaim>

/** A game being played right now that this person may watch. */
export const asLiveNow = asObject({
  /** The angle to lead with: the one that started most recently. */
  videoId: asString,
  gameId: asString,
  title: asString,
  /** The teams' ids, for their tiles' colours; absent on older servers. */
  homeTeamId: asOptional(asString, ''),
  awayTeamId: asOptional(asString, ''),
  homeTeamName: asString,
  awayTeamName: asString,
  startedAt: asNullable(asString),
  gameStartAt: asString,
  /** How many cameras are on this game right now. Usually one. */
  angles: asOptional(asNumber, 1)
})
export type LiveNow = ReturnType<typeof asLiveNow>

const cleanSessionUser = asObject({
  id: asUserId,
  gumboId: asOptional(asNullable(asGumboId), null),
  displayName: asString,
  email: asOptional(asString),
  isAdmin: asBoolean,
  /** Signed and short-lived, for the picture in the header. */
  avatarUrl: asOptional(asNullable(asString), null),
  onboarding: asOptional(asOnboarding)
})
export type SessionUser = Omit<
  ReturnType<typeof cleanSessionUser>,
  'onboarding'
> & { onboarding?: Onboarding }
export const asSessionUser: Cleaner<SessionUser> = cleanSessionUser

const cleanSession = asObject({
  /** Original local destination, carried by email-link sign-in across app restarts. */
  next: asOptional(asString),
  token: asString,
  expiresAt: asString,
  user: asSessionUser
})
export type Session = Omit<ReturnType<typeof cleanSession>, 'next'> & {
  next?: string
}
export const asSession: Cleaner<Session> = cleanSession

/** The sign-in a client is waiting on, and the secret that makes it its own. */
export const asSignInWait = asObject({
  requestId: asString,
  clientSecret: asString
})
export type SignInWait = ReturnType<typeof asSignInWait>

/** Where a sign-in is asked for, and where its e-mailed link should open. */
export interface SignInRequestOptions {
  /** The platform asking. The web when absent. */
  origin?: 'web' | 'ios' | 'android'
  /** Where to go once signed in. */
  next?: string
  /**
   * The link host of the app asking, so the e-mailed link opens it. Only an
   * installed app sends it; the server refuses a host it does not sign in.
   */
  appOrigin?: string
}

/**
 * Either a session, or `ready: false` — waiting is the ordinary answer here
 * and not a failure, so it is a shape rather than a status code.
 */
export const asMaybeSession = asEither(
  asObject({ ready: asLiteral(false) }),
  asSession
)

/** One invite code, as the panel that made it shows it. */
export const asInvite = asObject({
  id: asString,
  code: asString,
  /** The address to send somebody, built by the server. */
  url: asString,
  scopeType: asLiteral('league', 'division', 'team'),
  scopeId: asString,
  label: asNullable(asString),
  maxUses: asNullable(asNumber),
  uses: asNumber,
  expiresAt: asNullable(asString),
  revokedAt: asNullable(asString),
  createdAt: asString,
  /** Why it no longer works, or null while it does. */
  problem: asNullable(asLiteral('revoked', 'expired', 'exhausted'))
})
export type Invite = ReturnType<typeof asInvite>

export const asInviteList = asObject({
  /** False for somebody who can see the page but does not administer it. */
  canInvite: asBoolean,
  invites: asArray(asInvite)
})
export type InviteList = ReturnType<typeof asInviteList>

/** What is behind a code, for the screen its link opens. */
const cleanInviteInfo = asObject({
  code: asString,
  valid: asBoolean,
  problem: asNullable(asLiteral('revoked', 'expired', 'exhausted')),
  scope: asObject({
    kind: asLiteral('league', 'division', 'team'),
    id: asString,
    name: asString
  }),
  signedIn: asBoolean,
  /** True when they already have what it offers, which is not a failure. */
  alreadyIn: asBoolean,
  requestedRoles: asOptional(asArray(asString), [])
})
export type InviteInfo = Omit<
  ReturnType<typeof cleanInviteInfo>,
  'requestedRoles'
> & { requestedRoles?: string[] }
export const asInviteInfo: (raw: unknown) => InviteInfo = cleanInviteInfo

export const asRedeemed = asObject({
  granted: asBoolean,
  scope: asObject({
    kind: asLiteral('league', 'division', 'team'),
    id: asString,
    name: asString
  })
})
export type Redeemed = ReturnType<typeof asRedeemed>

/** One thing somebody belongs to, and what they are in it. */
export const asScopeGrant = asObject({
  id: asString,
  name: asString,
  role: asString,
  isPlayer: asOptional(asBoolean, false)
})
/** `isPlayer` optional, so a division's or league's grant is one too. */
export type ScopeGrant = Omit<ReturnType<typeof asScopeGrant>, 'isPlayer'> & {
  isPlayer?: boolean
}

export const asNamed = asObject({ id: asString, name: asString })

/** The roles one person holds on one level of the tree being managed. */
export const asRoleGrant = asObject({
  kind: asLiteral('league', 'division', 'team'),
  id: asString,
  name: asString,
  roles: asArray(asRole)
})
export type RoleGrant = ReturnType<typeof asRoleGrant>

/**
 * One person with access, and every level it comes through.
 *
 * Never the strongest grant alone: a coach whose own child is on the roster
 * and who also joined the league holds two, and an administrator who removes
 * one and sees nothing change has been told a half-truth.
 */
const cleanScopePerson = asObject({
  userId: asUserId,
  displayName: asString,
  emails: asArray(asString),
  teams: asArray(asScopeGrant),
  divisions: asArray(asScopeGrant),
  leagues: asArray(asScopeGrant),
  /**
   * Every role they hold in this tree, one entry per level. A server from
   * before the role flags sends only `adminOf`, which reads as admin rows.
   */
  grants: asOptional(asArray(asRoleGrant)),
  adminOf: asArray(
    asObject({
      kind: asLiteral('league', 'division', 'team'),
      id: asString,
      name: asString
    })
  ),
  /** When the account was made. */
  createdAt: asString,
  /**
   * When they last signed in, and when they were last here.
   *
   * Both, because a session lasts a month and a device's half a year: one
   * sign-in in March and every game watched since would otherwise read as
   * six months away. Null for an account nobody has ever used.
   */
  lastSignInAt: asNullable(asString),
  lastSeenAt: asNullable(asString)
})
export const asScopePerson = cleanScopePerson
type ScopePersonFromPage = ReturnType<typeof asScopePerson>
export type ScopePerson = Omit<
  ScopePersonFromPage,
  'teams' | 'divisions' | 'leagues'
> & {
  teams: ScopeGrant[]
  divisions: ScopeGrant[]
  leagues: ScopeGrant[]
}

/** Every role one person holds on one level, from `ScopePerson.grants`. */
export function grantsOf(person: ScopePerson): RoleGrant[] {
  return (
    person.grants ??
    person.adminOf.map(level => ({ ...level, roles: ['admin' as const] }))
  )
}

/** A level as a person's profile names it. */
export const asPeopleLevel = asLiteral('league', 'division', 'team')

/**
 * What a person holds at one level of their profile: the team, every division
 * the team belongs to taken together, or the league. `roles` and `member`
 * are what was given at that level itself, never inherited; `follower` is
 * whether they follow it. `editable` is whether this viewer's buttons change
 * it: only the level the profile was opened from, for its administrators,
 * coaches and assistants.
 */
export const asProfileSection = asObject({
  headCoach: asOptional(asObject({ userId: asUserId, name: asString })),
  level: asPeopleLevel,
  groups: asArray(asNamed),
  roles: asArray(asRole),
  member: asBoolean,
  follower: asBoolean,
  editable: asBoolean,
  /**
   * A team membership that is a player. Absent, and every division or league
   * section, means no.
   */
  player: asOptional(asBoolean, false)
})
export type ProfileSection = Omit<
  ReturnType<typeof asProfileSection>,
  'headCoach'
> & { headCoach?: { userId: string; name: string } }

/**
 * One person as a team, division or league's people see them, opened from its
 * people list: who they are, the players they are a guardian of there, and
 * what they hold at that level and the ones above it.
 */
export const asPersonProfile = withoutAbsentAvailability(
  asObject({
    context: asObject({ kind: asPeopleLevel, id: asString, name: asString }),
    person: asObject({
      userId: asUserId,
      shortName: asString,
      /** Their whole name, for a viewer who may read it; otherwise null. */
      fullName: asNullable(asString),
      avatarUrl: asNullable(asString),
      /** Whether they can hold a role: an account that signs in. */
      canHoldRoles: asBoolean
    }),
    /** The players they guard who play at this level, each with a team. */
    guardianOf: asArray(
      asObject({
        userId: asUserId,
        shortName: asString,
        avatarUrl: asNullable(asString),
        teamId: asString
      })
    ),
    sections: asArray(asProfileSection),
    viewer: asObject({
      /** An administrator, coach or assistant of the level: the role switches. */
      manages: asBoolean,
      /** An administrator of it: the Admin row too. */
      admin: asBoolean,
      /**
       * The signed-in person, including a merged id of theirs. Absent means no.
       */
      self: asOptional(asBoolean, false)
    }),
    /**
     * On a league profile, the person's saved umpire availability filter for
     * the league (null when none is saved), for the person themselves and the
     * league's admins while the person holds its umpire role. Absent for
     * everyone else and on team and division profiles.
     */
    umpireAvailability: asOptionalUmpireAvailability
  })
)
/** Narrows a league's umpire list by saved availability filters. */
export interface UmpireAvailabilityQuery {
  /** An ISO time the game starts. */
  availableAt?: string
  durationMinutes?: number
  /** 0 is Monday … 6 is Sunday; goes with `time`. */
  day?: number
  /** `HH:mm`; goes with `day`. */
  time?: string
  level?: string
  /** People with no saved filter are left out. */
  strict?: boolean
}
export type UmpireCommitment = ReturnType<
  typeof asUmpireCommitments
>['commitments'][number]
export type PersonProfile = Omit<
  ReturnType<typeof asPersonProfile>,
  'sections' | 'umpireAvailability'
> & {
  sections: ProfileSection[]
  umpireAvailability?: UmpireAvailability | null
}

/** A division's or league's people, and what this viewer may do with them. */
export const asLevelPeople = asObject({
  people: asArray(asRosterEntry),
  manages: asBoolean,
  admin: asBoolean
})
export type LevelPeople = ReturnType<typeof asLevelPeople>

/** What somebody holds at one level after a change. */
export const asHeldAt = asObject({
  userId: asUserId,
  roles: asArray(asRole),
  member: asBoolean
})
export type HeldAt = ReturnType<typeof asHeldAt>

/** The roles the signed-in person holds on each team where they hold any. */
export const asMyRoles = asObject({
  teams: asObject(asArray(asRole)),
  /** The players they are a guardian of, by the row each signs in as. */
  guardianOf: asOptional(asArray(asUserId), () => [])
})
export type MyRoles = ReturnType<typeof asMyRoles>

/** Somebody invited by address who has not opened the link yet. */
const cleanPendingPerson = asObject({
  inviteId: asString,
  email: asString,
  code: asString,
  invitedAt: asString,
  requestId: asOptional(asString)
})
export type PendingPerson = Omit<
  ReturnType<typeof cleanPendingPerson>,
  'requestId'
> & { requestId?: string }
export const asPendingPerson: (raw: unknown) => PendingPerson =
  cleanPendingPerson

/** Everything the page behind the gear draws, in one answer. */
export const asManagePage = asObject({
  scope: asObject({
    kind: asLiteral('league', 'division', 'team'),
    id: asString,
    name: asString,
    /**
     * A league only: whether it is a SafeSport Local Affiliated
     * Organization, which binds it to the MAAPP.
     */
    safesportLao: asOptional(asBoolean)
  }),
  /** The levels around this one, named, so a tick can say which it is. */
  tree: asObject({
    leagues: asArray(asNamed),
    divisions: asArray(asNamed),
    teams: asArray(asNamed)
  }),
  people: asArray(asScopePerson),
  pending: asArray(asPendingPerson),
  invites: asArray(asInvite)
})
type ManagePageFromServer = ReturnType<typeof asManagePage>
export type ManagePage = Omit<ManagePageFromServer, 'scope' | 'people'> & {
  scope: Omit<ManagePageFromServer['scope'], 'safesportLao'> & {
    safesportLao?: boolean
  }
  people: ScopePerson[]
}

export const asAddedPerson = asObject({
  added: asBoolean,
  person: asOptional(
    asObject({
      userId: asUserId,
      displayName: asString,
      email: asOptional(asString)
    })
  ),
  invited: asOptional(asPendingPerson)
})
export type AddedPerson = ReturnType<typeof asAddedPerson>

/** The LLMs dictation can put an utterance to, in the order a scorer picks. */
/**
 * The models a scorer can pick. Grok 4.7 is not offered, though the server
 * still routes any grok- model to xAI and its prompt is the same.
 */
export const DICTATION_MODELS = [
  'grok-4.3',
  'gpt-6-luna',
  'gpt-6-sol',
  'claude-haiku-5-5'
] as const
export type DictationModel = (typeof DICTATION_MODELS)[number]
/**
 * The model a scorer who never picked one gets, when the server has it:
 * the fastest of them, and as accurate as any on everyday sentences.
 */
export const DEFAULT_DICTATION_MODEL: DictationModel = 'claude-haiku-5-5'

/**
 * Models a scorer could once pick, and the one that answers for each now. An
 * app installed before Claude Haiku 5.5 still asks for Haiku 4.5, which costs
 * more and is no longer offered: it gets Haiku 5.5.
 */
export const RETIRED_DICTATION_MODELS: Readonly<
  Record<string, DictationModel>
> = { 'claude-haiku-4-5-20251001': 'claude-haiku-5-5' }

const asOfferedModel = asLiteral(...DICTATION_MODELS)
/** A model a scorer asked for, with a retired one read as its replacement. */
export const asDictationModel: Cleaner<DictationModel> = raw =>
  asOfferedModel(
    typeof raw === 'string' ? (RETIRED_DICTATION_MODELS[raw] ?? raw) : raw
  )

/**
 * The model dictation uses: the scorer's pick when the server offers it, or
 * else the default, or else the first the server offers.
 */
export function dictationModelOf(
  picked: DictationModel | undefined,
  offered: readonly string[]
): DictationModel | undefined {
  for (const choice of [picked, DEFAULT_DICTATION_MODEL])
    if (choice != null && offered.includes(choice)) return choice
  return DICTATION_MODELS.find(model => offered.includes(model))
}

/** What a scorer calls each of them. */
export const DICTATION_MODEL_NAMES: Record<DictationModel, string> = {
  'grok-4.3': 'Grok 4.3',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-6-sol': 'GPT-6 Sol',
  'claude-haiku-5-5': 'Claude Haiku 5.5'
}

/**
 * What `/health` reports. `dictation` is absent from a server that predates
 * it; `dictationModels` lists the models this server has a key for, and may
 * name one this client does not know.
 */
export const asHealth = asObject({
  status: asLiteral('ok', 'degraded'),
  version: asString,
  database: asLiteral('ok', 'unreachable'),
  migrations: asNumber,
  apiRateLimits: asOptional(
    asObject({
      mode: asLiteral('off', 'observe', 'enforce'),
      readiness: asLiteral('off', 'checking', 'ready', 'degraded', 'failed'),
      fault: asOptional(asString),
      degradedMs: asNumber
    })
  ),
  dictation: asOptional(asBoolean, false),
  dictationModels: asOptional(asArray(asString), []),
  /** Whether the replay's announcer can speak; absent from an older server. */
  narration: asOptional(asBoolean),
  /**
   * Whether Tess, the assistant, is available. Absent from an older server,
   * which has no Tess: only `true` shows her.
   */
  tess: asOptional(asBoolean),
  /**
   * How long a replay holds each pitch, in seconds. Absent from an older
   * server, which plays at the default five.
   */
  replayPitchSec: asOptional(asNumber, 5)
})
export type Health = Omit<
  ReturnType<typeof asHealth>,
  'narration' | 'tess' | 'replayPitchSec' | 'apiRateLimits'
> & {
  apiRateLimits?: ReturnType<typeof asHealth>['apiRateLimits']
  narration?: boolean
  tess?: boolean
  replayPitchSec?: number
}

/** A string of at most `max` characters. */
function asTextUpTo(max: number): Cleaner<string> {
  return raw => {
    const text = asString(raw)
    if (text.length > max)
      throw new TypeError(`Expected at most ${max} characters`)
    return text
  }
}

/**
 * The page open beside Tess on a wide screen, and the pages that led there:
 * sent with a message so she knows what "this game" is. A narrow screen,
 * where the chat covers the app, sends none.
 */
export const asTessScreen = asObject({
  path: asTextUpTo(2000),
  title: asTextUpTo(200),
  stack: asOptional(
    asArray(asObject({ path: asTextUpTo(2000), title: asTextUpTo(200) })),
    () => []
  )
})
export type TessScreen = ReturnType<typeof asTessScreen>

/**
 * The id the app gives a message it sends, up to 64 letters, digits, `-`
 * and `_`. The conversation shows it on the message, so the app can tell
 * whether a send whose answer it lost was kept.
 */
export const asTessClientId: Cleaner<string> = raw => {
  const id = asString(raw)
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
    throw new TypeError('Expected up to 64 letters, digits, - and _')
  return id
}

/** `POST /me/tess/messages`: what the person said, and what they attached. */
export const asTessMessageBody = asObject({
  text: asTextUpTo(20000),
  attachmentIds: asOptional(asArray(asString), () => []),
  screen: asOptional(asTessScreen),
  clientId: asOptional(asTessClientId),
  /**
   * The app sending it answers what Tess asks about the person's chats
   * (`chatAsk` events), which only it can read.
   */
  chat: asOptional(asBoolean)
})
export type TessMessageBody = ReturnType<typeof asTessMessageBody>

/**
 * `POST /me/tess/changes/:changeId/confirm`: the app's id for the turn, so
 * the person can stop Tess's report, and whether it does what Tess asks of
 * the person's chats. An older app sends no body.
 */
export const asTessConfirmBody = asObject({
  clientId: asOptional(asTessClientId),
  chat: asOptional(asBoolean)
})

/**
 * `POST /me/tess/changes/confirm`: the changes one hold confirms, a reply's
 * still pending, in the order they are shown, and the app's id for the
 * turn, so the person can stop Tess's report.
 */
export const asTessConfirmAllBody = asObject({
  changeIds: asArray(asTextUpTo(64)),
  clientId: asOptional(asTessClientId),
  chat: asOptional(asBoolean)
})
export type TessConfirmAllBody = ReturnType<typeof asTessConfirmAllBody>

/** `POST /me/tess/stop`: the turn the app means to stop, by its id. */
export const asTessStopBody = asObject({ clientId: asTessClientId })

/**
 * How something Tess asked of the person's chats went, on their device.
 * `unknown` is a message that was posted but whose answer was lost, so it
 * may or may not be in the chat; after any other but `done`, nothing was
 * read or sent.
 */
export const asTessChatOutcome = asLiteral(
  'done',
  'unknown',
  /** No chat keys on this device: it is not linked. */
  'noIdentity',
  /** Chat was still starting when the time to answer ran out. */
  'opening',
  /** This device cannot open or write to the chat yet. */
  'locked',
  /** Chat is refused to somebody under its age, or with no age given. */
  'tooYoung',
  /** The person is in no such chat. */
  'notFound',
  /** No such message among those the app reads back. */
  'noMessage',
  /** A message of somebody else's, which they may not edit or delete. */
  'notTheirs',
  /** The chat is closed, or the person may only read it. */
  'readOnly',
  /** The server refused it. */
  'refused',
  /** The app could not reach the server, or failed. */
  'failed'
)
export type TessChatOutcome = ReturnType<typeof asTessChatOutcome>

/**
 * `POST /me/tess/chat-asks/:askId/answer`: how it went and, for a list or a
 * read, the answer sealed to the ask's key, in base64url.
 */
export const asTessChatAnswerBody = asObject({
  outcome: asTessChatOutcome,
  box: asOptional(asString)
})
export interface TessChatAnswerBody {
  outcome: TessChatOutcome
  box?: string
}

/** `POST /me/tess/attachments`: one file, its bytes in base64. */
export const asTessAttachmentBody = asObject({
  name: asTextUpTo(1000),
  /** May be empty: the type is then read from the name's extension. */
  mediaType: asOptional(asString, ''),
  data: asString
})
export type TessAttachmentBody = ReturnType<typeof asTessAttachmentBody>

export const asTessAttachmentKind = asLiteral(
  'image',
  'csv',
  'text',
  'markdown'
)
export type TessAttachmentKind = ReturnType<typeof asTessAttachmentKind>

/**
 * The most a picture for Tess may hold, in bytes: 5 MB of base64, the most
 * the model takes. The server refuses more, and the app does not send it.
 */
export const TESS_MAX_IMAGE_BYTES = (5 * 1024 * 1024 * 3) / 4
/** The most a CSV, plain text or Markdown file for Tess may hold, in bytes. */
export const TESS_MAX_TEXT_BYTES = 1024 * 1024
/** The most attachments one message may name. */
export const TESS_MAX_ATTACHMENTS = 5

/**
 * What stands in place of a one-time code or an API key wherever Tess's
 * conversation and its changes are stored or shown.
 */
export const TESS_HIDDEN = '[hidden]'

/** The media types Tess reads, and what each is to her. */
const TESS_TYPES: Readonly<Record<string, TessAttachmentKind>> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'text/csv': 'csv',
  'text/tab-separated-values': 'text',
  'text/plain': 'text',
  'text/markdown': 'markdown'
}

/** Other names the same types travel under. */
const TESS_TYPE_ALIASES: Readonly<Record<string, string>> = {
  'image/jpg': 'image/jpeg',
  'application/csv': 'text/csv',
  // A whole game's plays, or any other JSON, is text to her.
  'application/json': 'text/plain',
  'text/comma-separated-values': 'text/csv',
  'text/x-markdown': 'text/markdown'
}

/** The type a file name's extension says. */
const TESS_EXTENSIONS: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  json: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown'
}

/** What a browser's file chooser offers for Tess, by type and by name. */
export const TESS_ACCEPT = [
  'image/*',
  ...new Set(
    Object.keys(TESS_EXTENSIONS)
      .filter(extension => TESS_TYPES[TESS_EXTENSIONS[extension]] !== 'image')
      .map(extension => `.${extension}`)
  ),
  ...Object.keys(TESS_TYPES).filter(type => !type.startsWith('image/')),
  'application/json'
].join(',')

/**
 * The type a file for Tess is, from the media type it came with or, when
 * that is missing or names nothing she reads (a CSV that Windows calls a
 * spreadsheet), from its name's extension. Null for a file she cannot read.
 * The app and the server both read files by this.
 */
export function tessUploadType(
  name: string,
  mediaType: string | null | undefined
): { kind: TessAttachmentKind; mediaType: string } | null {
  const given = (mediaType ?? '').split(';')[0].trim().toLowerCase()
  const known = TESS_TYPE_ALIASES[given] ?? given
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase()
  const type =
    TESS_TYPES[known] != null
      ? known
      : extension == null
        ? undefined
        : TESS_EXTENSIONS[extension]
  return type == null ? null : { kind: TESS_TYPES[type], mediaType: type }
}

/** An uploaded file, as a message names it. */
export const asTessAttachment = asObject({
  id: asString,
  name: asString,
  kind: asTessAttachmentKind
})
export type TessAttachment = ReturnType<typeof asTessAttachment>

/** One thing a change sets, in plain words: a column and its cell. */
export const asTessChangeDetail = asObject({ label: asString, value: asString })
export type TessChangeDetail = ReturnType<typeof asTessChangeDetail>

/** What a chat change does to its chat. */
export const asTessChatAction = asLiteral('send', 'edit', 'delete', 'react')
export type TessChatAction = ReturnType<typeof asTessChatAction>

/**
 * What a chat change does, for the app that shows it and, once the person
 * confirms, does it. `text` is the message, the new wording or the emoji,
 * and is there only while the change waits.
 */
const asTessChatChangeShape = asObject({
  conversationId: asString,
  action: asTessChatAction,
  /** The message it edits, deletes or reacts to. */
  messageId: asOptional(asString),
  text: asOptional(asString)
})
export interface TessChatChange {
  conversationId: string
  action: TessChatAction
  messageId?: string
  text?: string
}
const asTessChatChange: Cleaner<TessChatChange> = raw => {
  const { messageId, text, ...chat } = asTessChatChangeShape(raw)
  return {
    ...chat,
    ...(messageId == null ? {} : { messageId }),
    ...(text == null ? {} : { text })
  }
}

/**
 * A change Tess proposed: what the server will run, from the stored request
 * rather than her words, and where it stands. It runs only when the person
 * holds Confirm. `details` is what it sets in plain words, in her order,
 * which the app shows as its row of a table; a change without them shows
 * its summary.
 */
const asTessChangeShape = asObject({
  id: asString,
  summary: asString,
  method: asLiteral('POST', 'PUT', 'PATCH', 'DELETE'),
  path: asString,
  body: asOptional(asUnknown, null),
  /**
   * `unknown`: it began to run and gave no answer in time, or the server
   * lost track of it, so whether it happened has to be checked.
   */
  status: asLiteral(
    'pending',
    'running',
    'done',
    'failed',
    'expired',
    'unknown'
  ),
  details: asOptional(asArray(asTessChangeDetail)),
  /** On a pending change: when it expires, unconfirmed, by the server's clock. */
  expiresAt: asOptional(asString),
  /**
   * On a pending change: how long it has left as of the answer that carries
   * it, in milliseconds. The app counts from when it received it, since its
   * own clock need not agree with the server's.
   */
  expiresInMs: asOptional(asNumber),
  /** How long to wait before confirming this pending change again. */
  retryAfterSec: asOptional(asNumber),
  /** On a change to a chat, which the person's app makes. */
  chat: asOptional(asTessChatChange),
  /**
   * The change was proposed after Tess read a chat and has ended: its body,
   * which might have quoted a message, is no longer there.
   */
  notKept: asOptional(asBoolean)
})
export type TessChange = Omit<
  ReturnType<typeof asTessChangeShape>,
  'details' | 'expiresAt' | 'expiresInMs' | 'retryAfterSec' | 'chat' | 'notKept'
> & {
  chat?: TessChatChange
  notKept?: boolean
  details?: TessChangeDetail[]
  expiresAt?: string
  expiresInMs?: number
  retryAfterSec?: number
}
/**
 * A change, without `details` when it has none, nor `expiresAt` and
 * `expiresInMs` when none is due, and with `chat` and `notKept` only on one
 * they are true of.
 */
export const asTessChange: Cleaner<TessChange> = raw => {
  const {
    details,
    expiresAt,
    expiresInMs,
    retryAfterSec,
    chat,
    notKept,
    ...change
  } = asTessChangeShape(raw)
  return {
    ...change,
    ...(chat == null ? {} : { chat }),
    ...(notKept === true ? { notKept } : {}),
    ...(details == null || details.length === 0 ? {} : { details }),
    ...(expiresAt == null ? {} : { expiresAt }),
    ...(retryAfterSec == null ? {} : { retryAfterSec }),
    ...(expiresInMs == null ? {} : { expiresInMs })
  }
}

/** How a step Tess took went: still going, worked, or failed. */
export const asTessStepStatus = asLiteral('running', 'done', 'failed')
export type TessStepStatus = ReturnType<typeof asTessStepStatus>

const asTessStepShape = asObject({
  label: asString,
  status: asTessStepStatus,
  conversationId: asOptional(asString)
})
/**
 * One step Tess took for a reply: a tool call, labelled by the server in
 * words of its own ("Reading: Get a team's schedule"), never its path. One
 * that read a chat names it by id, and the app writes the chat's title.
 */
export interface TessStep {
  label: string
  status: TessStepStatus
  conversationId?: string
}
export const asTessStep: Cleaner<TessStep> = raw => {
  const { conversationId, ...step } = asTessStepShape(raw)
  return conversationId == null ? step : { ...step, conversationId }
}

const asTessAttachmentRefShape = asObject({
  id: asString,
  name: asString,
  kind: asTessAttachmentKind,
  /** Its bytes were replaced by a description to keep the conversation short. */
  described: asBoolean,
  /** Its bytes are gone, and nothing could describe them. */
  undescribed: asOptional(asBoolean)
})
/** A file on a message, with `undescribed` only when it is. */
const asTessAttachmentRef: Cleaner<
  Omit<ReturnType<typeof asTessAttachmentRefShape>, 'undescribed'> & {
    undescribed?: boolean
  }
> = raw => {
  const { undescribed, ...attachment } = asTessAttachmentRefShape(raw)
  return { ...attachment, ...(undescribed === true ? { undescribed } : {}) }
}

/**
 * One message of the conversation as the app shows it: the person's text
 * with their attachments, or Tess's reply with the changes she proposed in
 * it, the summaries of her thinking and the steps she took. Her tool calls
 * and their results are not shown.
 */
const asTessMessageShape = asObject({
  id: asString,
  role: asLiteral('user', 'assistant'),
  text: asString,
  attachments: asArray(asTessAttachmentRef),
  changes: asArray(asTessChange),
  createdAt: asString,
  /** The id the app sent a message of the person's with, if it sent one. */
  clientId: asOptional(asString),
  /** On a reply: the summaries of Tess's thinking, joined. */
  thinking: asOptional(asString),
  /** On a reply: each step she took, in order. */
  steps: asOptional(asArray(asTessStep)),
  /** On a reply: the person stopped her before she finished it. */
  stopped: asOptional(asBoolean),
  /**
   * On a reply: she read a chat for it, so what she wrote from then on,
   * which might have quoted a message, was not stored.
   */
  notKept: asOptional(asBoolean)
})
export type TessMessage = Omit<
  ReturnType<typeof asTessMessageShape>,
  'clientId' | 'thinking' | 'steps' | 'stopped' | 'notKept'
> & {
  notKept?: boolean
  clientId?: string
  thinking?: string
  steps?: TessStep[]
  stopped?: boolean
}
/**
 * A message, without `clientId`, `thinking` or `steps` when it has none,
 * and with `stopped` and `notKept` only on a reply that was.
 */
export const asTessMessage: Cleaner<TessMessage> = raw => {
  const { clientId, thinking, steps, stopped, notKept, ...message } =
    asTessMessageShape(raw)
  return {
    ...message,
    ...(clientId == null ? {} : { clientId }),
    ...(thinking == null ? {} : { thinking }),
    ...(steps == null ? {} : { steps }),
    ...(stopped === true ? { stopped } : {}),
    ...(notKept === true ? { notKept } : {})
  }
}

/** `GET /me/tess`: the conversation, and its size in tokens. */
const asTessConversationShape = asObject({
  available: asBoolean,
  messages: asArray(asTessMessage),
  contextTokens: asNumber,
  /**
   * Tess is answering a message or a confirmed change now; what she stores
   * shows on a later read.
   */
  answering: asOptional(asBoolean),
  /**
   * While she is answering: the client id the running turn was sent with,
   * which `stopTess` names, so an app opened meanwhile can stop it.
   */
  turnClientId: asOptional(asString)
})
export type TessConversation = Omit<
  ReturnType<typeof asTessConversationShape>,
  'answering' | 'turnClientId'
> & { answering?: boolean; turnClientId?: string }
/** The conversation, without `turnClientId` when no turn names one. */
export const asTessConversation: Cleaner<TessConversation> = raw => {
  const { turnClientId, ...conversation } = asTessConversationShape(raw)
  return turnClientId == null ? conversation : { ...conversation, turnClientId }
}

/** `POST /me/tess/changes/:changeId/confirm`: the change, and Tess's report. */
export const asTessConfirmation = asObject({
  change: asTessChange,
  messages: asArray(asTessMessage)
})
export type TessConfirmation = ReturnType<typeof asTessConfirmation>

/**
 * `POST /me/tess/changes/confirm`: each change as it ended, in the order
 * sent, and Tess's one report on them.
 */
export const asTessConfirmations = asObject({
  changes: asArray(asTessChange),
  messages: asArray(asTessMessage)
})
export type TessConfirmations = ReturnType<typeof asTessConfirmations>

/** What Tess asks the person's app to do with their chats. */
export type TessChatRequest =
  | { do: 'list'; query?: string }
  | { do: 'read'; conversationId: string; before?: string }
  /**
   * A confirmed change, by its id alone: the app does what its card shows,
   * so nobody else can choose the words.
   */
  | { do: 'change'; changeId: string }

/**
 * One request to the app that is streaming the turn, answered once with
 * `answerTessChatAsk`: its id, and the key a list's or a read's answer is
 * sealed to, in base64url.
 */
export interface TessChatAsk {
  id: string
  publicKey: string
  ask: TessChatRequest
}

/**
 * What a streamed turn tells as it happens (`streamTessMessage`,
 * `streamTessConfirm`, `streamTessConfirmAll`): pieces of Tess's thinking's
 * summary and of her text; each step as it starts and ends, by its tool
 * call's id; what she asks of the person's chats; and, once the turn has
 * begun, the person's message as stored (or, for a confirm, the change as it
 * ended, and for a batch, each change).
 */
export type TessStreamEvent =
  | { type: 'thinking'; delta: string }
  | { type: 'text'; delta: string }
  | {
      type: 'step'
      id: string
      label: string
      status: TessStepStatus
      conversationId?: string
    }
  | ({ type: 'chatAsk' } & TessChatAsk)
  | {
      type: 'stored'
      messages: TessMessage[]
      change?: TessChange
      changes?: TessChange[]
    }

const asTessDelta = asObject({ delta: asString })
const asTessStepId = asObject({ id: asString })
const asTessChatAskShape = asObject({
  id: asString,
  publicKey: asString,
  ask: asEither(
    asObject({ do: asLiteral('list'), query: asOptional(asString) }),
    asEither(
      asObject({
        do: asLiteral('read'),
        conversationId: asString,
        before: asOptional(asString)
      }),
      asObject({ do: asLiteral('change'), changeId: asString })
    )
  )
})
const asTessStored = asObject({
  messages: asArray(asTessMessage),
  change: asOptional(asTessChange),
  changes: asOptional(asArray(asTessChange))
})

/** One streamed event by its name, or null for one this app does not know. */
export function tessStreamEventOf(
  name: string,
  raw: unknown
): TessStreamEvent | null {
  switch (name) {
    case 'thinking':
    case 'text':
      return { type: name, delta: asTessDelta(raw).delta }
    case 'step':
      return { type: 'step', ...asTessStepId(raw), ...asTessStep(raw) }
    case 'chatAsk':
      return { type: 'chatAsk', ...asTessChatAskShape(raw) }
    case 'stored': {
      const { messages, change, changes } = asTessStored(raw)
      return {
        type: 'stored',
        messages,
        ...(change == null ? {} : { change }),
        ...(changes == null ? {} : { changes })
      }
    }
    default:
      return null
  }
}

/**
 * A streamed turn that failed once begun, as its `error` event told it: the
 * error the request would have failed with, and whether the server still
 * has the message, or the confirmation, it stored. One Tess failed to answer
 * before storing anything of her answer is taken back, and the changes it
 * expired are pending again.
 */
export class TessTurnError extends HttpError {
  readonly kept: boolean

  constructor(error: HttpError, kept: boolean) {
    super(error.code, error.message, error.details)
    this.name = 'TessTurnError'
    this.kept = kept
  }
}

/** One UTC week, from Monday, of the caller's use of Tess. */
export const asTessUsageWeek = asObject({
  weekStart: asString,
  inputTokens: asNumber,
  outputTokens: asNumber,
  /** Of the input, read from the cache and written to it; 0 from an older server. */
  cacheReadTokens: asOptional(asNumber, 0),
  cacheWriteTokens: asOptional(asNumber, 0),
  requests: asNumber
})
export type TessUsageWeek = ReturnType<typeof asTessUsageWeek>

/**
 * The request header a queued write is sent with: the same request with
 * the same key is answered once and written once.
 */
export const IDEMPOTENCY_HEADER = 'idempotency-key'

/** How one call to the API is made, beside its method, path and body. */
export interface RequestOptions {
  headers?: Record<string, string>
  /**
   * The names of the players a live post's plays name, by gumbo id: never
   * sent, but kept on the device beside a queued post, so the phone's copy
   * of the game reads named before the server answers.
   */
  deviceNames?: Record<string, string>
  /** Original lineup baseline kept only in the device outbox. */
  deviceLineupRecovery?: LineupRecovery
  /**
   * A live post's session log (`SaveChange.log`): never sent, but kept on the
   * device beside a queued post, for a newer build to play again.
   */
  deviceLog?: SessionLog
  /**
   * The screen does not wait for the server: the phone's client queues the
   * write and answers its own answer at once, sending it in the background.
   * The plain client sends it as any other.
   */
  background?: boolean
  /** Cancels the call; a cancelled call is not the network going away. */
  signal?: AbortSignal
  /** The browser finishes sending it after its page has closed. */
  keepalive?: boolean
  /**
   * Gives up as `offline` once `REQUEST_DEADLINE_MS` pass with no answer
   * begun, as if the request never left the device. On by default for a
   * `GET`; the phone's queue asks it for every write it sends. An upload
   * (a `Uint8Array`, or JSON over `UPLOAD_BODY_CHARS`) never has one.
   */
  deadline?: boolean
  /**
   * Leaves `offline` as it was, whatever the request finds: its failure is
   * not the phone going offline, and its answer not the phone back. For the
   * device's own background calls (push registration), which run at moments
   * of their own, such as an iPhone coming back from the system's
   * notification prompt, and say nothing of the screen in front of the
   * person. The app's own requests still say when the network is gone.
   */
  keepsOffline?: boolean
  /**
   * The phone answers what it stored for the read at once, when it stored
   * anything, and asks the server behind it: for the scoring screen's own
   * reads as it opens. The web keeps nothing, and reads the server.
   */
  storedFirst?: boolean
  /**
   * While the phone already knows it has no signal, it answers what it
   * stored for the read at once, when it stored anything, and asks the
   * server behind it; with signal, the server answers first, as for any
   * read. For the screens that open on a game with no signal, which would
   * otherwise wait out a deadline for each read. With nothing stored it
   * asks the server, except for a placeholder opponent's roster or default
   * lineup, which the phone never has: that fails as offline at once. The
   * web keeps nothing.
   */
  offlineFirst?: boolean
  /**
   * What the device stored for the read, at once, or `notStored` at once
   * when it stored nothing; the server is asked behind it either way, and
   * its answer stored. For the scoring screen as it opens, which waits on
   * the network for nothing (#358). Once an answer is stored for a read
   * that had none, the `onStoredChanged` listeners of `gameId` are told
   * `'details'`. With `waitMs`, nothing stored waits that long for the
   * server's answer first. A client that stores nothing reads the server.
   */
  storedOrNothing?: { gameId: string; waitMs?: number }
  /**
   * The server's answer, or the failure: never the phone's stored copy in
   * place of an answer that did not come. For the phone's read behind a
   * stored answer, which must know whether the server was reached.
   */
  fromServer?: boolean
  /**
   * `swap`: the phone queues a swap of home and away and answers it from
   * its own copy of the game (`CachingClient.queueSwap`). Without it the
   * swap goes to the server.
   */
  queue?: 'swap'
  /**
   * The phone's queue tells a scoring session once it holds the write on
   * the phone, and stops waiting on the server when the session lets it go
   * (`SaveHandoff`). The plain client keeps nothing, and ignores it.
   */
  handoff?: SaveHandoff
}

/**
 * How long a `GET`, or a write the phone's queue sends, waits for the
 * server's answer to begin before it is `offline`: a link that takes the
 * request and then stalls is no signal.
 */
export const REQUEST_DEADLINE_MS = 10_000

/**
 * The slowest a body that is still coming is taken to arrive, in bytes a
 * second, where the platform cannot say how much of it has come (React
 * Native's `fetch` has no body stream): its deadline grows with its length.
 */
export const SLOWEST_BODY_BYTES_PER_SECOND = 8 * 1024

/** A request, or its body, that nothing came back for within its deadline. */
export class DeadlinePassed extends Error {}

/**
 * A body that streams, and the decoder its bytes need: what a browser's or
 * Node's `fetch` gives and React Native's does not, so typed here for the
 * phone's build, which has no DOM library.
 */
interface StreamedResponse {
  body?: {
    getReader?: () => {
      read: () => Promise<{ done: boolean; value?: Uint8Array }>
      cancel: () => Promise<void>
    }
  } | null
}
type BodyDecoder = new () => {
  decode: (input?: Uint8Array, options?: { stream?: boolean }) => string
}

/**
 * Reads `response`'s body as text, giving up once nothing of it has arrived
 * for `idleMs`. Where the body streams, each chunk starts the wait again, so
 * a long answer on a slow link is read to its end; where it does not, the
 * wait is `idleMs` plus the time its `content-length` takes at
 * `SLOWEST_BODY_BYTES_PER_SECOND`.
 */
export async function bodyOf(
  response: Response,
  idleMs: number
): Promise<string> {
  const Decoder = (globalThis as { TextDecoder?: BodyDecoder }).TextDecoder
  const reader =
    Decoder == null
      ? undefined
      : (response as StreamedResponse).body?.getReader?.()
  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = async (ms: number): Promise<never> =>
    await new Promise<never>((_resolve, reject) => {
      if (timer != null) clearTimeout(timer)
      timer = setTimeout(() => {
        reject(new DeadlinePassed('No body before the deadline'))
      }, ms)
      ;(timer as { unref?: () => void }).unref?.()
    })
  try {
    if (reader == null || Decoder == null) {
      const length = Number(response.headers.get('content-length') ?? 0)
      const read = response.text()
      read.catch(() => undefined)
      return await Promise.race([
        read,
        idle(
          idleMs +
            (Number.isFinite(length) && length > 0
              ? (length / SLOWEST_BODY_BYTES_PER_SECOND) * 1000
              : 0)
        )
      ])
    }
    const decoder = new Decoder()
    let text = ''
    for (;;) {
      const next = reader.read()
      next.catch(() => undefined)
      const { done, value } = await Promise.race([next, idle(idleMs)])
      if (done) return text + decoder.decode()
      text += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    reader?.cancel().catch(() => undefined)
    throw error
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

/** A JSON body longer than this is an upload, which keeps no deadline. */
export const UPLOAD_BODY_CHARS = 64 * 1024

/**
 * What a stored-first read that came back different was: one of the game's
 * own documents, or the person's roles, a roster or a default lineup.
 */
export type StoredChange = 'game' | 'details'

/** How a read takes `storedFirst`, `offlineFirst`, `storedOrNothing` or `fromServer`, for the screens that ask for one. */
export interface ReadOptions {
  storedFirst?: boolean
  offlineFirst?: boolean
  storedOrNothing?: { gameId: string; waitMs?: number }
  fromServer?: boolean
}

function readOptions(options: ReadOptions | undefined): RequestOptions {
  return {
    ...(options?.storedFirst === true ? { storedFirst: true } : {}),
    ...(options?.offlineFirst === true ? { offlineFirst: true } : {}),
    ...(options?.storedOrNothing == null
      ? {}
      : { storedOrNothing: options.storedOrNothing }),
    ...(options?.fromServer === true ? { fromServer: true } : {})
  }
}

/**
 * How a screen makes a write it does not wait for: `background` queues it on
 * the phone (`RequestOptions.background`), with `deviceNames` kept beside it.
 */
export interface WriteOptions {
  background?: boolean
  deviceNames?: Record<string, string>
}

/** The request options a write's `WriteOptions` asks for, or none. */
function writeOptions(
  options: WriteOptions | undefined
): RequestOptions | undefined {
  if (options == null) return undefined
  const { background, deviceNames } = options
  if (background !== true && deviceNames == null) return undefined
  return {
    ...(background === true ? { background } : {}),
    ...(deviceNames == null ? {} : { deviceNames })
  }
}

/**
 * The part of `XMLHttpRequest` a streamed call uses: on the web and in React
 * Native alike, `onprogress` sees the answer's text grow as it arrives,
 * where React Native's `fetch` has no streaming body.
 */
export interface StreamingRequest {
  open: (method: string, url: string) => void
  setRequestHeader: (name: string, value: string) => void
  getResponseHeader: (name: string) => string | null
  send: (body?: string) => void
  withCredentials: boolean
  readonly status: number
  readonly responseText: string
  onprogress: (() => void) | null
  onload: (() => void) | null
  onerror: (() => void) | null
  ontimeout: (() => void) | null
  onabort: (() => void) | null
}

/**
 * The part of `XMLHttpRequest` a timed request uses (`timedRequest`): its
 * `readyState` tells when the answer has begun, and `onprogress` sees the
 * body's text grow, where React Native's `fetch` settles only once the
 * whole body has come.
 */
export interface TimedRequest {
  open: (method: string, url: string) => void
  setRequestHeader: (name: string, value: string) => void
  send: (body?: string) => void
  abort: () => void
  withCredentials: boolean
  readonly readyState: number
  readonly status: number
  readonly responseText: string
  /** The request body's upload: its progress counts as the link working. */
  readonly upload?: { onprogress: (() => void) | null } | null
  onreadystatechange: (() => void) | null
  onprogress: (() => void) | null
  onload: (() => void) | null
  onerror: (() => void) | null
  ontimeout: (() => void) | null
  onabort: (() => void) | null
}

/** A timed request whose deadline passed, and the status, if one came. */
class TimedOut extends DeadlinePassed {
  constructor(
    message: string,
    readonly status: number | undefined
  ) {
    super(message)
  }
}

/** A device's own three notification switches, as its Account shows them. */
export interface PushSwitches {
  messages: boolean
  rsvpEvents: boolean
  /** "Notify for league management": League management notices. */
  leagueManagement: boolean
}

/**
 * `POST /me/push-registrations`: one device's push address and switches.
 * `leagueManagement` left out is on.
 */
export interface PushRegistration
  extends
    Omit<PushSwitches, 'leagueManagement'>,
    Partial<Pick<PushSwitches, 'leagueManagement'>> {
  platform: 'ios' | 'android' | 'web'
  /** An APNs or FCM token, or a browser's `PushSubscription` as JSON. */
  address: string
  environment: 'production' | 'development'
}

export interface ClientOptions {
  baseUrl: string
  token?: string
  /** Swapped out in tests. Defaults to the platform's own. */
  fetch?: typeof fetch
  /**
   * Makes the request a timed request with a text body, or none, goes as,
   * where the platform's `fetch` gives no answer until it has all of it
   * (React Native). The deadline then covers only the wait for the answer
   * to begin, and a body that keeps arriving is read to its end. None by
   * default: such a request goes through `fetch`, as every other does.
   */
  timedRequest?: () => TimedRequest
  /** Makes the request a streamed call sends; the platform's `XMLHttpRequest` by default. */
  streamingRequest?: () => StreamingRequest
  passwordKdf?: PasswordKdf
  passwordCosts?: ClientPasswordCosts
  passwordTargetMs?: number
  /**
   * The device a native app runs on ("iPhone", "Samsung SM-S911B", "Apple
   * TV"), sent with every sign-in so node administrators can tell devices
   * apart. A browser sends none; the server reads its user agent.
   */
  deviceModel?: string
  /** `REQUEST_DEADLINE_MS` unless a test shortens it. */
  requestDeadlineMs?: number
  /**
   * Told each time a request, or its body, gets nothing back within its
   * deadline: the connection it went on may have stopped answering, and the
   * phone can send the next one on a new connection.
   */
  onDeadlineMissed?: () => void
}

/**
 * The name and photo of one account, as the Account page reads and writes
 * them: the signed-in person's own (`TeamStationClient` itself), or another
 * person's for a node administrator (`accountOf`).
 */
export interface AccountApi {
  accountSettings: () => Promise<AccountSettings>
  setAccountName: (displayName: string) => Promise<AccountSettings>
  setAccountPhoto: (image: AccountPicture) => Promise<AccountSettings>
  clearAccountPhoto: () => Promise<AccountSettings>
  chooseCatalogPicture: (catalogId: string) => Promise<void>
}

/** A page of recent sessions, which says since when they were recorded. */
export type ActivityPage = Page<ActivityRow> & { recordedSince?: string | null }

export type { DefaultLineup, Lineup, LineupChange, LineupPerson, SideLineups }

/** One side of `GET /games/:gameId/lineups`: its team, and its lineups. */
export type TeamLineups = SideLineups & { teamId: string; teamName: string }
export interface GameLineupsResponse {
  away: TeamLineups
  home: TeamLineups
  /**
   * The digest the game keeps of both sides' lineups, which changes exactly
   * when what they show does. A screen keeps the one it last read or saved,
   * to tell its own save from somebody else's. Empty from an older server.
   */
  digest: string
  /** The game's play generation; absent from an older server. */
  generation?: number
}
const asTeamLineups: Cleaner<TeamLineups> = raw => {
  const team = asObject({ teamId: asString, teamName: asString })(raw)
  return { ...asSideLineups(raw), ...team }
}
export const asGameLineupsResponse: Cleaner<GameLineupsResponse> = asObject({
  away: asTeamLineups,
  home: asTeamLineups,
  digest: asOptional(asString, ''),
  generation: asOptional(asNumber)
})

/** A player in a saved lineup, named by who he is, never by a session id. */
export interface LineupPlayer {
  /** Null for a player made up at the field. */
  gumboId: number | null
  fullName: string
  jersey: string
}

/**
 * `POST /games/:gameId/lineups`: one side's players, batting order and
 * defence, as its coach, an assistant or a scorekeeper saves them. Every number but a
 * `gumboId` is an index into `players`, so the server never depends on the
 * client numbering players as it does. `base` is the lineups digest the
 * client last read; the last save wins, and the client uses it only to tell
 * its own save from somebody else's.
 */
export interface SaveLineupsBody {
  side: Side
  base: string
  players: LineupPlayer[]
  /** Indexes into `players`, or `EMPTY_SPOT` for a spot nobody fills. */
  battingOrder: number[]
  defense: Partial<Record<Position, number>>
  /**
   * Whether the team pitches to itself, with nobody at P in `defense`: false
   * ends it. An older app sends none, and a team that pitches to itself then
   * goes on doing so while `defense` names nobody at P.
   */
  selfPitch?: boolean
  /** Who bats next, when it is not the batter due. */
  nextBatter?: number
  /** Pinch runners who keep the batting order, each on the base he takes. */
  runners?: Array<{ base: '1B' | '2B' | '3B'; player: number }>
  /**
   * The play generation the saver opened the game on: a game reset since
   * refuses the save. An older app sends none.
   */
  generation?: number
  /**
   * When the change was made, as an ISO time: the side's lineup action is
   * stored at that time, and a later change of that side already stored
   * refuses it (409 `{ stale: true, newer: true }`). An older app sends none.
   */
  changedAt?: string
}

const asIndex: Cleaner<number> = raw => {
  const index = asNumber(raw)
  if (!Number.isInteger(index) || index < 0)
    throw new TypeError(`Expected an index into players, got ${index}`)
  return index
}

/** A place in the order: an index, or an empty spot. */
const asOrderIndex: Cleaner<number> = raw =>
  raw === EMPTY_SPOT ? EMPTY_SPOT : asIndex(raw)

const asSaveLineupsShape = asObject({
  side: asLiteral('away', 'home'),
  base: asString,
  players: asArray(
    asObject({
      gumboId: asNullable(asGumboId),
      fullName: asString,
      jersey: asString
    })
  ),
  battingOrder: asArray(asOrderIndex),
  defense: asObject(
    Object.fromEntries(
      ALL_POSITIONS.map(position => [position, asOptional(asIndex)])
    ) as Record<Position, Cleaner<number | undefined>>
  ),
  selfPitch: asOptional(asBoolean),
  nextBatter: asOptional(asIndex),
  runners: asOptional(
    asArray(asObject({ base: asLiteral('1B', '2B', '3B'), player: asIndex }))
  ),
  generation: asOptional(asCount),
  changedAt: asOptional(asIsoTime)
})

/** Cleans a lineup save, and refuses an index past the players it names. */
export const asUnrosterBody = asObject({
  side: asLiteral('away', 'home'),
  userId: asUserId,
  rostered: asBoolean
})
export type UnrosterBody = ReturnType<typeof asUnrosterBody>

export const asSaveLineupsBody: Cleaner<SaveLineupsBody> = raw => {
  const body = asSaveLineupsShape(raw)
  const indexes = [
    ...body.battingOrder,
    ...Object.values(body.defense),
    body.nextBatter,
    ...(body.runners ?? []).map(runner => runner.player)
  ]
  for (const index of indexes)
    if (index != null && index >= body.players.length)
      throw new TypeError(
        `Player ${index} is not one of the ${body.players.length} players`
      )
  const defense: Partial<Record<Position, number>> = {}
  for (const position of ALL_POSITIONS) {
    const index = body.defense[position]
    if (index != null) defense[position] = index
  }
  if (body.selfPitch === true && defense.P != null)
    throw new TypeError('A team that pitches to itself has no player at P')
  return {
    side: body.side,
    base: body.base,
    players: body.players,
    battingOrder: body.battingOrder,
    defense,
    ...(body.selfPitch == null ? {} : { selfPitch: body.selfPitch }),
    ...(body.nextBatter == null ? {} : { nextBatter: body.nextBatter }),
    ...(body.runners == null ? {} : { runners: body.runners }),
    ...(body.generation == null ? {} : { generation: body.generation }),
    ...(body.changedAt == null ? {} : { changedAt: body.changedAt })
  }
}

/**
 * One side's game plan, as `GET /games/:gameId/plans` answers it to whoever
 * may save that side's lineup: the plan (null before one is saved), the
 * Playing Time Rules its warnings are judged by (null for none), and the
 * team's other games that day, by `planPlayerKey`. An older server's
 * `history` is ignored.
 */
export interface SidePlan {
  teamId: string
  plan: GamePlan | null
  rules: PlayingTimeRules | null
  sameDay: PlanSameDay
}

/**
 * One team's column for the inning in play, as `GET
 * /games/:gameId/plans/:teamId/innings/:inning` answers a scorer: every row
 * of the plan with that inning's cell, by jersey, and nothing else. Empty
 * when the team has no plan with a position, or none for that inning.
 */
export interface PlanInning {
  teamId: string
  inning: number
  column: PlanColumnCell[]
}

export const asPlanInning: Cleaner<PlanInning> = asObject({
  teamId: asString,
  inning: asNumber,
  column: asArray(asPlanColumnCell)
})

/** Why the inning route refused, from the refusal's `details`. */
export type PlanRefusal =
  'planNotStarted' | 'planGameOver' | 'planInningNotCurrent'

const PLAN_REFUSALS: readonly string[] = [
  'planNotStarted',
  'planGameOver',
  'planInningNotCurrent'
]

/**
 * The reason the inning route gave for refusing, or null for any other
 * error: the route sends it in `details`, as `forbidden` and `conflict`
 * carry it.
 */
export function planRefusal(error: unknown): PlanRefusal | null {
  if (!(error instanceof HttpError)) return null
  const details: unknown = error.details
  if (typeof details !== 'object' || details == null) return null
  const reason = (details as { reason?: unknown }).reason
  return typeof reason === 'string' && PLAN_REFUSALS.includes(reason)
    ? (reason as PlanRefusal)
    : null
}

/** Both sides' plans in a game; a side the caller may not plan is null. */
export interface GamePlansResponse {
  away: SidePlan | null
  home: SidePlan | null
}

const asPlanSameDay: Cleaner<PlanSameDay> = asObject({
  before: asObject({ catcherInnings: asObject(asNumber) }),
  laterPitched: asObject(asBoolean)
})

export const asSidePlan: Cleaner<SidePlan> = asObject({
  teamId: asString,
  plan: asNullable(asGamePlan),
  rules: asNullable(asPlayingTimeRules),
  sameDay: asPlanSameDay
})

export const asGamePlansResponse: Cleaner<GamePlansResponse> = asObject({
  away: asNullable(asSidePlan),
  home: asNullable(asSidePlan)
})

/** One batter in DJ Game's list: a placeholder has no user id and no song. */
export const asDjBatter = asObject({
  userId: asNullable(asUserId),
  name: asString,
  walkUpSong: asNullable(asWalkUpSong)
})
export type DjBatter = ReturnType<typeof asDjBatter>

/**
 * One side of `GET /games/:gameId/dj`: its batters in order, and where the
 * order came from — the game's own lineup as it stands, the team's default
 * before the game has one, or else its players by jersey.
 */
export const asDjSide = asObject({
  teamId: asString,
  teamName: asString,
  source: asLiteral('lineup', 'default', 'roster'),
  /** Whether this viewer may set this team's walk-up songs. */
  canEditWalkUp: asBoolean,
  batters: asArray(asDjBatter)
})
export type DjSide = ReturnType<typeof asDjSide>

/** The plate appearance in progress: which side, and who is batting. */
export const asDjAtBat = asObject({
  side: asLiteral('away', 'home'),
  userId: asNullable(asUserId)
})
export type DjAtBat = ReturnType<typeof asDjAtBat>

/** Missing, on an older server, reads the same as no plate appearance. */
function asDjAtBatField(raw: unknown): DjAtBat | null {
  return raw == null ? null : asDjAtBat(raw)
}

export const asDjGame = asObject({
  away: asDjSide,
  home: asDjSide,
  /** Who is at the plate, or null when no plate appearance is in progress. */
  atBat: asDjAtBatField
})
export type DjGame = ReturnType<typeof asDjGame>

/** `GET /videos/:videoId/wall-timeline`: a video's points on the server clock. */
export const asWallTimeline: Cleaner<WallTimeline> = asObject({
  anchors: asArray(asTuple(asNumber, asNumber)),
  source: asLiteral('sei', 'arrival', 'start'),
  confidence: asLiteral('frame', 'clock', 'approximate'),
  live: asBoolean,
  startAt: asNullable(asString)
})

/** One step of a game's board: what it showed from `at` until the next. */
export interface BoardStep {
  /** Milliseconds, on the server's clock. */
  at: number
  /** Includes the last explicit exit reading as of `at`, for playback on the video clock. */
  state: ScoreboardState
}

/** One side's row of a line score at a moment: `BoardLineSide`. */
const asLineSide = asObject({
  innings: asArray(asNullable(asNumber)),
  r: asNumber,
  h: asNullable(asNumber),
  e: asNullable(asNumber)
})

/** One step of a game's line score: what it was from `at` until the next. */
export interface LineScoreStep {
  /** Milliseconds, on the server's clock. */
  at: number
  line: BoardLine
}

/** `GET /games/:gameId/line-score`. */
export interface LineScoreTimeline {
  /** Changes whenever the game's events or its team names do. */
  version: string
  teams: { away: string; home: string }
  steps: LineScoreStep[]
}

export const asLineScoreTimeline: Cleaner<LineScoreTimeline> = asObject({
  version: asString,
  teams: asObject({ away: asString, home: asString }),
  steps: asArray(
    asObject({
      at: asNumber,
      line: asObject({ away: asLineSide, home: asLineSide })
    })
  )
})

/** `GET /games/:gameId/scoreboard-timeline`. */
export interface BoardTimelineWindow {
  /** Changes whenever anything the timeline is built from does. */
  version: string
  steps: BoardStep[]
}

export const asBoardTimelineWindow: Cleaner<BoardTimelineWindow> = asObject({
  version: asString,
  steps: asArray(asObject({ at: asNumber, state: asScoreboardState }))
})

const asStatisticsAnswer = asObject({
  version: asString,
  board: asBoardTimelineWindow,
  line: asLineScoreTimeline,
  initial: asNullable(asReplayBoxScore),
  boxes: asArray(
    asObject({
      at: asNumber,
      position: asNullable(
        asObject({ atBatIndex: asNumber, actionIndex: asNumber })
      ),
      box: asNullable(asReplayBoxScore),
      message: asNullable(asString)
    })
  ),
  source: asObject({
    plays: asArray(asGumboPlay),
    currentPlay: asNullable(asCurrentPlay),
    generation: asNumber
  }),
  readerNames: asOptional(asObject(asString))
})

/**
 * A playback answer with its replay documents as their reader reads them:
 * the players `readerNames` names in full so, each keeping his public label
 * beside it for the replay diamond and the card's sentences (which the
 * announcer reads from the public record), as the events read does.
 */
export const asGameStatistics: Cleaner<GameStatistics> = raw => {
  const { readerNames, source, ...rest } = asStatisticsAnswer(raw)
  return { ...rest, source: withReaderNames(source, readerNames) }
}

function statisticsPath(
  gameId: string,
  view: 'playback' | 'board' | 'line',
  query: StatisticsQuery
): string {
  const params = new URLSearchParams({ view })
  for (const [key, value] of [
    ['at', query.at],
    ['from', query.fromMs],
    ['to', query.toMs]
  ] as const)
    if (value !== undefined)
      params.set(
        key,
        String(Math.max(0, key === 'to' ? Math.ceil(value) : Math.floor(value)))
      )
  return `/games/${encodeURIComponent(gameId)}/box-score?${params}`
}

/** A sponsored row as an administrator places it. */
export interface SponsorRowInput {
  logoMediaId: string
  backgroundMediaId: string
  title: string
  message: string
  url: string
  textColor: SponsoredTextColor
  /** ISO date-time. */
  startsAt: string
}

function leagueHoursResponse(raw: unknown): LeagueFieldWindows {
  return {
    ...asObject({ fieldId: asString })(raw),
    ...asLeagueFieldWindows(raw)
  }
}

/**
 * A league's times for a field as its admins open them: `stored` when that
 * opening stored the league's copy of the owners' times, and `usesFieldTimes`
 * when the league keeps the field's own times (an owner, or the first pending
 * claimant) rather than times of its own.
 */
export interface LeagueFieldHoursCopy extends LeagueFieldWindows {
  stored: boolean
  usesFieldTimes: boolean
}

function leagueHoursCopyResponse(raw: unknown): LeagueFieldHoursCopy {
  return {
    ...leagueHoursResponse(raw),
    ...asObject({ stored: asBoolean, usesFieldTimes: asBoolean })(raw)
  }
}

function leagueHoursPath(leagueId: string, fieldId: string): string {
  return `/leagues/${encodeURIComponent(leagueId)}/fields/${encodeURIComponent(fieldId)}/league-hours`
}
const asLeagueRegistration = asObject({
  birthDate: asNullable(asString),
  version: asNumber
})
const playerRegistrationPath = (leagueId: string, userId: string): string =>
  `/leagues/${encodeURIComponent(leagueId)}/player-registrations/${encodeURIComponent(userId)}`

export class TeamStationClient {
  readonly drafts = leagueDraftClient(this.request.bind(this))
  readonly assessments = leagueAssessmentClient(this.request.bind(this))
  private readonly statisticsRequests = new Map<
    string,
    Promise<GameStatistics>
  >()

  /** Historical scores and replay documents, from one authorized revision. */
  async gameStatistics(
    gameId: string,
    query: StatisticsQuery = {}
  ): Promise<GameStatistics> {
    const path = statisticsPath(gameId, 'playback', query)
    // A client may sign out while a request is pending. Never share that response
    // with a newly authenticated identity, even within the same client instance.
    const key = `${this.token ?? ''}\u0000${path}`
    const held = this.statisticsRequests.get(key)
    if (held !== undefined) return await held
    const request = this.request('GET', path, asGameStatistics)
    this.statisticsRequests.set(key, request)
    try {
      return await request
    } finally {
      this.statisticsRequests.delete(key)
    }
  }

  async startTvLogin(
    platform: TvPlatform,
    appOrigin?: string
  ): Promise<TvLoginRequest> {
    return await this.request('POST', '/auth/tv/start', asTvLoginRequest, {
      platform,
      ...(appOrigin == null ? {} : { appOrigin })
    })
  }

  async claimTvLogin(
    requestId: string,
    clientSecret: string
  ): Promise<Session | { ready: false }> {
    return await this.request(
      'POST',
      '/auth/tv/claim',
      asEither(asSession, asObject({ ready: asLiteral(false) })),
      { requestId, clientSecret }
    )
  }

  async inspectTvLogin(token: string): Promise<TvLoginPreview> {
    return await this.request('POST', '/auth/tv/inspect', asTvLoginPreview, {
      token
    })
  }

  async approveTvLogin(input: {
    code?: string
    token?: string
  }): Promise<void> {
    await this.request('POST', '/auth/tv/approve', asUnknownOk, input)
  }

  async umpireSettings(league: string): Promise<UmpireSettings> {
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(league)}/umpire-settings`,
      asUmpireSettings
    )
  }

  /** The caller's own Umpire Management Notifications for a league they administer. */
  async umpireNotifications(
    league: string
  ): Promise<UmpireNotificationSettings> {
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(league)}/umpire-notifications`,
      asUmpireNotificationSettings
    )
  }

  /**
   * Changes the caller's own Umpire Management Notifications for a league
   * they administer; a field left out keeps its value. Answers them all.
   */
  async setUmpireNotifications(
    league: string,
    change: Partial<UmpireNotificationSettings>
  ): Promise<UmpireNotificationSettings> {
    return await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(league)}/umpire-notifications`,
      asUmpireNotificationSettings,
      change
    )
  }

  /** `sort` null goes back to the built-in default; `[]` is the empty sort. */
  async setUmpireSettings(
    league: string,
    settings: {
      management?: boolean
      credits?: boolean
      sort?: UmpireSortKey[] | null
    }
  ): Promise<UmpireSettings> {
    return await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(league)}/umpire-settings`,
      asUmpireSettings,
      settings
    )
  }

  async umpireLevels(league: string): Promise<UmpireLevel[]> {
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/umpire-levels`,
        asUmpireLevels
      )
    ).levels
  }

  async addUmpireLevel(league: string, name: string): Promise<UmpireLevel> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(league)}/umpire-levels`,
      asUmpireLevel,
      { name }
    )
  }

  async removeUmpireLevel(league: string, level: string): Promise<void> {
    await this.request(
      'DELETE',
      `/leagues/${encodeURIComponent(league)}/umpire-levels/${encodeURIComponent(level)}`,
      asUnknownOk
    )
  }

  async umpireTypes(league: string): Promise<UmpireType[]> {
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/umpire-types`,
        asUmpireTypes
      )
    ).types
  }

  async addUmpireType(league: string, name: string): Promise<UmpireType> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(league)}/umpire-types`,
      asUmpireLevel,
      { name }
    )
  }

  async removeUmpireType(league: string, id: string): Promise<void> {
    await this.request(
      'DELETE',
      `/leagues/${encodeURIComponent(league)}/umpire-types/${encodeURIComponent(id)}`,
      asUnknownOk
    )
  }

  async umpireNoteTypes(league: string): Promise<UmpireType[]> {
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/umpire-note-types`,
        asUmpireTypes
      )
    ).types
  }

  async addUmpireNoteType(league: string, name: string): Promise<UmpireType> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(league)}/umpire-note-types`,
      asUmpireLevel,
      { name }
    )
  }

  async removeUmpireNoteType(league: string, id: string): Promise<void> {
    await this.request(
      'DELETE',
      `/leagues/${encodeURIComponent(league)}/umpire-note-types/${encodeURIComponent(id)}`,
      asUnknownOk
    )
  }

  async saveUmpireNote(
    game: string,
    type: string,
    before: string,
    value: string
  ): Promise<{ value: string }> {
    return await this.request(
      'PUT',
      `/games/${encodeURIComponent(game)}/umpire-notes/${encodeURIComponent(type)}`,
      asObject({ value: asString }),
      { before, value }
    )
  }

  async umpireRequirements(league: string): Promise<UmpireDivision[]> {
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/umpire-requirements`,
        asUmpireDivisions
      )
    ).divisions
  }

  /**
   * Saves the league's division order: `divisionIds`, current and upcoming
   * divisions first to last. They take the positions they already held, plus
   * new ones after the league's last for those with none, in the order sent;
   * every other division of the league keeps its position.
   */
  async setUmpireDivisionPriority(
    league: string,
    divisionIds: string[]
  ): Promise<UmpireDivision[]> {
    return (
      await this.request(
        'PUT',
        `/leagues/${encodeURIComponent(league)}/umpire-division-priority`,
        asUmpireDivisions,
        { divisionIds }
      )
    ).divisions
  }

  async setUmpireRequirements(
    league: string,
    requirement: {
      divisionIds: string[]
      levelId: string
      types: UmpireTypeCount[]
    }
  ): Promise<void> {
    await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(league)}/umpire-requirements`,
      asUnknownOk,
      requirement
    )
  }

  /**
   * The league's umpires (admin only), or with `query` the people who could
   * be made one. `availability` narrows the umpire list by their saved
   * filters; it is ignored with `query`, whose candidates have none.
   */
  async umpirePeople(
    league: string,
    query?: string,
    availability?: UmpireAvailabilityQuery
  ): Promise<UmpirePerson[]> {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(availability ?? {}))
      if (value != null) params.set(key, String(value))
    const search = params.toString() === '' ? '' : `?${params.toString()}`
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/${query == null ? `umpires${search}` : `umpire-candidates?q=${encodeURIComponent(query)}`}`,
        asUmpirePeople
      )
    ).people
  }

  /** The signed-in person's saved umpire availability filter for a league. */
  async umpireAvailability(league: string): Promise<UmpireAvailability | null> {
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/me/umpire-availability`,
        asUmpireAvailabilityAnswer
      )
    ).availability
  }

  /** Saves the person's filter for a league; null clears it. */
  async saveUmpireAvailability(
    league: string,
    availability: UmpireAvailability | null
  ): Promise<UmpireAvailability | null> {
    return (
      await this.request(
        'PUT',
        `/leagues/${encodeURIComponent(league)}/me/umpire-availability`,
        asUmpireAvailabilityAnswer,
        { availability }
      )
    ).availability
  }

  /**
   * An umpire's games from `from` to `to` (ISO times, at most 31 days
   * apart), in the leagues the caller administers (admin only).
   */
  async umpireCommitments(
    league: string,
    userId: string,
    from: string,
    to: string
  ): Promise<UmpireCommitment[]> {
    const params = new URLSearchParams({ from, to })
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(league)}/umpires/${encodeURIComponent(userId)}/commitments?${params.toString()}`,
        asUmpireCommitments
      )
    ).commitments
  }

  async saveUmpires(
    league: string,
    changes: UmpireEdit[]
  ): Promise<UmpirePerson[]> {
    return (
      await this.request(
        'PUT',
        `/leagues/${encodeURIComponent(league)}/umpires`,
        asUmpirePeople,
        { changes }
      )
    ).people
  }

  async grantUmpire(league: string, userId: string): Promise<void> {
    await this.request(
      'POST',
      `/leagues/${encodeURIComponent(league)}/umpires`,
      asUnknownOk,
      { userId }
    )
  }

  async revokeUmpire(league: string, userId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/leagues/${encodeURIComponent(league)}/umpires/${encodeURIComponent(userId)}`,
      asUnknownOk
    )
  }

  async certifyUmpire(
    league: string,
    userId: string,
    certification: UmpireCertification
  ): Promise<void> {
    await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(league)}/umpires/${encodeURIComponent(userId)}/certifications`,
      asUnknownOk,
      certification
    )
  }

  async umpireLeagues(): Promise<UmpireLeague[]> {
    return (await this.request('GET', '/me/umpire-leagues', asUmpireLeagues))
      .leagues
  }

  async umpireSchedule(league: string, query = ''): Promise<UmpireSchedule> {
    const params = umpireScheduleParams(query)
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(league)}/umpire-schedule?${params.toString()}`,
      asUmpireSchedule
    )
  }

  /** `umpireSchedule`, a page at a time. */
  async umpireSchedulePage(
    league: string,
    query = '',
    page: UmpirePageAsk = {}
  ): Promise<UmpireSchedulePage> {
    const params = umpireScheduleParams(query)
    params.set('paged', '1')
    if (page.around != null) params.set('around', page.around)
    if (page.cursor != null) params.set('cursor', page.cursor)
    if (page.limit != null) params.set('limit', String(page.limit))
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(league)}/umpire-schedule?${params.toString()}`,
      asUmpireSchedulePage
    )
  }

  /** With `page`, a page of every umpire, for a league administrator. */
  async umpireLeaderboard(
    league: string,
    page?: UmpireLeaderboardQuery
  ): Promise<UmpireLeaderboard> {
    const params = new URLSearchParams()
    if (page != null) {
      params.set('order', page.order ?? 'desc')
      if (page.limit != null) params.set('limit', String(page.limit))
      if (page.offset != null) params.set('offset', String(page.offset))
    }
    const search = params.toString()
    const query = search === '' ? '' : `?${search}`
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(league)}/umpire-leaderboard${query}`,
      asUmpireLeaderboard
    )
  }

  async assignUmpire(
    game: string,
    assignment: { slot: string; userId: string; creditTeamId?: string }
  ): Promise<void> {
    await this.request(
      'POST',
      `/games/${encodeURIComponent(game)}/umpire-slots`,
      asUnknownOk,
      assignment
    )
  }

  async removeUmpire(game: string, slot: string): Promise<void> {
    await this.request(
      'DELETE',
      `/games/${encodeURIComponent(game)}/umpire-slots`,
      asUnknownOk,
      { slot }
    )
  }

  async nodeAccounts(query = '', nodeAdmin = false): Promise<NodeAccount[]> {
    return await this.request(
      'GET',
      `/users?view=administration&query=${encodeURIComponent(query)}${nodeAdmin ? '&nodeAdmin=true' : ''}`,
      asNodeAccounts
    )
  }

  /** Every stored sign-in, newest first, for a node administrator. */
  async recentLogins(cursor?: string | null): Promise<ActivityPage> {
    return await this.request(
      'GET',
      `/node/logins${cursor == null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`,
      asActivityPage
    )
  }

  /** Every device session, newest start first, for a node administrator. */
  async recentSessions(cursor?: string | null): Promise<ActivityPage> {
    return await this.request(
      'GET',
      `/node/sessions${cursor == null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`,
      asActivityPage
    )
  }

  /** Up to ten people whose name or any address holds `q`. */
  async directory(q: string): Promise<DirectoryPerson[]> {
    return await this.request(
      'GET',
      `/users?view=directory&q=${encodeURIComponent(q)}`,
      asDirectoryPeople
    )
  }

  /** One account, its addresses and its affiliations, for a node administrator. */
  async personAdministration(userId: string): Promise<PersonAdministration> {
    return await this.request(
      'GET',
      `/users/${encodeURIComponent(userId)}/administration`,
      asPersonAdministration
    )
  }

  /** Another person's name and photo, as their node administrator changes them. */
  accountOf(userId: string): AccountApi {
    const base = `/users/${encodeURIComponent(userId)}/account`
    return {
      accountSettings: async () =>
        await this.request('GET', base, asAccountSettings),
      setAccountName: async displayName =>
        await this.request('PUT', `${base}/name`, asAccountSettings, {
          displayName
        }),
      setAccountPhoto: async image =>
        await this.request('PUT', `${base}/photo`, asAccountSettings, {
          image
        }),
      clearAccountPhoto: async () =>
        await this.request('DELETE', `${base}/photo`, asAccountSettings),
      chooseCatalogPicture: async catalogId => {
        await this.request('PUT', `${base}/catalog-picture`, asUnknownOk, {
          catalogId
        })
      }
    }
  }

  async changeNodeAccount(
    userId: string,
    change: NodeAccountChange
  ): Promise<void> {
    await this.request(
      'PATCH',
      `/users/${userId}/administration`,
      asUnknownOk,
      change
    )
  }

  async accountMail(): Promise<{ accountMessages: boolean }> {
    return await this.request(
      'GET',
      '/node/mail',
      asObject({ accountMessages: asBoolean })
    )
  }

  async setAccountMail(accountMessages: boolean): Promise<void> {
    await this.request('PUT', '/node/mail', asUnknownOk, { accountMessages })
  }

  /** Every node setting, for a node administrator. */
  async nodeSettings(): Promise<NodeSettings> {
    return await this.request('GET', '/node/settings', asNodeSettings)
  }

  /** A node administrator sets every node setting at once. */
  async setNodeSettings(settings: NodeSettingsSave): Promise<NodeSettings> {
    return await this.request('PUT', '/node/settings', asNodeSettings, settings)
  }

  /** Which Anthropic models the node uses, for a node administrator. */
  async modelSettings(): Promise<ModelSettingsAnswer> {
    return await this.request(
      'GET',
      '/node/model-settings',
      asModelSettingsAnswer
    )
  }

  /**
   * A node administrator changes any of the model settings; null puts one
   * back to its default. A slug Anthropic does not know is refused.
   */
  async setModelSettings(
    update: Partial<StoredModelSettings>
  ): Promise<ModelSettingsAnswer> {
    return await this.request(
      'PUT',
      '/node/model-settings',
      asModelSettingsAnswer,
      update
    )
  }

  /** A node administrator sets or replaces search's Jev API key. */
  async setJevKey(apiKey: string): Promise<void> {
    await this.request('PUT', '/node/jev-key', asUnknownOk, { apiKey })
  }

  /** A node administrator removes the Jev API key. */
  async clearJevKey(): Promise<void> {
    await this.request('DELETE', '/node/jev-key', asUnknownOk)
  }

  /**
   * A node administrator replaces the sponsor sample video, which the
   * previews of a league with no footage play. The server only checks it:
   * one that does not fit is refused with the screen's sentence. Answers the
   * node's sponsor settings, with the new `sampleKey`.
   */
  async uploadSponsorSample(
    contentType: string,
    bytes: Uint8Array
  ): Promise<SponsorSettings> {
    return await this.request(
      'PUT',
      '/node/sponsor-sample',
      asSponsorSettings,
      bytes,
      { headers: { 'content-type': contentType } }
    )
  }

  /** Whether a game's board shows over its videos, and where. */
  async scoreboardOverlay(gameId: string): Promise<ScoreboardOverlay> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/scoreboard-overlay`,
      asScoreboardOverlay
    )
  }

  /** Where the API is, which is also where its sockets are. */
  readonly baseUrl: string
  private readonly doFetch: typeof fetch
  private readonly newStreamingRequest?: () => StreamingRequest
  private readonly deviceModel?: string
  private readonly newTimedRequest?: () => TimedRequest
  private readonly passwordKdf?: PasswordKdf
  private readonly passwordCosts?: ClientPasswordCosts
  private readonly passwordTargetMs?: number
  private readonly requestDeadlineMs: number
  private readonly onDeadlineMissed?: () => void
  private passwordPreparation?: Promise<ClientPasswordCosts>
  /**
   * The sign-in request this client asked for last. An installed app that
   * spends its link (with a device name) is the one polling for it, and says
   * so, so the poll is not approved too. A browser spending a link names
   * nothing: the request it finishes may be waiting in another tab.
   */
  private askedSignIn?: string
  /**
   * The token this client held when it asked for that sign-in. A claim takes
   * its session only while the client still holds it: once the code, a
   * password, a link or an earlier claim has signed in, the wait is over.
   */
  private askedSignInAs?: { requestId: string; token: string | undefined }
  token: string | undefined
  /** Captures the current analytics identity before a request starts. */
  captureAnalytics?: () => AnalyticsSink
  analyticsApp?: 'TS' | 'TS web'
  /**
   * Set when the last request failed to leave the device, and cleared when
   * one reaches the server. Each change is told to `subscribeOffline`'s
   * listeners, so the phone's banner comes and goes without a reload.
   */
  get offline(): boolean {
    return this.unreachable
  }

  set offline(value: boolean) {
    if (value === this.unreachable) return
    this.unreachable = value
    for (const listener of [...this.offlineListeners]) listener(value)
  }

  /** Tells `listener` each time `offline` changes, until unsubscribed. */
  subscribeOffline(listener: (offline: boolean) => void): () => void {
    this.offlineListeners.add(listener)
    return () => {
      this.offlineListeners.delete(listener)
    }
  }

  private unreachable = false
  private readonly offlineListeners = new Set<(offline: boolean) => void>()
  /**
   * Told when a call answers 401: the session is no good. A sign-in attempt
   * refused (`POST /auth/...`) is not that.
   */
  onSessionRefused?: () => void
  /**
   * Told when a call is refused because this build is older than the server
   * reads (`updateRequired`), so the app can say to update it.
   */
  onUpdateRequired?: () => void
  /**
   * Told when a chat call is refused because the person has given no age
   * (`ageRequired`), so the app can read the age again and ask for it.
   */
  onAgeRequired?: () => void

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.passwordKdf = options.passwordKdf
    this.passwordCosts = options.passwordCosts
    this.passwordTargetMs = options.passwordTargetMs
    this.token = options.token
    this.doFetch = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.newStreamingRequest = options.streamingRequest
    this.deviceModel = options.deviceModel
    this.newTimedRequest = options.timedRequest
    this.requestDeadlineMs = options.requestDeadlineMs ?? REQUEST_DEADLINE_MS
    this.onDeadlineMissed = options.onDeadlineMissed
  }

  /** Sets `offline` to what a request found, unless it keeps it (`keepsOffline`). */
  private found(options: RequestOptions, offline: boolean): void {
    if (options.keepsOffline !== true) this.offline = offline
  }

  /** Tells `onDeadlineMissed`; a listener that throws is not the request's failure. */
  protected deadlineMissed(): void {
    try {
      this.onDeadlineMissed?.()
    } catch {
      // The request is answered as offline whatever the listener does.
    }
  }

  async accountSettings(): Promise<AccountSettings> {
    return await this.request('GET', '/me/account', asAccountSettings)
  }

  /**
   * The VAPID public key a browser subscribes to push with, or null while
   * the server sends no Web Push.
   */
  async webPushKey(): Promise<string | null> {
    try {
      return (
        await this.request(
          'GET',
          '/push/web-key',
          asObject({ publicKey: asString })
        )
      ).publicKey
    } catch (error) {
      if (error instanceof HttpError && error.code === 'notFound') return null
      throw error
    }
  }

  /**
   * Where this signed-in device is woken: a phone's token or a browser's
   * subscription (`address`, its JSON). Posting the same one again keeps one
   * registration, moved to this session. Like the other push registration
   * calls, it gives up as `offline` past the request deadline: the device
   * sends them one after another, and one left hanging on a stalled link
   * would hold up every one behind it, sign-out's among them. None of them
   * changes the client's `offline` (`keepsOffline`): the device sends them
   * in the background, and the phone's banner is for the app's own requests.
   */
  async registerPush(registration: PushRegistration): Promise<string> {
    return (
      await this.request(
        'POST',
        '/me/push-registrations',
        asObject({ id: asString }),
        registration,
        { deadline: true, keepsOffline: true }
      )
    ).id
  }

  /**
   * Changes this device's switches on the registration this session made
   * (`registerPush`'s id); a switch left out keeps its value.
   */
  async updatePush(
    id: string,
    change: Partial<PushSwitches>
  ): Promise<PushSwitches> {
    const { messages, rsvpEvents, leagueManagement } = await this.request(
      'PATCH',
      `/me/push-registrations/${encodeURIComponent(id)}`,
      asObject({
        messages: asBoolean,
        rsvpEvents: asBoolean,
        // A server from before League management has it on for every device.
        leagueManagement: asOptional(asBoolean, true)
      }),
      change,
      { deadline: true, keepsOffline: true }
    )
    return { messages, rsvpEvents, leagueManagement }
  }

  /**
   * Deletes one of the caller's push registrations (`registerPush`'s id): at
   * sign-out, while the session is still there to say whose it is.
   */
  async unregisterPush(id: string): Promise<void> {
    await this.request(
      'DELETE',
      `/me/push-registrations/${encodeURIComponent(id)}`,
      asUnknownOk,
      undefined,
      { deadline: true, keepsOffline: true }
    )
  }

  /** The signed-in person's age band, and how they gave it. */
  async myAge(): Promise<AgeView> {
    return await this.request('GET', '/me/account/age', asAgeView)
  }

  /**
   * The person's first answer: a year and month of birth, 18 or older, or
   * Apple's range alone when it says 18 or older; each with the device's
   * Apple range when it has one.
   */
  async setMyAge(
    body:
      | { year: number; month: number; apple?: AppleRange }
      | { adult: true; apple?: AppleRange }
      | { apple: AppleRange }
  ): Promise<AgeView> {
    return await this.request('PUT', '/me/account/age', asAgeView, body)
  }

  async buildsLink(): Promise<string | undefined> {
    return (await this.request('GET', '/me/builds', asBuildsLink)).url
  }

  /** Android and iOS beta builds, and iOS TestFlight, as a node administrator stored them. */
  async distributionLinks(): Promise<{
    betaBuildsUrl?: string
    appStoreUrl?: string
  }> {
    const body = await this.request('GET', '/me/builds', asBuildsLink)
    const beta = body.betaBuildsUrl ?? body.url
    return {
      ...(beta == null ? {} : { betaBuildsUrl: beta }),
      ...(body.appStoreUrl == null ? {} : { appStoreUrl: body.appStoreUrl })
    }
  }

  async oauthApproval(handle: string): Promise<Approval> {
    return await this.request(
      'GET',
      `/oauth/approvals/${encodeURIComponent(handle)}`,
      asApproval
    )
  }

  async decideOAuth(handle: string, approve: boolean): Promise<void> {
    await this.request(
      'POST',
      `/oauth/approvals/${encodeURIComponent(handle)}`,
      asObject({ approved: asBoolean }),
      { approve }
    )
  }

  async setAccountName(displayName: string): Promise<AccountSettings> {
    return await this.request('PUT', '/me/account/name', asAccountSettings, {
      displayName
    })
  }

  async setAccountPhoto(image: AccountPicture): Promise<AccountSettings> {
    return await this.request('PUT', '/me/account/photo', asAccountSettings, {
      image
    })
  }

  async clearAccountPhoto(): Promise<AccountSettings> {
    return await this.request('DELETE', '/me/account/photo', asAccountSettings)
  }

  /**
   * The account's API keys, oldest first, each with its secret. It names the
   * areas this build knows, which are the ones the server lists for it.
   */
  async apiKeys(): Promise<ApiKey[]> {
    const path = `/me/api-keys?areas=${API_KEY_AREAS.join(',')}`
    return (await this.request('GET', path, asApiKeys)).keys
  }

  async createApiKey(body: ApiKeyCreate): Promise<ApiKey> {
    return await this.request('POST', '/me/api-keys', asApiKey, body)
  }

  /** Revokes the key: anything using it stops working. */
  async deleteApiKey(id: string): Promise<void> {
    await this.request(
      'DELETE',
      `/me/api-keys/${encodeURIComponent(id)}`,
      asUnknownOk
    )
  }

  /** Irrecoverable: this account and every one merged into it can never sign in again. */
  async deleteAccount(): Promise<void> {
    try {
      await this.request('DELETE', '/me/account', asUnknownOk)
    } catch (error) {
      // Refused for want of a session: this token is no good either way.
      if (error instanceof HttpError && error.code === 'unauthorized')
        this.token = undefined
      throw error
    }
    this.token = undefined
  }

  private requirePasswordKdf(): PasswordKdf {
    if (this.passwordKdf == null)
      throw new Error(
        'Password hashing is unavailable. Use an email code to sign in'
      )
    return this.passwordKdf
  }

  /** Start on editor entry; overlapping requests share work, later visits measure again. */
  // eslint-disable-next-line @typescript-eslint/promise-function-async -- Keep one shared pending promise.
  preparePasswordCosts(): Promise<ClientPasswordCosts> {
    if (this.passwordPreparation != null) return this.passwordPreparation
    const pending = Promise.resolve().then(
      async () =>
        (
          await calibratePasswordCosts(
            this.requirePasswordKdf(),
            this.passwordCosts,
            this.passwordTargetMs
          )
        ).costs
    )
    this.passwordPreparation = pending
    const clear = (): void => {
      if (this.passwordPreparation === pending)
        this.passwordPreparation = undefined
    }
    // Attach failure handling immediately, even when the person never presses Save.
    pending.then(clear, clear)
    return pending
  }

  async setAccountPassword(
    password: string,
    currentPassword?: string,
    reset?: ResetAuthorization,
    preparation?: Promise<ClientPasswordCosts>,
    signal?: AbortSignal
  ): Promise<AccountSettings> {
    // Native/Worker hashes cannot be interrupted, but leaving the editor must
    // prevent their eventual result from being submitted.
    const checkActive = (): void => {
      if (signal?.aborted === true) throw new Error('Password change cancelled')
    }
    checkActive()
    const derive = this.requirePasswordKdf()
    checkNewPassword(password)
    const costs = await (preparation ?? this.preparePasswordCosts())
    checkActive()
    asNewPasswordParameters(clientParameters('00'.repeat(16), costs))
    const account = await this.accountSettings()
    checkActive()
    if (account.newPasswordSalt == null)
      throw new Error('Update the server before setting a password')
    if (account.passwordNeedsUpgrade && reset == null)
      throw new Error('Verify an email code to set a new password')
    let currentClientHash: string | undefined
    let currentLegacyClientHashes: string[] = []
    if (account.hasPassword && reset == null) {
      if (account.passwordParameters == null || currentPassword == null)
        throw new Error(
          'Enter your current password or reset it with an email code'
        )
      const current = await clientHashesOf(
        derive,
        currentPassword,
        account.passwordParameters.client,
        checkActive
      )
      currentClientHash = current.clientHash
      currentLegacyClientHashes = current.legacyClientHashes
      checkActive()
    }
    // Hashed from the NFC form, which the stored record then says.
    const parameters = normalizedParameters(
      clientParameters(account.newPasswordSalt, costs)
    )
    const clientHash = asClientHash(await derive(password, parameters))
    checkActive()
    return await this.request(
      'PUT',
      '/me/account/password',
      asAccountSettings,
      {
        clientHash,
        clientParameters: parameters,
        currentClientHash,
        currentLegacyClientHashes,
        reset
      }
    )
  }

  async requestPasswordReset(): Promise<{ requestId: string; email: string }> {
    return await this.request(
      'POST',
      '/me/account/password/reset',
      asObject({ requestId: asString, email: asString }),
      {}
    )
  }

  async requestAccountEmail(
    email: string,
    replaceEmailId?: string
  ): Promise<{ requestId: string }> {
    return await this.request(
      'POST',
      '/me/account/emails/request',
      asAccountEmailPending,
      { email, replaceEmailId }
    )
  }

  async confirmAccountEmail(
    requestId: string,
    code: string
  ): Promise<AccountSettings> {
    return await this.request(
      'POST',
      '/me/account/emails/confirm',
      asAccountSettings,
      { requestId, code }
    )
  }

  async setAccountPrimaryEmail(emailId: string): Promise<AccountSettings> {
    return await this.request(
      'PUT',
      '/me/account/emails/primary',
      asAccountSettings,
      { emailId }
    )
  }

  async signInWithPassword(email: string, password: string): Promise<Session> {
    const derive = this.requirePasswordKdf()
    const parameters = await this.request(
      'POST',
      '/auth/password/parameters',
      raw => asArgonParameters(raw),
      { email }
    )
    const session = await this.request('POST', '/auth/password', asSession, {
      email,
      ...(await clientHashesOf(derive, password, parameters)),
      deviceModel: this.deviceModel
    })
    this.token = session.token
    return session
  }

  /**
   * Always succeeds, whether or not the address has an account.
   *
   * What comes back is the sign-in this client is now waiting on: an id, and a
   * secret that proves the wait is its own. Both are useless until somebody
   * opens the link in the mail or types the code, which is what lets a link
   * tapped on a laptop finish a sign-in a phone started.
   */
  async requestEmailCode(
    email: string,
    options: SignInRequestOptions = {}
  ): Promise<SignInWait> {
    const wait = await this.request('POST', '/auth/email-code', asSignInWait, {
      email,
      origin: options.origin ?? 'web',
      next: options.next,
      appOrigin: options.appOrigin
    })
    this.askedSignIn = wait.requestId
    this.askedSignInAs = { requestId: wait.requestId, token: this.token }
    return wait
  }

  /**
   * The origin of the server this client talks to: its base URL without the
   * API path, or the page's own origin when the base URL is a path, as it is
   * on the web.
   */
  serverOrigin(): string {
    const match = /^(https?:\/\/[^/]+)/i.exec(this.baseUrl)
    if (match != null) return match[1].toLowerCase()
    return (
      (globalThis as { location?: { origin?: string } }).location?.origin ?? ''
    )
  }

  /**
   * The server's OpenID issuer, `<its public origin>/oauth`: how an app finds
   * out what its server calls itself, which is not always the address the app
   * was built to talk to. Null when the server answered without one (a server
   * with OAuth off has no discovery, and so vouches for no other name);
   * undefined when it could not be asked: no answer, or a 5xx.
   */
  async issuer(): Promise<string | null | undefined> {
    let response: Response
    try {
      response = await this.doFetch(
        `${this.serverOrigin()}/oauth/.well-known/openid-configuration`,
        { method: 'GET', headers: { accept: 'application/json' } }
      )
    } catch {
      return undefined
    }
    if (response.status >= 500) return undefined
    if (!response.ok) return null
    try {
      const body: unknown = await response.json()
      const issuer =
        body != null && typeof body === 'object' && 'issuer' in body
          ? body.issuer
          : undefined
      return typeof issuer === 'string' ? issuer : null
    } catch {
      return null
    }
  }

  /**
   * Spend the link from the e-mail. Never happens on a bare page load.
   *
   * A device names itself, as it does when it types the code, and gets the
   * long-lived, named session a device does.
   */
  async signInWithLink(token: string, deviceName?: string): Promise<Session> {
    const session = await this.request('POST', '/auth/link/verify', asSession, {
      token,
      deviceName,
      requestId: deviceName == null ? undefined : this.askedSignIn,
      deviceModel: this.deviceModel
    })
    this.token = session.token
    this.askedSignIn = undefined
    return session
  }

  /**
   * Has the sign-in this client asked for been approved somewhere else?
   *
   * `undefined` means not yet, which is the ordinary answer and not an error.
   */
  async claimSignIn(wait: SignInWait): Promise<Session | undefined> {
    // Signed in since the wait was asked for, by any door: the claim would
    // mint a second session and put it under the one the app already took,
    // whose token the phone kept and its offline file was opened for.
    const asked =
      this.askedSignInAs?.requestId === wait.requestId
        ? this.askedSignInAs.token
        : this.token
    if (this.token !== asked) return undefined
    const answer = await this.request(
      'POST',
      '/auth/request/claim',
      asMaybeSession,
      {
        requestId: wait.requestId,
        clientSecret: wait.clientSecret,
        deviceModel: this.deviceModel
      }
    )
    if (!('token' in answer)) return undefined
    // A sign-in that landed while the claim was out is the one in use.
    if (this.token !== asked) return undefined
    this.token = answer.token
    return answer
  }

  async signInWithCode(email: string, code: string): Promise<Session> {
    const session = await this.request(
      'POST',
      '/auth/email-code/verify',
      asSession,
      { email, code, deviceModel: this.deviceModel }
    )
    this.token = session.token
    return session
  }

  async signOut(): Promise<void> {
    await this.request('POST', '/auth/logout', asUnknownOk)
    this.token = undefined
  }

  /** What the server can do, including whether it takes dictation. */
  async health(): Promise<Health> {
    return await this.request('GET', '/health', asHealth)
  }

  /** The caller's conversation with Tess. */
  async tess(): Promise<TessConversation> {
    return await this.request('GET', '/me/tess', asTessConversation)
  }

  /**
   * Says something to Tess, with any attachments already uploaded and, on a
   * wide screen, the page beside the chat. Answers the new message and
   * everything Tess added after it. `clientId` comes back on the stored
   * message, so a send whose answer never arrived can be looked for.
   */
  async sendTessMessage(
    text: string,
    options: {
      attachmentIds?: string[]
      screen?: TessScreen
      clientId?: string
    } = {}
  ): Promise<TessMessage[]> {
    return (
      await this.request(
        'POST',
        '/me/tess/messages',
        asObject({ messages: asArray(asTessMessage) }),
        {
          text,
          ...(options.attachmentIds == null ||
          options.attachmentIds.length === 0
            ? {}
            : { attachmentIds: options.attachmentIds }),
          ...(options.screen == null ? {} : { screen: options.screen }),
          ...(options.clientId == null ? {} : { clientId: options.clientId })
        }
      )
    ).messages
  }

  /** Uploads one file for a later message to name. */
  async uploadTessAttachment(
    file: TessAttachmentBody
  ): Promise<TessAttachment> {
    return await this.request(
      'POST',
      '/me/tess/attachments',
      asTessAttachment,
      file
    )
  }

  /**
   * Runs a change Tess proposed, once the person has held Confirm.
   * `clientId` names the turn, for `stopTess`.
   */
  async confirmTessChange(
    changeId: string,
    options: { clientId?: string } = {}
  ): Promise<TessConfirmation> {
    return await this.request(
      'POST',
      `/me/tess/changes/${encodeURIComponent(changeId)}/confirm`,
      asTessConfirmation,
      options.clientId == null ? undefined : { clientId: options.clientId }
    )
  }

  /**
   * Runs the changes one hold confirmed, a reply's still pending, in order:
   * each once, and Tess reports on them together. Nothing runs when any of
   * them is not the caller's or no longer pending. `clientId` names the
   * turn, for `stopTess`.
   */
  async confirmTessChanges(
    changeIds: string[],
    options: { clientId?: string } = {}
  ): Promise<TessConfirmations> {
    return await this.request(
      'POST',
      '/me/tess/changes/confirm',
      asTessConfirmations,
      {
        changeIds,
        ...(options.clientId == null ? {} : { clientId: options.clientId })
      }
    )
  }

  /**
   * Answers one `chatAsk` of a turn this app is streaming. The turn takes one
   * answer: one it no longer waits for is not found.
   */
  async answerTessChatAsk(
    askId: string,
    answer: TessChatAnswerBody
  ): Promise<void> {
    await this.request(
      'POST',
      `/me/tess/chat-asks/${encodeURIComponent(askId)}/answer`,
      () => undefined,
      answer
    )
  }

  /**
   * Stops Tess's turn for the message, or the confirm, sent with
   * `clientId`: her reply ends with what she had stored and says it was
   * stopped. Answers once the server has noted it, whether or not that turn
   * is still running; one that has ended is left as it was.
   */
  async stopTess(clientId: string): Promise<void> {
    await this.request('POST', '/me/tess/stop', () => undefined, { clientId })
  }

  /**
   * `sendTessMessage`, streamed: Tess's thinking, her steps and her text go
   * to `onEvent` as they happen, and it answers the same messages once she
   * is done. A refusal before her turn begins is the error `sendTessMessage`
   * throws; a failure in it is the one it would have thrown, as a
   * `TessTurnError` that says whether the message is kept; and a stream
   * that stops before she is done is `offline`, as a lost answer is.
   */
  async streamTessMessage(
    text: string,
    options: {
      attachmentIds?: string[]
      screen?: TessScreen
      clientId?: string
      chat?: boolean
    },
    onEvent: (event: TessStreamEvent) => void
  ): Promise<TessMessage[]> {
    return (
      await this.streamTess(
        '/me/tess/messages',
        asObject({ messages: asArray(asTessMessage) }),
        {
          text,
          ...(options.attachmentIds == null ||
          options.attachmentIds.length === 0
            ? {}
            : { attachmentIds: options.attachmentIds }),
          ...(options.screen == null ? {} : { screen: options.screen }),
          ...(options.clientId == null ? {} : { clientId: options.clientId }),
          ...(options.chat === true ? { chat: true } : {})
        },
        onEvent
      )
    ).messages
  }

  /** `confirmTessChange`, streamed as `streamTessMessage` is. */
  async streamTessConfirm(
    changeId: string,
    onEvent: (event: TessStreamEvent) => void,
    options: { clientId?: string; chat?: boolean } = {}
  ): Promise<TessConfirmation> {
    return await this.streamTess(
      `/me/tess/changes/${encodeURIComponent(changeId)}/confirm`,
      asTessConfirmation,
      options.clientId == null && options.chat !== true
        ? undefined
        : {
            ...(options.clientId == null ? {} : { clientId: options.clientId }),
            ...(options.chat === true ? { chat: true } : {})
          },
      onEvent
    )
  }

  /** `confirmTessChanges`, streamed as `streamTessMessage` is. */
  async streamTessConfirmAll(
    changeIds: string[],
    onEvent: (event: TessStreamEvent) => void,
    options: { clientId?: string; chat?: boolean } = {}
  ): Promise<TessConfirmations> {
    return await this.streamTess(
      '/me/tess/changes/confirm',
      asTessConfirmations,
      {
        changeIds,
        ...(options.clientId == null ? {} : { clientId: options.clientId }),
        ...(options.chat === true ? { chat: true } : {})
      },
      onEvent
    )
  }

  /** The caller's tokens with Tess, week by week, newest first. */
  async tessUsage(): Promise<TessUsageWeek[]> {
    return (
      await this.request(
        'GET',
        '/me/tess/usage',
        asObject({ weeks: asArray(asTessUsageWeek) })
      )
    ).weeks
  }

  /** The server's clock, in milliseconds since the epoch. */
  async serverTime(): Promise<number> {
    const answer = await this.request(
      'GET',
      '/time',
      asObject({ now: asNumber })
    )
    return answer.now
  }

  async teams(): Promise<TeamSummary[]> {
    return await this.request('GET', '/teams', asArray(asTeamSummary))
  }

  /** Home's teams, divisions and leagues, direct ties first. */
  async home(): Promise<HomeLists> {
    return await this.request('GET', '/me/home', asHomeLists)
  }

  /** The account screen's Affiliations: direct ties, then guarded players. */
  async accountAffiliations(): Promise<AccountAffiliations> {
    return await this.request('GET', '/me/affiliations', asAccountAffiliations)
  }

  async discoverGroups(kind: GroupKind, query = ''): Promise<SearchRow[]> {
    const collection =
      kind === 'league'
        ? 'leagues'
        : kind === 'division'
          ? 'divisions'
          : 'teams'
    return await this.request(
      'GET',
      `/${collection}?view=public&query=${encodeURIComponent(query)}`,
      asArray(asSearchRow)
    )
  }

  /**
   * Teams a game is likely to be against: the anchor team's division, league,
   * recent opponents and region, in that order, around `divisionId` too.
   */
  async relatedTeams(anchor: {
    teamId?: string
    divisionId?: string
  }): Promise<SearchRow[]> {
    const query = new URLSearchParams({ view: 'public' })
    if (anchor.teamId != null) query.set('relatedTeam', anchor.teamId)
    if (anchor.divisionId != null)
      query.set('relatedDivision', anchor.divisionId)
    return await this.request(
      'GET',
      `/teams?${query.toString()}`,
      asArray(asSearchRow)
    )
  }

  /** With `admin`, only the groups this person administers. */
  async ownGroups(role?: 'admin'): Promise<PublicGroup[]> {
    return await this.request(
      'GET',
      role == null ? '/me/groups' : `/me/groups?role=${role}`,
      asArray(asPublicGroup)
    )
  }

  /** The leagues, divisions and teams this person follows as a fan. */
  async follows(): Promise<PublicGroup[]> {
    return await this.request('GET', '/me/follows', asArray(asPublicGroup))
  }

  async follow(ref: GroupRef): Promise<PublicGroup> {
    return await this.request(
      'PUT',
      `/me/follows/${ref.kind}/${encodeURIComponent(ref.id)}`,
      asPublicGroup
    )
  }

  async unfollow(ref: GroupRef): Promise<void> {
    await this.request(
      'DELETE',
      `/me/follows/${ref.kind}/${encodeURIComponent(ref.id)}`,
      () => undefined
    )
  }

  async leaguePlayerRegistration(
    leagueId: string,
    userId: string
  ): Promise<LeaguePlayerRegistration> {
    return await this.request(
      'GET',
      playerRegistrationPath(leagueId, userId),
      asLeagueRegistration
    )
  }

  async updateLeaguePlayerRegistration(
    leagueId: string,
    userId: string,
    update: LeaguePlayerRegistration
  ): Promise<LeaguePlayerRegistration> {
    return await this.request(
      'PUT',
      playerRegistrationPath(leagueId, userId),
      asLeagueRegistration,
      update
    )
  }

  async group(ref: GroupRef, options?: ReadOptions): Promise<GroupDetail> {
    return await this.request(
      'GET',
      groupPath(ref),
      asGroupDetail,
      undefined,
      readOptions(options)
    )
  }

  /**
   * A division alone: its league and season, and whether this viewer reads its
   * people, without its teams or games. A server that does not know the view
   * answers `group`'s whole detail, which holds the same.
   */
  async divisionBrief(id: string): Promise<GroupBrief> {
    return await this.request(
      'GET',
      `${groupPath({ kind: 'division', id })}?view=brief`,
      asGroupBrief
    )
  }

  /**
   * A team alone: its name and picture, whom it belongs to and the divisions it
   * plays in, without its staff or its games, of every year. A server that does
   * not know the view answers `group`'s whole detail, which holds the same.
   */
  async teamBrief(id: string): Promise<TeamBrief> {
    return await this.request(
      'GET',
      `${groupPath({ kind: 'team', id })}?view=brief`,
      asTeamBrief
    )
  }

  /**
   * A league alone, for its name and picture: `group`'s whole detail reads
   * each of its divisions and teams, of every year, and all their games. A
   * server that does not know the view answers that, which holds the same.
   */
  async leagueBrief(id: string): Promise<GroupBrief> {
    return await this.request(
      'GET',
      `${groupPath({ kind: 'league', id })}?view=brief`,
      asGroupBrief
    )
  }

  async createGroup(body: CreateGroup): Promise<{
    id: string
    kind: GroupKind
    name: string
    imageUrl: string | null
  }> {
    const collection =
      body.kind === 'league'
        ? 'leagues'
        : body.kind === 'division'
          ? 'divisions'
          : 'teams'
    return await this.request(
      'POST',
      `/${collection}`,
      asObject({
        id: asString,
        kind: asLiteral('league', 'division', 'team'),
        name: asString,
        imageUrl: asNullable(asString)
      }),
      body
    )
  }

  async updateGroup(
    ref: GroupRef,
    fields: Partial<
      Omit<CreateGroup, 'kind' | 'parent' | 'idempotencyKey' | 'seasonId'>
    > & {
      /** A league-wide civil date. Null clears it. */
      leagueAgeCutoff?: string | null
      /** Null goes back to Default. */
      playerNamePrivacy?: PlayerNamePrivacy | null
      /**
       * A division's or team's whole set. Null is none on a division, and on a
       * team follows its division's again.
       */
      playingTimeRules?: PlayingTimeRules | null
      /** A division's own hard-hit speed, in mph; null is the default. */
      hardHitMph?: number | null
      /** Which of its page's choices that speed is: an older one is dropped. */
      hardHitChoice?: HardHitChoice
      /**
       * Moves a division into another season of its league, for the league's
       * admins; null takes it out of its season, back to its league. Dates
       * sent for a division with a season override its season's.
       */
      seasonId?: string | null
      /** False takes the season's dates back; an override is set by dates. */
      datesOverridden?: false
      /** A league's, division's or team's stored Game Rules; null clears them. */
      gameRules?: StoredGameRules | null
    },
    options?: RequestOptions
  ): Promise<PublicGroup> {
    return await this.request(
      'PUT',
      `/groups/${ref.kind}/${encodeURIComponent(ref.id)}`,
      asEditableGroup,
      fields,
      options
    )
  }

  async parentPreview(actions: ParentAction[]): Promise<ParentPreview> {
    return await this.request('POST', '/parent-previews', asParentPreview, {
      actions
    })
  }

  async changeParents(preview: ParentPreview): Promise<void> {
    await this.request('PUT', '/parent-links', asUnknownOk, {
      actions: preview.actions,
      expected: preview.expected
    })
  }

  async proposeGame(body: GameProposal): Promise<{
    id: string
    status: string
    gameId: string | null
    proposedGameId: string | null
    replacesGameId: string | null
  }> {
    return await this.request(
      'POST',
      '/game-requests',
      asObject({
        id: asString,
        status: asString,
        gameId: asNullable(asString),
        proposedGameId: asOptional(asNullable(asString), null),
        replacesGameId: asOptional(asNullable(asString), null)
      }),
      body
    )
  }

  async decideGameRequest(
    id: string,
    action: 'accept' | 'decline' | 'withdraw' | 'resend',
    idempotencyKey?: string
  ): Promise<{
    id: string
    status: string
    gameId: string | null
    proposedGameId: string | null
    replacesGameId: string | null
    notice?: string
  }> {
    return await this.request(
      'POST',
      `/game-requests/${encodeURIComponent(id)}/${action}`,
      asObject({
        id: asString,
        status: asString,
        gameId: asNullable(asString),
        proposedGameId: asOptional(asNullable(asString), null),
        replacesGameId: asOptional(asNullable(asString), null),
        notice: asOptional(asString)
      }),
      { idempotencyKey }
    )
  }

  async gameProposals(ref: GroupRef): Promise<GameScheduleProposal[]> {
    return await this.request(
      'GET',
      `/game-requests?scopeKind=${ref.kind}&scopeId=${encodeURIComponent(ref.id)}`,
      asArray(asGameScheduleProposal)
    )
  }

  async deleteDeclinedGame(id: string, scope?: GroupRef): Promise<void> {
    await this.request(
      'DELETE',
      `/game-requests/${encodeURIComponent(id)}/schedule-entry${scope == null ? '' : `?scopeKind=${scope.kind}&scopeId=${encodeURIComponent(scope.id)}`}`,
      asUnknownOk
    )
  }

  async gameScheduling(
    id: string
  ): Promise<ReturnType<typeof asGameScheduling>> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(id)}/scheduling`,
      asGameScheduling
    )
  }

  async withdrawFromGame(id: string, teamId: string): Promise<void> {
    await this.request(
      'POST',
      `/games/${encodeURIComponent(id)}/withdrawals`,
      asObject({
        id: asString,
        status: asLiteral('cancelled'),
        reason: asLiteral('withdrawal'),
        withdrawnByTeamId: asString
      }),
      { teamId }
    )
  }

  async inviteRelationship(
    body: RelationshipRequestInput
  ): Promise<{ id: string; status: string }> {
    return await this.request(
      'POST',
      '/relationship-requests',
      asObject({ id: asString, status: asString }),
      body
    )
  }

  async decideRelationship(
    id: string,
    decision: 'accept' | 'decline' | 'withdraw' | 'resend',
    idempotencyKey?: string
  ): Promise<{
    id: string
    status: string
    source?: GroupRef
    notice?: string
  }> {
    return await this.request(
      'POST',
      `/relationship-requests/${encodeURIComponent(id)}/${decision}`,
      asObject({
        id: asString,
        status: asString,
        source: asOptional(asGroupRef),
        notice: asOptional(asString)
      }),
      { idempotencyKey }
    )
  }

  async endParticipation(divisionId: string, teamId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/divisions/${encodeURIComponent(divisionId)}/memberships/${encodeURIComponent(teamId)}`,
      asUnknownOk
    )
  }

  async notifications(
    options: {
      history?: boolean
      sent?: boolean
      cursor?: string
      limit?: number
    } = {}
  ): Promise<{
    items: Notification[]
    hasPending: boolean
    nextCursor: string | null
  }> {
    const query = new URLSearchParams()
    if (options.history === true) query.set('history', '1')
    if (options.sent === true) query.set('sent', '1')
    if (options.cursor != null) query.set('cursor', options.cursor)
    if (options.limit != null) query.set('limit', String(options.limit))
    return await this.request(
      'GET',
      `/me/notifications?${query.toString()}`,
      asNotificationPage
    )
  }

  async notification(id: string): Promise<Notification> {
    return await this.request(
      'GET',
      `/me/notifications/${encodeURIComponent(id)}`,
      asNotification
    )
  }

  async viewNotification(id: string): Promise<void> {
    await this.request(
      'PUT',
      `/me/notifications/${encodeURIComponent(id)}/viewed`,
      asUnknownOk,
      {}
    )
  }

  /** Takes a reminder out of Pending and into History. */
  async dismissNotification(id: string): Promise<void> {
    await this.request(
      'PUT',
      `/me/notifications/${encodeURIComponent(id)}/dismissed`,
      asUnknownOk,
      {}
    )
  }

  /**
   * The games this phone keeps to score with no signal: at most three, as the
   * server chooses them, each with its schedule row. `held` names the games
   * the phone keeps now, so one under way stays kept.
   */
  async offlineScoring(held: string[] = []): Promise<{
    games: Array<{
      id: string
      startAt: string
      homeTeamId: string
      awayTeamId: string
      started: boolean
      schedule: DivisionGame | null
    }>
    nextBoundary: string | null
    digest: string
  }> {
    const query =
      held.length === 0
        ? ''
        : `?held=${held.map(id => encodeURIComponent(id)).join(',')}`
    return await this.request(
      'GET',
      `/me/offline-scoring${query}`,
      asObject({
        games: asArray(
          asObject({
            id: asString,
            startAt: asString,
            homeTeamId: asString,
            awayTeamId: asString,
            started: asBoolean,
            schedule: asNullable(asDivisionGame)
          })
        ),
        nextBoundary: asNullable(asString),
        digest: asString
      })
    )
  }

  /**
   * Whether anything waits in Notifications. It never changes the client's
   * `offline` (`keepsOffline`): the bell is one small read, and a slow
   * answer to it says nothing about the rest of the app's requests.
   */
  async hasNotifications(): Promise<boolean> {
    return (
      await this.request(
        'GET',
        '/me/notifications/summary',
        asObject({ hasPending: asBoolean }),
        undefined,
        { keepsOffline: true }
      )
    ).hasPending
  }

  async pictures(): Promise<AvailablePicture[]> {
    const answer = await this.request(
      'GET',
      '/pictures',
      asObject({
        version: asNumber,
        entries: asArray(
          asObject({
            id: asString,
            label: asString,
            kind: asLiteral('photo', 'creation'),
            prefix: asString,
            sha256: asString,
            width: asNumber,
            height: asNumber,
            url: asString
          })
        )
      })
    )
    return answer.entries
  }

  async chooseCatalogPicture(catalogId: string): Promise<void> {
    await this.request('PUT', '/me/account/catalog-picture', asUnknownOk, {
      catalogId
    })
  }

  async onboarding(): Promise<{
    displayName: string
    onboarding: Onboarding
  }> {
    return await this.request(
      'GET',
      '/me/onboarding',
      asObject({
        displayName: asString,
        onboarding: asOnboarding
      })
    )
  }

  async saveOnboardingName(displayName: string): Promise<{
    displayName: string
    onboarding: Onboarding
  }> {
    return await this.request(
      'PUT',
      '/me/onboarding/name',
      asObject({
        displayName: asString,
        onboarding: asOnboarding
      }),
      { displayName }
    )
  }

  async finishOnboarding(picture: {
    catalogId?: string
    image?: AccountPicture
    initials?: boolean
  }): Promise<void> {
    await this.request('PUT', '/me/onboarding/photo', asUnknownOk, picture)
  }

  async citySuggestions(
    query: string,
    session: string
  ): Promise<{
    suggestions: Array<{ id: string; primary: string; secondary: string }>
    provider: 'google' | 'geonames'
    attribution: string
  }> {
    return await this.request(
      'GET',
      `/locations?query=${encodeURIComponent(query)}&session=${encodeURIComponent(session)}`,
      asObject({
        suggestions: asArray(
          asObject({ id: asString, primary: asString, secondary: asString })
        ),
        provider: asLiteral('google', 'geonames'),
        attribution: asString
      })
    )
  }

  async location(id: string, session: string): Promise<Locality> {
    const answer = await this.request(
      'GET',
      `/locations/${encodeURIComponent(id)}?session=${encodeURIComponent(session)}`,
      asObject({ place: asLocality })
    )
    return answer.place
  }

  async eventPlaces(
    query: string,
    kind: EventPlaceKind
  ): Promise<EventPlace[]> {
    return (await this.eventPlaceSuggestions(query, kind)).places
  }

  async eventPlaceSuggestions(
    query: string,
    kind: EventPlaceKind
  ): Promise<ReturnType<typeof asEventPlaces>> {
    return await this.request(
      'GET',
      `/locations?kind=${kind}&query=${encodeURIComponent(query)}`,
      asEventPlaces
    )
  }

  /**
   * Venues for the Field Manager: a search or a list near a point, with some
   * leagues' own venues first (alone, without a search). See `GET /venues`.
   */
  async venues(
    options: {
      query?: string
      near?: { latitude: number; longitude: number }
      leagueIds?: string[]
    } = {}
  ): Promise<VenueSummary[]> {
    const params = new URLSearchParams()
    if (options.query != null && options.query.trim() !== '')
      params.set('query', options.query.trim())
    if (options.near != null)
      params.set('near', `${options.near.latitude},${options.near.longitude}`)
    for (const id of options.leagueIds ?? []) params.append('league', id)
    const search = params.toString()
    return (
      await this.request(
        'GET',
        `/venues${search === '' ? '' : `?${search}`}`,
        asObject({ items: asArray(asVenueSummary) })
      )
    ).items
  }

  /**
   * Prepare the league calendar, place practices on this device, then save
   * the proposed times. The session hears each step, answers a time limit
   * and aborts the build, as for a game build.
   */
  async buildPracticePreview(
    leagueId: string,
    divisionIds: string[],
    session: BuildSession = {}
  ): Promise<PracticePreview> {
    const { onProgress, signal } = session
    const checkAbort = (): void => {
      if (signal?.aborted === true)
        throw new EngineFailureError('canceled', 'The build was canceled')
    }
    checkAbort()
    onProgress?.({ kind: 'phase-start', phase: 'preparing' })
    let started = Date.now()
    const prepared = await this.request(
      'POST',
      '/leagues/' +
        encodeURIComponent(leagueId) +
        '/practice-previews/preparations',
      asPracticePreparation,
      { divisionIds, supportsRunInput: true }
    )
    const path = '/practice-previews/' + encodeURIComponent(prepared.id)
    let sent = false
    try {
      onProgress?.({
        kind: 'phase',
        phase: 'preparing',
        ms: Date.now() - started
      })
      checkAbort()
      const { buildDevicePractices } =
        await import('./practiceScheduler/device')
      onProgress?.({ kind: 'phase-start', phase: 'practices' })
      started = Date.now()
      const result = await buildDevicePractices(prepared.input, session)
      checkAbort()
      onProgress?.({
        kind: 'phase',
        phase: 'practices',
        ms: Date.now() - started
      })
      onProgress?.({ kind: 'phase-start', phase: 'upload' })
      started = Date.now()
      sent = true
      const preview = await this.request(
        'PUT',
        path + '/result',
        asPracticePreview,
        result
      )
      onProgress?.({ kind: 'phase', phase: 'upload', ms: Date.now() - started })
      return preview
    } catch (error) {
      try {
        await this.request('DELETE', path + '/preparation', asUnknown)
      } catch (discard) {
        // A response may be lost after the preview has already been stored.
        if (
          sent &&
          discard instanceof HttpError &&
          discard.code === 'conflict'
        ) {
          const saved = await this.practicePreview(prepared.id)
          if (saved.status === 'open' || saved.status === 'published')
            return saved
        }
      }
      checkAbort()
      throw error
    }
  }

  async practicePreview(id: string): Promise<PracticePreview> {
    return await this.request(
      'GET',
      '/practice-previews/' + encodeURIComponent(id),
      asPracticePreview
    )
  }

  async publishPracticePreview(id: string): Promise<PracticePreview> {
    return await this.request(
      'POST',
      '/practice-previews/' + encodeURIComponent(id) + '/publications',
      asPracticePreview
    )
  }

  async discardPracticePreview(id: string): Promise<void> {
    await this.request(
      'DELETE',
      '/practice-previews/' + encodeURIComponent(id),
      asUnknown
    )
  }

  /** Count or apply a clearing over the same selected divisions and date range. */
  async clearSchedule(
    leagueId: string,
    selection: ClearSelection,
    reviewToken?: string
  ): Promise<ClearReview> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/schedule-clearings${reviewToken === undefined ? '?dryRun=1' : ''}`,
      asObject({
        games: asObject({ cleared: asNumber, kept: asNumber }),
        practices: asObject({ deleted: asNumber }),
        pendingRequests: asNumber,
        // Absent from a server that does not count them yet.
        interleagueLeft: asOptional(
          asObject({ games: asNumber, leagueNames: asArray(asString) }),
          () => ({ games: 0, leagueNames: [] })
        ),
        reviewToken: asString
      }),
      { ...selection, reviewToken }
    )
  }

  /**
   * Release pending game approvals and send the selected divisions' current
   * team summaries, those of the leagues scheduled with it (`runLeagueIds`)
   * included.
   */
  async sendSchedules(
    leagueId: string,
    divisionIds: string[],
    options: { runLeagueIds?: string[] } = {}
  ): Promise<{ teams: number; released: number }> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/schedule-sends`,
      asObject({ teams: asNumber, released: asNumber }),
      { divisionIds, ...options }
    )
  }

  /**
   * The league's Auto-Scheduler setup: its divisions, fields and choices.
   * With `seasonId`, only that season's divisions.
   */
  async scheduleSetup(
    leagueId: string,
    options: { seasonId?: string } = {}
  ): Promise<ScheduleSetup> {
    const { seasonId } = options
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(leagueId)}/schedule-setup${seasonId === undefined ? '' : `?seasonId=${encodeURIComponent(seasonId)}`}`,
      asScheduleSetup
    )
  }

  /**
   * Builds a preview on this device: the server prepares the run, this
   * platform's engine builds it, and the result is stored. The session
   * hears each step with its time and the engine's progress, answers each
   * time limit, and aborts the build, which discards the preparation and
   * rejects with the `canceled` failure, until the result is stored. A
   * build the engine cannot make, or a device that cannot run it, discards
   * the preparation and throws its typed failure (`EngineFailureError`),
   * and nothing is sent; so does any other error from the engine or the
   * upload. Once a result has been sent, the server may have stored it
   * though its answer was lost: when the discard is refused because the
   * preview is built, that preview is opened instead, since it was kept,
   * unless the server discarded it (a recalculation that placed nothing).
   * Cancel during a wait between uploads discards at once.
   */
  async buildSchedulePreview(
    leagueId: string,
    request: PreviewRequest,
    session: BuildSession = {},
    /**
     * The waits before each retry while the device is offline or the server
     * fails, about a minute and a half in all.
     */
    retryDelaysMs: readonly number[] = [2000, 4000, 8000, 16000, 30000, 30000]
  ): Promise<SchedulePreview> {
    const { onProgress, signal } = session
    // This platform's engine: the web's worker, the phones' native module.
    const engine = await import('./scheduler/engine')
    // Read afresh at each step: the admin cancels while the build runs.
    const aborted = (): boolean => signal?.aborted === true
    const canceled = (): Error =>
      new engine.EngineFailureError('canceled', engine.CANCELED.message)
    if (aborted()) throw canceled()
    onProgress?.({ kind: 'phase-start', phase: 'preparing' })
    let started = Date.now()
    const prepared = await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/schedule-previews/preparations`,
      asPreparedPreview,
      // This app builds from the current input: no exhibition games.
      { ...request, supportsRunInput: true }
    )
    onProgress?.({
      kind: 'phase',
      phase: 'preparing',
      ms: Date.now() - started
    })
    // Whether a result has been sent, which the server may have stored.
    let sent = false
    // A canceled or failed build leaves nothing behind on the server.
    const discard = async (
      failure: unknown = canceled()
    ): Promise<SchedulePreview> => {
      try {
        await this.cancelSchedulePreparation(prepared.id)
      } catch (error) {
        // The result arrived though its answer did not, so the server kept
        // the preview: open it rather than call it discarded. A preview the
        // server discarded itself, as a recalculation that placed nothing
        // again, is not opened: the build's own failure says why.
        if (sent && error instanceof HttpError && error.code === 'conflict') {
          const kept = await this.schedulePreview(prepared.id)
          if (kept.status === 'open' || kept.status === 'published') return kept
        }
        // The discard's own failure is not the build's.
      }
      throw failure
    }
    if (aborted()) return await discard()
    let built: Awaited<ReturnType<typeof engine.buildSchedule>>
    try {
      built = await engine.buildSchedule(
        { input: prepared.input, limitMs: prepared.solverLimitMs },
        { onProgress, onLimit: session.onLimit, signal }
      )
    } catch (error) {
      return await discard(error)
    }
    if (aborted() || (built.kind === 'failure' && built.failure === 'canceled'))
      return await discard()
    if (built.kind === 'failure')
      return await discard(
        new engine.EngineFailureError(built.failure, built.message)
      )
    // The options are stored as built, summaries and all.
    const result = engine.engineResult(built)
    // A build can take minutes, so while the device is offline or the
    // server fails (a deploy, a proxy, a fault) the same result is sent
    // again, which the server accepts once. A refusal of the result itself
    // is final.
    onProgress?.({ kind: 'phase-start', phase: 'upload' })
    started = Date.now()
    for (let attempt = 0; ; attempt++) {
      if (aborted()) return await discard()
      try {
        sent = true
        const preview = await this.request(
          'PUT',
          `/schedule-previews/${encodeURIComponent(prepared.id)}/result`,
          asSchedulePreview,
          result
        )
        onProgress?.({
          kind: 'phase',
          phase: 'upload',
          ms: Date.now() - started
        })
        return preview
      } catch (error) {
        const wait = retryDelaysMs[attempt]
        if (
          wait == null ||
          !(error instanceof HttpError) ||
          !['offline', 'unavailable', 'internal'].includes(error.code)
        )
          return await discard(error)
        // Cancel during the wait discards at once.
        await new Promise<void>(resolve => {
          const done = (): void => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, wait)
          signal?.addEventListener('abort', done)
          if (aborted()) done()
        })
      }
    }
  }

  /**
   * Discards a preview's preparation while its build has not been stored,
   * as when the admin cancels it.
   */
  async cancelSchedulePreparation(previewId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/schedule-previews/${encodeURIComponent(previewId)}/preparation`,
      asUnknown
    )
  }

  /** The league's most recent open or published preview, or null. */
  async latestSchedulePreview(leagueId: string): Promise<LatestPreview | null> {
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(leagueId)}/schedule-previews/latest`,
      asLatestPreview
    )
  }

  async schedulePreview(previewId: string): Promise<SchedulePreview> {
    return await this.request(
      'GET',
      `/schedule-previews/${encodeURIComponent(previewId)}`,
      asSchedulePreview
    )
  }

  /** Rejects and adds games of one option of a preview. */
  async editSchedulePreview(
    previewId: string,
    edits: {
      option: number
      rejectedGameKeys?: string[]
      addedGames?: AddedGame[]
    }
  ): Promise<SchedulePreview> {
    return await this.request(
      'PUT',
      `/schedule-previews/${encodeURIComponent(previewId)}`,
      asSchedulePreview,
      { ...edits, supportsScheduleSend: true }
    )
  }

  async publishSchedulePreview(
    previewId: string,
    option: number
  ): Promise<Publication> {
    return await this.request(
      'POST',
      `/schedule-previews/${encodeURIComponent(previewId)}/publications`,
      asPublication,
      { option, supportsScheduleSend: true }
    )
  }

  /** The published games of one of the league's seasons that need rescheduling. */
  async gamesToReschedule(
    leagueId: string,
    seasonId: string
  ): Promise<GameToReschedule[]> {
    return (
      await this.request(
        'GET',
        `/leagues/${encodeURIComponent(leagueId)}/games-to-reschedule?seasonId=${encodeURIComponent(seasonId)}`,
        asObject({ items: asArray(asGameToReschedule) })
      )
    ).items
  }

  /** Chooses the divisions and fields of the league's next schedule. */
  /**
   * Chooses a run's divisions and fields. The fields added from other venues
   * stay listed, chosen or not: with `removedFieldIds`, `addedFieldIds`
   * adds to that list and `removedFieldIds` takes off it; without, the
   * list is replaced by `addedFieldIds`.
   */
  async saveScheduleSetup(
    leagueId: string,
    choice: ScheduleSetupChoice
  ): Promise<ScheduleSetup> {
    return await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(leagueId)}/schedule-setup`,
      asScheduleSetup,
      choice
    )
  }

  /**
   * Saves what the league's next schedule takes in beside its own season.
   * `seasonId` is the one its setup was read for: the server keeps what that
   * read did not show.
   */
  async saveCrossSchedule(
    leagueId: string,
    crossSchedule: CrossSchedule,
    seasonId?: string
  ): Promise<CrossSchedule> {
    return (
      await this.request(
        'PUT',
        `/leagues/${encodeURIComponent(leagueId)}/schedule-setup`,
        asObject({ crossSchedule: asCrossSchedule }),
        { crossSchedule, ...(seasonId !== undefined && { seasonId }) }
      )
    ).crossSchedule
  }

  /**
   * Turns a venue's fields on and off for the league's scheduling, on a
   * venue the league does not own: the change alone, every other field of
   * the venue left as the league has it. Answers the league's use of the
   * venue.
   */
  async saveVenueUse(
    leagueId: string,
    venueId: string,
    change: { addedFieldIds: string[]; removedFieldIds: string[] }
  ): Promise<VenueUse> {
    return await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(leagueId)}/venues/${encodeURIComponent(venueId)}/use`,
      asVenueUse,
      change
    )
  }

  /** Registers a Google place, unclaimed, and uses its field for a league. */
  async usePlace(leagueId: string, placeId: string): Promise<PlaceUse> {
    return await this.request(
      'PUT',
      `/leagues/${encodeURIComponent(leagueId)}/places/${encodeURIComponent(placeId)}/use`,
      asPlaceUse
    )
  }

  async leagueFieldHours(
    leagueId: string,
    fieldId: string
  ): Promise<LeagueFieldWindows> {
    return await this.request(
      'GET',
      leagueHoursPath(leagueId, fieldId),
      leagueHoursResponse
    )
  }

  /**
   * Saves a league's times for a field. `usesFieldTimes` is what the page read
   * from `copyLeagueFieldHours`: when the league's keeping of the field's times has
   * changed since, the save is refused with a conflict (409) and stores
   * nothing, so the page reloads before it saves again.
   */
  async saveLeagueFieldHours(
    leagueId: string,
    fieldId: string,
    changes: Omit<LeagueFieldWindows, 'fieldId'> & { usesFieldTimes?: boolean }
  ): Promise<LeagueFieldWindows> {
    return await this.request(
      'PUT',
      leagueHoursPath(leagueId, fieldId),
      leagueHoursResponse,
      changes
    )
  }

  /**
   * A league's times for a field as one of its admins opens them, storing the
   * league's frozen copy of the owners' times first when the league does not
   * keep the field's times and has none.
   */
  async copyLeagueFieldHours(
    leagueId: string,
    fieldId: string
  ): Promise<LeagueFieldHoursCopy> {
    return await this.request(
      'POST',
      leagueHoursPath(leagueId, fieldId),
      leagueHoursCopyResponse
    )
  }

  async practiceSettings(
    divisionId: string
  ): Promise<PracticeSettings & { selectedFields: SetupField[] }> {
    return await this.request(
      'GET',
      `/divisions/${encodeURIComponent(divisionId)}/practice-settings`,
      raw => ({
        ...asPracticeSettings(raw),
        ...asObject({ selectedFields: asArray(asSetupField) })(raw)
      })
    )
  }

  /**
   * Saves a division's practice settings whole. With `addedFieldIds`, the
   * fields the screen added since its last answer, which join the league's
   * list, another venue's field the league no longer lists and the screen
   * did not add is left out as stale, and the answer is what was saved.
   */
  async savePracticeSettings(
    divisionId: string,
    settings: PracticeSettings,
    addedFieldIds?: string[]
  ): Promise<PracticeSettings> {
    return await this.request(
      'PUT',
      `/divisions/${encodeURIComponent(divisionId)}/practice-settings`,
      asPracticeSettings,
      addedFieldIds == null ? settings : { ...settings, addedFieldIds }
    )
  }

  /** What a division's schedule is built from, as it is stored. */
  async scheduleSettings(
    divisionId: string
  ): Promise<DivisionScheduleSettings> {
    return await this.request(
      'GET',
      `/divisions/${encodeURIComponent(divisionId)}/schedule-settings`,
      asDivisionScheduleSettings
    )
  }

  async saveScheduleSettings(
    divisionId: string,
    settings: ScheduleSettings
  ): Promise<DivisionScheduleSettings> {
    return await this.request(
      'PUT',
      `/divisions/${encodeURIComponent(divisionId)}/schedule-settings`,
      asDivisionScheduleSettings,
      settings
    )
  }

  /** Flags a team in a division as an exhibition team, or not. */
  async setExhibitionTeam(
    divisionId: string,
    teamId: string,
    exhibition: boolean
  ): Promise<void> {
    await this.request(
      'PUT',
      `/divisions/${encodeURIComponent(divisionId)}/memberships/${encodeURIComponent(teamId)}`,
      asObject({ exhibition: asBoolean }),
      { exhibition }
    )
  }

  /** The venue for a Google place: the registry's, or the place itself. */
  async venueForPlace(placeId: string): Promise<VenueDetail> {
    const [venue] = (
      await this.request(
        'GET',
        `/venues?place=${encodeURIComponent(placeId)}`,
        asObject({ items: asArray(asVenueDetail) })
      )
    ).items
    if (venue == null) throw new HttpError('notFound', 'Not found')
    return venue
  }

  async venue(venueId: string): Promise<VenueDetail> {
    return await this.request(
      'GET',
      `/venues/${encodeURIComponent(venueId)}`,
      asVenueDetail
    )
  }

  /** Adds a Google place to the registry and claims it for a league. */
  async claimPlace(placeId: string, leagueId: string): Promise<VenueDetail> {
    return await this.request('POST', '/venues', asVenueDetail, {
      placeId,
      leagueId
    })
  }

  /** Claims a venue, or asks to co-own it when it is claimed. */
  async claimVenue(venueId: string, leagueId: string): Promise<VenueDetail> {
    return await this.request(
      'POST',
      `/venues/${encodeURIComponent(venueId)}/claims`,
      asVenueDetail,
      { leagueId }
    )
  }

  async decideVenueClaim(
    venueId: string,
    claimId: string,
    decision: 'approve' | 'reject'
  ): Promise<VenueDetail> {
    return await this.request(
      'POST',
      `/venues/${encodeURIComponent(venueId)}/claims/${encodeURIComponent(claimId)}/decisions`,
      asVenueDetail,
      { decision }
    )
  }

  /** Leaves, withdraws or removes a claim. */
  async endVenueClaim(venueId: string, claimId: string): Promise<VenueDetail> {
    return await this.request(
      'DELETE',
      `/venues/${encodeURIComponent(venueId)}/claims/${encodeURIComponent(claimId)}`,
      asVenueDetail
    )
  }

  async updateVenue(
    venueId: string,
    changes: Record<string, unknown>
  ): Promise<VenueDetail> {
    return await this.request(
      'PUT',
      `/venues/${encodeURIComponent(venueId)}`,
      asVenueDetail,
      changes
    )
  }

  async createField(
    venueId: string,
    field: Record<string, unknown>
  ): Promise<VenueDetail> {
    return await this.request(
      'POST',
      `/venues/${encodeURIComponent(venueId)}/fields`,
      asVenueDetail,
      field
    )
  }

  async updateField(
    venueId: string,
    fieldId: string,
    changes: Record<string, unknown>
  ): Promise<VenueDetail> {
    return await this.request(
      'PUT',
      `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}`,
      asVenueDetail,
      changes
    )
  }

  async deleteField(venueId: string, fieldId: string): Promise<VenueDetail> {
    return await this.request(
      'DELETE',
      `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}`,
      asVenueDetail
    )
  }

  /**
   * Every league's times for a field, to anyone signed in. A league's own
   * screen names its league, which the answer then gives as `asked`.
   */
  async leagueTimes(
    venueId: string,
    fieldId: string,
    leagueId?: string
  ): Promise<LeagueTimes> {
    return await this.request(
      'GET',
      `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}/league-times${leagueId == null ? '' : `?leagueId=${encodeURIComponent(leagueId)}`}`,
      asLeagueTimes
    )
  }

  /** The divisions this person can see, which is what home leads with. */
  async divisions(options?: ReadOptions): Promise<DivisionSummary[]> {
    return await this.request(
      'GET',
      '/divisions',
      asArray(asDivisionSummary),
      undefined,
      readOptions(options)
    )
  }

  /** A page of a league's seasons, newest-ending first, each with its divisions. */
  async seasons(
    leagueId: string,
    page: SeasonPaging = {}
  ): Promise<SeasonPage> {
    return await this.request('GET', seasonsPath(leagueId, page), asSeasonPage)
  }

  /**
   * Every division of the league, in a season or in none, with its season:
   * one read of the divisions alone, for Add existing division's list.
   */
  async leagueDivisions(leagueId: string): Promise<PublicGroup[]> {
    return await this.request(
      'GET',
      `/divisions?${new URLSearchParams({ view: 'public', league: leagueId }).toString()}`,
      asArray(asPublicGroup)
    )
  }

  async season(id: string, options?: ReadOptions): Promise<SeasonDetail> {
    return await this.request(
      'GET',
      seasonPath(id),
      asSeasonDetail,
      undefined,
      readOptions(options)
    )
  }

  async createSeason(body: CreateSeason): Promise<SeasonDetail> {
    return await this.request('POST', '/seasons', asSeasonDetail, body)
  }

  /** Its name, or its dates, which reach every division that takes them. */
  async updateSeason(id: string, fields: UpdateSeason): Promise<SeasonDetail> {
    return await this.request(
      'PUT',
      `/seasons/${encodeURIComponent(id)}`,
      asSeasonDetail,
      fields
    )
  }

  /** Refused while the season has any division. */
  async deleteSeason(id: string): Promise<void> {
    await this.request(
      'DELETE',
      `/seasons/${encodeURIComponent(id)}`,
      asUnknownOk
    )
  }

  /**
   * Copies each division of `fromSeasonId`, another season of the league, into
   * this one: its settings, not its teams, games or dates. Sent again with the
   * same `idempotencyKey`, a copy that was made answers and is not made twice.
   */
  async copySeasonDivisions(
    id: string,
    fromSeasonId: string,
    idempotencyKey: string
  ): Promise<SeasonDetail> {
    return await this.request(
      'POST',
      `/seasons/${encodeURIComponent(id)}/copy-divisions`,
      asSeasonDetail,
      { fromSeasonId, idempotencyKey }
    )
  }

  /** A page of the season's players by name, for its league's administrators. */
  async seasonPlayers(
    id: string,
    ask: {
      q?: string
      cursor?: string
      limit?: number
      /** Only those this assessment may add from the season. */
      forAssessment?: string
      /** Only those this draft may add from the season. */
      forDraft?: string
      signal?: AbortSignal
    } = {}
  ): Promise<SeasonPlayerPage> {
    const params = new URLSearchParams()
    if (ask.q != null && ask.q !== '') params.set('q', ask.q)
    if (ask.cursor != null) params.set('cursor', ask.cursor)
    if (ask.limit != null) params.set('limit', String(ask.limit))
    if (ask.forAssessment != null)
      params.set('forAssessment', ask.forAssessment)
    if (ask.forDraft != null) params.set('forDraft', ask.forDraft)
    const query = params.toString()
    return await this.request(
      'GET',
      `/seasons/${encodeURIComponent(id)}/players${query === '' ? '' : `?${query}`}`,
      asSeasonPlayerPage,
      undefined,
      ask.signal == null ? {} : { signal: ask.signal }
    )
  }

  /** Puts somebody in the season, on a team or not; again does nothing. */
  async addSeasonPlayer(id: string, userId: string): Promise<SeasonPlayer> {
    return await this.request(
      'POST',
      `/seasons/${encodeURIComponent(id)}/players`,
      asSeasonPlayer,
      { userId }
    )
  }

  /**
   * Makes a player of this name in the season, or puts the one chosen among
   * the league's players of that name in it: a 409 with `details.matches`
   * (`SeasonPlayerMatch`) asks for that choice first. Sent again with its
   * operation id, it answers the player it made.
   */
  async createSeasonPlayer(
    id: string,
    player: CreateSeasonPlayer
  ): Promise<SeasonPlayer> {
    return await this.request(
      'POST',
      `/seasons/${encodeURIComponent(id)}/players`,
      asSeasonPlayer,
      player
    )
  }

  /**
   * Adds and removes many at once: all of them, or none when it is refused.
   * The same changes sent again with the same `key` are answered as they
   * first were.
   */
  async saveSeasonPlayers(
    id: string,
    changes: SeasonPlayerChanges,
    key?: string
  ): Promise<SeasonPlayersSaved> {
    return await this.request(
      'PATCH',
      `/seasons/${encodeURIComponent(id)}/players`,
      asSeasonPlayersSaved,
      changes,
      key == null ? {} : { headers: { [IDEMPOTENCY_HEADER]: key } }
    )
  }

  /** Refused for somebody in the season only by playing on one of its teams. */
  async removeSeasonPlayer(id: string, userId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/seasons/${encodeURIComponent(id)}/players/${encodeURIComponent(userId)}`,
      asUnknownOk
    )
  }

  /**
   * The league's people who are not in the season, by name, a page at a time
   * (`GET /users?forSeason=`). A page of a search may hold nobody and still
   * have a `nextCursor`.
   */
  async seasonCandidates(
    id: string,
    ask: {
      q?: string
      after?: string
      limit?: number
      signal?: AbortSignal
    } = {}
  ): Promise<SeasonCandidatePage> {
    const params = new URLSearchParams({ forSeason: id })
    if (ask.q != null && ask.q !== '') params.set('q', ask.q)
    if (ask.after != null) params.set('after', ask.after)
    if (ask.limit != null) params.set('limit', String(ask.limit))
    return await this.request(
      'GET',
      `/users?${params.toString()}`,
      asSeasonCandidatePage,
      undefined,
      ask.signal == null ? {} : { signal: ask.signal }
    )
  }

  /** Orders the season's divisions: every one of them, once, first to last. */
  async sortSeasonDivisions(
    id: string,
    divisionIds: string[]
  ): Promise<SeasonDetail> {
    return await this.request(
      'PUT',
      `/seasons/${encodeURIComponent(id)}/division-order`,
      asSeasonDetail,
      { divisionIds }
    )
  }

  /**
   * Every game this person can see, across all their divisions, in one request.
   * `externalIds` narrows it to the games another service knows by those ids.
   * `when` asks the server for past or upcoming rather than the whole list.
   */
  async games(
    options: {
      externalIds?: string[]
      when?: 'past' | 'upcoming' | 'all'
    } = {}
  ): Promise<DivisionGame[]> {
    const params: string[] = []
    if (options.when != null && options.when !== 'all') {
      params.push(`when=${options.when}`)
    }
    for (const id of options.externalIds ?? []) {
      params.push(`externalId=${encodeURIComponent(id)}`)
    }
    const query = params.length === 0 ? '' : `?${params.join('&')}`
    return await this.request('GET', `/events${query}`, asArray(asDivisionGame))
  }

  async videoGames(options: VideoCollectionOptions = {}): Promise<VideoGame[]> {
    return await this.request(
      'GET',
      `/events?${videoCollectionQuery(options)}`,
      asArray(asVideoGame)
    )
  }

  async videoTeams(
    options: VideoCollectionOptions = {}
  ): Promise<TeamSummary[]> {
    return await this.request(
      'GET',
      `/teams?${videoCollectionQuery(options)}`,
      asArray(asTeamSummary)
    )
  }

  async videoPlayers(
    options: VideoCollectionOptions = {}
  ): Promise<UserMatch[]> {
    return await this.request(
      'GET',
      `/users?${videoCollectionQuery(options)}`,
      asArray(asUserMatch)
    )
  }

  /** `games`, a page at a time. */
  async gamesPage(query: GamesPageQuery = {}): Promise<Page<DivisionGame>> {
    return await this.request(
      'GET',
      `/events?${gamesPageParams(query)}`,
      asPage(asDivisionGame)
    )
  }

  /**
   * The people another service knows by these ids, as far as this person may
   * see them. A merged row answers as whoever it was merged into.
   */
  async users(options: {
    externalIds: string[]
    system?: string
  }): Promise<UserMatch[]> {
    const params = options.externalIds.map(
      id => `externalId=${encodeURIComponent(id)}`
    )
    if (options.system != null)
      params.push(`system=${encodeURIComponent(options.system)}`)
    const query = params.join('&')
    return await this.request('GET', `/users?${query}`, asArray(asUserMatch))
  }

  /** The players the signed-in person is a guardian of, by short name. */
  async guardedPlayers(): Promise<UserMatch[]> {
    return await this.request(
      'GET',
      '/users?guardedBy=me',
      asArray(asUserMatch)
    )
  }

  async divisionGames(divisionId: string): Promise<DivisionGame[]> {
    return await this.request(
      'GET',
      `/events?division=${encodeURIComponent(divisionId)}`,
      asArray(asDivisionGame)
    )
  }

  /** `divisionGames`, a page at a time. */
  async divisionGamesPage(
    divisionId: string,
    query: GamesPageQuery = {}
  ): Promise<Page<DivisionGame>> {
    return await this.request(
      'GET',
      `/events?division=${encodeURIComponent(divisionId)}&${gamesPageParams(query)}`,
      asPage(asDivisionGame)
    )
  }

  /**
   * Who the cookie says you are, or null.
   *
   * The session is in an `HttpOnly` cookie the app cannot read, so asking the
   * server is the only way to know whether somebody is signed in. Without
   * this a reload showed the sign-in screen with a live session sitting in
   * the jar, and every link landed there instead of where it pointed.
   */
  async whoAmI(): Promise<SessionUser | null> {
    try {
      return await this.request('GET', '/auth/me', asSessionUser)
    } catch (error: unknown) {
      // Not knowing is not the same answer as nobody: no signal, a server
      // restarting (5xx), too many requests or an answer that cannot be read
      // all throw, and a phone keeps the session it has. Only the server's
      // 401 says the session is over.
      if (error instanceof HttpError && error.code === 'unauthorized')
        return null
      throw error
    }
  }

  /** The newest played game anywhere this person can see, or null. */
  async recentGame(): Promise<DivisionGame | null> {
    const games = await this.request(
      'GET',
      '/events?played=1&limit=1',
      asArray(asDivisionGame)
    )
    return games[0] ?? null
  }

  async divisionTeams(divisionId: string): Promise<DivisionTeamSummary[]> {
    return await this.request(
      'GET',
      `/divisions/${encodeURIComponent(divisionId)}/teams`,
      asArray(asDivisionTeamSummary)
    )
  }

  async teamGames(teamId: string): Promise<GameSummary[]> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/games`,
      asArray(asGameSummary)
    )
  }

  /**
   * The games a team's or a division's public page shows, a page at a time, to
   * anybody signed in or not. `PublicGame` is another shape from the member
   * reads above.
   */
  async publicGamesPage(
    kind: 'team' | 'division',
    id: string,
    query: Omit<GamesPageQuery, 'around'> = {}
  ): Promise<Page<PublicGame>> {
    const groups = kind === 'team' ? 'teams' : 'divisions'
    return await this.request(
      'GET',
      `/${groups}/${encodeURIComponent(id)}/games?public=1&${gamesPageParams(query)}`,
      asPage(asPublicGame)
    )
  }

  /** `teamGames`, a page at a time. */
  async teamGamesPage(
    teamId: string,
    query: GamesPageQuery = {}
  ): Promise<Page<GameSummary>> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/games?${gamesPageParams(query)}`,
      asPage(asGameSummary)
    )
  }

  async eventInfo(eventId: string, teamId?: string): Promise<EventInfo> {
    return await this.request(
      'GET',
      eventInfoPath(eventId, teamId),
      asEventInfo
    )
  }

  async eventLocation(
    eventId: string
  ): Promise<ReturnType<typeof asEventLocation>> {
    return await this.request(
      'GET',
      `/events/${encodeURIComponent(eventId)}/location`,
      asEventLocation
    )
  }

  async createTeamEvent(body: TeamEventInput): Promise<{ id: string }> {
    return await this.request(
      'POST',
      '/events',
      asObject({ id: asString }),
      body
    )
  }

  async updateEventInfo(
    eventId: string,
    body: Record<string, unknown>
  ): Promise<EventInfo> {
    return await this.request(
      'PUT',
      `/events/${encodeURIComponent(eventId)}/info`,
      asEventInfo,
      body
    )
  }

  async saveRsvp(
    eventId: string,
    userId: string,
    response: Rsvp
  ): Promise<{ userId: string; response: Rsvp }> {
    return await this.request(
      'PUT',
      `/events/${encodeURIComponent(eventId)}/rsvps/${userId}`,
      asObject({ userId: asUserId, response: asRsvp }),
      { response }
    )
  }

  /**
   * The rules this device's unsent plays of the game were scored under
   * (`CachingClient`); a plain client keeps none.
   */
  async scoredRules(_gameId: string): Promise<GameRulesForGame | undefined> {
    return undefined
  }

  async game(gameId: string, options?: ReadOptions): Promise<GameDetail> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}`,
      asGameDetail,
      undefined,
      readOptions(options)
    )
  }

  /** The rules a game is played under, and whether its first pitch locked them. */
  async gameRules(gameId: string): Promise<GameRulesAnswer> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/rules`,
      asGameRulesAnswer
    )
  }

  /** The rules a team plays under by default; for its members and schedule admins. */
  async teamRules(teamId: string): Promise<TeamRulesAnswer> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/rules`,
      asTeamRulesAnswer
    )
  }

  /**
   * Answers whose home run limit applies, where the league leaves it to game
   * start. Answers the rules the game has: another scorer's answer, where
   * theirs came first.
   */
  async answerHomeRunRule(
    gameId: string,
    homeRuns: HomeRunAnswer
  ): Promise<GameRulesAnswer> {
    return await this.request(
      'PUT',
      `/games/${encodeURIComponent(gameId)}/rules/choices`,
      asGameRulesAnswer,
      { homeRuns }
    )
  }

  /** What this caller may do about a game's forfeit now, and what one would record. */
  async gameForfeit(gameId: string): Promise<GameForfeit> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/forfeit`,
      asGameForfeit
    )
  }

  /** Makes a game final as a forfeit by one team or both (`gameForfeit` says who may). */
  async forfeitGame(gameId: string, body: ForfeitBody): Promise<ForfeitAnswer> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/forfeit`,
      asForfeitAnswer,
      body
    )
  }

  /** Takes a game's forfeit back. */
  async undoForfeit(gameId: string): Promise<ForfeitAnswer> {
    return await this.request(
      'DELETE',
      `/games/${encodeURIComponent(gameId)}/forfeit`,
      asForfeitAnswer
    )
  }

  async highlights(videoId: string): Promise<HighlightsResponse> {
    return await this.request(
      'GET',
      `/videos/${encodeURIComponent(videoId)}/highlights`,
      asHighlightsResponse
    )
  }

  async tvHighlights(
    videoId: string,
    participant?: string
  ): Promise<TvHighlight[]> {
    return (
      await this.request(
        'GET',
        `/videos/${encodeURIComponent(videoId)}/highlights?personalized=1${participant === undefined ? '' : `&participant=${encodeURIComponent(participant)}`}`,
        asTvHighlights
      )
    ).highlights
  }

  /**
   * Where to play a video from, and for how long that answer is good.
   *
   * The app never builds a media URL itself: the server decides, because only
   * it knows whether the video is on its own disk, still in PeerTube's tree or
   * finished in the Space, and it checks membership while it is looking.
   */
  async playback(videoId: string): Promise<Playback> {
    return await this.request(
      'GET',
      `/videos/${encodeURIComponent(videoId)}/playback`,
      asPlayback
    )
  }

  /**
   * Where each position of a video falls on the server's clock. With
   * `afterMs`, only the points after that position: what a live player polls
   * for as the stream grows.
   */
  async wallTimeline(videoId: string, afterMs?: number): Promise<WallTimeline> {
    const query = afterMs == null ? '' : `?afterMs=${Math.floor(afterMs)}`
    return await this.request(
      'GET',
      `/videos/${encodeURIComponent(videoId)}/wall-timeline${query}`,
      asWallTimeline
    )
  }

  /**
   * A game's board at every moment from `fromMs` on (to `toMs`, when given),
   * with the step already in effect at `fromMs`.
   */
  async scoreboardTimeline(
    gameId: string,
    window: { fromMs?: number; toMs?: number } = {}
  ): Promise<BoardTimelineWindow> {
    return await this.request(
      'GET',
      statisticsPath(gameId, 'board', window),
      asBoardTimelineWindow
    )
  }

  /**
   * A game's line score from its events alone: every step, the one in effect
   * at an instant (`at`), or those in a window, with the one in effect at
   * `fromMs`.
   */
  async lineScore(
    gameId: string,
    query: { at?: number; fromMs?: number; toMs?: number } = {}
  ): Promise<LineScoreTimeline> {
    return await this.request(
      'GET',
      statisticsPath(gameId, 'line', query),
      asLineScoreTimeline
    )
  }

  /** What is live right now. Empty on the ordinary day, which is most of them. */
  async liveNow(): Promise<LiveNow[]> {
    return await this.request('GET', '/live', asArray(asLiveNow))
  }

  /** Every camera pointed at this game: mine whole, everybody else's named. */
  async liveStreams(gameId: string): Promise<GameLiveStreams> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/live-streams`,
      asGameLiveStreams
    )
  }

  /**
   * Another camera of my own on this game, up to the fourth. With a device,
   * the stream this device holds under this name, or a new one.
   */
  async addLiveStream(
    gameId: string,
    label?: string,
    device?: DeviceStreamOptions | CameraSourceOptions,
    options: { signal?: AbortSignal } = {}
  ): Promise<LiveStream> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/live-streams`,
      asLiveStream,
      { ...(label == null ? {} : { label }), ...(device ?? {}) },
      options
    )
  }

  /** Asks for one of my URLs again, key and all. Recorded in the audit log. */
  async revealLiveStream(
    gameId: string,
    streamId: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<LiveStream> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}/reveal`,
      asLiveStream,
      {},
      options
    )
  }

  /** A new key for one of my cameras. The old one stops working at once. */
  async rotateLiveStream(
    gameId: string,
    streamId: string
  ): Promise<LiveStream> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}/rotate`,
      asLiveStream,
      {}
    )
  }

  /**
   * Renames one of my cameras, or says this phone holds its recording
   * (`localRecording: 'recorded'`), which starts the upload reminder, or no
   * longer does (`'removed'`), which settles it. `localCopyFrom` says when a
   * take older than the phone's 30-day limit started counting them.
   */
  async updateLiveStream(
    gameId: string,
    streamId: string,
    change: {
      label?: string
      localRecording?: 'recorded' | 'removed'
      localCopyFrom?: string
    }
  ): Promise<LiveStream> {
    return await this.request(
      'PATCH',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}`,
      asLiveStream,
      change
    )
  }

  /**
   * Takes one of my cameras off this game altogether.
   *
   * Ending a camera stops it; this removes it. Somebody who added a fourth by
   * mistake wants the row gone and the slot back, not a row that says "ended"
   * for ever.
   */
  async removeLiveStream(
    gameId: string,
    streamId: string
  ): Promise<GameLiveStreams> {
    return await this.request(
      'DELETE',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}`,
      asGameLiveStreams
    )
  }

  /**
   * Stops one of my cameras, and takes it off the game if it never showed a
   * picture. The server decides, and `removed` says which.
   */
  async revokeLiveStream(
    gameId: string,
    streamId: string
  ): Promise<RevokedLiveStream> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}/revoke`,
      asRevokedLiveStream,
      {}
    )
  }

  /**
   * Deletes a recording, its files, and what the Space holds of it.
   *
   * For whoever runs the game, and for the person whose camera made it — a
   * stream started to check a URL leaves a recording of a car park, and the
   * person who made it should not need an administrator to remove it.
   */
  async deleteVideo(videoId: string): Promise<{ id: string }> {
    return await this.request(
      'DELETE',
      `/videos/${encodeURIComponent(videoId)}`,
      asDeletedVideo
    )
  }

  /** Whether I film this game, and if not whether I can ask to. */
  async streamAccess(gameId: string): Promise<StreamAccess> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/stream-access`,
      asStreamAccess
    )
  }

  /**
   * Deletes one of my ended cameras: its row leaves the list, and its video
   * and every upload of it go too.
   */
  async discardLiveStream(
    gameId: string,
    streamId: string
  ): Promise<GameLiveStreams> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}/discard`,
      asGameLiveStreams
    )
  }

  /** Ends a camera now: its key stops working and its video is closed. */
  async endLiveStream(gameId: string, streamId: string): Promise<LiveStream> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/live-streams/${encodeURIComponent(streamId)}/end`,
      asLiveStream,
      {}
    )
  }

  async boxScore(gameId: string, options?: ReadOptions): Promise<BoxScore> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/box-score`,
      asBoxScore,
      undefined,
      readOptions(options)
    )
  }

  /** A finished game's written recap, and where its plays are on video. */
  async gameRecap(gameId: string, options?: ReadOptions): Promise<GameRecap> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/recap`,
      asGameRecap,
      undefined,
      readOptions(options)
    )
  }

  /**
   * A team's default lineup: the starting lineup of the last game scored
   * here that began with a different one. All three fields are null for a
   * team with none.
   */
  async defaultLineup(
    teamId: string,
    options?: ReadOptions
  ): Promise<DefaultLineup> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/default-lineup`,
      asDefaultLineup,
      undefined,
      readOptions(options)
    )
  }

  /** Each side's lineups in a game: start, changes and current. */
  async gameLineups(
    gameId: string,
    options?: ReadOptions
  ): Promise<GameLineupsResponse> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/lineups`,
      asGameLineupsResponse,
      undefined,
      readOptions(options)
    )
  }

  /**
   * Saves one side's lineup in a game, as its coach, an assistant or a
   * scorekeeper sets it, and answers both sides' lineups as they now stand.
   */
  async saveLineups(
    gameId: string,
    body: SaveLineupsBody,
    options?: WriteOptions
  ): Promise<GameLineupsResponse> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/lineups`,
      asGameLineupsResponse,
      body,
      writeOptions(options)
    )
  }

  /**
   * Both sides' game plans in a game, each with the rules, division history and
   * same-day load its warnings are judged by; a side the caller may not save
   * the lineup of is null.
   */
  async gamePlans(
    gameId: string,
    options?: ReadOptions
  ): Promise<GamePlansResponse> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/plans`,
      asGamePlansResponse,
      undefined,
      readOptions(options)
    )
  }

  /**
   * One team's column for the inning in play (`PlanInning`). Refused before
   * the game's start time, once it is over, and for any inning but the one
   * in play; `planRefusal` reads why. `options.signal` aborts it.
   */
  async planInning(
    gameId: string,
    teamId: string,
    inning: number,
    options: { signal?: AbortSignal } = {}
  ): Promise<PlanInning> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/plans/${encodeURIComponent(teamId)}/innings/${inning}`,
      asPlanInning,
      undefined,
      options
    )
  }

  /**
   * Saves one team's game plan in a game, and answers that side's plan. With
   * no answer by the request deadline it gives up as `offline`: the plan it
   * sent may be stored all the same, and sent again it stores the same one.
   */
  async saveGamePlan(
    gameId: string,
    teamId: string,
    plan: GamePlan
  ): Promise<SidePlan> {
    return await this.request(
      'PUT',
      `/games/${encodeURIComponent(gameId)}/plans/${encodeURIComponent(teamId)}`,
      asSidePlan,
      plan,
      { deadline: true }
    )
  }

  /** Both sides' batters and their walk-up songs, for DJ Game. */
  async djGame(gameId: string): Promise<DjGame> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/dj`,
      asDjGame
    )
  }

  /** The caller's recent tags and globally popular active assignments. */
  async tagChoices(
    options: { includeUnused?: boolean } & ReadOptions = {}
  ): Promise<{
    recent: string[]
    popular: Array<{ tag: string; count: number }>
  }> {
    return await this.request(
      'GET',
      options.includeUnused === true ? '/tags?includeUnused=true' : '/tags',
      asObject({
        recent: asArray(asString),
        popular: asArray(asObject({ tag: asString, count: asNumber }))
      }),
      undefined,
      readOptions(options)
    )
  }

  /**
   * Swaps the game's home and away teams, for whoever may score it. A begun
   * game is reset first, once `read` names the plays digest and generation
   * its scorer confirmed losing; the answer names the at-bats and innings
   * the reset deleted. `read` is the sides the caller read: sent again, the
   * call changes nothing.
   */
  async swapGameSides(
    gameId: string,
    read: SwapSidesRead
  ): Promise<SwapSidesAnswer> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/swap-sides`,
      asSwapSidesAnswer,
      read
    )
  }

  /**
   * Where a game counts: its division, the home and the away team's division
   * for it, whether the caller may move it to the other one, and whether it
   * is still before the first pitch.
   */
  async gameDivision(gameId: string): Promise<GameDivision> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/division`,
      asGameDivision
    )
  }

  /**
   * Moves a game that has not started to its home or its away team's
   * division, and answers where it counts now.
   */
  async moveGameDivision(
    gameId: string,
    divisionId: string
  ): Promise<GameDivision> {
    return await this.request(
      'PUT',
      `/games/${encodeURIComponent(gameId)}/division`,
      asGameDivision,
      { divisionId }
    )
  }

  /**
   * Reopens a finished game to be scored again, for whoever may score it.
   * `confirmed` is what its scheduling answer said the reopen does and the
   * plays it holds: a game that no longer matches is refused. A game that is
   * not final is answered as it is, `reopened` false. Sent again with the
   * same key, the call answers what it did.
   */
  async reopenGame(
    gameId: string,
    confirmed: ReopenConfirmed,
    idempotencyKey?: string
  ): Promise<ReopenAnswer> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/reopen`,
      asReopenAnswer,
      confirmed,
      idempotencyKey == null
        ? undefined
        : { headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } }
    )
  }

  async saveEventTag(
    gameId: string,
    targetId: string,
    tag: string | null
  ): Promise<{ targetId: string; tag: string | null; revision: string }> {
    return await this.request(
      tag == null ? 'DELETE' : 'PUT',
      `/games/${encodeURIComponent(gameId)}/tags/${encodeURIComponent(targetId)}`,
      asObject({
        targetId: asString,
        tag: asNullable(asString),
        revision: asString
      }),
      tag == null ? undefined : { tag }
    )
  }

  /**
   * Where a replay step's spoken sentence is, as the step stood with `count`
   * actions, with the header that says who is asking, for a player that
   * fetches it itself. A browser's session is its cookie, which needs no
   * header.
   */
  narrationSource(
    gameId: string,
    step: NarrationStepRef
  ): { uri: string; headers: Record<string, string> } {
    return {
      uri: `${this.baseUrl}/games/${encodeURIComponent(gameId)}/narrations/${encodeURIComponent(step.key)}?count=${step.count}`,
      headers:
        this.token == null ? {} : { authorization: `Bearer ${this.token}` }
    }
  }

  /** A replay step's spoken sentence, as MP3 audio. */
  async narrationAudio(
    gameId: string,
    step: NarrationStepRef,
    signal?: AbortSignal
  ): Promise<Blob> {
    const response = await this.narrationResponse('GET', gameId, step, signal)
    return await response.blob()
  }

  /**
   * Resolves once a replay step's sentence is ready to be heard, without
   * downloading it, for a player that fetches the audio itself.
   */
  async narrationReady(
    gameId: string,
    step: NarrationStepRef,
    signal?: AbortSignal
  ): Promise<void> {
    await this.narrationResponse('HEAD', gameId, step, signal)
  }

  private async narrationResponse(
    method: 'GET' | 'HEAD',
    gameId: string,
    step: NarrationStepRef,
    signal?: AbortSignal
  ): Promise<Response> {
    const { uri, headers } = this.narrationSource(gameId, step)
    let response: Response
    try {
      response = await this.doFetch(uri, {
        method,
        headers: { ...headers, accept: 'audio/mpeg' },
        credentials: 'include',
        signal
      })
    } catch {
      throw new HttpError(
        'offline',
        'Cannot reach TeamStation. Check your connection and try again.'
      )
    }
    if (!response.ok) throw errorFrom(response.status, await response.text())
    return response
  }

  /**
   * A game's stored plays and the at-bat in progress, with the digest of its
   * lineups.
   */
  async gameEvents(gameId: string, options?: ReadOptions): Promise<StoredGame> {
    return storedGameOf(
      await this.request(
        'GET',
        `/games/${encodeURIComponent(gameId)}/events`,
        asStoredGame,
        undefined,
        readOptions(options)
      )
    )
  }

  /**
   * Scores into a game as it is played: the plays that changed, the indexes
   * an undo took away, and the at-bat in progress when it changed. Naming
   * the lineups digest it was built on, it is refused as stale (409,
   * `details.stale`) once somebody else has saved the lineups since. It
   * answers the digests and the generation the save left the game with
   * (`asPostedEdits`). It asks for the edits answer (`?answer=edits`); a
   * phone's queue takes it off, since its answer is written as the phone's
   * copy of the game.
   */
  async saveGameEvents(
    gameId: string,
    change: SaveChange,
    handoff?: SaveHandoff
  ): Promise<PostedEdits> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/events?answer=edits`,
      asPostedEdits,
      liveEventsBody(change),
      {
        deviceNames: change.names,
        deviceLineupRecovery: change.deviceLineupRecovery,
        deviceLog: change.log,
        ...(handoff == null ? {} : { handoff })
      }
    )
  }

  /**
   * Full teams whose name holds `query`, at most 20, for somebody looking for
   * one to follow. The server needs two characters at least.
   */
  async searchTeams(query: string): Promise<FollowableTeam[]> {
    return await this.request(
      'GET',
      `/teams/search?q=${encodeURIComponent(query)}`,
      asArray(asFollowableTeam)
    )
  }

  /** Follows a team. Following one already followed changes nothing. */
  async followTeam(teamId: string): Promise<boolean> {
    const answer = await this.request(
      'PUT',
      `/teams/${encodeURIComponent(teamId)}/follow`,
      asObject({ following: asBoolean })
    )
    return answer.following
  }

  /** Stops following a team. Unfollowing one not followed changes nothing. */
  async unfollowTeam(teamId: string): Promise<boolean> {
    const answer = await this.request(
      'DELETE',
      `/teams/${encodeURIComponent(teamId)}/follow`,
      asObject({ following: asBoolean })
    )
    return answer.following
  }

  /** The teams this person follows. */
  async myFollows(): Promise<FollowableTeam[]> {
    return await this.request(
      'GET',
      '/me/team-follows',
      asArray(asFollowableTeam)
    )
  }

  /** A team's games, as anybody who can read its listing may see them. */
  async teamSchedule(teamId: string): Promise<ScheduleEntry[]> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/schedule`,
      asArray(asScheduleEntry)
    )
  }

  /** A team's staff, with their roles on it. */
  async teamStaff(teamId: string): Promise<StaffEntry[]> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/staff`,
      asArray(asStaffEntry)
    )
  }

  async roster(
    teamId: string,
    options: { includeFullNames?: boolean } & ReadOptions = {}
  ): Promise<RosterEntry[]> {
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/roster${options.includeFullNames === true ? '?includeFullNames=true' : ''}`,
      asArray(asRosterEntry),
      undefined,
      readOptions(options)
    )
  }

  /**
   * Creates a player on the team. The answer is their roster entry, whole
   * name included, as a roster manager reads it.
   */
  async createRosterPlayer(
    teamId: string,
    player: NewRosterPlayer,
    options?: WriteOptions
  ): Promise<RosterEntry> {
    return await this.request(
      'POST',
      `/teams/${encodeURIComponent(teamId)}/roster-players`,
      asRosterEntry,
      player,
      writeOptions(options)
    )
  }

  async setRostered(
    gameId: string,
    body: UnrosterBody,
    options?: WriteOptions
  ): Promise<ReturnType<typeof asUnrostered>> {
    return await this.request(
      'PUT',
      `/games/${encodeURIComponent(gameId)}/unroster`,
      asUnrostered,
      body,
      writeOptions(options)
    )
  }

  /**
   * Puts a player who already exists on the team's roster, by user id, with
   * only a jersey and positions of the team's own. The entry, with the notice
   * their side was sent, or the request waiting for their side's approval.
   */
  async addExistingRosterPlayer(
    teamId: string,
    body: ExistingRosterPlayer,
    options?: WriteOptions
  ): Promise<ExistingPlayerAnswer> {
    return await this.request(
      'POST',
      `/teams/${encodeURIComponent(teamId)}/roster-players`,
      asExistingPlayerAnswer,
      body,
      writeOptions(options)
    )
  }

  /** Adds a player who already exists to one side of one game only. */
  async addExistingGuest(
    gameId: string,
    side: 'away' | 'home',
    body: ExistingRosterPlayer,
    teamId?: string,
    options?: WriteOptions
  ): Promise<ExistingPlayerAnswer> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/guest-players`,
      asExistingPlayerAnswer,
      { side, ...(teamId == null ? {} : { teamId }), ...body },
      writeOptions(options)
    )
  }

  /**
   * The players a roster manager may add to a team, or to its side of a
   * game, nearest first (`GET /users?forTeam=`): one answer per search, of
   * at most `ROSTER_CANDIDATE_MAX`, with no further pages. `capped` sends
   * `capped=1`: the caller tells the user when the answer is full, so the
   * server reads its `limit`. Without it the server answers the whole
   * `ROSTER_CANDIDATE_MAX`, as installed builds that page on need.
   */
  async rosterCandidates(ask: {
    teamId: string
    gameId?: string
    q?: string
    limit?: number
    capped?: boolean
    signal?: AbortSignal
  }): Promise<FoundRosterCandidate[]> {
    const params = new URLSearchParams({ forTeam: ask.teamId })
    if (ask.gameId != null) params.set('forGame', ask.gameId)
    if (ask.q != null && ask.q !== '') params.set('q', ask.q)
    if (ask.capped === true) params.set('capped', '1')
    if (ask.limit != null) params.set('limit', String(ask.limit))
    return await this.request(
      'GET',
      `/users?${params.toString()}`,
      asArray(asFoundRosterCandidate),
      undefined,
      ask.signal == null ? {} : { signal: ask.signal }
    )
  }

  /**
   * A guest on one side of the game. `teamId` is the team the caller means:
   * when home and away were swapped since it read the game, the server
   * refuses rather than add the guest to the other team.
   */
  async createGuestPlayer(
    gameId: string,
    side: 'away' | 'home',
    player: NewRosterPlayer,
    teamId?: string,
    options?: WriteOptions
  ): Promise<RosterEntry> {
    return await this.request(
      'POST',
      `/games/${encodeURIComponent(gameId)}/guest-players`,
      asRosterEntry,
      { side, ...(teamId == null ? {} : { teamId }), ...player },
      writeOptions(options)
    )
  }

  /**
   * Corrects the name of a game-only player, a guest of this game who cannot
   * sign in: his account is renamed, so every read of the game names him
   * anew. The answer is his roster entry as `createGuestPlayer` answers it.
   * `gumboId`, when given, is kept on the device with the name, so a rename
   * queued offline names him so in the phone's copy of the game.
   */
  async renameGuestPlayer(
    gameId: string,
    userId: string,
    name: { firstName: string; lastName: string },
    gumboId?: number | null,
    options?: WriteOptions
  ): Promise<RosterEntry> {
    return await this.request(
      'PUT',
      `/games/${encodeURIComponent(gameId)}/guest-players/${encodeURIComponent(userId)}`,
      asRosterEntry,
      { firstName: name.firstName, lastName: name.lastName },
      writeOptions({
        ...options,
        ...(gumboId == null
          ? {}
          : {
              deviceNames: {
                [String(gumboId)]: [name.firstName, name.lastName]
                  .filter(part => part !== '')
                  .join(' ')
              }
            })
      })
    )
  }

  /**
   * What a roster manager sets for one player on one team. Only the fields sent
   * change; the answer is the player's roster entry as it now reads.
   */
  async setPlayerSettings(
    teamId: string,
    userId: string,
    settings: PlayerSettings
  ): Promise<RosterEntry> {
    return await this.request(
      'PUT',
      `/teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(userId)}/settings`,
      asRosterEntry,
      settings
    )
  }

  /**
   * How a player bats and throws, away from any team: for a guardian of the
   * player, or a coach of a team they play on. Only the fields sent change.
   */
  async setPlayerBatsThrows(
    userId: string,
    settings: PersonSettings
  ): Promise<PersonSettingsAnswer> {
    return await this.request(
      'PUT',
      `/players/${encodeURIComponent(userId)}/settings`,
      asPersonSettingsAnswer,
      settings
    )
  }

  /**
   * Sets a player's walk-up song on one team, for a songkeeper. The answer
   * is the song as it was stored.
   */
  async setWalkUpSong(
    teamId: string,
    userId: string,
    song: WalkUpSong
  ): Promise<WalkUpSong> {
    return await this.request(
      'PUT',
      walkUpSongPath(teamId, userId),
      asWalkUpSong,
      song
    )
  }

  /** Removes a player's walk-up song on one team. Removing none is fine. */
  async clearWalkUpSong(teamId: string, userId: string): Promise<void> {
    await this.request('DELETE', walkUpSongPath(teamId, userId), asUnknownOk)
  }

  /** A player's guardians and adult family members, guardians first. */
  async guardians(teamId: string, userId: string): Promise<Guardian[]> {
    return await this.request(
      'GET',
      guardiansPath(teamId, userId),
      asArray(asGuardian)
    )
  }

  /**
   * Links a guardian or adult family member, by account or by address. An
   * address with no account is sent an invitation only it can redeem.
   */
  async addGuardian(
    teamId: string,
    userId: string,
    who: { userId: string } | { email: string },
    kind: RelativeKind = 'guardian'
  ): Promise<AddedGuardian> {
    return await this.request(
      'POST',
      guardiansPath(teamId, userId),
      asAddedGuardian,
      'userId' in who
        ? { userId: String(who.userId), kind }
        : { email: who.email, kind }
    )
  }

  /** Unlinks a guardian or family member, with what the link granted. */
  async removeGuardian(
    teamId: string,
    userId: string,
    guardianId: string
  ): Promise<boolean> {
    const answer = await this.request(
      'DELETE',
      `${guardiansPath(teamId, userId)}/${encodeURIComponent(guardianId)}`,
      asObject({ removed: asBoolean })
    )
    return answer.removed
  }

  /**
   * Changes a person's age, as a guardian or a site administrator: a year and
   * month of birth (never a day), `{ adult: true }`, or null to clear it.
   */
  async setAge(
    userId: string,
    age: { year: number; month: number } | { adult: true } | null
  ): Promise<PersonAge> {
    return await this.request(
      'PUT',
      `/people/${encodeURIComponent(userId)}/age`,
      asPersonAge,
      age ?? { year: null, month: null }
    )
  }

  /** Says whether a league is a SafeSport Local Affiliated Organization. */
  async setSafesport(leagueId: string, lao: boolean): Promise<boolean> {
    const answer = await this.request(
      'PUT',
      `/manage/league/${encodeURIComponent(leagueId)}/safesport`,
      asObject({ safesportLao: asBoolean }),
      { lao }
    )
    return answer.safesportLao
  }

  /** Every chat the caller is in. */
  async chatBlocks(): Promise<ChatBlock[]> {
    return await this.request('GET', '/chat/blocks', asArray(asChatBlock))
  }

  async setChatBlock(userId: string, blocked: boolean): Promise<ChatBlock[]> {
    return await this.request(
      blocked ? 'PUT' : 'DELETE',
      `/chat/blocks/${encodeURIComponent(userId)}`,
      asArray(asChatBlock)
    )
  }

  async chatConversations(): Promise<ChatConversation[]> {
    return await this.request(
      'GET',
      '/chat/conversations',
      ofKnownKinds(asChatConversation, row => row.kind)
    )
  }

  async updateChatPreferences(
    conversationId: string,
    patch: Partial<Pick<ChatPreferences, 'pinned' | 'muted' | 'manualUnread'>>
  ): Promise<ChatPreferences> {
    return await this.request(
      'PATCH',
      `${chatPath(conversationId)}/preferences`,
      asChatPreferences,
      patch
    )
  }

  async chatPins(conversationId: string): Promise<ChatPin[]> {
    return await this.request(
      'GET',
      `${chatPath(conversationId)}/pins`,
      asArray(asChatPin)
    )
  }

  async pinChatMessage(
    conversationId: string,
    messageId: string,
    pinned: boolean
  ): Promise<ChatPin[]> {
    return await this.request(
      pinned ? 'PUT' : 'DELETE',
      `${chatPath(conversationId)}/pins/${encodeURIComponent(messageId)}`,
      asArray(asChatPin)
    )
  }

  /** A chat's current members. */
  async chatMembers(conversationId: string): Promise<ChatMember[]> {
    return await this.request(
      'GET',
      `${chatPath(conversationId)}/members`,
      asArray(asChatMember)
    )
  }

  /** Every member's read cursor in a chat. */
  async chatReads(conversationId: string): Promise<ChatRead[]> {
    return await this.request(
      'GET',
      `${chatPath(conversationId)}/reads`,
      asArray(asChatRead)
    )
  }

  /** A chat's membership log after `after` (0 for all of it). */
  async chatLog(conversationId: string, after = 0): Promise<ChatLogRow[]> {
    return await this.request(
      'GET',
      `${chatPath(conversationId)}/log?after=${encodeURIComponent(after)}`,
      asArray(asChatLogRow)
    )
  }

  /** The people the caller may start a DM with, matching `query`. */
  async dmCandidates(query = '', userId?: string): Promise<ChatPerson[]> {
    return await this.request(
      'GET',
      `/chat/dm-candidates?q=${encodeURIComponent(query)}${userId == null ? '' : `&userId=${encodeURIComponent(userId)}`}`,
      asArray(asChatPerson)
    )
  }

  /**
   * How the signed-in person can message `userId`: `direct`, `proxies` (a
   * player who cannot sign in, through their guardians or coaches), or null.
   */
  async dmReach(userId: string): Promise<MessageReach | null> {
    return (
      await this.request(
        'GET',
        `/chat/dm-reach?userId=${encodeURIComponent(userId)}`,
        asDmReach
      )
    ).reach
  }

  /** Whom the signed-in person may message for a player who cannot sign in. */
  async dmProxies(userId: string): Promise<DmProxies> {
    return await this.request(
      'GET',
      `/chat/dm-proxies?userId=${encodeURIComponent(userId)}`,
      asDmProxies
    )
  }

  /**
   * Adults who may be included beside these players, as SafeSport's MAAPP
   * asks: suggestions without a query, every match with one.
   */
  async includedAdults(
    playerIds: string[],
    query = ''
  ): Promise<IncludedAdult[]> {
    const ids = playerIds.map(id => encodeURIComponent(id)).join(',')
    return await this.request(
      'GET',
      `/chat/included-adults?playerIds=${ids}&q=${encodeURIComponent(query)}`,
      asArray(asIncludedAdult)
    )
  }

  /**
   * Starts a DM with these people, or answers the open one-to-one already
   * there. A refusal carries `details.reason`: `notCandidate`, or
   * `adultRequired` with `playerIds`.
   */
  async createDm(userIds: string[]): Promise<ChatConversation> {
    return await this.request('POST', '/chat/dms', asChatConversation, {
      userIds
    })
  }

  /** Adds people to a DM the caller is in; answers who was added. */
  async addDmMembers(
    conversationId: string,
    userIds: string[]
  ): Promise<string[]> {
    const answer = await this.request(
      'POST',
      `/chat/dms/${encodeURIComponent(conversationId)}/members`,
      asObject({ added: asArray(asUserId) }),
      { userIds }
    )
    return answer.added
  }

  /** Leaves a DM; answers whether leaving closed it. */
  async leaveDm(conversationId: string): Promise<{ closed: boolean }> {
    const answer = await this.request(
      'DELETE',
      `/chat/dms/${encodeURIComponent(conversationId)}/members/me`,
      asObject({ closed: asBoolean })
    )
    return { closed: answer.closed }
  }

  /** Registers this device for chat and binds it to the session. */
  async registerChatDevice(
    device: ChatDeviceRegistration
  ): Promise<ChatDevice> {
    return await this.request('POST', '/chat/devices', asChatDevice, device)
  }

  /** Every chat device of the caller's, revoked ones included. */
  async chatDevices(): Promise<ChatDevice[]> {
    return await this.request('GET', '/chat/devices', asArray(asChatDevice))
  }

  /**
   * Revokes one of the caller's devices (this one, to sign out). With
   * `keepSession`, only the device bound to this session, and the session
   * stays signed in (a device whose saved keys cannot be read, reset).
   */
  async revokeChatDevice(
    deviceId: string,
    options: { keepSession?: boolean } = {}
  ): Promise<ChatDevice> {
    const query = options.keepSession === true ? '?keepSession=true' : ''
    return await this.request(
      'DELETE',
      `/chat/devices/${encodeURIComponent(deviceId)}${query}`,
      asChatDevice
    )
  }

  /** A nonce for this device to sign, to bind it to the current session. */
  async chatResumeChallenge(deviceId: string): Promise<ChatResumeChallenge> {
    return await this.request(
      'POST',
      `/chat/devices/${encodeURIComponent(deviceId)}/resume-challenge`,
      asChatResumeChallenge
    )
  }

  /**
   * Binds a device to the current session with its signature over the
   * challenge. A refusal carries `deviceRevoked` or `unknownDevice`.
   */
  async resumeChatDevice(
    deviceId: string,
    proof: { nonce: string; signature: string }
  ): Promise<ChatDevice> {
    return await this.request(
      'POST',
      `/chat/devices/${encodeURIComponent(deviceId)}/resume`,
      asChatDevice,
      proof
    )
  }

  /** Publishes the user's first identity and PUK from this device. */
  async enrolChat(identity: ChatIdentityPublication): Promise<ChatEnrolment> {
    return await this.request(
      'PUT',
      '/chat/identity',
      asChatEnrolment,
      identity
    )
  }

  /** Replaces the user's identity from this device; the others are revoked. */
  async resetChatIdentity(
    identity: ChatIdentityPublication
  ): Promise<ChatReset> {
    return await this.request(
      'POST',
      '/chat/identity/reset',
      asChatReset,
      identity
    )
  }

  /** Posts the next PUK generation. */
  async postChatPuk(
    puk: ChatPukPublication
  ): Promise<{ generation: number; grantRequests: number }> {
    return await this.request(
      'POST',
      '/chat/puk',
      asObject({ generation: asNumber, grantRequests: asNumber }),
      puk
    )
  }

  /** The caller's identity, PUK generations and this device's boxes. */
  async myChatKeys(): Promise<ChatMyKeys> {
    return await this.request('GET', '/chat/me/keys', asChatMyKeys)
  }

  /** Another user's current identity and PUK. */
  async chatUserKeys(userId: string): Promise<ChatUserKeys> {
    return await this.request(
      'GET',
      `/chat/users/${encodeURIComponent(userId)}/keys`,
      asChatUserKeys
    )
  }

  /** An identity by id, current or replaced. */
  async chatIdentity(identityId: string): Promise<ChatIdentity> {
    return await this.request(
      'GET',
      `/chat/identities/${encodeURIComponent(identityId)}`,
      asChatIdentity
    )
  }

  /** Asks the user's linked devices to link this one. */
  async requestChatLink(): Promise<ChatLink> {
    return await this.request('POST', '/chat/links', asChatLink)
  }

  /** The open link requests a linked device may approve. */
  async chatLinks(): Promise<ChatPendingLink[]> {
    return await this.request('GET', '/chat/links', asArray(asChatPendingLink))
  }

  /** One link request, with its box once approved. */
  async chatLink(linkId: string): Promise<ChatLink> {
    return await this.request(
      'GET',
      `/chat/links/${encodeURIComponent(linkId)}`,
      asChatLink
    )
  }

  /** Approves a link from this (linked) device. */
  async approveChatLink(
    linkId: string,
    approval: ChatLinkApproval
  ): Promise<ChatLink> {
    return await this.request(
      'POST',
      `/chat/links/${encodeURIComponent(linkId)}/approve`,
      asChatLink,
      approval
    )
  }

  /** Declines only this request; a concurrent approval cannot be revoked. */
  async declineChatLink(linkId: string): Promise<ChatLink> {
    return await this.request(
      'POST',
      `/chat/links/${encodeURIComponent(linkId)}/decline`,
      asChatLink,
      {}
    )
  }

  /** A chat's epochs after `after` (0 for all), and the caller's boxes. */
  async chatEpochs(
    conversationId: string,
    after = 0,
    delivery?: { boxesAfter: string; boxLimit?: number }
  ): Promise<ChatEpochs> {
    const boxQuery =
      delivery == null
        ? ''
        : `&boxesAfter=${encodeURIComponent(asChatBoxCursor(delivery.boxesAfter))}&boxLimit=${delivery.boxLimit ?? 100}`
    return await this.request(
      'GET',
      `${chatPath(conversationId)}/epochs?after=${encodeURIComponent(after)}${boxQuery}`,
      asChatEpochs
    )
  }

  /** Makes a chat's next epoch from this (linked) device. */
  async postChatEpoch(
    conversationId: string,
    epoch: ChatEpochPublication
  ): Promise<ChatEpochMade> {
    return await this.request(
      'POST',
      `${chatPath(conversationId)}/epochs`,
      asChatEpochMade,
      epoch
    )
  }

  /** The open grant requests in the caller's chats. */
  async chatGrants(): Promise<ChatGrantRequest[]> {
    return await this.request(
      'GET',
      '/chat/grants',
      asArray(asChatGrantRequest)
    )
  }

  /** Fills grant requests, at most 500 boxes at once. */
  async postChatGrants(boxes: ChatGrantBox[]): Promise<ChatGrantsPosted> {
    return await this.request('POST', '/chat/grants', asChatGrantsPosted, {
      boxes
    })
  }

  /** Historical grants are a separate queue; old servers are probed first. */
  async chatHistoryGrants(
    cursor = '0',
    limit = 100
  ): Promise<ChatHistoryRequests> {
    return await this.request(
      'GET',
      `/chat/grants?scope=history&cursor=${encodeURIComponent(asChatBoxCursor(cursor))}&limit=${limit}`,
      asChatHistoryRequests
    )
  }

  async postChatHistoryGrants(
    boxes: ChatHistoryGrantBox[]
  ): Promise<ChatHistoryGrantsPosted> {
    return await this.request(
      'POST',
      '/chat/grants?scope=history',
      asChatHistoryGrantsPosted,
      { boxes }
    )
  }

  /** Posts a sealed message; a repeat of its id answers the stored one. */
  async postChatMessage(
    conversationId: string,
    envelope: ChatMessageEnvelope
  ): Promise<ChatMessage> {
    return await this.request(
      'POST',
      `${chatPath(conversationId)}/messages`,
      raw => {
        try {
          return asChatMessage(raw)
        } catch {
          // A successful POST can already be committed. An unreadable receipt
          // is retried with the same signed message ID.
          throw new HttpError('internal', 'Unreadable chat delivery receipt')
        }
      },
      envelope
    )
  }

  /**
   * A page of a chat's messages, oldest first: after `after`, or the last
   * ones before `before`.
   */
  async chatMessages(
    conversationId: string,
    page: { after?: number; before?: number; limit?: number } = {}
  ): Promise<ChatMessage[]> {
    const query = (['after', 'before', 'limit'] as const)
      .flatMap(name =>
        page[name] == null
          ? []
          : [`${name}=${encodeURIComponent(page[name] ?? 0)}`]
      )
      .join('&')
    return await this.request(
      'GET',
      `${chatPath(conversationId)}/messages${query === '' ? '' : `?${query}`}`,
      asArray(asChatMessage)
    )
  }

  /** Moves the caller's read cursor on to `seq`; it never moves back. */
  async markChatRead(
    conversationId: string,
    seq: number,
    clearManualUnreadRevision?: number
  ): Promise<{ seq: number }> {
    return await this.request(
      'PUT',
      `${chatPath(conversationId)}/read`,
      asObject({ seq: asNumber }),
      {
        seq,
        ...(clearManualUnreadRevision == null
          ? {}
          : { clearManualUnreadRevision })
      }
    )
  }

  /** Reports one message, disclosing its text and its own key. */
  async reportChatMessage(report: {
    blockSender?: boolean
    messageId: string
    plaintext: string
    messageKey: string
  }): Promise<{ id: string; verified: boolean; blockedUserIds?: string[] }> {
    return await this.request(
      'POST',
      '/chat/reports',
      asObject({
        id: asString,
        verified: asBoolean,
        blockedUserIds: asOptional(asArray(asUserId))
      }),
      report
    )
  }

  /**
   * Opens an attachment upload: the sealed blob's size in bytes and its
   * SHA-256 (base64url), in a chat the caller may post in.
   */
  async createChatAttachment(upload: {
    conversationId: string
    size: number
    digest: string
  }): Promise<ChatAttachment> {
    return await this.request(
      'POST',
      '/chat/attachments',
      asChatAttachment,
      upload
    )
  }

  /** Sends part `index` (from 0) of an attachment; again is harmless. */
  async putChatAttachmentPart(
    attachmentId: string,
    index: number,
    bytes: Uint8Array
  ): Promise<ChatAttachmentParts> {
    return await this.request(
      'PUT',
      `${attachmentPath(attachmentId)}/parts/${index}`,
      asChatAttachmentParts,
      bytes
    )
  }

  /** Every part sent: the server checks the digest and keeps the blob. */
  async completeChatAttachment(attachmentId: string): Promise<ChatAttachment> {
    return await this.request(
      'POST',
      `${attachmentPath(attachmentId)}/complete`,
      asChatAttachment
    )
  }

  /**
   * A finished attachment with a presigned URL to fetch its blob, or, to its
   * uploader, an unfinished one with the parts still missing.
   */
  async chatAttachment(attachmentId: string): Promise<ChatAttachment> {
    return await this.request(
      'GET',
      attachmentPath(attachmentId),
      asChatAttachment
    )
  }

  /** Reported messages (site administrators); only unresolved with `open`. */
  async chatReports(open = false): Promise<ChatReport[]> {
    return await this.request(
      'GET',
      `/admin/chat/reports${open ? '?open=true' : ''}`,
      ofKnownKinds(
        asChatReport,
        row => (row.conversation as { kind?: unknown } | undefined)?.kind
      )
    )
  }

  /** Marks a report resolved (site administrators). */
  async resolveChatReport(reportId: string): Promise<ChatReport> {
    return await this.request(
      'PUT',
      `/admin/chat/reports/${encodeURIComponent(reportId)}/resolve`,
      asChatReport
    )
  }

  /** One person: their picture, their name, their handedness, their teams. */
  async player(userId: string, forTeam?: string): Promise<PlayerDetail> {
    return await this.request(
      'GET',
      `/players/${encodeURIComponent(userId)}${forTeam == null ? '' : `?forTeam=${encodeURIComponent(forTeam)}`}`,
      asPlayerDetail
    )
  }

  /**
   * A player's name in full, for the field it is typed into.
   *
   * Answered only for a parent or an administrator, and asked for only when
   * that field is opened — never to draw a page.
   */
  async playerName(userId: string): Promise<PlayerName> {
    return await this.request(
      'GET',
      `/players/${encodeURIComponent(userId)}/name`,
      asPlayerName
    )
  }

  /**
   * Every highlight one player is credited on, newest first, a page at a
   * time, narrowed to a division, a team or a year as `playerStats` is.
   */
  async playerHighlights(
    userId: string,
    options: {
      before?: string
      limit?: number
      divisionId?: string
      teamId?: string
      year?: number
    } = {}
  ): Promise<PlayerHighlights> {
    const query = new URLSearchParams()
    if (options.before != null) query.set('before', options.before)
    if (options.limit != null) query.set('limit', String(options.limit))
    if (options.divisionId != null) query.set('divisionId', options.divisionId)
    if (options.teamId != null) query.set('teamId', options.teamId)
    if (options.year != null) query.set('year', String(options.year))
    const text = query.toString()
    return await this.request(
      'GET',
      `/players/${encodeURIComponent(userId)}/highlights${
        text === '' ? '' : `?${text}`
      }`,
      asPlayerHighlights
    )
  }

  /**
   * One player's figures, narrowed to a division, a team or a year.
   *
   * The narrowing is done by the server rather than here: the page would
   * otherwise have to add rows up and work out rates a second time, and two
   * pieces of arithmetic for one figure is one too many. With `advanced`,
   * every line carries its advanced figures too.
   */
  async playerStats(
    userId: string,
    filter: {
      divisionId?: string
      teamId?: string
      year?: number
      includeExhibitions?: boolean
      advanced?: boolean
    } = {}
  ): Promise<PlayerStats> {
    const query = new URLSearchParams()
    if (filter.divisionId != null) query.set('divisionId', filter.divisionId)
    if (filter.teamId != null) query.set('teamId', filter.teamId)
    if (filter.year != null) query.set('year', String(filter.year))
    if (filter.includeExhibitions != null)
      query.set('includeExhibitions', String(filter.includeExhibitions))
    if (filter.advanced === true) query.set('advanced', 'true')
    const text = query.toString()
    return await this.request(
      'GET',
      `/players/${encodeURIComponent(userId)}/stats${
        text === '' ? '' : `?${text}`
      }`,
      asPlayerStats
    )
  }

  /** A team's batting for a division, or across every division when unset. */
  async teamStats(teamId: string, divisionId?: string): Promise<BattingRow[]> {
    const query =
      divisionId == null ? '' : `?divisionId=${encodeURIComponent(divisionId)}`
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/stats${query}`,
      asArray(asBattingRow)
    )
  }

  /**
   * A team's batting table with the columns its games call for: the lines
   * and their `statFlags`, and with `advanced` each line's advanced figures.
   */
  async teamStatsTable(
    teamId: string,
    divisionId?: string,
    options: { advanced?: boolean } = {}
  ): Promise<StatsTable<BattingRow>> {
    const query = new URLSearchParams({ withFlags: 'true' })
    if (divisionId != null) query.set('divisionId', divisionId)
    if (options.advanced === true) query.set('advanced', 'true')
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/stats?${query.toString()}`,
      asBattingStatsTable
    )
  }

  /** A team's pitching table, as its batting one. */
  async teamPitchingStatsTable(
    teamId: string,
    divisionId?: string,
    options: { advanced?: boolean } = {}
  ): Promise<StatsTable<PitchingRow>> {
    const query = new URLSearchParams({ kind: 'pitching', withFlags: 'true' })
    if (divisionId != null) query.set('divisionId', divisionId)
    if (options.advanced === true) query.set('advanced', 'true')
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/stats?${query.toString()}`,
      asPitchingStatsTable
    )
  }

  async teamPitchingStats(
    teamId: string,
    divisionId?: string
  ): Promise<PitchingRow[]> {
    const query = new URLSearchParams({ kind: 'pitching' })
    if (divisionId != null) query.set('divisionId', divisionId)
    return await this.request(
      'GET',
      `/teams/${encodeURIComponent(teamId)}/stats?${query.toString()}`,
      asArray(asPitchingRow)
    )
  }

  async divisionStats(
    divisionId: string,
    filter: { includeExhibitions?: boolean } = {}
  ): Promise<DivisionStats> {
    return await this.request(
      'GET',
      `/divisions/${encodeURIComponent(divisionId)}/stats${filter.includeExhibitions == null ? '' : `?includeExhibitions=${String(filter.includeExhibitions)}`}`,
      asDivisionStats
    )
  }

  async standings(
    divisionId: string,
    filter: { includeExhibitions?: boolean } = {}
  ): Promise<StandingsRow[]> {
    return await this.request(
      'GET',
      `/divisions/${encodeURIComponent(divisionId)}/standings${filter.includeExhibitions == null ? '' : `?includeExhibitions=${String(filter.includeExhibitions)}`}`,
      asArray(asStandingsRow)
    )
  }

  /** The invite codes for one league, division or team. */
  async invites(
    scopeType: 'league' | 'division' | 'team',
    scopeId: string
  ): Promise<InviteList> {
    return await this.request(
      'GET',
      `/invites?scopeType=${scopeType}&scopeId=${encodeURIComponent(scopeId)}`,
      asInviteList
    )
  }

  async createInvite(options: {
    scopeType: 'league' | 'division' | 'team'
    scopeId: string
    code?: string
    label?: string
    maxUses?: number
    expiresAt?: string
  }): Promise<Invite> {
    return await this.request('POST', '/invites', asInvite, options)
  }

  /** Stops an invite. The row stays, so who came in through it still reads. */
  async revokeInvite(inviteId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/invites/${encodeURIComponent(inviteId)}`,
      asUnknownOk
    )
  }

  /** What a code is worth, asked before anybody signs in. */
  async inviteInfo(code: string): Promise<InviteInfo> {
    return await this.request(
      'GET',
      `/join/${encodeURIComponent(code)}`,
      asInviteInfo
    )
  }

  /** Take up the invite as whoever is signed in now. */
  async redeemInvite(code: string): Promise<Redeemed> {
    return await this.request(
      'POST',
      `/join/${encodeURIComponent(code)}/redeem`,
      asRedeemed,
      {}
    )
  }

  /**
   * Asks for a sign-in code that carries the invite, which is what lets
   * somebody with no account come in through one: the account is made when
   * that code is typed or its link opened, not now.
   */
  async requestInviteCode(
    code: string,
    options: { email: string; displayName?: string } & SignInRequestOptions
  ): Promise<SignInWait> {
    const wait = await this.request(
      'POST',
      `/join/${encodeURIComponent(code)}/email-code`,
      asSignInWait,
      { ...options, origin: options.origin ?? 'web' }
    )
    this.askedSignIn = wait.requestId
    this.askedSignInAs = { requestId: wait.requestId, token: this.token }
    return wait
  }

  /** Everything the page behind the gear needs, in one call. */
  async managePage(
    kind: 'league' | 'division' | 'team',
    id: string
  ): Promise<ManagePage> {
    return await this.request(
      'GET',
      `/manage/${kind}/${encodeURIComponent(id)}`,
      asManagePage
    )
  }

  /**
   * Add one person by address: straight in if they have an account, and an
   * invitation in the post if they do not.
   */
  async addPerson(
    kind: 'league' | 'division' | 'team',
    id: string,
    email: string,
    options: {
      admin?: boolean
      flags?: RoleFlag[]
      idempotencyKey?: string
    } = {}
  ): Promise<AddedPerson> {
    return await this.request(
      'POST',
      `/manage/${kind}/${encodeURIComponent(id)}/people`,
      asAddedPerson,
      { email, ...options }
    )
  }

  async searchPeopleAccounts(
    group: GroupRef,
    q: string,
    exclude: string[] = []
  ): Promise<
    Array<{
      userId: string
      displayName: string
      avatarUrl: string | null
      affiliations: string
    }>
  > {
    const query = new URLSearchParams({
      forGroupKind: group.kind,
      forGroupId: group.id,
      q
    })
    for (const id of exclude) query.append('exclude', id)
    return await this.request(
      'GET',
      `/users?${query}`,
      asArray(
        asObject({
          userId: asUserId,
          displayName: asString,
          avatarUrl: asOptional(asNullable(asString), null),
          affiliations: asOptional(asString, '')
        })
      )
    )
  }

  async addPersonAccount(
    group: GroupRef,
    userId: string,
    options: {
      admin?: boolean
      flags?: RoleFlag[]
      idempotencyKey?: string
    } = {}
  ): Promise<AddedPerson> {
    return await this.request(
      'POST',
      `/manage/${group.kind}/${encodeURIComponent(group.id)}/people`,
      asAddedPerson,
      { userId, ...options }
    )
  }

  /** Take away what this level grants, and only that. */
  async removePerson(
    kind: 'league' | 'division' | 'team',
    id: string,
    userId: string
  ): Promise<{ removed: boolean }> {
    return await this.request(
      'DELETE',
      `/manage/${kind}/${encodeURIComponent(id)}/people/${encodeURIComponent(userId)}`,
      asObject({ removed: asBoolean })
    )
  }

  /**
   * What somebody is at this level: its administrator, or one of its people.
   *
   * Scoped to the level being managed and no other, which is why the screen
   * can say "team admin" rather than "admin" and mean it. Either answer
   * leaves them able to watch.
   */
  async setRole(
    kind: 'league' | 'division' | 'team',
    id: string,
    userId: string,
    role: 'admin' | 'member'
  ): Promise<void> {
    await this.request(
      'PUT',
      `/manage/${kind}/${encodeURIComponent(id)}/people/${encodeURIComponent(userId)}/role`,
      asObject({ userId: asUserId, role: asString }),
      { role }
    )
  }

  /**
   * Everything somebody holds at this level: administrator or not, and which
   * of the four flags. The whole set, so a flag left out is taken away.
   */
  async setRoles(
    kind: 'league' | 'division' | 'team',
    id: string,
    userId: string,
    roles: { admin: boolean; flags: RoleFlag[] }
  ): Promise<Role[]> {
    const answer = await this.request(
      'PUT',
      `/manage/${kind}/${encodeURIComponent(id)}/people/${encodeURIComponent(userId)}/roles`,
      asObject({ userId: asUserId, roles: asArray(asRole) }),
      roles
    )
    return answer.roles
  }

  /** A division's or league's people, in the roster's sections. */
  async levelPeople(
    kind: 'league' | 'division',
    id: string
  ): Promise<LevelPeople> {
    return await this.request(
      'GET',
      `/${kind}s/${encodeURIComponent(id)}/people`,
      asLevelPeople
    )
  }

  /** One person, as the level they were opened from sees them. */
  async personProfile(
    kind: 'league' | 'division' | 'team',
    id: string,
    userId: string
  ): Promise<PersonProfile> {
    return await this.request(
      'GET',
      `/${kind}s/${encodeURIComponent(id)}/people/${encodeURIComponent(userId)}`,
      asPersonProfile
    )
  }

  /**
   * Gives somebody one role at this level, or its membership (`member`), at
   * once: a role brings the membership with it.
   */
  async addRole(
    kind: 'league' | 'division' | 'team',
    id: string,
    userId: string,
    role: Role | 'member' | 'headCoach',
    expectedHeadCoach?: string
  ): Promise<HeldAt> {
    return await this.request(
      'PUT',
      `/manage/${kind}/${encodeURIComponent(id)}/people/${encodeURIComponent(userId)}/roles/${role}`,
      asHeldAt,
      expectedHeadCoach == null ? {} : { expectedHeadCoach }
    )
  }

  /**
   * Takes one role at this level away from somebody, or with `member` takes
   * them out of the level, every role there with it.
   */
  async removeRole(
    kind: 'league' | 'division' | 'team',
    id: string,
    userId: string,
    role: Role | 'member' | 'headCoach'
  ): Promise<HeldAt> {
    return await this.request(
      'DELETE',
      `/manage/${kind}/${encodeURIComponent(id)}/people/${encodeURIComponent(userId)}/roles/${role}`,
      asHeldAt
    )
  }

  /**
   * Leaves a team, division or league: its membership and every role there.
   * What a level above gives is left where it was given.
   */
  async leaveGroup(
    kind: 'league' | 'division' | 'team',
    id: string
  ): Promise<{ removed: boolean }> {
    return await this.request(
      'DELETE',
      `/me/groups/${kind}/${encodeURIComponent(id)}`,
      asObject({ removed: asBoolean })
    )
  }

  /** Steps down from one role of your own at this level. */
  async stepDown(
    kind: 'league' | 'division' | 'team',
    id: string,
    role: Role
  ): Promise<HeldAt> {
    return await this.request(
      'DELETE',
      `/me/groups/${kind}/${encodeURIComponent(id)}/roles/${role}`,
      asHeldAt
    )
  }

  /** The roles the signed-in person holds, team by team. */
  async myRoles(options?: ReadOptions): Promise<MyRoles> {
    return await this.request(
      'GET',
      '/me/roles',
      asMyRoles,
      undefined,
      readOptions(options)
    )
  }

  /**
   * Tells `listener` when a read the scoring screen took stored-first for
   * `gameId` came back from the server different, until unsubscribed, and
   * which: the game's own (`game`: the game, its plays, its lineups) or the
   * person's roles, a team's roster or default lineup (`details`). The web
   * stores nothing, and never tells.
   */
  onStoredChanged(
    _gameId: string,
    _listener: (change: StoredChange) => void
  ): () => void {
    return () => undefined
  }

  /**
   * A document this client keeps on the device, read without the network:
   * what the last answer for `key` stored, or nothing. The web keeps none.
   */
  async cached<T>(_key: string, _cleaner: Cleaner<T>): Promise<T | undefined> {
    return undefined
  }

  /**
   * Keeps the people a search for `teamId` found, each with the typed words
   * that found him (`matched`), as the ones Add Existing Player lists at
   * once and offline: what an answer of `rosterCandidates` keeps by itself,
   * for an answer that came another way (the search socket). The web keeps
   * none.
   */
  async keepRosterCandidates(
    _teamId: string,
    _rows: ReadonlyArray<RosterCandidate & { matched?: string[] }>
  ): Promise<void> {
    return undefined
  }

  /**
   * The games this client keeps on the device for one schedule's window
   * (`scope` such as `me` or `team:<id>`), as the page its screen paints
   * before its read returns. The web keeps none: an empty page, which a
   * screen does not paint.
   */
  async scheduleGames<T>(
    _scope: string,
    _window: string,
    _cleaner: Cleaner<T>
  ): Promise<Page<T>> {
    return {
      items: [],
      nextCursor: null,
      prevCursor: null,
      anchorId: null,
      counts: null
    }
  }

  /**
   * Every call to the API. `headers` are sent beside the usual ones: a
   * queued write's `Idempotency-Key`.
   */
  protected async request<T>(
    method: string,
    path: string,
    cleaner: Cleaner<T>,
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<T> {
    return await observeApi(
      method,
      path,
      async () => {
        // Keep recovery ancestry in the durable request, but upload only the
        // delta normally. A definitive refusal may need the original history
        // to distinguish scoring-derived lineup changes from a coach's edits.
        // Retrying that original body also recovers a pre-upgrade request whose
        // full body already owns its key after a lost acknowledgment.
        if (
          method === 'POST' &&
          /^\/games\/[^/]+\/events(?:\?|$)/.test(path) &&
          Array.isArray((body as SaveChange | undefined)?.scoringHistory)
        ) {
          const { scoringHistory: _history, ...delta } = body as SaveChange
          const owner = this.token
          try {
            return await this.requestUnobserved(
              method,
              path,
              cleaner,
              delta,
              options
            )
          } catch (error) {
            if (
              this.token !== owner ||
              !(error instanceof HttpError) ||
              (error.code !== 'conflict' &&
                error.code !== 'idempotencyKeyReused')
            )
              throw error
          }
        }
        return await this.requestUnobserved(
          method,
          path,
          cleaner,
          body,
          options
        )
      },
      this.captureAnalytics
    )
  }

  /**
   * A `POST` whose answer is a stream of events (`text/event-stream`): each
   * one Tess tells as it happens goes to `onEvent`, and `done` is the answer,
   * cleaned by `cleaner`, or `error` the failure. A JSON answer is taken as
   * it is: a refusal, or a server that does not stream.
   */
  private async streamTess<T>(
    path: string,
    cleaner: Cleaner<T>,
    body: unknown,
    onEvent: (event: TessStreamEvent) => void
  ): Promise<T> {
    return await observeApi(
      'POST',
      path,
      async () =>
        await new Promise<T>((resolve, reject) => {
          this.streamUnobserved(path, cleaner, body, onEvent, resolve, reject)
        }),
      this.captureAnalytics
    )
  }

  private streamUnobserved<T>(
    path: string,
    cleaner: Cleaner<T>,
    body: unknown,
    onEvent: (event: TessStreamEvent) => void,
    resolve: (value: T) => void,
    reject: (error: unknown) => void
  ): void {
    const make =
      this.newStreamingRequest ??
      (() => {
        const Platform = (
          globalThis as { XMLHttpRequest?: new () => StreamingRequest }
        ).XMLHttpRequest
        if (Platform == null) throw new Error('No XMLHttpRequest here')
        return new Platform()
      })
    const xhr = make()
    let settled = false
    let read = 0
    const events = serverSentEvents()
    const settle = (outcome: () => T): void => {
      if (settled) return
      settled = true
      try {
        resolve(outcome())
      } catch (error) {
        reject(error)
      }
    }
    const lost = (): void => {
      if (settled) return
      this.offline = true
      settle(() => {
        throw new HttpError(
          'offline',
          'Cannot reach TeamStation. Check your connection and try again.'
        )
      })
    }
    const ok = (): boolean => xhr.status >= 200 && xhr.status < 300
    const streaming = (): boolean =>
      ok() &&
      (xhr.getResponseHeader('content-type') ?? '').includes(
        'text/event-stream'
      )
    const take = ({ event: name, data }: ServerSentEvent): void => {
      // A comment, `: keep-alive`, has no data.
      if (data == null) return
      let value: unknown
      try {
        value = JSON.parse(data)
      } catch {
        return
      }
      if (name === 'done') {
        settle(() => cleaner(value))
        return
      }
      if (name === 'error') {
        settle(() => {
          throw streamError(value)
        })
        return
      }
      let event: TessStreamEvent | null
      try {
        event = tessStreamEventOf(name, value)
      } catch {
        return
      }
      if (event != null && !settled) onEvent(event)
    }
    const pump = (): void => {
      if (!streaming()) return
      const text = xhr.responseText
      const more = text.slice(read)
      read = text.length
      for (const event of events.push(more)) take(event)
    }
    xhr.onprogress = pump
    xhr.onload = () => {
      this.offline = false
      if (xhr.status === 401) this.onSessionRefused?.()
      if (!ok()) {
        settle(() => {
          throw this.refusal(errorFrom(xhr.status, xhr.responseText))
        })
        return
      }
      if (!streaming()) {
        settle(() => {
          let parsed: unknown
          try {
            parsed = JSON.parse(xhr.responseText)
          } catch {
            throw new HttpError(
              'internal',
              'The server sent something unreadable'
            )
          }
          return cleaner(parsed)
        })
        return
      }
      pump()
      for (const event of events.end()) take(event)
      // The stream ended before Tess was done: the answer was lost.
      lost()
    }
    xhr.onerror = lost
    xhr.ontimeout = lost
    xhr.onabort = lost
    xhr.open('POST', `${this.baseUrl}${path}`)
    // The cookie on the web, as `request` sends it.
    xhr.withCredentials = true
    xhr.setRequestHeader('accept', 'text/event-stream')
    if (body !== undefined)
      xhr.setRequestHeader('content-type', 'application/json')
    if (this.analyticsApp != null)
      xhr.setRequestHeader('x-teamstation-app', this.analyticsApp)
    xhr.setRequestHeader(PROTOCOL_HEADER, String(GAME_SOCKET_PROTOCOL))
    if (this.token != null)
      xhr.setRequestHeader('authorization', `Bearer ${this.token}`)
    xhr.send(body === undefined ? undefined : JSON.stringify(body))
  }

  /** What a league holds for sponsors, for its administrators. */
  async sponsorState(leagueId: string): Promise<SponsorState> {
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(leagueId)}/sponsors`,
      asSponsorState
    )
  }

  /**
   * Uploads a shrunk logo, reel or sponsored row picture. The server only
   * checks it: one that does not fit is refused with the screen's sentence.
   */
  async uploadSponsorMedia(
    leagueId: string,
    purpose: SponsorMediaPurpose,
    contentType: string,
    bytes: Uint8Array
  ): Promise<UploadedSponsorMedia> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/sponsors/media?purpose=${purpose}`,
      asUploadedSponsorMedia,
      bytes,
      { headers: { 'content-type': contentType } }
    )
  }

  /** Lists an uploaded logo with `allocation` of the league's credits. */
  async addSponsorLogo(
    leagueId: string,
    logo: { mediaId: string; name: string; allocation: number }
  ): Promise<SponsorState> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/sponsors/logos`,
      asSponsorState,
      logo
    )
  }

  async setSponsorLogoAllocation(
    logoId: string,
    allocation: number
  ): Promise<SponsorState> {
    return await this.request(
      'PATCH',
      `/sponsors/logos/${encodeURIComponent(logoId)}`,
      asSponsorState,
      { allocation }
    )
  }

  /** A used logo turns inactive; an unused one is removed. */
  async deactivateSponsorLogo(logoId: string): Promise<SponsorState> {
    return await this.request(
      'POST',
      `/sponsors/logos/${encodeURIComponent(logoId)}/deactivate`,
      asSponsorState
    )
  }

  /** Lists an uploaded reel with `allocation` of the league's broadcasts. */
  async addSponsorReel(
    leagueId: string,
    reel: { mediaId: string; name: string; allocation: number }
  ): Promise<SponsorState> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/sponsors/reels`,
      asSponsorState,
      reel
    )
  }

  async setSponsorReelAllocation(
    reelId: string,
    allocation: number
  ): Promise<SponsorState> {
    return await this.request(
      'PATCH',
      `/sponsors/reels/${encodeURIComponent(reelId)}`,
      asSponsorState,
      { allocation }
    )
  }

  /** A used reel turns inactive; an unused one is removed. */
  async deactivateSponsorReel(reelId: string): Promise<SponsorState> {
    return await this.request(
      'POST',
      `/sponsors/reels/${encodeURIComponent(reelId)}/deactivate`,
      asSponsorState
    )
  }

  /** Places a sponsored row in the league's event stream, using a slot. */
  async addSponsorRow(
    leagueId: string,
    row: SponsorRowInput
  ): Promise<SponsorState> {
    return await this.request(
      'POST',
      `/leagues/${encodeURIComponent(leagueId)}/sponsors/rows`,
      asSponsorState,
      row
    )
  }

  /**
   * Changes a row within 24 hours of placing it. A picture left out keeps
   * the row's current one.
   */
  async editSponsorRow(
    rowId: string,
    patch: Partial<SponsorRowInput>
  ): Promise<SponsorState> {
    return await this.request(
      'PATCH',
      `/sponsors/rows/${encodeURIComponent(rowId)}`,
      asSponsorState,
      patch
    )
  }

  /** Deletes a row: its slot returns within 24 hours of placing it. */
  async deleteSponsorRow(rowId: string): Promise<SponsorState> {
    return await this.request(
      'DELETE',
      `/sponsors/rows/${encodeURIComponent(rowId)}`,
      asSponsorState
    )
  }

  /** The video the league's sponsor previews play, and where they place things. */
  async sponsorSample(leagueId: string): Promise<SampleVideo> {
    return await this.request(
      'GET',
      `/leagues/${encodeURIComponent(leagueId)}/sponsors/sample`,
      asSampleVideo
    )
  }

  /**
   * The sponsorship a game's players draw: its league's logo and reels, and
   * where the node's settings put them.
   */
  async gameSponsors(gameId: string): Promise<GameSponsors> {
    return await this.request(
      'GET',
      `/games/${encodeURIComponent(gameId)}/sponsors`,
      asGameSponsors
    )
  }

  /**
   * The sponsored rows of every league that manages a team in a Schedule: a
   * team's, a division's, or the signed-in person's own. A team or division read
   * `public` needs nobody signed in.
   */
  async sponsorRows(query: SponsorRowsQuery): Promise<SponsoredRow[]> {
    const params =
      'scope' in query
        ? 'scope=me'
        : `${'team' in query ? `team=${encodeURIComponent(query.team)}` : `division=${encodeURIComponent(query.division)}`}${query.public === true ? '&public=1' : ''}`
    return await this.request('GET', `/sponsor-rows?${params}`, asSponsoredRows)
  }

  private async requestUnobserved<T>(
    method: string,
    path: string,
    cleaner: Cleaner<T>,
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...options.headers,
      accept: 'application/json',
      [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
      [CHAT_KINDS_HEADER]: NEWER_CHAT_KINDS.join(',')
    }
    // Bytes (an attachment's part, a sponsor upload) go as they are, with
    // the type the caller names or none in particular; anything else as JSON.
    const bytes = body instanceof Uint8Array ? body : undefined
    if (body !== undefined) {
      headers['content-type'] =
        bytes != null
          ? (options.headers?.['content-type'] ?? 'application/octet-stream')
          : 'application/json'
    }
    if (this.analyticsApp != null)
      headers['x-teamstation-app'] = this.analyticsApp
    headers[PROTOCOL_HEADER] = String(GAME_SOCKET_PROTOCOL)
    if (this.token != null) headers.authorization = `Bearer ${this.token}`
    const json =
      bytes == null && body !== undefined ? JSON.stringify(body) : undefined
    // A link that takes the request and then stalls answers nothing: past
    // the deadline it is no signal, as a fetch that throws is. An upload
    // may take longer than that to send, and keeps none.
    const timed =
      (options.deadline ?? method === 'GET') &&
      bytes == null &&
      (json == null || json.length <= UPLOAD_BODY_CHARS)
    if (timed && this.newTimedRequest != null) {
      let answer: { status: number; text: string }
      try {
        answer = await this.sendTimed(
          this.newTimedRequest(),
          method,
          path,
          headers,
          json,
          options.signal
        )
      } catch (caught: unknown) {
        // The caller's own cancel is its own, never no signal.
        if (caught instanceof Error && caught.name === 'AbortError')
          throw caught
        if (caught instanceof TimedOut) {
          this.deadlineMissed()
          // A refusal whose body stalled is still the server's answer.
          if (
            caught.status != null &&
            (caught.status < 200 || caught.status > 299)
          )
            throw this.refusal(errorFrom(caught.status, ''))
        }
        this.found(options, true)
        throw new HttpError(
          'offline',
          'Cannot reach TeamStation. Check your connection and try again.'
        )
      }
      this.found(options, false)
      if (
        answer.status === 401 &&
        !(method === 'POST' && path.startsWith('/auth/'))
      )
        this.onSessionRefused?.()
      return this.answered(
        answer.status >= 200 && answer.status <= 299,
        answer.status,
        answer.text,
        cleaner
      )
    }
    let expired = false
    // The caller cancelled before the deadline passed: its own error.
    let cancelled = options.signal?.aborted === true
    const callerAborted = (): void => {
      if (!expired) cancelled = true
    }
    if (timed && options.signal != null && !options.signal.aborted)
      options.signal.addEventListener('abort', callerAborted)
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = !timed
      ? undefined
      : new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            expired = true
            this.deadlineMissed()
            reject(new DeadlinePassed('No answer before the deadline'))
          }, this.requestDeadlineMs)
          // A deadline alone never keeps a process up.
          ;(timer as { unref?: () => void }).unref?.()
        })
    // The fetch gets the caller's own signal, or none: the deadline gives up
    // on the answer without putting a signal of its own on the request.
    const signal = options.signal

    // `fetch` rejects with a bare TypeError when the request never leaves the
    // device — no data, aeroplane mode, a captive portal at the field. Safari
    // words that "Load failed", Chrome "Failed to fetch", and either one
    // reaching a parent reads as "the site is broken" when the site is fine.
    // The distinction is worth keeping: this app is used on a phone at the edge
    // of a ball field, where no signal is the ordinary case, not the exception.
    let response: Response
    try {
      const sent = this.doFetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        // The session lives in an `HttpOnly` cookie, which this code cannot
        // read and therefore cannot put in a header. `include` is what sends
        // it when the app and the API are different origins, as they are in
        // development.
        credentials: 'include',
        body: bytes != null ? new Uint8Array(bytes) : json,
        ...(options.keepalive === true ? { keepalive: true } : {}),
        ...(signal == null ? {} : { signal })
      })
      if (deadline == null) response = await sent
      else {
        // The fetch the deadline gave up on settles unheard.
        sent.catch(() => undefined)
        response = await Promise.race([sent, deadline])
      }
    } catch (caught: unknown) {
      // The caller's own cancel is its own, never no signal.
      if (cancelled || (options.signal?.aborted === true && !expired))
        throw caught
      this.found(options, true)
      throw new HttpError(
        'offline',
        'Cannot reach TeamStation. Check your connection and try again.'
      )
    } finally {
      if (timer != null) clearTimeout(timer)
      options.signal?.removeEventListener('abort', callerAborted)
    }
    this.found(options, false)
    if (
      response.status === 401 &&
      !(method === 'POST' && path.startsWith('/auth/'))
    )
      this.onSessionRefused?.()

    // The connection can drop after the answer starts, while its body is
    // read, or stall there: a timed request's body is no signal once
    // nothing of it has arrived for the deadline (`bodyOf`). A slow body that
    // keeps arriving is read to its end. The status has arrived by then: a
    // refusal is still the server's answer, and only a success cut short is
    // as offline as a fetch that never reached the server.
    let text: string
    try {
      text = timed
        ? await bodyOf(response, this.requestDeadlineMs)
        : await response.text()
    } catch (caught: unknown) {
      // The caller's own cancel, as the body arrives, is its own too.
      if (
        !(caught instanceof DeadlinePassed) &&
        (cancelled || options.signal?.aborted === true)
      )
        throw caught
      if (caught instanceof DeadlinePassed) this.deadlineMissed()
      if (!response.ok) throw this.refusal(errorFrom(response.status, ''))
      this.found(options, true)
      throw new HttpError(
        'offline',
        'Cannot reach TeamStation. Check your connection and try again.'
      )
    }
    return this.answered(response.ok, response.status, text, cleaner)
  }

  /** An answer's body, read: the refusal it says, or its JSON, cleaned. */
  private answered<T>(
    ok: boolean,
    status: number,
    text: string,
    cleaner: Cleaner<T>
  ): T {
    if (!ok) throw this.refusal(errorFrom(status, text))
    if (text === '') return cleaner(undefined)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new HttpError('internal', 'The server sent something unreadable')
    }
    return cleaner(parsed)
  }

  /**
   * Sends a timed request over `xhr`: given up (`TimedOut`) once its answer
   * has not begun within the deadline, or its body has stopped arriving for
   * the deadline, and the request aborted, so nothing more of it is fetched.
   * The caller's `signal` aborts it as its own (`AbortError`); a request
   * that never left the device is a `TypeError`, as `fetch`'s is.
   */
  private async sendTimed(
    xhr: TimedRequest,
    method: string,
    path: string,
    headers: Record<string, string>,
    json: string | undefined,
    signal: AbortSignal | undefined
  ): Promise<{ status: number; text: string }> {
    return await new Promise((resolve, reject) => {
      let settled = false
      let begun = false
      let seen = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (
        outcome: () => { status: number; text: string }
      ): void => {
        if (settled) return
        settled = true
        if (timer != null) clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        try {
          resolve(outcome())
        } catch (error) {
          reject(error)
        }
      }
      const fail = (error: Error): void => {
        settle(() => {
          throw error
        })
      }
      // From the send, and again from each piece of the body that arrives.
      const wait = (): void => {
        if (timer != null) clearTimeout(timer)
        timer = setTimeout(() => {
          fail(
            new TimedOut(
              begun
                ? 'No body before the deadline'
                : 'No answer before the deadline',
              begun ? xhr.status : undefined
            )
          )
          xhr.abort()
        }, this.requestDeadlineMs)
        ;(timer as { unref?: () => void }).unref?.()
      }
      const cancel = (): void => {
        const error = new Error('The request was cancelled')
        error.name = 'AbortError'
        fail(error)
        xhr.abort()
      }
      const begin = (): void => {
        if (begun || xhr.status === 0) return
        begun = true
        wait()
      }
      xhr.onreadystatechange = () => {
        if (xhr.readyState >= 2) begin()
      }
      // A body still going up is the link working: its wait starts again,
      // and the answer's starts once it has all gone.
      if (xhr.upload != null)
        xhr.upload.onprogress = () => {
          if (!begun) wait()
        }
      xhr.onprogress = () => {
        begin()
        const length = xhr.responseText?.length ?? 0
        if (length > seen) {
          seen = length
          wait()
        }
      }
      xhr.onload = () => {
        if (xhr.status === 0) fail(new TypeError('Network request failed'))
        else
          settle(() => ({ status: xhr.status, text: xhr.responseText ?? '' }))
      }
      xhr.onerror = () => {
        fail(new TypeError('Network request failed'))
      }
      xhr.ontimeout = xhr.onerror
      xhr.onabort = () => {
        fail(new TypeError('Network request aborted'))
      }
      if (signal?.aborted === true) {
        cancel()
        return
      }
      signal?.addEventListener('abort', cancel)
      xhr.open(method, `${this.baseUrl}${path}`)
      // The session's cookie on the web, as `fetch`'s `include` sends it.
      xhr.withCredentials = true
      for (const [name, value] of Object.entries(headers))
        xhr.setRequestHeader(name, value)
      wait()
      xhr.send(json)
    })
  }

  /** A refusal, after telling `onUpdateRequired` of one this build is too old for. */
  private refusal(error: HttpError): HttpError {
    if (isUpdateRequired(error)) this.onUpdateRequired?.()
    if (isAgeRequired(error)) this.onAgeRequired?.()
    return error
  }
}

/**
 * Where a game counts (`GET /games/:gameId/division`): its division, and the
 * home and then the away team's division for the game, those they have.
 * An option's `canMove` says the caller may move it there, the answer's
 * that they may move it to any of them; `movable` that it is still before
 * the first pitch.
 */
export interface GameDivision {
  divisionId: string | null
  options: Array<{
    divisionId: string
    name: string
    teamId: string
    canMove: boolean
  }>
  canMove: boolean
  movable: boolean
}

const asGameDivision: Cleaner<GameDivision> = asObject({
  divisionId: asNullable(asString),
  options: asArray(
    asObject({
      divisionId: asString,
      name: asString,
      teamId: asString,
      canMove: asBoolean
    })
  ),
  canMove: asBoolean,
  movable: asBoolean
})

function guardiansPath(teamId: string, userId: string): string {
  return `/teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(userId)}/guardians`
}

function walkUpSongPath(teamId: string, userId: string): string {
  return `/teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(userId)}/walk-up-song`
}

function attachmentPath(attachmentId: string): string {
  return `/chat/attachments/${encodeURIComponent(attachmentId)}`
}

/** For the endpoints whose body carries nothing a caller needs. */
function chatPath(conversationId: string): string {
  return `/chat/conversations/${encodeURIComponent(conversationId)}`
}

const asUnknownOk: Cleaner<null> = () => null

/**
 * The failure a stream's `error` event carries: the error the server would
 * have answered with, or its status, as a `TessTurnError` when it says
 * whether the turn's message is kept.
 */
function streamError(value: unknown): HttpError {
  let error: HttpError
  try {
    const api = asApiError(value)
    error = new HttpError(api.code, api.message, api.details)
  } catch {
    const status = (value as { status?: unknown } | null)?.status
    error = errorFrom(typeof status === 'number' ? status : 500, '')
  }
  const kept = (value as { kept?: unknown } | null)?.kept
  return typeof kept === 'boolean' ? new TessTurnError(error, kept) : error
}

/**
 * Turns a failed response back into the same `HttpError` the server threw, so
 * a caller can branch on `code` rather than on a status number.
 */
function errorFrom(status: number, text: string): HttpError {
  let api: ApiError | undefined
  try {
    api = asApiError(JSON.parse(text))
  } catch {
    api = undefined
  }
  if (api != null) return new HttpError(api.code, api.message, api.details)
  const code =
    status === 401
      ? 'unauthorized'
      : status === 403
        ? 'forbidden'
        : status === 404
          ? 'notFound'
          : 'internal'
  return new HttpError(code, `The server answered ${status}`)
}

/*
 * Dictation's wire. One socket at `/api/v1/dictation` carries PCM and these
 * control frames up, and the reply frames down. Every frame names its `kind`,
 * and every frame about an utterance carries that utterance's `id`, so a reply
 * is never matched to the wrong sentence. Both ends clean with these.
 */

/** An LLM may offer at most this many answers to a question. */
export const MAX_ASK_OPTIONS = 5

const asNonEmpty: Cleaner<string> = raw => {
  const text = asString(raw)
  if (text.trim() === '') throw new TypeError('Expected a non-empty string')
  return text
}
/** Whatever a scope acts on. Each scope cleans its own target. */
const asTarget: Cleaner<Record<string, unknown>> = raw => {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError('Expected a target object')
  return raw as Record<string, unknown>
}
/** An action, checked by the scoring library's own cleaner. */
export const asWireAction: Cleaner<ScoringAction> = raw => {
  const cleaned = cleanAction(raw)
  if ('problem' in cleaned) throw new TypeError(cleaned.problem.message)
  return cleaned.action
}
/**
 * Roster commands as said, each checked by the scoring library's own
 * cleaner. One that does not clean is dropped, and the rest are kept.
 */
const asWireRoster: Cleaner<SaidRosterCommand[]> = raw => {
  if (!Array.isArray(raw)) throw new TypeError('Expected a list of commands')
  return raw.flatMap(item => {
    try {
      return [asSaidRosterCommand(item)]
    } catch {
      return []
    }
  })
}
const asProblem: Cleaner<Problem> = asObject({
  code: asLiteral(
    'unknownAction',
    'malformed',
    'notNow',
    'illegal',
    'unknownPlayer',
    'gameOver'
  ),
  message: asString
})

/** Opens an utterance. The context is the game as it stands right now. */
const asStartBody = asObject({
  id: asNonEmpty,
  scope: asNonEmpty,
  target: asTarget,
  context: asNonEmpty,
  tagOrder: asOptional(asArray(asGumboId)),
  /**
   * The scoring records the app can replay, as its scoring header lists them
   * (`SCORING_FEATURES`). An app that sends none is offered no action that
   * needs one.
   */
  scoringFeatures: asOptional(asString),
  /** Absent means the model the server is configured with. */
  model: asOptional(asDictationModel)
})
export type DictationStart = {
  kind: 'start'
  tagOrder?: number[]
  scoringFeatures?: string
} & Omit<ReturnType<typeof asStartBody>, 'tagOrder' | 'scoringFeatures'>
export const asDictationStart: Cleaner<DictationStart> = raw => {
  if ((raw as { kind?: unknown } | null)?.kind !== 'start')
    throw new TypeError('Expected a start frame')
  const { tagOrder, scoringFeatures, ...body } = asStartBody(raw)
  if (tagOrder != null && new Set(tagOrder).size !== tagOrder.length)
    throw new TypeError('Duplicate player tag identity')
  return {
    kind: 'start',
    ...body,
    ...(tagOrder == null ? {} : { tagOrder }),
    ...(scoringFeatures == null ? {} : { scoringFeatures })
  }
}

/** Retargets the recogniser. Sent ahead of the utterances that will use it. */
export interface DictationKeyterms {
  kind: 'keyterms'
  keyterms: string[]
}
export const asDictationKeyterms: Cleaner<DictationKeyterms> = raw => {
  if ((raw as { kind?: unknown } | null)?.kind !== 'keyterms')
    throw new TypeError('Expected a keyterms frame')
  return { kind: 'keyterms', ...asObject({ keyterms: asArray(asString) })(raw) }
}

/** Ends the audio of an utterance. */
export interface DictationRelease {
  kind: 'release'
  id: string
}
export const asDictationRelease: Cleaner<DictationRelease> = raw => {
  if ((raw as { kind?: unknown } | null)?.kind !== 'release')
    throw new TypeError('Expected a release frame')
  return { kind: 'release', ...asObject({ id: asNonEmpty })(raw) }
}

/** The scorer's reply to an `ask`: an option chosen, or the question dismissed. */
export const asDictationAnswer: Cleaner<
  | { kind: 'answer'; id: string; option: number }
  | { kind: 'dismiss'; id: string }
> = raw => {
  const kind = (raw as { kind?: unknown } | null)?.kind
  if (kind === 'dismiss')
    return { kind: 'dismiss', ...asObject({ id: asNonEmpty })(raw) }
  if (kind !== 'answer') throw new TypeError('Expected an answer or dismiss')
  const answer = asObject({ id: asNonEmpty, option: asNumber })(raw)
  if (!Number.isInteger(answer.option) || answer.option < 0)
    throw new TypeError('Expected an option index')
  return { kind: 'answer', ...answer }
}
export type DictationAnswer = ReturnType<typeof asDictationAnswer>

/** Any control frame the browser sends up. */
export type DictationUp =
  DictationStart | DictationKeyterms | DictationRelease | DictationAnswer
export const asDictationUp: Cleaner<DictationUp> = raw => {
  switch ((raw as { kind?: unknown } | null)?.kind) {
    case 'start':
      return asDictationStart(raw)
    case 'keyterms':
      return asDictationKeyterms(raw)
    case 'release':
      return asDictationRelease(raw)
    case 'answer':
    case 'dismiss':
      return asDictationAnswer(raw)
    default:
      throw new TypeError('Unknown dictation frame')
  }
}

const asAskOption: Cleaner<{
  label: string
  actions?: ScoringAction[]
}> = raw => {
  const { label, actions } = asObject({
    label: asNonEmpty,
    actions: asOptional(asArray(asWireAction))
  })(raw)
  return actions == null ? { label } : { label, actions }
}
/** Truncated rather than refused: a model has returned 14 for a limit of 5. */
const asAskOptions: Cleaner<Array<ReturnType<typeof asAskOption>>> = raw => {
  const options = asArray(asAskOption)(raw).slice(0, MAX_ASK_OPTIONS)
  if (options.length === 0) throw new TypeError('A question needs an option')
  return options
}

/** Every frame the route sends down. */
export type DictationReply =
  | { kind: 'partial'; id: string; text: string }
  | { kind: 'transcript'; id: string; text: string }
  | {
      kind: 'actions'
      id: string
      transcript: string
      actions: ScoringAction[]
      /**
       * Roster commands as said, for the client to find the players of and
       * stage on its roster screen.
       */
      roster?: SaidRosterCommand[]
      dropped: Problem[]
      /** Take back the last thing scored, as Undo does, before the actions. */
      undo?: boolean
    }
  | {
      kind: 'ask'
      id: string
      question: string
      options: Array<{ label: string; actions?: ScoringAction[] }>
    }
  | { kind: 'error'; id: string | null; message: string }
export const asDictationReply: Cleaner<DictationReply> = raw => {
  const kind = (raw as { kind?: unknown } | null)?.kind
  switch (kind) {
    case 'partial':
    case 'transcript':
      return { kind, ...asObject({ id: asNonEmpty, text: asString })(raw) }
    case 'actions': {
      const { roster, undo, ...rest } = asObject({
        id: asNonEmpty,
        transcript: asString,
        actions: asArray(asWireAction),
        roster: asOptional(asWireRoster),
        dropped: asOptional(asArray(asProblem), () => []),
        undo: asOptional(asBoolean)
      })(raw)
      return {
        kind,
        ...rest,
        ...(roster == null ? {} : { roster }),
        ...(undo === true ? { undo } : {})
      }
    }
    case 'ask':
      return {
        kind,
        ...asObject({
          id: asNonEmpty,
          question: asNonEmpty,
          options: asAskOptions
        })(raw)
      }
    case 'error':
      return {
        kind,
        ...asObject({ id: asNullable(asString), message: asString })(raw)
      }
    default:
      throw new TypeError('Unknown dictation reply')
  }
}
