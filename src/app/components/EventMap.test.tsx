import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { EventLocation } from '../../common/eventInfo'
import { mount, unmount } from '../../test/gameFormDom'
import { EventMap } from './EventMap'

const keyed: EventLocation = {
  latitude: 34,
  longitude: 12,
  tileUrl: 'https://example.test/{z}/{x}/{y}',
  googleMapsApiKey: 'placeholder-key'
}
const UNAVAILABLE = { type: 'teamstation:mapUnavailable' }

const frame = (): HTMLIFrameElement | null =>
  document.querySelector<HTMLIFrameElement>(
    'iframe[data-testid="event-location-map"]'
  )

/** A message from `source`, as a frame's window would post it. */
async function post(source: unknown, data: unknown): Promise<void> {
  await act(async () => {
    const event = new window.Event('message')
    Object.defineProperties(event, {
      data: { value: data },
      source: { value: source }
    })
    window.dispatchEvent(event)
  })
}

/** The document the frame is sent once it says it is ready. */
async function documentSent(): Promise<string> {
  const iframe = frame()!
  const sent: Array<{ html?: string }> = []
  iframe.contentWindow!.postMessage = ((data: { html?: string }) => {
    sent.push(data)
  }) as Window['postMessage']
  await post(iframe.contentWindow, { type: 'teamstation:mapFrameReady' })
  return String(sent[0]?.html)
}

describe('the event map on the web', () => {
  afterEach(unmount)

  it("draws Google's map in the frame, and says when it cannot, still drawn", async () => {
    let told = 0
    await mount(
      <EventMap
        location={keyed}
        onUnavailable={() => {
          told++
        }}
      />
    )
    const iframe = frame()!
    expect(await documentSent()).includes('window.initEventMap')
    // From another window, or another message from the frame: the map stays.
    await post(window, UNAVAILABLE)
    await post(null, UNAVAILABLE)
    await post(iframe.contentWindow, { type: 'teamstation:pinMoved' })
    await post(iframe.contentWindow, 'teamstation:mapUnavailable')
    expect(told).equals(0)
    await post(iframe.contentWindow, UNAVAILABLE)
    expect(told).equals(1)
    expect(frame()).equals(iframe)
    expect(
      document.querySelector('[data-testid="pin-map-unavailable"]')
    ).equals(null)
  })

  it('draws a new location again', async () => {
    let show: (location: EventLocation) => void = () => undefined
    function Host(): React.ReactElement | null {
      const [location, setLocation] = React.useState(keyed)
      show = setLocation
      return <EventMap location={location} />
    }
    await mount(<Host />)
    const first = frame()!
    // Nobody asked to be told, and the map stands.
    await post(first.contentWindow, UNAVAILABLE)
    expect(frame()).equals(first)
    await act(async () => {
      show({ ...keyed, latitude: 35 })
    })
    expect(frame()).not.equals(first)
    expect(await documentSent()).includes('"latitude":35')
  })

  it('draws OpenStreetMap where no Maps key is set', async () => {
    await mount(
      <EventMap location={{ ...keyed, googleMapsApiKey: undefined }} />
    )
    expect(await documentSent()).includes('L.map')
  })
})
