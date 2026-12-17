import type { Kysely } from 'kysely'

import { asTimedBlackouts } from '../../common/blackouts'
import { notFound } from '../../common/errors'
import { effectiveAvailability } from '../../common/fieldAvailability'
import { calendarDateText } from '../../common/groupCreation'
import { asLeagueFieldWindows } from '../../common/leagueFieldWindows'
import type {
  LeagueTimes,
  LeagueTimesLeague
} from '../../common/leagueTimesSummary'
import { asWeeklyHours } from '../../common/venues'
import { asWindowPeriods } from '../../common/windowPeriods'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { imageUrl, TILE_SIZE } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { byVenueSql } from './mainFields'
import { liveClaims, ownershipOf } from './ownership'
import { venueDefaults } from './venues'

/** Stored calendar dates as `YYYY-MM-DD`. */
function datesOf(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.map(value => calendarDateText(value)!).sort()
    : []
}

/**
 * Every league's times for a live field of the venue, to anyone signed in:
 * one row per league that has set times for it (its date windows, blackout
 * dates or timed blackouts), its owners first, oldest claim first, then the
 * rest by name, and the leagues the viewer administers that have set none.
 * `askedLeagueId` is the league a league's own screen shows, answered as
 * `asked` whether it is listed or not, or null when no such league exists.
 * A field that is deleted, or not on this venue, is not found.
 */
export async function leagueTimesOf(
  db: Kysely<Database>,
  actor: Actor,
  venueId: string,
  fieldId: string,
  options: { askedLeagueId?: string; clock?: Clock; space: SpaceSettings }
): Promise<LeagueTimes> {
  const clock = options.clock ?? realClock
  const field = await db
    .selectFrom('venue_fields')
    .innerJoin('venues', 'venues.id', 'venue_fields.venue_id')
    .selectAll('venues')
    .select([
      'venue_fields.name as field_name',
      'venue_fields.starts_on',
      'venue_fields.ends_on',
      'venue_fields.hours',
      'venue_fields.windows',
      'venue_fields.blackouts',
      'venue_fields.timed_blackouts',
      byVenueSql('venue_fields').as('by_venue')
    ])
    .where('venue_fields.id', '=', fieldId)
    .where('venue_fields.venue_id', '=', venueId)
    .where('venue_fields.deleted_at', 'is', null)
    .executeTakeFirst()
  if (field == null) throw notFound('Choose a field')
  // The windows the field's owners give it, which a league with no times of
  // its own schedules on, and which an owner's own times start from.
  const { windows: fieldWindows = [] } = effectiveAvailability(
    venueDefaults(field),
    {
      startsOn: calendarDateText(field.starts_on),
      endsOn: calendarDateText(field.ends_on),
      windows: field.windows == null ? null : asWindowPeriods(field.windows),
      hours: field.hours == null ? null : asWeeklyHours(field.hours),
      timedBlackouts: asTimedBlackouts(field.timed_blackouts ?? []),
      blackouts: datesOf(field.blackouts)
    }
  )
  const owners = ownershipOf(await liveClaims(db, [venueId]), clock).owners.map(
    claim => claim.league_id
  )
  const rows = await db
    .selectFrom('league_field_windows')
    .select(['league_id', 'windows', 'blackouts', 'timed_blackouts'])
    .where('field_id', '=', fieldId)
    .execute()
  // The leagues the viewer runs themselves: a site administrator's own, not
  // every league.
  const mine = (await adminScopes(db, actor.userId, actor.isAdmin)).leagueIds
  const timed = new Set(rows.map(row => row.league_id))
  const unset = [...mine].filter(id => !timed.has(id))
  const asked = options.askedLeagueId
  const ids = [
    ...new Set([...timed, ...unset, ...(asked == null ? [] : [asked])])
  ]
  const leagues = new Map(
    (ids.length === 0
      ? []
      : await db
          .selectFrom('leagues')
          .select(['id', 'name', 'logo_path'])
          .where('id', 'in', ids)
          .execute()
    ).map(league => [league.id, league])
  )
  const nameOf = (id: string): string => leagues.get(id)?.name ?? 'League'
  const pictureOf = (id: string): string | null =>
    imageUrl(options.space, leagues.get(id)?.logo_path ?? null, TILE_SIZE)
  const owner = (id: string): boolean => owners.includes(id)
  const byName = (a: { id: string }, b: { id: string }): number => {
    const names = nameOf(a.id).localeCompare(nameOf(b.id))
    return names !== 0 ? names : a.id.localeCompare(b.id)
  }
  // An owner's place among the owners, oldest claim first; the rest after.
  const rank = (id: string): number =>
    owner(id) ? owners.indexOf(id) : owners.length
  const listed: LeagueTimesLeague[] = rows
    .map(row => ({ id: row.league_id, row }))
    .sort((a, b) =>
      rank(a.id) !== rank(b.id) ? rank(a.id) - rank(b.id) : byName(a, b)
    )
    .map(({ id, row }) => ({
      leagueId: id,
      name: nameOf(id),
      imageUrl: pictureOf(id),
      owner: owner(id),
      canEdit: mine.has(id),
      ...asLeagueFieldWindows({
        windows: row.windows,
        blackouts: datesOf(row.blackouts),
        timedBlackouts: row.timed_blackouts
      })
    }))
  const answer: LeagueTimes = {
    fieldName: field.field_name,
    venueName: field.name,
    byVenue: field.by_venue === true,
    fieldWindows,
    leagues: listed,
    viewerLeagues: unset
      .map(id => ({ id }))
      .sort(byName)
      .map(({ id }) => ({ leagueId: id, name: nameOf(id), owner: owner(id) }))
  }
  if (asked == null) return answer
  return {
    ...answer,
    asked: leagues.has(asked)
      ? {
          leagueId: asked,
          name: nameOf(asked),
          imageUrl: pictureOf(asked),
          owner: owner(asked)
        }
      : null
  }
}
