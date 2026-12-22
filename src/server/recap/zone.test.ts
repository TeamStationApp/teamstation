import { expect } from 'chai'
import { describe, it } from 'mocha'

import { recapDate, type RecapPlaces, recapZone } from './zone'

const at = (timezone: string): unknown => ({ timezone })
/** Each step's place has a zone of its own, so the answer says which won. */
const everywhere: RecapPlaces = {
  venueZone: 'America/New_York',
  latitude: 35.67,
  longitude: 139.65,
  homeLocality: at('America/Denver'),
  awayLocality: at('America/Chicago'),
  homeLeagueLocality: at('Europe/Lisbon'),
  awayLeagueLocality: at('Europe/Berlin'),
  gameZone: 'Pacific/Honolulu'
}

describe('recap time zone', function () {
  it('takes each place in turn when those before it are missing', function () {
    const order: Array<[Partial<RecapPlaces>, string]> = [
      [{ venueZone: null }, 'America/New_York'],
      [{ latitude: null, longitude: null }, 'Asia/Tokyo'],
      [{ homeLocality: null }, 'America/Denver'],
      [{ awayLocality: null }, 'America/Chicago'],
      [{ homeLeagueLocality: null }, 'Europe/Lisbon'],
      [{ awayLeagueLocality: null }, 'Europe/Berlin'],
      [{ gameZone: null }, 'Pacific/Honolulu']
    ]
    let places = everywhere
    for (const [without, zone] of order) {
      expect(recapZone(places)).equals(zone)
      places = { ...places, ...without }
    }
    expect(recapZone(places)).equals('UTC')
  })

  it('passes over a zone it does not know, and half a pair of coordinates', function () {
    expect(recapZone({ ...everywhere, venueZone: 'Mars/Olympus' })).equals(
      'Asia/Tokyo'
    )
    const unplaced = { ...everywhere, venueZone: '', longitude: null }
    expect(recapZone(unplaced)).equals('America/Denver')
    for (const homeLocality of ['America/Denver', {}, at(''), { timezone: 5 }])
      expect(recapZone({ ...unplaced, homeLocality })).equals('America/Chicago')
    expect(recapZone({ ...unplaced, longitude: 500 })).equals('America/Denver')
  })

  it('dates an evening game stored in UTC on its own evening', function () {
    const startAt = new Date('2026-04-19T02:00:00Z')
    const zone = recapZone({
      ...everywhere,
      venueZone: 'America/Los_Angeles',
      gameZone: 'UTC'
    })
    expect(recapDate(startAt, zone)).deep.equals({
      date: 'April 18, 2026',
      weekday: 'Saturday'
    })
    expect(recapDate(startAt, 'UTC')).deep.equals({
      date: 'April 19, 2026',
      weekday: 'Sunday'
    })
  })
})
