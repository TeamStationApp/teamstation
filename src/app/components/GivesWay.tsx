import React, { useMemo } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

import { Reveal, useLeaving } from './Reveal'

export interface GivesWayProps {
  /** Names what is drawn: a new name starts the change. */
  id: string
  /** The children's own look: padding and gaps. */
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

const itself = (id: string): string => id

/**
 * One thing that gives way to another where it stands: the old one, drawn as
 * it last was, fades out over the new one as that fades in, with Reduce Motion
 * on or off. The first stands there at once. The place it is in takes the new
 * one's size at once, so it is for things of one size: a chip's word, or a
 * spinner in a box as tall as what it waits for.
 */
export function GivesWay({
  id,
  style,
  children
}: GivesWayProps): React.ReactElement {
  const drawn = useMemo(() => [id], [id])
  const { entries, gone } = useLeaving(drawn, itself)
  return (
    <>
      {entries.map(({ key, shown, fresh }) => (
        <Reveal
          key={key}
          still
          shown={shown}
          appear={fresh}
          style={style}
          onGone={() => {
            gone(key)
          }}
        >
          {children}
        </Reveal>
      ))}
    </>
  )
}
