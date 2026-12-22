import { offlineTimezone, validZone } from '../location/coordinateTimezone'

/** Every place that can say where a game was played, as stored. */
export interface RecapPlaces {
  /** The time zone of the venue whose field the game is on. */
  venueZone: string | null
  latitude: number | null
  longitude: number | null
  /** Each team's own `locality`, then its parent league's. */
  homeLocality: unknown
  awayLocality: unknown
  homeLeagueLocality: unknown
  awayLeagueLocality: unknown
  /** The zone the game was stored with, which may be only a default. */
  gameZone: string | null
}

function localityZone(locality: unknown): unknown {
  return locality != null && typeof locality === 'object'
    ? (locality as { timezone?: unknown }).timezone
    : null
}

/**
 * The time zone a game was played in: its venue's; else that of its
 * coordinates; else its home team's, then its away team's; else that of
 * their parent leagues, in the same order; else its stored one. A zone this
 * server does not know is passed over.
 */
export function recapZone(places: RecapPlaces): string {
  const { latitude, longitude } = places
  const steps: Array<() => unknown> = [
    () => places.venueZone,
    () =>
      latitude == null || longitude == null
        ? null
        : offlineTimezone(latitude, longitude),
    () => localityZone(places.homeLocality),
    () => localityZone(places.awayLocality),
    () => localityZone(places.homeLeagueLocality),
    () => localityZone(places.awayLeagueLocality),
    () => places.gameZone
  ]
  for (const step of steps) {
    const zone = step()
    if (validZone(zone)) return zone
  }
  return 'UTC'
}

/** The day a game began in `zone`: `April 18, 2026` and `Saturday`. */
export function recapDate(
  startAt: Date,
  zone: string
): { date: string; weekday: string } {
  const say = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone }).format(
      startAt
    )
  return {
    date: say({ year: 'numeric', month: 'long', day: 'numeric' }),
    weekday: say({ weekday: 'long' })
  }
}
