import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Text, View, type ViewStyle } from 'react-native'

import { SIDE_MIN_HEIGHT } from '../field/scoringFrame'
import { glassStyle } from '../field/useFieldSurface'
import { lstrings } from '../locales/strings'
import { TABLET_MIN_SHORT_SIDE } from '../player/multiCam/orientationLock'
import { useTheme } from '../theme/ThemeContext'

/** The parts of the page's orientation a browser may lack, whatever the DOM types say. */
interface OrientationSources {
  screen: {
    orientation?: Partial<
      Pick<
        ScreenOrientation,
        'type' | 'addEventListener' | 'removeEventListener'
      >
    > | null
  }
  orientation?: number
}

function orientationSources(): OrientationSources {
  return window
}

/**
 * Which way up the phone itself is held, or undefined where the browser
 * does not say. The `(orientation)` media query is no answer: it compares
 * the page's own width and height, which the on-screen keyboard changes.
 */
export function heldOrientation(): 'portrait' | 'landscape' | undefined {
  const { screen, orientation } = orientationSources()
  const type = screen.orientation?.type ?? ''
  if (type.startsWith('portrait')) return 'portrait'
  if (type.startsWith('landscape')) return 'landscape'
  if (orientation === 0 || orientation === 180) return 'portrait'
  if (orientation === 90 || orientation === -90) return 'landscape'
  return undefined
}

/**
 * A phone held sideways: the window is wider than tall and too short for
 * the side column, on a screen whose shortest side is a phone's. A desktop
 * window that short is on a large screen, and a tablet's screen is not a
 * phone's, so neither is one. An upright phone's keyboard can leave the
 * window wider than tall too, so a phone known to be `held` upright is
 * never sideways.
 */
export function phoneLandscape(
  window: { width: number; height: number },
  screen: { width: number; height: number },
  held?: 'portrait' | 'landscape'
): boolean {
  return (
    held !== 'portrait' &&
    window.width > window.height &&
    window.height < SIDE_MIN_HEIGHT &&
    Math.min(screen.width, screen.height) < TABLET_MIN_SHORT_SIDE
  )
}

function readPhoneLandscape(): boolean {
  return phoneLandscape(
    { width: window.innerWidth, height: window.innerHeight },
    { width: window.screen.width, height: window.screen.height },
    heldOrientation()
  )
}

/** Whether this browser window is a phone held sideways, kept current. */
export function usePhoneLandscape(): boolean {
  const [sideways, setSideways] = useState(readPhoneLandscape)
  useLayoutEffect(() => {
    const read = (): void => {
      setSideways(readPhoneLandscape())
    }
    read()
    window.addEventListener('resize', read)
    window.addEventListener('orientationchange', read)
    // A resize can arrive before the orientation it goes with.
    const { orientation } = orientationSources().screen
    orientation?.addEventListener?.('change', read)
    return () => {
      window.removeEventListener('resize', read)
      window.removeEventListener('orientationchange', read)
      orientation?.removeEventListener?.('change', read)
    }
  }, [])
  return sideways
}

/**
 * Whether an element raises the on-screen keyboard while it has the focus.
 * A focused button does not, and taking its focus would end a press on it.
 */
function raisesKeyboard(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false
  return (
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.isContentEditable
  )
}

/** Fixed over the whole page, above every sheet, blurring what is under it. */
function cover(backgroundColor: string): ViewStyle {
  return {
    position: 'fixed',
    inset: 0,
    zIndex: 2147483000,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor,
    touchAction: 'none',
    ...glassStyle
  } as unknown as ViewStyle
}

/**
 * On the web a page cannot lock its rotation (Safari has no
 * `screen.orientation.lock`, and Chrome allows it only in fullscreen). A
 * phone held sideways gets a blurred cover over everything, sheets included,
 * that takes every touch and click until it is turned upright again. A
 * raised keyboard would hide its words, so the field being typed in loses
 * its focus, and keeps its text. The scoring screen under it is left as it is.
 */
export function RotateToPortrait(): React.ReactElement | null {
  const theme = useTheme()
  const sideways = usePhoneLandscape()
  useLayoutEffect(() => {
    if (!sideways) return
    const focused = document.activeElement
    if (raisesKeyboard(focused)) focused.blur()
  }, [sideways])
  if (!sideways) return null
  const stop = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation()
  }
  return createPortal(
    <View
      testID="rotate-to-portrait"
      aria-modal
      role="dialog"
      accessibilityLiveRegion="assertive"
      onStartShouldSetResponder={() => true}
      onResponderGrant={stop}
      style={cover(theme.overlayBackgroundColor)}
    >
      {/* An opaque card: the blurred screen under the cover is dark in
          places and light in others, so text drawn straight on it is
          unreadable somewhere in every theme. */}
      <View
        testID="rotate-to-portrait-card"
        style={{
          backgroundColor: theme.backgroundColor,
          borderRadius: theme.rem(theme.radiusRem),
          paddingHorizontal: 24,
          paddingVertical: 16,
          maxWidth: 420
        }}
      >
        <Text
          accessibilityRole="alert"
          style={{
            color: theme.primaryTextColor,
            fontFamily: theme.boldTextFont,
            fontSize: 22,
            textAlign: 'center'
          }}
        >
          {lstrings.scoring_rotate_to_portrait}
        </Text>
      </View>
    </View>,
    document.body
  )
}
