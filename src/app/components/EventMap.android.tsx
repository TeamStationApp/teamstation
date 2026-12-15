import React, { useEffect, useRef, useState } from 'react'
import { AppState, View } from 'react-native'
import MapView, { Marker, PROVIDER_GOOGLE } from 'react-native-maps'

import type { EventLocation } from '../../common/eventInfo'

/**
 * Native Google Maps SDK. Its key is the GOOGLE_MAPS_ANDROID_API_KEY build
 * secret, which Gradle writes into the built manifest. A map that has not
 * loaded within 15 seconds in front is taken away, frame and all, so the
 * location card keeps its address alone.
 */
export function EventMap({
  location
}: {
  location: EventLocation
}): React.ReactElement {
  if (
    location.latitude == null ||
    location.longitude == null ||
    !Number.isFinite(location.latitude) ||
    !Number.isFinite(location.longitude) ||
    Math.abs(location.latitude) > 90 ||
    Math.abs(location.longitude) > 180
  )
    throw new Error('The address could not be located.')
  return (
    <NativeGoogleMap
      key={`${location.latitude}/${location.longitude}`}
      coordinate={{
        latitude: location.latitude,
        longitude: location.longitude
      }}
    />
  )
}

function NativeGoogleMap({
  coordinate
}: {
  coordinate: { latitude: number; longitude: number }
}): React.ReactElement | null {
  const [unavailable, setUnavailable] = useState(false)
  const failed = useRef(false)
  const loaded = useRef(false)
  const clearDeadline = useRef<() => void>(() => undefined)
  useEffect(() => {
    failed.current = false
    if (loaded.current) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    }
    // The native map pauses with the app, so its 15 seconds count only while
    // the app is in front, from the start again on each return.
    const start = (): void => {
      stop()
      if (loaded.current) return
      timer = setTimeout(() => {
        failed.current = true
        setUnavailable(true)
      }, 15000)
    }
    if (AppState.currentState !== 'background') start()
    const changes = AppState.addEventListener('change', state => {
      if (state === 'active') start()
      else stop()
    })
    clearDeadline.current = stop
    return () => {
      failed.current = true
      stop()
      changes.remove()
    }
  }, [])
  if (unavailable) return null
  return (
    <View
      style={{
        height: 260,
        width: '100%',
        borderRadius: 16,
        overflow: 'hidden'
      }}
    >
      <MapView
        key={`${coordinate.latitude}/${coordinate.longitude}`}
        testID="event-location-map"
        accessibilityLabel="Event location map"
        provider={PROVIDER_GOOGLE}
        onMapLoaded={() => {
          if (failed.current) return
          loaded.current = true
          clearDeadline.current()
        }}
        style={{ flex: 1 }}
        initialRegion={{
          ...coordinate,
          latitudeDelta: 0.015,
          longitudeDelta: 0.015
        }}
        scrollEnabled
        zoomEnabled
        rotateEnabled={false}
        toolbarEnabled={false}
      >
        <Marker coordinate={coordinate} title="Event location" />
      </MapView>
    </View>
  )
}
