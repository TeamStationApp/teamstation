import React, { useCallback, useLayoutEffect, useRef } from 'react'
import { View } from 'react-native'

import {
  useNavCompactScroll,
  useNavListScroll,
  useNavScrollInput
} from '../components/navCompact'
import { usePageScrollSource } from '../components/pageScroll'
import { pageScroller, Published } from '../components/PageScrollView'
import { PinnedSpacer } from '../components/PinnedBands'
import { SlidingContent, useActiveRef } from '../components/TabPages'
import { PHONE_MARGIN } from '../layout/watch'
import { useTheme } from '../theme/ThemeContext'
import { GameWatchHead, uprightColumn } from './GameWatchHead'
import type { GameWatchLayoutProps } from './gameWatchLayoutProps'

export type { GameWatchLayoutProps }

/** Event sections share their pinned head; the picture pegs below the pills. */
export function GameWatchLayout(
  props: GameWatchLayoutProps
): React.ReactElement {
  const {
    pinned,
    head,
    player,
    description,
    sections,
    highlightList,
    footer,
    layout,
    short,
    sideBySide,
    headerHeight,
    tabsHeight,
    height,
    style,
    contentStyle,
    pagedList
  } = props
  const theme = useTheme()
  // A pane sliding out lets go of the pinned head's scroller and its
  // handlers, as `Screen` does.
  const handleLayout = useActiveRef(pinned.screen.onLayout)
  const sharedScroll = useActiveRef(pinned.screen.onScroll)
  const pageNav = useNavListScroll(true, useActiveRef(pinned.screen.scrollRef))
  const paneNav = useNavCompactScroll(sideBySide)
  const listRef = useRef<HTMLElement | null>(null)
  const listed = useRef<HTMLDivElement>(null)
  // The pane reaches down to the window's end, and scrolls only while its
  // content is taller than that. A pane as short as its content would
  // otherwise show a scrollbar, and cut, whatever is drawn past that end for a
  // moment: a row fading where it stood as the content under it moves up.
  const fitList = useCallback(() => {
    const node = listRef.current
    if (node == null || typeof node.getBoundingClientRect !== 'function') return
    // Read before any write: read after one, the content's height would lay
    // the page out again on every scroll.
    const top = node.getBoundingClientRect().top
    const tall = sideBySide ? listed.current?.offsetHeight : undefined
    const room = Math.max(120, Math.round(window.innerHeight - top))
    node.style.maxHeight = `${room}px`
    if (tall != null) node.style.overflowY = tall > room ? 'auto' : 'visible'
  }, [sideBySide])
  const attachPane = useCallback(
    (node: HTMLDivElement | null) => {
      listRef.current = node
      if (node != null) requestAnimationFrame(fitList)
    },
    [fitList]
  )
  const paneInput = useNavScrollInput(paneNav, attachPane)
  useLayoutEffect(() => {
    if (
      !sideBySide ||
      listed.current == null ||
      typeof ResizeObserver === 'undefined'
    )
      return
    let frame = 0
    const observer = new ResizeObserver(() => {
      // In the next frame: a scrollbar that comes makes the content narrower.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fitList)
    })
    observer.observe(listed.current)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [fitList, sideBySide])
  // A window made shorter leaves the content's own height as it was, so the
  // observer above hears nothing of it.
  useLayoutEffect(() => {
    if (sideBySide) fitList()
  }, [fitList, headerHeight, height, sideBySide, tabsHeight])
  // Side by side the list pane scrolls by itself, and its list follows that.
  const pane = usePageScrollSource()
  const { attachElement } = pane
  useLayoutEffect(() => {
    if (pagedList === true && sideBySide && listRef.current != null)
      attachElement(listRef.current)
  }, [attachElement, pagedList, sideBySide])
  const Scroller = pageScroller(pagedList)
  return (
    <Scroller
      onLayout={handleLayout}
      style={style}
      {...pageNav}
      onScroll={event => {
        pageNav.onScroll?.(event)
        if (typeof sharedScroll === 'function') sharedScroll(event)
        fitList()
      }}
      scrollEventThrottle={16}
      contentContainerStyle={{ paddingTop: headerHeight }}
    >
      <View style={[contentStyle, !short && uprightColumn(theme)]}>
        <GameWatchHead
          pinned={pinned}
          head={head}
          sections={sections}
          short={short}
        />
        <SlidingContent
          ref={useActiveRef(pinned.content.ref)}
          onLayout={useActiveRef(pinned.content.handleLayout)}
          testID="eventTabContent"
          style={{
            width: '100%',
            // Upright, the pill band takes back the column's gap; the picture
            // keeps its own small one below the pills.
            marginTop: short ? 0 : theme.rem(theme.spaceSmRem),
            flexDirection: sideBySide ? 'row' : 'column',
            alignItems: 'flex-start',
            columnGap: theme.rem(1.5)
          }}
        >
          <div
            data-testid="event-pegged-video"
            style={{
              boxSizing: 'border-box',
              position: 'sticky',
              top: headerHeight + tabsHeight,
              zIndex: 2,
              alignSelf: 'flex-start',
              display: 'flex',
              flexDirection: 'column',
              alignItems: sideBySide ? 'flex-start' : 'center',
              paddingLeft: sideBySide ? theme.rem(theme.spaceMdRem) : 0,
              width: sideBySide ? undefined : '100%'
            }}
          >
            {player}
            {short ? null : description}
          </div>
          <div
            {...paneInput}
            onScroll={
              paneNav == null
                ? undefined
                : event => {
                    const pane = event.currentTarget
                    paneNav(
                      pane.scrollTop,
                      pane.scrollHeight,
                      pane.clientHeight
                    )
                  }
            }
            style={{
              boxSizing: 'border-box',
              flexGrow: sideBySide ? 0 : 1,
              width: sideBySide ? layout.sideWidth : '100%',
              paddingLeft: sideBySide ? 0 : PHONE_MARGIN,
              paddingRight: sideBySide
                ? theme.rem(theme.spaceMdRem)
                : PHONE_MARGIN,
              maxHeight: sideBySide
                ? height - headerHeight - tabsHeight
                : undefined,
              overflowY: sideBySide ? 'auto' : 'visible'
            }}
          >
            <div ref={listed} style={{ display: 'flow-root' }}>
              {short ? description : null}
              {pagedList === true ? (
                <Published source={pane} inert={!sideBySide}>
                  {highlightList}
                </Published>
              ) : (
                highlightList
              )}
              {footer}
            </div>
          </div>
        </SlidingContent>
        <PinnedSpacer
          part={{
            ...pinned.spacer,
            style: [
              pinned.spacer.style,
              {
                marginTop: -theme.rem(
                  short ? theme.spaceSmRem : theme.spaceLgRem
                )
              }
            ]
          }}
        />
      </View>
    </Scroller>
  )
}
