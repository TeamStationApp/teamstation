import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Animated, Platform, Text, View } from 'react-native'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GlassView } from './GlassView'
import { floatingBarTop } from './Screen'
import { useBreakpoint } from './useBreakpoint'

export interface SuccessNotice {
  id: number
  message: string
  /** A failure: drawn on the danger colour, never as a confirmation. */
  tone?: 'error'
}

/**
 * A shell's notices, held apart from the shell's state: showing one draws
 * only the `ChannelToast` that reads it, not the shell and every scene it
 * holds.
 */
export interface NoticeChannel {
  /** Shows a notice, replacing the one before. Stable. */
  show: (notice: SuccessNotice) => void
  subscribe: (listener: () => void) => () => void
  /** The notice last shown. */
  current: () => SuccessNotice | undefined
}

export function noticeChannel(): NoticeChannel {
  let notice: SuccessNotice | undefined
  const listeners = new Set<() => void>()
  return {
    show: next => {
      notice = next
      for (const listener of listeners) listener()
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    current: () => notice
  }
}

/** The toast of a channel's notices, as `SuccessToast` draws them. */
export function ChannelToast({
  channel,
  ...props
}: Omit<React.ComponentProps<typeof SuccessToast>, 'notice'> & {
  channel: NoticeChannel
}): React.ReactElement | null {
  const notice = useSyncExternalStore(
    channel.subscribe,
    channel.current,
    channel.current
  )
  return <SuccessToast notice={notice} {...props} />
}

/**
 * Shell-level confirmation survives the screen that submitted the change.
 * It carries confirmations on the blue tint, and failures, when the notice's
 * `tone` is `'error'`, in the same pill on the theme's danger colour.
 */
export function SuccessToast({
  notice,
  bannerHeight = 0,
  navigationHeight
}: {
  notice?: SuccessNotice
  navigationHeight?: number
  /** The offline banner's height while it shows: the toast rides above it. */
  bannerHeight?: number
}): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const phone = useBreakpoint() === 'phone'
  const [visible, setVisible] = useState(false)
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (notice == null) {
      setVisible(false)
      return
    }
    setVisible(true)
    opacity.setValue(1)
    const timer = setTimeout(() => {
      Animated.timing(opacity, {
        toValue: 0,
        duration: 250,
        useNativeDriver: Platform.OS !== 'web'
      }).start(({ finished }) => {
        if (finished) setVisible(false)
      })
    }, 5000)
    return () => {
      clearTimeout(timer)
      opacity.stopAnimation()
    }
  }, [notice, opacity])
  if (!visible || notice == null) return null
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.position,
        {
          opacity,
          bottom: phone
            ? floatingBarTop({
                theme,
                platform: Platform.OS,
                insetBottom: insets.bottom,
                navigationHeight,
                banner: bannerHeight
              }) + theme.rem(1)
            : insets.bottom + bannerHeight + theme.rem(2)
        }
      ]}
    >
      <GlassView radius={theme.rem(2)} androidBlur style={styles.glass}>
        <View
          style={
            notice.tone === 'error'
              ? [styles.tint, styles.errorTint]
              : styles.tint
          }
        >
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            style={styles.text}
          >
            {notice.message}
          </Text>
        </View>
      </GlassView>
    </Animated.View>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  position: {
    position: 'absolute',
    left: theme.rem(1),
    right: theme.rem(1),
    alignItems: 'center',
    zIndex: 100
  },
  glass: {
    borderRadius: theme.rem(2),
    overflow: 'hidden',
    maxWidth: theme.rem(32)
  },
  tint: {
    backgroundColor: 'rgba(23, 105, 210, 0.82)',
    borderWidth: 1,
    borderColor: 'rgba(180, 214, 255, 0.65)',
    borderRadius: theme.rem(2),
    paddingHorizontal: theme.rem(1.5),
    paddingVertical: theme.rem(0.8)
  },
  // A failure: the danger colour at the blue tint's opacity, rimmed in pale red.
  errorTint: {
    backgroundColor: translucent(theme.dangerColor, 0.82),
    borderColor: 'rgba(255, 218, 214, 0.65)'
  },
  text: {
    color: '#ffffff',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    textAlign: 'center'
  }
}))

/** A theme's `#rrggbb` colour at an opacity, as CSS rgba(). */
function translucent(hex: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
