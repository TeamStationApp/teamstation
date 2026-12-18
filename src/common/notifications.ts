import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asObject,
  asOptional,
  asString
} from 'cleaners'

import { asLiteral } from './asLiteral'
import type { GameRequestTerms } from './gameApprovals'
import type { GroupRef } from './groupCreation'
import type { ParentAction, ParentPreview } from './groupLinks'
import type { RoleFlag } from './roles'

/** Who is asked to be a guardian: an account, or an address. */
export type GuardianInput = { userId: string } | { email: string }

/**
 * The body of `POST /relationship-requests`. A guardian invitation comes from
 * a team its sender coaches; a guardian, membership or videographer request,
 * which a person sends for themselves, has no sender.
 */
export type RelationshipRequestInput =
  | GroupRequestInput
  | { kind: 'membership'; teamId: string; idempotencyKey: string }
  | { kind: 'videographer'; teamId: string; idempotencyKey: string }
  | {
      kind: 'guardian'
      playerUserId: string
      guardian: GuardianInput
      sender?: { kind: 'team'; id: string }
      idempotencyKey: string
    }

type GroupRequestInput = {
  sender: GroupRef
  confirmBoth?: boolean
  idempotencyKey: string
} & (
  | {
      kind: 'parent'
      actions: ParentAction[]
      expected?: Record<string, string>
    }
  | { kind: 'participation'; teamId: string; divisionId: string }
  | {
      kind: 'person'
      recipientEmail: string
      admin: boolean
      flags: RoleFlag[]
    }
  | ({ kind: 'promotion'; teamId: string } & (
      | { recipientUserId: string; recipientEmail?: never }
      | { recipientEmail: string; recipientUserId?: never }
    ))
)

export type RequestTerms =
  | GameRequestTerms
  | { kind: 'membership'; teamId: string; userId: string }
  | { kind: 'videographer'; teamId: string; userId: string }
  | { kind: 'parent'; preview: ParentPreview }
  | {
      kind: 'participation'
      divisionId: string
      teamId: string
      range: {
        startsOn: string | null
        endsOn: string | null
        timezone: string
      }
    }
  | { kind: 'promotion'; teamId: string; recipientUserId: string }
  | {
      kind: 'person'
      scope: GroupRef
      recipientEmail: string
      recipientUserId: string | null
      admin: boolean
      flags: RoleFlag[]
    }
  | GuardianTerms

/** Who was told of a player add: the tier of its approvers that had anybody. */
export type PlayerAddTold = 'guardians' | 'player' | 'coaches'

/** The line that says who was told, for the screen that made the add. */
export function playerAddToldWords(told: PlayerAddTold = 'guardians'): string {
  switch (told) {
    case 'guardians':
      return 'Their guardians were notified.'
    case 'player':
      return 'They were notified.'
    case 'coaches':
      return 'Their coaches were notified.'
  }
}

/**
 * A roster manager putting a player who already exists onto their team
 * (`roster`) or into one game for one side (`pool`). Applied at once and told
 * to the player's guardians, who may reject it; after a rejection the same
 * team's next add of that player waits for their approval instead. Not an
 * invitation, so not among `RequestTerms`: only the notice code reads it.
 */
export interface PlayerAddTerms {
  kind: 'playerAdd'
  mode: 'roster' | 'pool'
  userId: string
  teamId: string
  gameId?: string
  side?: 'away' | 'home'
  jersey: string | null
  positions: string[]
  /** The row the add landed on: gone or no player's, the add no longer stands. */
  membershipId?: string
  /** Whether the add made the membership, so a rejection removes it whole. */
  createdMembership?: boolean
  /** The jersey and positions a membership held before the add, to restore. */
  previous?: { jersey: string | null; positions: string[] }
  /**
   * The team's name as it stood when the add was made, for the notices. The
   * player's name is never kept: a notice reads it from `users`.
   */
  teamName: string
}

/**
 * The guardian is an account, with the address it was invited by when it was
 * invited by one, or an address no account has verified yet, bound to the
 * account that accepts.
 */
export interface GuardianTerms {
  kind: 'guardian'
  playerUserId: string
  guardian: { userId: string; email?: string } | { email: string }
}

export interface RelationshipInvitation {
  /** Absent for a guardian or membership request sent on one’s own behalf. */
  sender?: GroupRef
  terms: RequestTerms
  confirmBoth?: boolean
  idempotencyKey: string
}
/**
 * The notification source type of a reminder to upload a phone's recording of
 * one camera angle. One per stream, to the stream's owner only.
 */
export const RECORDING_UPLOAD = 'recordingUpload'
export const CHAT_DEVICE_APPROVAL = 'chatDeviceApproval'

/**
 * The notification source type of a warning that a phone's unuploaded copy of
 * one camera angle reaches its 30-day limit in 3 days. One per stream, to the
 * stream's owner only.
 */
export const LOCAL_COPY_EXPIRING = 'localCopyExpiring'

/**
 * The Auto-Scheduler's notices: claims on a venue, a game's field warnings
 * and the league's schedule. Each lights the bell until it is opened, and
 * names what it opens.
 */
export const SCHEDULING_NEWS = [
  'venueClaim',
  'venueOwnerRequest',
  'venueClaimDecided',
  'fieldWarning',
  'scheduleNeedsAttention',
  'schedulePublished'
] as const
export type SchedulingNews = (typeof SCHEDULING_NEWS)[number]
export function isSchedulingNews(type: string): type is SchedulingNews {
  return (SCHEDULING_NEWS as readonly string[]).includes(type)
}

/**
 * Umpire Management notices, to the league admins who chose them for
 * themselves: the daily digest of games still missing umpires, which waits in
 * Pending until dismissed (the next day's replaces it), and an umpire signing
 * up or withdrawing, which are History from the start. Each names its league
 * and a game (the digest's first), and opens the league's umpire schedule on
 * that game.
 */
export const UMPIRE_MISSING_SLOTS = 'umpireMissingSlots'
export const UMPIRE_SIGN_UP = 'umpireSignUp'
export const UMPIRE_WITHDRAW = 'umpireWithdraw'
export const UMPIRE_NOTICES = [
  UMPIRE_MISSING_SLOTS,
  UMPIRE_SIGN_UP,
  UMPIRE_WITHDRAW
] as const
export type UmpireNotice = (typeof UMPIRE_NOTICES)[number]
export function isUmpireNotice(type: string): type is UmpireNotice {
  return (UMPIRE_NOTICES as readonly string[]).includes(type)
}

const cleanNotification = asObject({
  id: asString,
  requestId: asString,
  type: asString,
  title: asString,
  description: asString,
  sentAt: asString,
  expiresAt: asString,
  status: asLiteral(
    'pending',
    'accepted',
    'declined',
    'expired',
    'cancelled',
    'superseded',
    'applied'
  ),
  canAct: asBoolean,
  /**
   * On a change made at once that you may still reject (`status` `applied`):
   * true until `rejectUntil`. Absent from older servers, which is false.
   */
  canReject: asOptional(asBoolean, false),
  rejectUntil: asOptional(asEither(asNull, asString), null),
  canWithdraw: asBoolean,
  canResend: asBoolean,
  viewed: asBoolean,
  /**
   * On a notification that somebody added you to a team, division or league
   * (`type` `grant`): that level, while you are still in it, so you can
   * leave it from here. Null once you have left, and on every other kind.
   */
  leave: asOptional(
    asEither(
      asNull,
      asObject({
        kind: asLiteral('league', 'division', 'team'),
        id: asString,
        name: asString
      })
    ),
    null
  ),
  /**
   * On a `recordingUpload` reminder: the game and the angle's stream. On an
   * umpire notice: the game it opens on, with `leagueId`.
   */
  gameId: asOptional(asString),
  liveStreamId: asOptional(asString),
  /** On a scheduling notice: what it opens. On an umpire notice, its league. */
  venueId: asOptional(asString),
  leagueId: asOptional(asString),
  divisionId: asOptional(asString),
  teamId: asOptional(asString)
})
type Cleaned = ReturnType<typeof cleanNotification>
export type Notification = Omit<
  Cleaned,
  | 'canReject'
  | 'rejectUntil'
  | 'leave'
  | 'gameId'
  | 'liveStreamId'
  | 'venueId'
  | 'leagueId'
  | 'divisionId'
  | 'teamId'
> & {
  canReject?: boolean
  rejectUntil?: string | null
  leave?: Cleaned['leave']
  gameId?: string
  liveStreamId?: string
  venueId?: string
  leagueId?: string
  divisionId?: string
  teamId?: string
}
export const asNotification: (raw: unknown) => Notification = cleanNotification
export const asNotificationPage = asObject({
  items: asArray(asNotification),
  hasPending: asBoolean,
  nextCursor: (raw: unknown): string | null =>
    raw == null ? null : asString(raw)
})
