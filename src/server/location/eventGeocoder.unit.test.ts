import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { describe, it } from 'mocha'

import { HttpError, unavailable } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import type { Database } from '../db/database'
import {
  type Coordinates,
  eventGeocoder,
  isMapBusy,
  mapBusy
} from './eventGeocoder'
import type { GooglePlaces } from './googlePlaces'

const point: Coordinates = { latitude: 34, longitude: 12 }
const busyMessage = 'The map is busy. Try again shortly.'

/** A gate the held lookups wait on until it opens. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>(resolve => {
    open = resolve
  })
  return { wait, open }
}

describe('event geocoder busy refusals', () => {
  it('refuses a ninth distinct Google lookup as busy, which isMapBusy tells from Google being down', async () => {
    const held = gate()
    const asked: string[] = []
    const google = {
      async coordinates(address: string): Promise<Coordinates> {
        asked.push(address)
        await held.wait
        return point
      }
    } as unknown as GooglePlaces
    // The Google branch never reads the database.
    const geocoder = eventGeocoder({} as unknown as Kysely<Database>, {
      googlePlaces: google
    })
    const eight = Array.from(
      { length: 8 },
      async (_, i) => await geocoder.lookup(`Held address ${i}`)
    )
    // One already in flight is joined, not refused and not asked again.
    const joined = geocoder.lookup(' HELD ADDRESS 0 ')
    const refused = await geocoder
      .lookup('Ninth address')
      .catch((e: unknown) => e)
    expect(refused).instanceOf(HttpError)
    expect(refused).property('code', 'unavailable')
    expect(refused).property('message', busyMessage)
    expect(isMapBusy(refused)).equals(true)
    expect(asked).deep.equals(
      Array.from({ length: 8 }, (_, i) => `Held address ${i}`)
    )
    held.open()
    expect(await Promise.all([...eight, joined])).deep.equals(
      Array(9).fill(point)
    )
    // With the eight answered, the ninth is asked.
    expect(await geocoder.lookup('Ninth address')).deep.equals(point)
    expect(asked).length(9)
  })
  it('refuses a ninth address waiting on Photon as busy', async () => {
    const held = gate()
    let fetches = 0
    await withQueryReplies(
      () => [],
      async db => {
        const geocoder = eventGeocoder(db, {
          url: 'https://example.test/api',
          spacingMs: 0,
          fetch: async () => {
            fetches++
            await held.wait
            return new Response(
              JSON.stringify({
                features: [{ geometry: { coordinates: [12, 34] } }]
              })
            )
          }
        })
        const eight = Array.from(
          { length: 8 },
          async (_, i) => await geocoder.lookup(`Queued address ${i}`)
        )
        // Each of the eight has missed the stored points and is waiting.
        await new Promise(resolve => setTimeout(resolve, 0))
        const refused = await geocoder
          .lookup('Ninth address')
          .catch((e: unknown) => e)
        expect(refused).property('message', busyMessage)
        expect(isMapBusy(refused)).equals(true)
        held.open()
        expect(await Promise.all(eight)).deep.equals(Array(8).fill(point))
      }
    )
    expect(fetches).equals(8)
  })
  it('names only its own busy refusal', () => {
    expect(isMapBusy(mapBusy())).equals(true)
    expect(isMapBusy(unavailable(busyMessage))).equals(false)
    expect(isMapBusy(unavailable('Map lookup is unavailable'))).equals(false)
    expect(
      isMapBusy(new HttpError('badRequest', busyMessage, { reason: 'mapBusy' }))
    ).equals(false)
    expect(isMapBusy(new Error(busyMessage))).equals(false)
    expect(isMapBusy(undefined)).equals(false)
  })
})
