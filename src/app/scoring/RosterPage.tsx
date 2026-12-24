import React from 'react'

import { Screen } from '../components'
import { type RosterPageScroll, useRosterPageHeld } from './RosterDragContext'

/**
 * The `Screen` of a page a dragged row scrolls, which holds still while a row
 * is held. Only this re-renders at a lift and a drop; the page's content is
 * passed down as is.
 */
export function RosterPage({
  page,
  ...screen
}: Omit<
  React.ComponentProps<typeof Screen>,
  'scrollRef' | 'onLayout' | 'onContentSizeChange' | 'scrollEnabled'
> & { page: RosterPageScroll }): React.ReactElement {
  const held = useRosterPageHeld(page)
  const { ref, onLayout, onContentSizeChange } = page.scrollProps
  return (
    <Screen
      {...screen}
      scrollRef={ref}
      onLayout={onLayout}
      onContentSizeChange={onContentSizeChange}
      scrollEnabled={!held}
    />
  )
}
