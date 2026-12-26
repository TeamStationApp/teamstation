import React, { useMemo } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

import { Reveal, useLeaving } from './Reveal'

interface Face {
  of: string
  children: React.ReactNode
}

const faceKey = (face: Face): string => face.of

/**
 * What takes another's place, as a mark takes a spinner's: when `of`, which
 * names what is on show, changes, the new children fade in where the last
 * stood as those fade out over them. Children that change under the same `of`
 * change with no fade, and the first stand at once.
 */
export function CrossFade({
  of,
  style,
  children
}: {
  of: string
  /** The look of the view around the children: padding, gaps and direction. */
  style?: StyleProp<ViewStyle>
  children?: React.ReactNode
}): React.ReactElement {
  const faces = useMemo(() => [{ of, children }], [of, children])
  const { entries, gone } = useLeaving<Face>(faces, faceKey)
  return (
    <>
      {entries.map(({ key, item, shown, fresh }) => (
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
          {item.children}
        </Reveal>
      ))}
    </>
  )
}
