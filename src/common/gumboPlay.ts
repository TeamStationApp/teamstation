import {
  asArray,
  asBoolean,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { asLiteral } from './asLiteral'
import { isFenceDistance } from './fenceDistance'
import { asGameRulesForGame, type GameRulesForGame } from './gameRules/forGame'
import {
  type GumboEventType,
  isGumboEventType,
  isLegacyEventType,
  LEGACY_EVENT_TYPES,
  type LegacyEventType
} from './gumboEventTypes'
import { asScoringMutation } from './scoring/scoringMutation'
import { asGumboId } from './userId'

/** The largest `integer` Postgres stores. */
const MAX_INT4 = 2147483647

/** `YYYY-MM-DD`, then optionally a time and a zone, as ISO 8601 writes it. */
const ISO_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/

/** A count Postgres can hold in an `integer`: 0 up to `MAX_INT4`. */
export function asCount(raw: unknown): number {
  if (
    typeof raw !== 'number' ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw > MAX_INT4
  ) {
    throw new TypeError(
      `Expected an integer from 0 to ${MAX_INT4}, got ${JSON.stringify(raw)}`
    )
  }
  return raw
}

/**
 * An ISO-8601 time Postgres accepts. `Date.parse` rolls an impossible date
 * such as 31 February over into March, so the date is checked on its own.
 */
export function asIsoTime(raw: unknown): string {
  const match = typeof raw === 'string' ? ISO_TIME.exec(raw) : null
  if (match == null || Number.isNaN(Date.parse(match[0]))) {
    throw new TypeError(`Expected an ISO-8601 time, got ${JSON.stringify(raw)}`)
  }
  const [year, month, day] = [match[1], match[2], match[3]].map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new TypeError(`Expected an ISO-8601 time, got ${match[0]}`)
  }
  return match[0]
}

/**
 * A listed event type, or a legacy code the scoring engine and older imports
 * still send. `asPostEventsBody` stores a legacy code as the listed one.
 */
function asEventType(raw: unknown): GumboEventType | LegacyEventType {
  if (typeof raw !== 'string') {
    throw new TypeError(`Expected an event type, got ${JSON.stringify(raw)}`)
  }
  if (!isGumboEventType(raw) && !isLegacyEventType(raw)) {
    throw new TypeError(`Expected a known event type, got ${raw}`)
  }
  return raw
}

/** Absent passes; anything else, `null` included, has to pass `cleaner`. */
function asAbsentOr<T>(cleaner: Cleaner<T>): Cleaner<T | undefined> {
  return raw => (raw === undefined ? undefined : cleaner(raw))
}

/**
 * Absent stays absent and `null` stays `null`, so the document is stored as it
 * was sent. Anything else has to pass `cleaner`.
 */
function asNullable<T>(cleaner: Cleaner<T>): Cleaner<T | null | undefined> {
  return raw => (raw == null ? raw : cleaner(raw))
}

/** A player named by a play, whose id the `events` trigger copies out. */
const asPlayer = asAbsentOr(asObject({ id: asNullable(asGumboId) }).withRest)

/**
 * Who a credit names. A credit names people by `creditUserId` alone, so a
 * credit that carries any service's player id — a key ending `PlayerId` — is
 * refused rather than stored beside it.
 */
function asCreditPerson(raw: unknown): unknown {
  if (isRecord(raw) && Object.keys(raw).some(key => key.endsWith('PlayerId'))) {
    throw new TypeError('credits name people by creditUserId')
  }
  return raw
}

/**
 * Who sent a post: `teamstation`, `manual`, or an outside system's own short
 * name, spelled as an external id's system is.
 */
function asSourceSystem(raw: unknown): string {
  const system = asString(raw)
  if (!/^[a-z][a-zA-Z0-9]{0,31}$/.test(system)) {
    throw new TypeError(`Not a system name: ${system}`)
  }
  return system
}

/**
 * One Gumbo play. Extra keys stay, at every level, because the document is
 * stored whole. The event type is one on the list in `gumboEventTypes.ts`, or
 * a legacy code that list names.
 *
 * Every field the `events` table casts in a generated column, or its trigger
 * copies into a typed column, is checked here. A value Postgres cannot cast
 * would otherwise fail inside the write as a 500 rather than a 400 that names
 * the play.
 */
const asGumboPlayShape = asObject({
  about: asObject({
    atBatIndex: asCount,
    inning: asNullable(asCount),
    halfInning: asNullable(asLiteral('top', 'bottom')),
    halfOuts: asAbsentOr(asCount),
    isScoringPlay: asAbsentOr(asBoolean),
    startTime: asNullable(asIsoTime),
    endTime: asNullable(asIsoTime)
  }).withRest,
  result: asObject({
    eventType: asEventType,
    awayScore: asNullable(asCount),
    homeScore: asNullable(asCount),
    rbi: asNullable(asCount),
    description: asAbsentOr(asString)
  }).withRest,
  count: asAbsentOr(
    asObject({
      outs: asNullable(asCount),
      balls: asNullable(asCount),
      strikes: asNullable(asCount)
    }).withRest
  ),
  credits: asAbsentOr(
    asArray(
      asObject({
        teamId: asNullable(asString),
        creditUserId: asNullable(asGumboId),
        credit: asCreditPerson
      }).withRest
    )
  ),
  matchup: asAbsentOr(
    asObject({ batter: asPlayer, pitcher: asPlayer }).withRest
  ),
  runners: asAbsentOr(
    asArray(
      asObject({
        details: asAbsentOr(asObject({ runner: asPlayer }).withRest)
      }).withRest
    )
  )
}).withRest

/**
 * A play as it is stored: every object keeps the keys it was sent, and a
 * field the cleaner lets be absent may be left out rather than set to
 * `undefined`.
 */
type Stored<T> =
  T extends ReadonlyArray<infer E>
    ? Array<Stored<E>>
    : T extends object
      ? {
          [K in keyof T as undefined extends T[K] ? K : never]?: Stored<T[K]>
        } & {
          [K in keyof T as undefined extends T[K] ? never : K]: Stored<T[K]>
        } & Record<string, unknown>
      : T

/** The checked fields, and whatever else the sender put in the document. */
export type GumboPlay = Stored<ReturnType<typeof asGumboPlayShape>>

/**
 * Whether a play only carries the score its game was reopened with, and says
 * so (`carriedScore`). An import can hold a `score_correction` of its own,
 * which tells of runs its other plays do not.
 */
export const isCarriedScore = (play: {
  result?: { eventType?: unknown; carried?: unknown }
}): boolean =>
  play.result?.eventType === 'score_correction' && play.result.carried === true

/** Checks one play, and names it by its `about.atBatIndex` when it fails. */
export function asGumboPlay(raw: unknown): GumboPlay {
  try {
    return asGumboPlayShape(raw)
  } catch (error) {
    const about = isRecord(raw) ? raw.about : undefined
    const index = isRecord(about) ? about.atBatIndex : undefined
    const name =
      typeof index === 'number' && Number.isInteger(index)
        ? `play ${index}`
        : 'a play'
    const why = error instanceof Error ? error.message : String(error)
    throw new TypeError(`${name}: ${why}`)
  }
}

/** What a stored play holding only a lineup change carries as its result. */
export const SUBSTITUTION_TYPES = [
  'offensive_substitution',
  'defensive_substitution',
  'defensive_switch',
  'pitching_substitution',
  'ts_batting_order'
] as const

/**
 * Whether a stored play has a result of its own, not only a lineup change:
 * `isRealPlaySql`, of a play already read.
 */
export function isRealPlay(gumbo: unknown): boolean {
  const type = (gumbo as { result?: { eventType?: string } } | null)?.result
    ?.eventType
  return !(SUBSTITUTION_TYPES as readonly unknown[]).includes(type)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The at-bat still in progress: a Gumbo play with no outcome yet. It is stored
 * on the game, never as an `events` row, so every row is a completed play.
 * Only its place in the game is checked; the rest is kept as sent.
 */
const asCurrentPlayShape = asObject({
  about: asObject({
    atBatIndex: asCount,
    inning: asNullable(asCount),
    halfInning: asNullable(asLiteral('top', 'bottom')),
    isComplete: asLiteral(false)
  }).withRest
}).withRest

/** The at-bat in progress, stored the same way as a completed play. */
export type CurrentPlay = Stored<ReturnType<typeof asCurrentPlayShape>>

export function asCurrentPlay(raw: unknown): CurrentPlay {
  try {
    return asCurrentPlayShape(raw)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    throw new TypeError(`the current play: ${why}`)
  }
}

const asPostEventsShape = asObject({
  plays: asArray(asGumboPlay),
  source: asOptional(
    asObject({
      system: asOptional(asSourceSystem)
    })
  ),
  /**
   * `replace`, the default, is a finished game arriving whole: every stored
   * play the body does not name is deleted. `live` is a game being scored:
   * the plays sent are written in place, and only the indexes in `remove`
   * are deleted.
   */
  mode: asOptional(asLiteral('replace', 'live'), 'replace'),
  remove: asOptional(asArray(asCount)),
  /** On a live post: the at-bat in progress, or null when there is none. */
  currentPlay: (raw: unknown): CurrentPlay | null | undefined =>
    raw === undefined ? undefined : raw === null ? null : asCurrentPlay(raw),
  /**
   * The fence, in feet, the plays' distances were sized by: the game's
   * `gameData.venue.fieldInfo.center`, which the plays do not carry. The
   * game's first plays fix its fence at this one. Anything but whole feet
   * from 1 to 600 is left out, and the game's own fence is fixed instead.
   */
  fenceDistanceFt: (raw: unknown): number | undefined =>
    isFenceDistance(raw) ? raw : undefined,
  /**
   * The rules the plays were folded with, as the server served them for the
   * game. A game's first scored post locks them in; a later post whose rules
   * fold otherwise than the locked ones is refused as stale. Rules that do
   * not read are left out, as a post with none, and the server locks its own.
   */
  rules: (raw: unknown): GameRulesForGame | undefined =>
    asGameRulesForGame(raw) ?? undefined,
  /**
   * On a live post: the lineups digest the sender last read or saved. When
   * the game's lineups have moved on since, the post is refused, so a
   * scorer's save never undoes a lineup somebody else saved meanwhile.
   */
  scoringMutation: asOptional(asScoringMutation),
  scoringHistory: asOptional(asArray(asGumboPlay)),
  scoringBase: (raw: unknown) =>
    raw === undefined
      ? undefined
      : raw === null
        ? null
        : asScoringMutation(raw),
  lineupsBase: asOptional(asString),
  /**
   * On a live post: the play generation the sender opened the game on. A
   * game reset since refuses the post. An older app sends none.
   */
  generation: asOptional(asCount),
  /**
   * A node administrator's repair of a final game an outside scorer posted:
   * its plays are replaced whole, and the game stays final and its owner's.
   * Only with `mode: 'replace'`; the route refuses anybody else.
   */
  replaceFinal: asOptional(asBoolean)
})

/** A checked post. A body built by hand may leave out `rules`, as a post without them. */
export type PostEventsBody = Omit<
  ReturnType<typeof asPostEventsShape>,
  'rules'
> & { rules?: GameRulesForGame }

/**
 * `holder` with a legacy `eventType` renamed to its listed code, or `holder`
 * itself when there is nothing to rename.
 */
function listedIn(holder: Record<string, unknown>): Record<string, unknown> {
  const eventType = holder.eventType
  return typeof eventType === 'string' && isLegacyEventType(eventType)
    ? { ...holder, eventType: LEGACY_EVENT_TYPES[eventType] }
    : holder
}

/**
 * The document with a legacy event type renamed to its listed code in its
 * result and in each runner's details, or the document itself when there is
 * nothing to rename. Only those fields change: the `teamStation` record keeps
 * the engine's own vocabulary, and the credits keep theirs.
 */
function withListedEventType<T extends Record<string, unknown>>(play: T): T {
  let renamed = play
  const result = play.result
  if (isRecord(result) && listedIn(result) !== result)
    renamed = { ...renamed, result: listedIn(result) }
  const runners = play.runners
  if (Array.isArray(runners)) {
    const listed = runners.map((runner: unknown) =>
      isRecord(runner) &&
      isRecord(runner.details) &&
      listedIn(runner.details) !== runner.details
        ? { ...runner, details: listedIn(runner.details) }
        : runner
    )
    if (listed.some((runner, i) => runner !== runners[i]))
      renamed = { ...renamed, runners: listed }
  }
  return renamed
}

/**
 * Checks a post, and renames the legacy event types in it, so every play and
 * current play stored carries a listed code.
 */
export function asPostEventsBody(raw: unknown): PostEventsBody {
  const body = withListedEventTypes(
    asPostEventsShape(withTeamStationNames(raw))
  )
  if (body.mode === 'replace') {
    if (body.remove !== undefined)
      throw new TypeError('remove is for a live post')
    if (body.currentPlay !== undefined)
      throw new TypeError('currentPlay is for a live post')
  } else if (body.replaceFinal === true)
    throw new TypeError('replaceFinal replaces a game whole, not live')
  const posted = new Set(body.plays.map(play => play.about.atBatIndex))
  if ((body.remove ?? []).some(index => posted.has(index)))
    throw new TypeError('A play is both posted and removed')
  return body
}

/**
 * A post from an app built before TeamStation, in TeamStation's words: the
 * three extension codes as `ts_`, the engine's record as `teamStation`, and
 * the scoring system as `teamstation`, wherever in the post they appear. It
 * is the same rewrite migration 047 made to the plays already stored, so a
 * play from an old app is stored exactly as a migrated one is.
 */
export function withTeamStationNames(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object') return raw
  const text = JSON.stringify(raw)
  if (
    !/"(gs_manual_placement|gs_batter_out|gs_batting_order|gameStation|gamestation)"/.test(
      text
    )
  )
    return raw
  return JSON.parse(
    text
      .replace(/"gs_(manual_placement|batter_out|batting_order)"/g, '"ts_$1"')
      .replace(/"gameStation"/g, '"teamStation"')
      .replace(/"gamestation"/g, '"teamstation"')
  ) as unknown
}

function withListedEventTypes(body: PostEventsBody): PostEventsBody {
  return {
    ...body,
    plays: body.plays.map(withListedEventType),
    ...(body.currentPlay == null
      ? {}
      : { currentPlay: withListedEventType(body.currentPlay) })
  }
}
