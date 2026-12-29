import type { Pushed } from '../App'
import { identityOf, type Presentation } from './stackScene'

type Ids<Name extends Pushed['name']> = (
  frame: Pushed & { name: Name }
) => ReadonlyArray<string | undefined>

/**
 * The fields that pick out what each screen shows. Every screen is listed, so
 * a new one cannot be added without saying which of its fields those are;
 * the rest change in place and keep the screen's scene.
 */
const SCREEN_IDS: { [Name in Pushed['name']]: Ids<Name> } = {
  leagueUmpires: frame => [frame.id],
  umpireNoteTypes: frame => [frame.id],
  umpireTypes: frame => [frame.id],
  umpireLevels: frame => [frame.id],
  umpireRequirements: frame => [frame.id],
  umpireRequirementEdit: frame => [frame.id],
  umpireNotifications: frame => [frame.id],
  umpireSchedule: frame => [frame.id],
  sponsorFeatures: frame => [frame.id],
  sponsorLogos: frame => [frame.id],
  sponsorReels: frame => [frame.id],
  sponsorEventStream: frame => [frame.id],
  groupAddPeople: frame => [frame.kind, frame.id],
  groupInvites: frame => [frame.kind, frame.id],
  teamCreatePlayer: frame => [frame.id],
  teamAddPlayer: frame => [frame.id],
  groupLocation: frame => [frame.kind, frame.id],
  playingTimeRules: frame => [frame.kind, frame.id],
  gameRules: frame => [frame.kind, frame.id],
  nodeAdministration: () => [],
  userManagement: () => [],
  adminAccount: frame => [frame.userId],
  createGame: frame => [frame.kind, frame.id, frame.gameId],
  gameSettings: frame => [frame.gameId],
  promoteExternal: frame => [frame.id],
  discover: frame => [frame.kind],
  group: frame => [frame.kind, frame.id],
  groupSettings: frame => [frame.kind, frame.id],
  createGroup: frame => [frame.kind],
  groupLink: frame => [
    frame.kind,
    frame.id,
    frame.targetKind,
    frame.relationship,
    frame.direction
  ],
  season: frame => [frame.seasonId],
  seasonSettings: frame => [frame.seasonId],
  seasonPlayers: frame => [frame.seasonId],
  createSeason: frame => [frame.leagueId],
  notifications: () => [],
  leagueAssessments: frame => [
    frame.leagueId,
    frame.seasonId,
    frame.recordId,
    frame.page ?? 'overview'
  ],
  leagueDrafts: frame => [frame.leagueId, frame.seasonId, frame.recordId],
  autoScheduler: frame => [frame.leagueId, frame.seasonId ?? ''],
  fieldManager: frame => [frame.leagueId],
  schedulerLeagues: frame => [frame.leagueId],
  schedulerSeasons: frame => [frame.leagueId, frame.seasonLeagueId],
  schedulerGroups: frame => [frame.leagueId],
  schedulerRanks: frame => [frame.leagueId, frame.rankLeagueId, frame.kind],
  divisionPractices: frame => [frame.leagueId, frame.divisionId],
  scheduleDivision: frame => [frame.leagueId, frame.divisionId],
  practicePreview: frame => [frame.leagueId, frame.previewId],
  schedulePreview: frame => [frame.leagueId, frame.previewId],
  venue: frame => [frame.venueId],
  venuePlace: frame => [frame.placeId],
  venueField: frame => [frame.venueId, frame.fieldId],
  leagueFieldTimes: frame => [frame.venueId, frame.fieldId, frame.leagueId],
  notification: frame => [frame.id],
  scoreGame: frame => [frame.gameId],
  scoreOptions: frame => [frame.gameId],
  coachGame: frame => [frame.gameId, frame.teamId],
  gameReplay: frame => [frame.gameId],
  djGame: frame => [frame.gameId],
  scoreboardOverride: frame => [frame.gameId],
  practiceSetup: () => [],
  // Each Start's game is a screen of its own, though they share an address.
  practiceGame: frame => [String(frame.start)],
  division: frame => [frame.division.id],
  team: frame => [frame.team.id],
  game: frame => [frame.gameId],
  account: () => [],
  teamStationTv: () => [],
  apiKeyNew: () => [],
  chatDevices: () => [],
  chatLink: () => [],
  chatNew: () => [],
  // Its title is written in place once known.
  conversation: frame => [frame.conversationId],
  chatMembers: frame => [frame.conversationId],
  chatInfo: frame => [frame.conversationId],
  chatReports: () => [],
  player: frame => [frame.userId],
  walkUpSong: frame => [frame.teamId, frame.userId],
  person: frame => [frame.kind, frame.id, frame.userId]
}

/** Which screen a pushed frame is, for its scene key (`frameKey`). */
export function screenIdentity(frame: Pushed): string {
  // A venue registered from the place's own screen is still that screen.
  if (frame.name === 'venue' && frame.openedAs != null)
    return ownIdentity({ name: 'venuePlace', placeId: frame.openedAs })
  return ownIdentity(frame)
}

/** Which screen a frame's address names, whatever it was opened as. */
function ownIdentity(frame: Pushed): string {
  const ids = SCREEN_IDS[frame.name] as (
    frame: Pushed
  ) => ReturnType<Ids<Pushed['name']>>
  return identityOf(frame.name, ids(frame))
}

/**
 * A stack rebuilt from an address, whose venue frames keep the place the held
 * stack's frame of the same venue was opened as: the address does not say it,
 * and without it browser Back would draw that venue as another screen. The
 * same venue may be held twice, opened from its field again: the frame meant
 * is the last one no higher than the screen the address names.
 */
export function keepOpenedAs(
  held: readonly Pushed[],
  rebuilt: Pushed[]
): Pushed[] {
  const top = rebuilt.at(-1)
  const at =
    top == null
      ? -1
      : held.findLastIndex(item => ownIdentity(item) === ownIdentity(top))
  const under = at < 0 ? held : held.slice(0, at + 1)
  return rebuilt.map(frame => {
    if (frame.name !== 'venue') return frame
    const same = under.findLast(
      item => item.name === 'venue' && item.venueId === frame.venueId
    )
    return same?.name === 'venue' && same.openedAs != null
      ? { ...frame, openedAs: same.openedAs }
      : frame
  })
}

/**
 * How a frame comes on. The scorer rises over everything, a practice game's
 * too; Add Player's own sheet rises from the bottom, so the screen beneath it
 * stays where it is.
 */
export function presentationOf(frame: Pushed | undefined): Presentation {
  return frame?.name === 'scoreGame' ||
    frame?.name === 'practiceGame' ||
    frame?.name === 'teamAddPlayer'
    ? 'cover'
    : 'push'
}

/** The chat list and a conversation drawn beside it: one scene. */
export const CHAT_WORKSPACE_KEY = 'chat:workspace'

/**
 * Whether a frame of `tab`'s stack (`undefined` for its root) is the chat
 * workspace's single scene. Wide, `ChatWorkspace` shows the chat list and a
 * chat side by side, and picking another chat changes the one beside the
 * list: as one scene it keeps its list and its place in it, with nothing
 * sliding. Narrower it shows one at a time, and a chat is pushed over the
 * list like any other screen.
 */
export function inChatWorkspace(
  tab: string,
  frame: Pushed | undefined,
  wide: boolean
): boolean {
  if (!wide) return false
  return frame == null ? tab === 'chat' : frame.name === 'conversation'
}

/**
 * How the chat scenes are keyed at a width, so that the chat on top is the
 * same scene on both sides of `CHAT_WIDE_WIDTH`: a tablet that is turned keeps
 * what is open in it, a video playing full screen too.
 */
export interface ChatSceneKeys {
  wide: boolean
  /**
   * The chat that was on top as the width last crossed: the key it has as any
   * other screen, and the one it had then. Wide, that is the workspace's key;
   * narrower, this chat's.
   */
  kept?: { own: string; key: string }
}

/** A frame's scene key, given the one it has as any other screen (`own`). */
export function chatSceneKey(
  keys: ChatSceneKeys,
  tab: string,
  frame: Pushed | undefined,
  own: string
): string {
  const { wide, kept } = keys
  if (inChatWorkspace(tab, frame, wide)) return kept?.key ?? CHAT_WORKSPACE_KEY
  if (kept == null || frame?.name !== 'conversation') return own
  if (own === kept.own) return kept.key
  // Another chat was picked while it was wide, and holds this one's key.
  return own === kept.key ? `${own}+` : own
}

/** The keys from a render on in which the width has crossed. */
export function crossedChatScenes(
  before: ChatSceneKeys,
  tab: string,
  top: Pushed | undefined,
  own: string
): ChatSceneKeys {
  return {
    wide: !before.wide,
    kept:
      top?.name === 'conversation'
        ? { own, key: chatSceneKey(before, tab, top, own) }
        : undefined
  }
}
