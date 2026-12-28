import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'
import { Text } from 'react-native'

import { mount, unmount } from '../../test/gameFormDom'
import { EventMap } from './EventMap'
import { EventMapPlace } from './EventMapPlace.native'

const location = {
  latitude: 34,
  longitude: 12,
  tileUrl: 'https://example.test/{z}/{x}/{y}'
}

/** The page's own elements with only `view` drawn. */
async function drawn(view: React.ReactElement): Promise<string> {
  await mount(view)
  const { innerHTML } = document.body
  await unmount()
  return innerHTML
}

describe('the phones’ place for an event’s map', () => {
  afterEach(unmount)

  it('is the map alone for a location, with nothing around it', async () => {
    const map = await drawn(<EventMap location={location} />)
    expect(map).includes('event-location-map')
    expect(
      await drawn(
        <EventMapPlace state="map" location={location} gap={12}>
          <Text>Not drawn</Text>
        </EventMapPlace>
      )
    ).equals(map)
  })

  it('is what it is given while there is no location, with nothing around it', async () => {
    const words = (
      <>
        <Text>The address could not be located.</Text>
        <Text>Retry map</Text>
      </>
    )
    const alone = await drawn(words)
    expect(alone).includes('Retry map')
    expect(
      await drawn(
        <EventMapPlace state="failed" gap={12}>
          {words}
        </EventMapPlace>
      )
    ).equals(alone)
    expect(await drawn(<EventMapPlace state="none" gap={12} />)).equals(
      await drawn(<></>)
    )
  })
})
