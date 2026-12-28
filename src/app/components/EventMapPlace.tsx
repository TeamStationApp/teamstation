import React, { useState } from 'react'
import { View } from 'react-native'

import type { EventLocation } from '../../common/eventInfo'
import { EventMap } from './EventMap'
import { InPlaceFade } from './InPlaceFade'
import { Reveal } from './Reveal'

/**
 * An event card's space for its map, at the card's top: the map once the
 * event is located, else what the card says meanwhile. One fades into the
 * next as the space eases to its height, and with nothing to show the space
 * closes, so the address below always moves with it.
 */
export function EventMapPlace({
  state,
  location,
  gap,
  children
}: {
  /** `none` closes the space: there is no map and nothing to say of it. */
  state: 'loading' | 'failed' | 'map' | 'none'
  /** Where the event is, in the `map` state. */
  location?: EventLocation
  /** The card's gap, kept under the space and between its children. */
  gap: number
  /** What it holds in place of a map: a spinner, or an error and its button. */
  children?: React.ReactNode
}): React.ReactElement {
  // A map that cannot draw closes the space, drawn as it last stood.
  const [unavailable, setUnavailable] = useState<EventLocation>()
  const drawn = location == null || location !== unavailable
  return (
    <Reveal
      shown={state !== 'none' && drawn}
      resizes
      swaps
      eases
      gapAfter={gap}
    >
      <InPlaceFade id={state}>
        {location == null ? (
          <View style={{ gap }}>{children}</View>
        ) : (
          <EventMap
            location={location}
            onUnavailable={() => {
              setUnavailable(location)
            }}
          />
        )}
      </InPlaceFade>
    </Reveal>
  )
}
