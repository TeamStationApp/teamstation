import React, { useMemo } from 'react'

import type { EventLocation } from '../../common/eventInfo'
import { eventMapDocument } from './eventMapDocument'
import { googleMapDocument, MAP_UNAVAILABLE } from './googleMapDocument'
import { MapFrame } from './MapFrame'

/**
 * An event's map: Google's with the server's key, else OpenStreetMap's. When
 * Google's cannot draw, its document says so, and what holds the map is told:
 * the map goes on being drawn as it stands, for its holder to take away.
 * Another location is another document, and draws again.
 */
export function EventMap({
  location,
  onUnavailable
}: {
  location: EventLocation
  onUnavailable?: () => void
}): React.ReactElement {
  const html = useMemo(
    () =>
      location.googleMapsApiKey == null || location.googleMapsApiKey === ''
        ? eventMapDocument(location)
        : googleMapDocument(location),
    [location]
  )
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
        if (isUnavailable(data)) onUnavailable?.()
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
