import React from 'react'
import { View } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import { canBlur, glassStyle, webStyle } from './glass'
import { HANDBACK_MS } from './glassHandback'
import type { GlassViewProps } from './glassViewProps'

export type { GlassViewProps }

/**
 * A pane of glass: translucent, with the content blurred behind it.
 *
 * A component rather than the style `glassStyle` returns, because on a phone
 * glass is a **view** — a piece of the system's own material — and not a set
 * of properties. Here it is still the style, applied to the `View` it always
 * was, so the DOM this renders is unchanged.
 */
export function GlassView(props: GlassViewProps): React.ReactElement {
  const {
    children,
    style,
    opaque = false,
    fallbackFill = true,
    dark = false,
    backdropBlur: _backdropBlur,
    subtleBlur = false,
    bare = false,
    bareFade,
    tint: _tint,
    ...rest
  } = props
  const appTheme = useTheme()
  const theme = dark ? tsDark : appTheme
  // A surface that is already on glass and cannot have real glass draws
  // nothing, rather than a flat tint over the blur beneath it. Where this
  // browser *can* blur there is no fallback to skip, so nothing changes.
  const plain = bare || (!fallbackFill && !opaque && !canBlur)
  return (
    <View
      {...rest}
      style={[
        style,
        !bare && subtleBlur && !opaque && canBlur
          ? webStyle({
              backdropFilter: 'blur(8px)',
              WebkitBackdropFilter: 'blur(8px)'
            })
          : !plain && glassStyle(theme, opaque),
        // The browser eases the material to none and back as a handback.
        ...(bareFade == null
          ? []
          : [
              webStyle({
                transitionProperty:
                  'backdrop-filter, -webkit-backdrop-filter, background-color',
                transitionDuration: bareFade ? `${HANDBACK_MS}ms` : '0ms',
                transitionTimingFunction: 'ease-out'
              })
            ])
      ]}
    >
      {children}
    </View>
  )
}
