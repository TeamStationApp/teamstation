import React, { useMemo, useState } from 'react'

import type { EventLocation } from '../../common/eventInfo'
import { eventMapDocument } from './eventMapDocument'
import { googleMapDocument, MAP_UNAVAILABLE } from './googleMapDocument'
import { MapFrame } from './MapFrame'

/**
 * An event's map: Google's with the server's key, else OpenStreetMap's. When
 * Google's cannot draw, its document says so and nothing is drawn, so the
 * location card keeps its address alone. Another location is another
 * document, and draws again.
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
    <MapFrame
      html={html}
      title="Event location map"
      testID="event-location-map"
      point={{
        latitude: location.latitude ?? 0,
        longitude: location.longitude ?? 0
      }}
      onMessage={data => {
        if (isUnavailable(data)) setUnavailable(html)
      }}
    />
  )
}

function isUnavailable(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data != null &&
    (data as { type?: unknown }).type === MAP_UNAVAILABLE
  )
}
