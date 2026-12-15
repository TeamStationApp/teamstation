import React, { useMemo, useState } from 'react'
import { Linking, View } from 'react-native'
import { WebView } from 'react-native-webview'

import type { EventLocation } from '../../common/eventInfo'
import { eventMapDocument } from './eventMapDocument'
import { googleMapDocument, MAP_UNAVAILABLE } from './googleMapDocument'

/**
 * An event's map in the iOS app, in a WebView: Google's with the server's
 * key, else OpenStreetMap's. When Google's cannot draw, its document says so
 * and nothing is drawn, the frame included, so the location card keeps its
 * address alone.
 */
export function EventMap({
  location
}: {
  location: EventLocation
}): React.ReactElement | null {
  const html = useMemo(
    () =>
      location.googleMapsApiKey == null || location.googleMapsApiKey === ''
        ? eventMapDocument(location)
        : googleMapDocument(location),
    [location]
  )
  const [unavailable, setUnavailable] = useState<string>()
  if (unavailable === html) return null
  return (
    <View
      style={{
        height: 260,
        width: '100%',
        borderRadius: 16,
        overflow: 'hidden'
      }}
    >
      <WebView
        // Another place's document is another WebView, so whatever the
        // replaced one posts as it goes reaches no handler.
        key={html}
        testID="event-location-map"
        accessibilityLabel="Event location map"
        source={{ html, baseUrl: 'https://app.teamstation.app/' }}
        originWhitelist={['https://*', 'about:*']}
        userAgent="TeamStation/1.0"
        style={{ flex: 1, backgroundColor: 'transparent' }}
        scrollEnabled={false}
        onMessage={event => {
          if (isUnavailable(event.nativeEvent.data)) setUnavailable(html)
        }}
        onShouldStartLoadWithRequest={request => {
          if (!request.isTopFrame) return true
          if (
            request.url === 'about:blank' ||
            request.url.startsWith('https://app.teamstation.app/')
          )
            return true
          if (
            request.url === 'https://www.openstreetmap.org/copyright' ||
            /^https:\/\/(?:maps\.google\.com\/|(?:www\.)?google\.com\/(?:maps(?:[/?]|$)|intl\/[^/]+\/help\/terms_maps\.html(?:[?#]|$)))/.test(
              request.url
            )
          )
            Linking.openURL(request.url).catch(() => undefined)
          return false
        }}
      />
    </View>
  )
}

function isUnavailable(data: string): boolean {
  try {
    const message: unknown = JSON.parse(data)
    return (
      typeof message === 'object' &&
      message != null &&
      (message as { type?: unknown }).type === MAP_UNAVAILABLE
    )
  } catch {
    return false
  }
}
