import React from 'react'
import { View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/**
 * A dark translucent disc, which reads over any frame, with a mark in white
 * on it.
 */
export function DarkDisc(props: {
  /** Its side, in points. */
  size: number
  children: React.ReactNode
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View style={[styles.disc, { width: props.size, height: props.size }]}>
      {props.children}
    </View>
  )
}

interface PlayDiscProps {
  /** A list row's, a card's, or a side in points. */
  size: 'thumb' | 'hero' | number
}

/**
 * The mark of a video: a dark translucent disc with a white triangle, which
 * reads over any frame. The triangle is made of borders, so there is no glyph
 * to load and no font to wait for.
 */
export function PlayDisc({ size }: PlayDiscProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  if (typeof size !== 'number')
    return (
      <View style={[styles.disc, size === 'hero' && styles.discHero]}>
        <View style={[styles.triangle, size === 'hero' && styles.heroSides]} />
      </View>
    )
  // The card's, larger or smaller.
  const scale = size / theme.rem(2.75)
  return (
    <DarkDisc size={size}>
      <View
        style={[
          styles.triangle,
          {
            marginLeft: theme.rem(0.1875) * scale,
            borderTopWidth: theme.rem(0.5625) * scale,
            borderBottomWidth: theme.rem(0.5625) * scale,
            borderLeftWidth: theme.rem(0.9375) * scale
          }
        ]}
      />
    </DarkDisc>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  disc: {
    width: theme.rem(1.75),
    height: theme.rem(1.75),
    borderRadius: theme.radiusPill,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center'
  },
  discHero: {
    width: theme.rem(2.75),
    height: theme.rem(2.75)
  },
  triangle: {
    width: 0,
    height: 0,
    marginLeft: theme.rem(0.125),
    borderTopWidth: theme.rem(0.375),
    borderBottomWidth: theme.rem(0.375),
    borderLeftWidth: theme.rem(0.625),
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: '#ffffff',
    borderStyle: 'solid'
  },
  heroSides: {
    borderTopWidth: theme.rem(0.5625),
    borderBottomWidth: theme.rem(0.5625),
    borderLeftWidth: theme.rem(0.9375)
  }
}))
