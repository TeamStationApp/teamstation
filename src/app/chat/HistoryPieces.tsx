import React, { useState } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'

import { Reveal, RevealAtRest, useLeaving } from '../components/Reveal'
import { ChatPresence } from './ChatPresence'
import { HeldRow } from './HeldContent'

/**
 * A row of the history. One that `arrives` as it is first drawn is there whole
 * at once, below the end the reader is at, and only fades in: what brings it
 * into view is the one ride of the offset (`rideOffset`). Grown there step by
 * step, its height and the offset would each move the rows by a clock of its
 * own.
 */
export function HistoryRow(props: {
  /** Read once, as it is first drawn. */
  arrives: () => boolean
  /** The room above it. The list leaves none: a row could not grow into it. */
  gap: number
  /** The least it takes with that room, while the rows ride to a shorter one. */
  least?: number
  /** The number of the view the row was drawn from. */
  from: number | undefined
  /** Given the style of the row's own view while the chat is held back. */
  children: (hides: StyleProp<ViewStyle>) => React.ReactNode
}): React.ReactElement {
  const [arrives] = useState(props.arrives)
  const row = (
    <HeldRow
      from={props.from}
      style={{ paddingTop: props.gap, minHeight: props.least }}
    >
      {props.children}
    </HeldRow>
  )
  if (!arrives) return row
  return (
    <Reveal brisk testID="chat-arriving-row" appear still>
      {row}
    </Reveal>
  )
}

/** A banner or line above the messages, with the gap above it. */
export function HeaderPiece(props: {
  shown: boolean
  /** Goes by fading where it was, the rows held by the list. */
  still?: boolean
  gap: number
  /** Whether a render can change its height while it shows. */
  resizes?: boolean
  children: React.ReactNode
}): React.ReactElement {
  return (
    <ChatPresence
      shown={props.shown}
      still={props.still}
      resizes={props.resizes}
    >
      <View style={{ paddingTop: props.gap }}>{props.children}</View>
    </ChatPresence>
  )
}

/** The items of a list among the messages, each coming and going by itself. */
export function HistoryItems<T>(props: {
  items: readonly T[]
  keyOf: (item: T) => string
  /** The room above each. */
  gapAbove?: number

  resizes?: boolean
  children: (item: T) => React.ReactNode
}): React.ReactElement {
  const { entries, gone } = useLeaving(props.items, props.keyOf)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          brisk
          key={key}
          shown={shown}
          appear={fresh}
          resizes={props.resizes}
          onGone={() => {
            gone(key)
          }}
        >
          <View
            style={{
              paddingTop: props.gapAbove
            }}
          >
            {props.children(item)}
          </View>
        </Reveal>
      ))}
    </>
  )
}

/** What is out of sight changes in one render. */
export function RestingRow(props: {
  rests: boolean
  children: React.ReactNode
}): React.ReactElement {
  return (
    <RevealAtRest.Provider value={props.rests}>
      {props.children}
    </RevealAtRest.Provider>
  )
}
