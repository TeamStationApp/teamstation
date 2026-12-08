import { makeId } from '../../../common/ids'
import { asFieldChanges } from '../../../common/venues'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import { createField } from '../../venues/venues'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

const PEOPLE = {
  owner: { first: 'Mike', last: 'Schmidt' }
}

/** Where the park, and the game played at it, sit on the map. */
export const MAP_VENUE_POINT = { latitude: 40.01, longitude: -75.21 }

/**
 * The field's own pin: 0.0012° north and 0.0009° east of the park's point,
 * so the field's point and the venue's differ.
 */
export const MAP_VENUE_FIELD_PIN = {
  latitude: Number((MAP_VENUE_POINT.latitude + 0.0012).toFixed(6)),
  longitude: Number((MAP_VENUE_POINT.longitude + 0.0009).toFixed(6))
}

const ZONE = 'America/New_York'
const DAY_MS = 24 * 60 * 60 * 1000

const LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: ZONE
}

/** No group or field here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

/**
 * The web maps' world: the owner's league has claimed Demo Park (its claim
 * approved), which has one field with a pin of its own, and the owner's
 * league division has an upcoming game at the park with its address and
 * coordinates, so the game's Info tab draws its map without geocoding. The
 * owner administers the league and both teams, so the field's pin drags.
 */
export async function runMapVenue(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'map-venue'
  const owner = await createAccount(context, world, 'owner', PEOPLE.owner)
  const actor = { userId: owner.userId, isAdmin: false, scopes: [] }
  let key = 0
  const group = async (
    kind: 'league' | 'division' | 'team',
    name: string,
    parent?: { kind: 'league' | 'division'; id: string }
  ): Promise<string> =>
    (
      await createGroup(
        db,
        actor,
        {
          kind,
          name,
          idempotencyKey: `map-venue-${nonce}-${++key}`,
          locality: LOCALITY,
          startsOn: '2027-03-01',
          endsOn: '2027-07-31',
          timezone: ZONE,
          ...(parent == null ? {} : { parent })
        },
        NO_MEDIA
      )
    ).id
  const league = await group('league', 'Demo Map League')
  const division = await group('division', 'Demo Spring', {
    kind: 'league',
    id: league
  })
  const home = await group('team', 'Demo Owls', {
    kind: 'division',
    id: division
  })
  const away = await group('team', 'Demo Hawks', {
    kind: 'division',
    id: division
  })
  await db
    .insertInto('division_teams')
    .values(
      [home, away].map(team => ({
        division_id: division,
        team_id: team,
        active: true
      }))
    )
    .onConflict(oc => oc.doNothing())
    .execute()

  // The park, claimed by the league a week and more ago and approved.
  const venue = makeId('venue')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: `map-venue-${nonce}`,
      name: 'Demo Park',
      address: '1 Demo Way, Demo City',
      latitude: MAP_VENUE_POINT.latitude,
      longitude: MAP_VENUE_POINT.longitude,
      timezone: ZONE
    })
    .execute()
  const now = Date.now()
  await db
    .insertInto('venue_claims')
    .values({
      id: makeId('venueClaim'),
      venue_id: venue,
      league_id: league,
      kind: 'claim',
      requested_by: owner.userId,
      status: 'approved',
      requested_at: new Date(now - 8 * DAY_MS),
      approves_at: new Date(now - DAY_MS),
      decided_by: owner.userId,
      decided_at: new Date(now - DAY_MS)
    })
    .execute()
  const detail = await createField(
    db,
    actor,
    venue,
    asFieldChanges(
      {
        name: 'Field 1',
        sizes: ['46/60', '50/70'],
        startsOn: '2026-10-01',
        endsOn: '2027-09-30',
        hours: [
          { weekday: 1, start: '17:00', end: '21:00' },
          { weekday: 6, start: '08:00', end: '18:00' }
        ],
        pin: MAP_VENUE_FIELD_PIN
      },
      true
    ),
    { media: NO_MEDIA, map: { tileUrl: '' } }
  )
  const field = detail.fields.find(row => row.name === 'Field 1')
  if (field == null) throw new Error('map-venue: Field 1 was not created')

  // The game at the park, with the address and point its map draws.
  const game = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: game,
      home_team_id: home,
      away_team_id: away,
      division_id: division,
      start_at: new Date('2027-04-10T14:00:00.000Z'),
      end_at: new Date('2027-04-10T16:00:00.000Z'),
      timezone: ZONE,
      venue: 'Demo Park',
      address: '1 Demo Way, Demo City',
      latitude: MAP_VENUE_POINT.latitude,
      longitude: MAP_VENUE_POINT.longitude,
      status: 'scheduled'
    })
    .execute()
  return {
    world,
    nonce,
    accounts: { owner },
    ids: {
      league,
      division,
      homeTeam: home,
      awayTeam: away,
      venue,
      field: field.id,
      game
    }
  }
}
