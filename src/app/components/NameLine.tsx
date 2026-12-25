import React from 'react'
import { type StyleProp, Text, type TextStyle } from 'react-native'

import { CrossFade } from './CrossFade'

/** Holds the line open: the web draws an empty `Text` at no height. */
const NO_NAME = '\u00a0'

/**
 * A page's line under its title, saying whose page it is. It is there, empty,
 * until the name is read, which then fades in: nothing below it moves.
 */
export function NameLine({
  name,
  style
}: {
  /** Empty while it is still to be read. */
  name: string
  style: StyleProp<TextStyle>
}): React.ReactElement {
  return (
    <CrossFade id={name}>
      <Text aria-hidden={name === '' ? true : undefined} style={style}>
        {name === '' ? NO_NAME : name}
      </Text>
    </CrossFade>
  )
}
