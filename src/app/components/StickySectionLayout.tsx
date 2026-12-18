import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useWindowDimensions, View } from 'react-native'
import type Animated from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { HANDBACK_MS, useKept } from './glassHandback'
import { GlassView } from './GlassView'
import { useHeaderSlot } from './headerSlot'
import { isHandback, markPinned, usePinned } from './pinnedGlass'
import { glassCarried, glassGrowth } from './pinnedHead'
import { useSceneTop } from './sceneTop'
import { Screen } from './Screen'
import type { StickySectionLayoutProps } from './stickySectionLayoutProps'

type Scroller = React.ComponentRef<typeof Animated.ScrollView>

/**
 * The same section strip stays below the glass header after its hero leaves,
 * and carries the header's glass down over itself as it comes: one pane from
 * the top of the screen, growing from the header's lower edge over the last
 * section-height of the scroll and reaching the section's lower edge as it
 * pins (`glassGrowth`), while the header draws none of its own. On the
 * umpire schedule that is the whole pinned stack: tabs, Chat and the column
 * headers. A handback (the scene pushed under, or the top again) cross-fades
 * the pane's glass and line with the section's opaque backdrop, as the pill
 * band's does.
 */
export function StickySectionLayout({
  hero,
  sections,
  children,
  onScroll,
  wide,
  scrollRef,
  contentStyle,
  pagedList
}: StickySectionLayoutProps): React.ReactElement {
  const { headerHeight } = useHeaderSlot()
  /** Zero tall, where the section's top is when it is not stuck. */
  const marker = useRef<HTMLDivElement>(null)
  const section = useRef<HTMLDivElement>(null)
  /** The pane of the header's glass the section grows down over itself. */
  const pane = useRef<HTMLDivElement>(null)
  /** The element that scrolls: the `Screen`'s scrollable node. */
  const scroller = useRef<HTMLElement | null>(null)
  const header = useRef(headerHeight)
  header.current = headerHeight
  /** This layout's key in `pinnedGlass`. */
  const glassKey = useRef({}).current
  /** Whether the section carries the glass, as the last update left it. */
  const grown = useRef(false)
  // Only the stack's top hands the header anything: a section pinned beneath
  // a pushed screen leaves that screen's header as it is. `StickyGlass`
  // says which it is.
  const topRef = useRef(true)

  /** Places the pane from the scroll and says whether it has grown. */
  const update = useCallback((): void => {
    const mark = marker.current
    const column = mark?.parentElement
    // The marker stands in the column's flow, so the gap after it is taken
    // back: the section sits where it would with no marker before it.
    if (mark != null && column != null) {
      const gap = parseFloat(getComputedStyle(column).rowGap)
      const margin = `${Number.isFinite(gap) ? -gap : 0}px`
      // Written only when it changes: a write before the reads below would
      // lay the page out again on every scroll.
      if (mark.style.marginBottom !== margin) mark.style.marginBottom = margin
    }
    const node = scroller.current
    const box = section.current
    if (node == null || mark == null || box == null) return
    const scrollTop = node.scrollTop
    const pinAt =
      mark.getBoundingClientRect().top -
      node.getBoundingClientRect().top +
      scrollTop -
      header.current
    const height = box.offsetHeight
    const head = { y: scrollTop, collapse: pinAt }
    const { reach, progress } = glassGrowth(head, pinAt, height)
    // Written only when they change: before the pane is near, never.
    const paneTop = `${-(header.current + reach)}px`
    const paneHeight = `${header.current + progress * height}px`
    if (pane.current != null && pane.current.style.top !== paneTop) {
      pane.current.style.top = paneTop
    }
    if (pane.current != null && pane.current.style.height !== paneHeight) {
      pane.current.style.height = paneHeight
    }
    grown.current = glassCarried(head, pinAt, height)
    markPinned(glassKey, grown.current && topRef.current)
  }, [glassKey])

  // Becoming the top or ceasing to be is a handback, which fades.
  const setTop = useCallback(
    (top: boolean): void => {
      topRef.current = top
      markPinned(glassKey, grown.current && top, true)
    },
    [glassKey]
  )
  useEffect(
    () => () => {
      markPinned(glassKey, false)
    },
    [glassKey]
  )
  // A new header height moves the pin.
  useLayoutEffect(update, [update, headerHeight])
  // The section, or anything above it, changing size moves the pin too.
  useEffect(() => {
    const box = section.current
    const column = marker.current?.parentElement
    if (box == null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      update()
    })
    observer.observe(box)
    if (column != null) observer.observe(column)
    return () => {
      observer.disconnect()
    }
  }, [update])

  // The caller's ref still gets the scroller; this layout keeps its node.
  const handleScrollRef = useCallback(
    (instance: Scroller | null): ReturnType<React.RefCallback<Scroller>> => {
      const view = instance as {
        getScrollableNode?: () => unknown
      } | null
      const node = view?.getScrollableNode?.() ?? view
      scroller.current = node instanceof HTMLElement ? node : null
      update()
      // The caller's ref, and the cleanup it hands back, if it hands one.
      if (typeof scrollRef === 'function') return scrollRef(instance)
      if (scrollRef != null) scrollRef.current = instance
      return undefined
    },
    [scrollRef, update]
  )
  // The caller's first, which reads the page's layout (the hand-off measures
  // the card), then this layout's writes: a write before that read would lay
  // the page out again on every scroll.
  const handleScroll = useCallback((): void => {
    onScroll()
    update()
  }, [onScroll, update])

  return (
    <Screen
      onScroll={handleScroll}
      wide={wide}
      scrollRef={handleScrollRef}
      contentStyle={contentStyle}
      pagedList={pagedList}
    >
      {hero}
      <div ref={marker} data-testid="sticky-section-marker" />
      <div
        ref={section}
        data-testid="sticky-division-sections"
        style={{
          position: 'sticky',
          top: headerHeight,
          zIndex: 3
        }}
      >
        <StickyGlass glassKey={glassKey} setTop={setTop} paneRef={pane} />
        {sections}
      </div>
      {children}
    </Screen>
  )
}

/**
 * The section's two layers: its opaque page, until the header hands its
 * glass over, and the pane of the header's glass, placed and sized from the
 * scroll on every scroll and layout (`paneRef`); the glass itself is drawn
 * only while the header has handed its own over. The section is only as
 * wide as its column, so the pane reaches a window's width past it each way
 * and the scroller clips it to the scene. Both behind the section's own
 * content.
 *
 * Its own component: whether the glass is carried, the scene's top and the
 * window's width re-render these layers, not the layout and its content.
 */
function StickyGlass(props: {
  glassKey: object
  setTop: (top: boolean) => void
  paneRef: React.RefObject<HTMLDivElement | null>
}): React.ReactElement {
  const { glassKey, setTop, paneRef } = props
  const { headerHeight } = useHeaderSlot()
  const theme = useTheme()
  const styles = getStyles(theme)
  const { width } = useWindowDimensions()
  const top = useSceneTop()
  useLayoutEffect(() => {
    setTop(top)
  }, [setTop, top])
  const carried = usePinned(glassKey)
  const kept = useKept(carried)
  // A CSS transition on the two layers' opacity: eased for a handback, at
  // once for the scroll's swap.
  const transition = isHandback() ? `opacity ${HANDBACK_MS}ms ease-out` : 'none'
  return (
    <>
      <div
        data-testid="sticky-section-backdrop"
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: -1,
          pointerEvents: 'none',
          backgroundColor: theme.backgroundColor,
          opacity: carried ? 0 : 1,
          transition
        }}
      />
      <div
        ref={paneRef}
        data-testid="sticky-section-glass"
        style={{
          position: 'absolute',
          left: -width,
          right: -width,
          top: -headerHeight,
          height: headerHeight,
          zIndex: -1,
          pointerEvents: 'none',
          opacity: carried ? 1 : 0,
          transition
        }}
      >
        {kept && (
          <>
            <GlassView style={styles.fill} />
            <View style={styles.edge} />
          </>
        )}
      </div>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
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
