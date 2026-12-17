import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Linking } from 'react-native'

import { webViewProps } from '../../test/eventWebViewStub'
import { EventMap } from './EventMap.native'

let root: Root | undefined
const original = Linking.openURL.bind(Linking)
afterEach(async () => {
  await act(async () => root?.unmount())
  Linking.openURL = original
  document.body.replaceChildren()
})
describe('native event map adapter', () => {
  it('uses Google when configured while allowing SDK subframes and external map attribution', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <EventMap
          location={{
            latitude: 34,
            longitude: 12,
            tileUrl: 'https://example.test/{z}/{x}/{y}',
            googleMapsApiKey: 'placeholder-key'
          }}
        />
      )
    })
    expect(webViewProps.source?.html)
      .includes('window.initEventMap')
      .and.includes('gm_authFailure')
    expect(
      webViewProps.onShouldStartLoadWithRequest!({
        url: 'https://maps.google.com/map-frame',
        isTopFrame: false
      })
    ).equals(true)
    const opened: string[] = []
    Linking.openURL = async url => {
      opened.push(url)
    }
    expect(
      webViewProps.onShouldStartLoadWithRequest!({
        url: 'https://www.google.com/maps/@34,12'
      })
    ).equals(false)
    expect(opened).deep.equals(['https://www.google.com/maps/@34,12'])
    expect(
      webViewProps.onShouldStartLoadWithRequest!({
        url: 'https://maps.google.com/maps?ll=34,12'
      })
    ).equals(false)
    expect(
      webViewProps.onShouldStartLoadWithRequest!({
        url: 'https://www.google.com/intl/en_US/help/terms_maps.html'
      })
    ).equals(false)
    expect(opened).length(3)
  })
  it('renders the shared SDK document, identifies tile requests and restricts navigation', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <EventMap
          location={{
            latitude: 34,
            longitude: 12,
            tileUrl: 'https://example.test/{z}/{x}/{y}'
          }}
        />
      )
    })
    expect(webViewProps.source?.html).includes('L.map')
    expect(
      document.querySelector<HTMLElement>(
        '[data-testid="native-event-map-test"]'
      )?.parentElement?.style.height
    ).equals('260px')
    expect(webViewProps.userAgent).equals('TeamStation/1.0')
    const opened: string[] = []
    Linking.openURL = async url => {
      opened.push(url)
    }
    const navigate = webViewProps.onShouldStartLoadWithRequest!
    expect(navigate({ url: 'about:blank' })).equals(true)
    expect(navigate({ url: 'https://app.teamstation.app/' })).equals(true)
    expect(navigate({ url: 'https://example.test' })).equals(false)
    expect(navigate({ url: 'https://www.openstreetmap.org/copyright' })).equals(
      false
    )
    expect(opened).deep.equals(['https://www.openstreetmap.org/copyright'])
    Linking.openURL = async () => {
      throw new Error('cannot open browser')
    }
    expect(navigate({ url: 'https://www.openstreetmap.org/copyright' })).equals(
      false
    )
    await act(async () => {
      await Promise.resolve()
    })
  })
  it('draws nothing, frame and all, once Google says its map cannot draw', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const keyed = {
      latitude: 34,
      longitude: 12,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      googleMapsApiKey: 'placeholder-key'
    }
    await act(async () => {
      root!.render(<EventMap location={keyed} />)
    })
    const stub = (): Element | null =>
      host.querySelector('[data-testid="native-event-map-test"]')
    // Anything else the document posts leaves the map.
    for (const data of ['not json', '{"type":"teamstation:pinMoved"}', '7'])
      await act(async () => {
        webViewProps.onMessage!({ nativeEvent: { data } })
      })
    expect(stub()).not.equals(null)
    await act(async () => {
      webViewProps.onMessage!({
        nativeEvent: { data: '{"type":"teamstation:mapUnavailable"}' }
      })
    })
    expect(host.childElementCount).equals(0)
    // Another place is another document, and draws again.
    await act(async () => {
      root!.render(<EventMap location={{ ...keyed, latitude: 35 }} />)
    })
    expect(stub()).not.equals(null)
  })

  it('draws another place in another WebView, so the replaced document posts to nothing', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const keyed = {
      latitude: 34,
      longitude: 12,
      tileUrl: 'https://example.test/{z}/{x}/{y}',
      googleMapsApiKey: 'placeholder-key'
    }
    await act(async () => {
      root!.render(<EventMap location={keyed} />)
    })
    const stub = (): Element | null =>
      host.querySelector('[data-testid="native-event-map-test"]')
    const first = stub()
    // The same place again is the same WebView.
    await act(async () => {
      root!.render(<EventMap location={{ ...keyed }} />)
    })
    expect(stub()).equals(first)
    await act(async () => {
      root!.render(<EventMap location={{ ...keyed, latitude: 35 }} />)
    })
    expect(stub()).not.equals(null)
    expect(stub()).not.equals(first)
  })
})
