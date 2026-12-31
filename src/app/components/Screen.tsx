import React from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import type Animated from 'react-native-reanimated'
import { useComposedEventHandler } from 'react-native-reanimated'

import { edgeMarginRem } from '../layout/margins'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FLOATING_BOTTOM_REM, FLOATING_HEIGHT_REM } from './AppNav'
import { type ContentInset, ContentInsetContext } from './contentInset'
import { useHeaderSlot } from './headerSlot'
import { navBarTop } from './navClearance'
import {
  useNavAnimatedScroll,
  useNavCompactScroll,
  useNavScrollInput
} from './navCompact'
import { isWorkletHandler, pageScroller } from './PageScrollView'
import { useActiveRef, usePageSliding } from './TabPages'
import { type Breakpoint, useBreakpoint, usePaneWidth } from './useBreakpoint'
import { type KeyboardRoom, usePageKeyboard } from './usePageKeyboard'

export interface ScreenProps {
  children: React.ReactNode
  /** Off for a screen that manages its own scrolling, such as the player. */
  scroll?: boolean
  /** A self-scrolling overlay scene owns content clearances inside its frame. */
  overlayContent?: boolean
  /**
   * Keep the margins and drop the reading-width cap.
   *
   * The cap exists so a line of text is not the width of a monitor. A video is
   * not a line of text: capping it letterboxes the one thing the screen is
   * for, with grey either side.
   */
  wide?: boolean
  /**
   * Centre a short screen's content in the window rather than starting it at
   * the top: a sign-in card, an invitation.
   *
   * On the container rather than as `flex: 1` on the column. A column with
   * `flex: 1` is exactly the height of the scroll view, so its content size
   * can never exceed its frame and the screen can never scroll — which is a
   * problem the moment a keyboard covers the lower half of the card, because
   * what is behind it is then unreachable. Centred from here the column keeps
   * its natural height and the screen scrolls as soon as there is more content
   * than room.
   *
   * On Android the window does not shrink for the keyboard: the page makes
   * room for it below the content (`usePageKeyboard`), so the card is centred
   * in what is left, or stands at the page's top when it is taller than that.
   * **Unverified on iOS, and the earlier note here claiming it did not work
   * there should not have been written.** Every iOS run behind that claim was
   * driven through Maestro on the iPhone 17 Pro simulator, whose driver
   * delivers drags as taps (see `MOBILE.md`) — an instrument that cannot drag
   * cannot test dragging. Retry on the iPad simulator, where drags work, or
   * with a finger.
   */
  centreContent?: boolean
  contentStyle?: StyleProp<ViewStyle>
  /**
   * From `useHandoff`, when this screen hands something up to the header.
   *
   * An animated handler rather than a plain one: it runs on the animation
   * thread, so a list that scrolls does not re-render React to move a label.
   */
  onScroll?: Parameters<typeof Animated.ScrollView>[0]['onScroll']
  /**
   * A drag of the page begins: Search puts its keyboard away here, with the
   * keyboard's own animation.
   */
  onScrollBeginDrag?: () => void
  /**
   * The scroll view itself, for a screen that scrolls it to a place of its
   * own choosing — a team's schedule, opened at the next game.
   */
  scrollRef?: React.Ref<React.ComponentRef<typeof Animated.ScrollView>>
  /** The scroll view's own size: how much of the page is in view. */
  onLayout?: (event: LayoutChangeEvent) => void
  /**
   * Off while something on the page holds the touch, such as a lifted row
   * of a drag list: the page stays still under it. On by default.
   */
  scrollEnabled?: boolean
  /**
   * The height of the page's content, whenever it changes: without the room
   * made for Android's keyboard, as iOS's inset for its own.
   */
  onContentSizeChange?: (width: number, height: number) => void
  /** A `PagedList` is somewhere on this screen, and follows this scroller. */
  pagedList?: boolean
  /**
   * Told of the room the page makes for Android's keyboard: a pinned head's
   * (`usePinnedHead`), which watches the page's end.
   */
  keyboardRoom?: KeyboardRoom
}

/** What a page's bottom depends on. */
export interface ScreenBottomAt {
  theme: Theme
  breakpoint: Breakpoint
  platform: string
  insetBottom: number
  /** The bar's measured height, once it has reported one. */
  navigationHeight?: number
  /** The offline banner's height while it shows. */
  banner?: number
}

/** What the floating bar's top depends on. */
export type FloatingBarAt = Pick<
  ScreenBottomAt,
  'theme' | 'platform' | 'insetBottom' | 'navigationHeight' | 'banner'
>

/**
 * How far above the window's bottom a phone's floating bar's top stands: the
 * page's end and every control that floats over the page stand from it.
 */
export function floatingBarTop(at: FloatingBarAt): number {
  const { theme, platform, insetBottom, navigationHeight, banner = 0 } = at
  return navBarTop(
    platform,
    navigationHeight ?? theme.rem(FLOATING_HEIGHT_REM),
    theme.rem(FLOATING_BOTTOM_REM),
    insetBottom,
    banner
  )
}

/**
 * The space below a page's last card: on a phone the bar's top and one card
 * margin over it, so the last card sits that margin above the bar as it does
 * from the window's sides; elsewhere the column's own margin. Either way it
 * includes the offline banner while it shows. A compact bar is drawn within
 * the full one, so it never covers the card, and content never moves with it.
 */
export function screenBottomFor(at: ScreenBottomAt): number {
  const { theme, breakpoint, banner = 0 } = at
  if (breakpoint !== 'phone') return theme.rem(theme.spaceLgRem) + banner
  return floatingBarTop(at) + theme.rem(edgeMarginRem(theme, 'phone'))
}

/**
 * Where a control that floats over the page stands (Search's field, the DJ
 * toast): on a phone two rem above the bar's top, clear of the last card's
 * margin; elsewhere the page's own bottom.
 */
export function dockBottomFor(at: ScreenBottomAt): number {
  if (at.breakpoint !== 'phone') return screenBottomFor(at)
  return floatingBarTop(at) + at.theme.rem(2)
}

function useScreenBottomAt(): ScreenBottomAt {
  const { navigationHeight, bannerHeight } = useHeaderSlot()
  return {
    theme: useTheme(),
    breakpoint: useBreakpoint(),
    platform: Platform.OS,
    insetBottom: useInsets().bottom,
    navigationHeight,
    banner: bannerHeight
  }
}

/** The space below the page's last card (`screenBottomFor`). */
export function useScreenBottom(): number {
  return screenBottomFor(useScreenBottomAt())
}

/** Where a control floating over the page stands (`dockBottomFor`). */
export function useDockBottom(): number {
  return dockBottomFor(useScreenBottomAt())
}

/**
 * The column's side margins, in from the window's edges.
 *
 * Held sideways, a phone's insets are at the sides: the camera housing on one
 * edge and a rounded corner on the other. The margin takes whichever is wider
 * — the design's, or the hardware's — so a line of text never starts
 * underneath the island. A layout that draws a screen's hero and pills itself
 * (the game's Videos) takes them from here, so they land where `Screen` puts
 * them.
 */
export function useColumnSide(): ContentInset {
  const theme = useTheme()
  const breakpoint = useBreakpoint()
  const insets = useInsets()
  const margin = theme.rem(edgeMarginRem(theme, breakpoint))
  const left = Math.max(margin, insets.left)
  const right = Math.max(margin, insets.right)
  // One object while the numbers hold: it is the column's inset context, so
  // a screen that renders again re-renders no consumer that reads only it.
  return React.useMemo(() => ({ left, right }), [left, right])
}

/**
 * How far the pane goes on past the reading column, which starts at the
 * pane's left on a screen that scrolls itself: the room a table wider than
 * the column can take, all of it at the right. 0 while the column fills the
 * pane, as on a phone; it follows the window as it is resized.
 */
export function useRoomBesideColumn(): number {
  const theme = useTheme()
  return Math.max(0, usePaneWidth() - theme.rem(theme.maxContentWidthRem))
}

/** The column's padding at its top, and its gap between parts. */
export function columnSpace(theme: Theme): number {
  return theme.rem(theme.spaceLgRem)
}

/**
 * The content column.
 *
 * Every design is drawn at phone width, where the answer is simply "the whole
 * window, with a margin". On a desktop that same layout gives a line of text
 * the full width of a monitor, which nobody can read, and a list of teams each
 * a thousand pixels wide with a chevron marooned at the far end.
 *
 * So the column stops at `maxContentWidthRem` and centres. The screens keep
 * their single-column stacking and simply stop growing; where a grid makes
 * sense — teams, videos — the screen asks `useBreakpoint` and lays out in
 * columns itself. Margins widen a step on a tablet, per the spec's 24px.
 */
export function Screen(props: ScreenProps): React.ReactElement {
  const {
    children,
    scroll = true,
    wide = false,
    centreContent = false,
    contentStyle,
    onScroll,
    onScrollBeginDrag,
    scrollRef,
    onLayout,
    scrollEnabled,
    onContentSizeChange,
    pagedList,
    keyboardRoom
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const breakpoint = useBreakpoint()
  const side = useColumnSide()
  // Inside a pill page sliding out, the scroller lets go of the shared ref,
  // and stops feeding the shared scroll and layout handlers: a fling still
  // coasting there would move the arriving page's pinned head.
  const scroller = useActiveRef(scrollRef)
  // The header is glass and overlays the content, so the content starts at the
  // top of the window and is pushed down by the height the header measured.
  // Anything else and there would be nothing behind the glass to blur.
  const { headerHeight } = useHeaderSlot()
  const bottom = useScreenBottom()
  const keyboard = usePageKeyboard(scroller, {
    centredUnder: centreContent ? headerHeight : undefined,
    // The head goes by the arriving page's room alone.
    keyboardRoom: useActiveRef(keyboardRoom),
    bottom,
    contentSized: useActiveRef(onContentSizeChange)
  })
  const observeNavScroll = useNavCompactScroll()
  const input = useNavScrollInput(observeNavScroll, keyboard.scrollRef)
  const forNav = useNavAnimatedScroll(observeNavScroll)
  const plainScroll = typeof onScroll === 'function' ? onScroll : undefined
  const animatedScroll = isWorkletHandler(onScroll)
  const composedScroll = useComposedEventHandler([
    forNav,
    (animatedScroll ? onScroll : null) as typeof forNav | null
  ])
  const handleScroll = useActiveRef<ScreenProps['onScroll']>(
    observeNavScroll == null
      ? onScroll
      : animatedScroll
        ? composedScroll
        : onScroll != null && typeof onScroll !== 'function'
          ? onScroll
          : event => {
              const { contentOffset, contentSize, layoutMeasurement } =
                event.nativeEvent
              if (contentSize != null && layoutMeasurement != null)
                observeNavScroll(
                  contentOffset.y,
                  contentSize.height,
                  layoutMeasurement.height
                )
              plainScroll?.(event)
            }
  )
  const handleLayout = useActiveRef(onLayout)
  const handleScrollBeginDrag = useActiveRef(onScrollBeginDrag)
  // Clear while it slides against another layout of its screen, whose
  // content shows beside its own.
  const clear = usePageSliding()

  if (!scroll && props.overlayContent === true) {
    return (
      <View style={[styles.fill, contentStyle]} onLayout={handleLayout}>
        <ContentInsetContext.Provider value={side}>
          {children}
        </ContentInsetContext.Provider>
      </View>
    )
  }

  const inner = (
    <View
      // `data-breakpoint` on the web: the width this screen laid out at,
      // which tests read beside Tess's chat.
      dataSet={{ breakpoint }}
      style={[
        styles.column,
        breakpoint !== 'phone' && styles.columnWide,
        { paddingLeft: side.left, paddingRight: side.right },
        { paddingBottom: bottom },
        wide && styles.columnFull,
        contentStyle
      ]}
    >
      {/* A pill strip in here runs back out through this padding. */}
      <ContentInsetContext.Provider value={side}>
        {children}
      </ContentInsetContext.Provider>
    </View>
  )

  if (!scroll) {
    return (
      <View
        style={[
          styles.fill,
          clear && styles.clear,
          { paddingTop: headerHeight }
        ]}
      >
        {inner}
      </View>
    )
  }

  const Scroller = pageScroller(pagedList)
  const forNavDrag = animatedScroll ? undefined : input.onScrollBeginDrag
  const { handleDrag } = keyboard
  return (
    <Scroller
      style={[styles.fill, clear && styles.clear]}
      onScroll={handleScroll}
      {...input}
      onScrollBeginDrag={
        forNavDrag == null && handleDrag == null
          ? handleScrollBeginDrag
          : event => {
              handleDrag?.()
              forNavDrag?.(event)
              handleScrollBeginDrag?.()
            }
      }
      onLayout={handleLayout}
      onContentSizeChange={keyboard.handleContentSize}
      scrollsChildToFocus={keyboard.scrollsChildToFocus}
      scrollEnabled={scrollEnabled}
      // What an animated handler moves goes with the page at every frame. A
      // browser drops an event sooner than this after the last, and its
      // frames are as often a little under 16 ms apart as over.
      scrollEventThrottle={animatedScroll ? 1 : 16}
      // Without this the first tap on a button while a field has focus only
      // dismisses the keyboard and the button is never pressed — so `Sign in`,
      // `Join` and every `Save` on the manage page take two taps on a phone
      // and one in a browser.
      keyboardShouldPersistTaps="handled"
      // Dragging the page puts the keyboard away. Android has a Back key that
      // does this and iOS has nothing at all, so without it a screen whose
      // content is shorter than the window — the sign-in card is the one that
      // matters — can raise a keyboard that there is then no way to lower:
      // there is nothing to scroll and no blank area to tap, and the control
      // you need is behind it. `handled` above is deliberately kept, so a tap
      // still reaches a button first time; this covers everything else.
      // Not in a browser, whose keyboard has its own way down: there
      // react-native-web blurs the focused field on every scroll, the
      // browser's own included, so a field reached by Tab or `focus()` below
      // the fold lost the focus as the page scrolled it into view.
      keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
      // And the keyboard insets the content rather than covering it. iOS does
      // that for a scroll view when asked and not otherwise. Android draws
      // the window edge to edge, under the keyboard, and does not shrink it,
      // whatever `adjustResize` in the manifest asks: there the page makes
      // the room itself (`usePageKeyboard`). A browser has no keyboard of its
      // own to make room for.
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={[
        styles.scrollContent,
        centreContent && styles.centreContent,
        { paddingTop: headerHeight }
      ]}
    >
      {keyboard.frame(inner)}
      {keyboard.room}
    </Scroller>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  fill: {
    flex: 1,
    backgroundColor: theme.backgroundColor
  },
  clear: {
    backgroundColor: 'transparent'
  },
  scrollContent: {
    flexGrow: 1,
    alignItems: 'center'
  },
  centreContent: {
    justifyContent: 'center'
  },
  column: {
    width: '100%',
    maxWidth: theme.rem(theme.maxContentWidthRem),
    // The margin the header uses too, so the mark in the corner lines up with
    // the first card underneath it.
    paddingHorizontal: theme.rem(edgeMarginRem(theme, 'phone')),
    paddingVertical: columnSpace(theme),
    gap: columnSpace(theme)
  },
  columnWide: {
    paddingHorizontal: theme.rem(edgeMarginRem(theme, 'tablet'))
  },
  columnFull: {
    maxWidth: '100%'
  }
}))
