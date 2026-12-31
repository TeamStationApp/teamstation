import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { Platform, useWindowDimensions, View } from 'react-native'
import Animated, {
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useComposedEventHandler,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { edgeMarginRem } from '../layout/margins'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ContentInsetContext } from './contentInset'
import { handbackStyle, useKept } from './glassHandback'
import { GlassView } from './GlassView'
import { useHeaderSlot } from './headerSlot'
import { useNavAnimatedScroll, useNavCompactScroll } from './navCompact'
import { pageScroller } from './PageScrollView'
import { isHandback, markPinned, usePinned } from './pinnedGlass'
import { glassCarried, glassGrowth, IN_STEP, pinnedBandRef } from './pinnedHead'
import { useSceneTop } from './sceneTop'
import { useScreenBottom } from './Screen'
import type { StickySectionLayoutProps } from './stickySectionLayoutProps'
import { useBreakpoint } from './useBreakpoint'
import { usePageKeyboard } from './usePageKeyboard'

/** A shift too small to see, in points, that has a place drawn again. */
const HAIR = 0.01

/**
 * Native counterpart of CSS sticky, measured against the overlaid header.
 * The section carries the header's glass down over itself as it comes, as
 * the browser's does: one pane from the top of the screen, growing from the
 * header's lower edge over the last section-height of the scroll and
 * reaching the section's lower edge as it pins (`glassGrowth`), driven on
 * the UI thread from the scroll.
 */
export function StickySectionLayout({
  hero,
  sections,
  children,
  onScroll,
  wide,
  scrollRef,
  fadeRef,
  contentStyle,
  pagedList
}: StickySectionLayoutProps): React.ReactElement {
  const theme = useTheme()
  const { headerHeight } = useHeaderSlot()
  const breakpoint = useBreakpoint()
  const insets = useInsets()
  const scrollY = useSharedValue(0)
  /** Where the keyboard takes the page next (`usePageKeyboard`). */
  const lead = useSharedValue<number | undefined>(undefined)
  const sectionTop = useSharedValue(0)
  const sectionHeight = useSharedValue(0)
  const contentHeight = useSharedValue(0)
  const margin = theme.rem(edgeMarginRem(theme, breakpoint))
  const sideLeft = Math.max(margin, insets.left)
  const sideRight = Math.max(margin, insets.right)
  // One object while the numbers hold, so the content's inset consumers
  // re-render only when the inset changes.
  const side = useMemo(
    () => ({ left: sideLeft, right: sideRight }),
    [sideLeft, sideRight]
  )
  const bottom = useScreenBottom()
  const observeNavScroll = useNavCompactScroll()
  const forNav = useNavAnimatedScroll(observeNavScroll)
  /** Added to the section's place for one frame, to have it drawn again. */
  const again = useSharedValue(0)
  // An iPhone's section is moved straight on its view, frame by frame. A
  // change React began during the scroll holds the place of that moment, and
  // if it is drawn after the scroll's last frame it puts the section back
  // there for good. This runs on the JS thread, so after any such change.
  const placeAgain = useCallback((): void => {
    scheduleOnUI(() => {
      again.value = HAIR
      requestAnimationFrame(() => {
        again.value = 0
      })
    })
  }, [again])
  const ios = Platform.OS === 'ios'
  const handleScroll = useAnimatedScrollHandler({
    onScroll: event => {
      scrollY.value = event.contentOffset.y

      scheduleOnRN(onScroll)
    },
    onEndDrag: () => {
      if (ios) scheduleOnRN(placeAgain)
    },
    // A scroll the app asked for ends with this too.
    onMomentumEnd: () => {
      if (ios) scheduleOnRN(placeAgain)
    }
  })
  const pageScroll = useComposedEventHandler([handleScroll, forNav])
  const pegStyle = useAnimatedStyle(() => ({
    ...(lead.value == null ? undefined : IN_STEP),
    transform: [
      {
        translateY:
          again.value +
          Math.min(
            Math.max(
              0,
              (lead.value ?? scrollY.value) + headerHeight - sectionTop.value
            ),
            Math.max(
              0,
              contentHeight.value - sectionTop.value - sectionHeight.value
            )
          )
      }
    ]
  }))
  // Whether the section carries the header's glass (`glassCarried`,
  // `pinnedGlass`), reported only while this scene is the stack's top: a
  // section pinned beneath a pushed screen leaves that screen's header alone.
  const glassKey = useRef({}).current
  /** What the reaction last said: it says nothing again after a Back. */
  const grown = useRef(false)
  /** Whether this scene is the stack's top, as `StickyGlass` last said. */
  const topRef = useRef(true)
  // Becoming the top or ceasing to be is a handback, which fades.
  const setTop = useCallback(
    (top: boolean): void => {
      topRef.current = top
      if (!mounted.current) return
      markPinned(glassKey, grown.current && top, true)
    },
    [glassKey]
  )
  /**
   * Whether the scene is mounted: a change the reaction sent in the frame
   * before it unmounted lands after the cleanup's let-go, and must not put
   * back a key nothing would remove.
   */
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      markPinned(glassKey, false)
    }
  }, [glassKey])
  // Through a function made here: an object handed to the JS thread arrives
  // as a copy, which is not the key the section looks itself up by.
  const reportGrown = useCallback(
    (on: boolean): void => {
      grown.current = on
      if (!mounted.current) return
      markPinned(glassKey, on && topRef.current)
    },
    [glassKey]
  )
  useAnimatedReaction(
    () =>
      glassCarried(
        {
          y: lead.value ?? scrollY.value,
          collapse: sectionTop.value - headerHeight
        },
        sectionTop.value - headerHeight,
        sectionHeight.value
      ),
    (now, before) => {
      if (now !== before) scheduleOnRN(reportGrown, now)
    }
  )
  // The pane of the header's glass, frame by frame with the page, as the
  // section itself (`pegStyle`).
  const glassStyle = useAnimatedStyle(() => {
    const pinAt = sectionTop.value - headerHeight
    const height = sectionHeight.value
    const { reach, progress } = glassGrowth(
      { y: lead.value ?? scrollY.value, collapse: pinAt },
      pinAt,
      height
    )
    return {
      top: -(headerHeight + reach),
      height: headerHeight + progress * height
    }
  })
  const keyboard = usePageKeyboard(
    scrollRef,
    { lead, bottom, pinned: sectionHeight },
    fadeRef
  )
  const Scroller = pageScroller(pagedList)
  return (
    <Scroller
      ref={keyboard.scrollRef}
      style={{ flex: 1, backgroundColor: theme.backgroundColor }}
      onScroll={forNav == null ? handleScroll : pageScroll}
      onScrollBeginDrag={keyboard.handleDrag}
      scrollEventThrottle={16}
      scrollsChildToFocus={keyboard.scrollsChildToFocus}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      // iOS's answer to the keyboard; on Android the page makes the room
      // itself (`usePageKeyboard`), which the section's pin counts as content.
      automaticallyAdjustKeyboardInsets
      onContentSizeChange={(_width, height) => {
        contentHeight.value = height
      }}
      contentContainerStyle={{ paddingTop: headerHeight, alignItems: 'center' }}
    >
      {keyboard.frame(
        <View
          style={[
            {
              width: '100%',
              maxWidth:
                wide === true ? undefined : theme.rem(theme.maxContentWidthRem),
              paddingTop: theme.rem(theme.spaceLgRem),
              paddingBottom: bottom,
              paddingLeft: side.left,
              paddingRight: side.right,
              gap: theme.rem(theme.spaceLgRem)
            },
            contentStyle
          ]}
        >
          <ContentInsetContext.Provider value={side}>
            {hero}
            <Animated.View
              testID="sticky-division-sections"
              ref={pinnedBandRef}
              onLayout={event => {
                sectionTop.value = headerHeight + event.nativeEvent.layout.y
                sectionHeight.value = event.nativeEvent.layout.height
              }}
              style={[
                {
                  zIndex: 3,
                  elevation: 3
                },
                pegStyle
              ]}
            >
              <StickyGlass
                glassKey={glassKey}
                setTop={setTop}
                glassStyle={glassStyle}
              />
              {sections}
            </Animated.View>
            {children}
          </ContentInsetContext.Provider>
        </View>
      )}
      {keyboard.room}
    </Scroller>
  )
}

/**
 * The section's two layers: its opaque page, until the header hands its
 * glass over, and the pane of the header's glass, placed and sized from the
 * scroll; a handback cross-fades them. The glass shows only while the header
 * has handed its own over, and once drawn is kept, hidden by its opacity.
 * The section is only as wide as its column, so the pane reaches a window's
 * width past it each way and the scroller clips it.
 *
 * Its own component: whether the glass is carried, the scene's top and the
 * window's width re-render these layers, not the layout and its content.
 */
function StickyGlass(props: {
  glassKey: object
  setTop: (top: boolean) => void
  glassStyle: React.ComponentProps<typeof Animated.View>['style']
}): React.ReactElement {
  const { glassKey, setTop, glassStyle } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { width } = useWindowDimensions()
  const top = useSceneTop()
  useLayoutEffect(() => {
    setTop(top)
  }, [setTop, top])
  const carried = usePinned(glassKey)
  const kept = useKept(carried)
  const fade = isHandback()
  return (
    <>
      <Animated.View
        testID="sticky-section-backdrop"
        pointerEvents="none"
        style={[
          styles.fill,
          { backgroundColor: theme.backgroundColor },
          handbackStyle(!carried, fade)
        ]}
      />
      <Animated.View
        testID="sticky-section-glass"
        pointerEvents="none"
        style={[
          styles.pane,
          { left: -width, right: -width },
          glassStyle,
          handbackStyle(carried, fade)
        ]}
      >
        {kept && (
          <>
            <GlassView style={styles.fill} />
            <View style={styles.edge} />
          </>
        )}
      </Animated.View>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  pane: {
    position: 'absolute'
  },
  fill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0
  },
  // The header's lower line, carried down at the glass's lower edge.
  edge: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    backgroundColor: theme.glassBorderColor
  }
}))
