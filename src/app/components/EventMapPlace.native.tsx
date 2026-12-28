import React from 'react'

import type { EventLocation } from '../../common/eventInfo'
import { EventMap } from './EventMap'

/**
 * An event card's map on the phones, or what the card says meanwhile, with no
 * view of its own: they stand in the card itself, whose gap parts them.
 */
export function EventMapPlace({
  location,
  children
}: {
  // eslint-disable-next-line react/no-unused-prop-types -- The web half's.
  state: 'loading' | 'failed' | 'map' | 'none'
  location?: EventLocation
  // eslint-disable-next-line react/no-unused-prop-types -- The web half's.
  gap: number
  children?: React.ReactNode
}): React.ReactElement {
  return location == null ? <>{children}</> : <EventMap location={location} />
}
