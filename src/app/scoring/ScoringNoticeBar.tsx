import React, { useLayoutEffect, useRef, useState } from 'react'
import { Animated, Platform, Text, View } from 'react-native'

import { PillButton } from '../components/PillTabs'
import type { ScoringFrame } from '../field/scoringFrame'
import { lstrings } from '../locales/strings'
import { type HeldGameControl, PARKED_GAME_MESSAGE } from '../sync/useOffline'
import { useTheme } from '../theme/ThemeContext'
import { HeldGameNotice } from './HeldGameNotice'
import { DONE_WIDTH, NOTICE_TEXT_AREA } from './scoringControlStyle'
import type { ScoringNotice } from './scoringNotice'

const LINE_HEIGHT = 16
/** The space each side of a rule notice's Done pill. */
const RULE_DONE_GAP = 8
const DEFAULT_SIZE = 13
const MIN_SIZE = 11

/**
 * What the fit reads of the web's page, typed here because the phone's build
 * has no DOM library to type it with.
 */
interface WebProbe {
  style: Record<string, string>
  textContent: string | null
  scrollHeight: number
  scrollWidth: number
  setAttribute: (name: string, value: string) => void
  remove: () => void
}
interface WebDocument {
  createElement: (tag: 'div') => WebProbe
  body: { appendChild: (node: WebProbe) => unknown }
}
// Through `unknown`: where the DOM types it, `createElement` returns a whole
// `HTMLDivElement`, where the fit uses only what it measures.
const webPage = globalThis as unknown as { document: WebDocument }

/** Measure an unclamped copy with the real font and line wrapping. */
export function useFittedNoticeFont(
  text: string,
  width: number,
  family: string
): number {
  const [size, setSize] = useState(DEFAULT_SIZE)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || text === '' || width <= 0) return
    const page = webPage.document
    const probe = page.createElement('div')
    probe.setAttribute('aria-hidden', 'true')
    Object.assign(probe.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      visibility: 'hidden',
      pointerEvents: 'none',
      width: `${width}px`,
      lineHeight: `${LINE_HEIGHT}px`,
      fontFamily: family,
      overflowWrap: 'anywhere',
      whiteSpace: 'pre-wrap'
    })
    probe.textContent = text
    page.body.appendChild(probe)
    try {
      for (let candidate = DEFAULT_SIZE; candidate >= MIN_SIZE; candidate--) {
        probe.style.fontSize = `${candidate}px`
        if (
          probe.scrollHeight <= LINE_HEIGHT * 2 &&
          probe.scrollWidth <= width
        ) {
          setSize(candidate)
          return
        }
      }
      setSize(0)
    } finally {
      probe.remove()
    }
  }, [text, width, family])
  return size
}

function shortDetail(notice: ScoringNotice): string {
  if (notice.kind === 'rule') return notice.text
  if (notice.kind === 'held')
    return notice.text === PARKED_GAME_MESSAGE
      ? 'Game changed on the server. Your edits are held here.'
      : 'Edits not sent. Tap for details.'
  if (notice.text.startsWith('Not saved:'))
    return 'The server could not save these changes.'
  return 'A queued game update was reported.'
}

function NoticeText({
  notice,
  compact,
  width
}: {
  notice: ScoringNotice
  compact?: string
  width: number
}): React.ReactElement {
  const theme = useTheme()
  const candidate = compact ?? notice.text
  const availableWidth = Math.max(1, width - 16)
  const webSize = useFittedNoticeFont(
    candidate,
    availableWidth,
    theme.regularTextFont
  )
  const [nativeSize, setNativeSize] = useState(DEFAULT_SIZE)
  const fit = Platform.OS === 'web' ? webSize : nativeSize
  const fontSize = fit === 0 ? DEFAULT_SIZE : fit
  const content = fit === 0 ? shortDetail(notice) : candidate
  const style = {
    fontFamily: theme.regularTextFont,
    lineHeight: LINE_HEIGHT,
    color: theme.scoringNoticeText
  }
  return (
    <View
      style={{
        height: NOTICE_TEXT_AREA,
        justifyContent: 'center',
        paddingHorizontal: 8,
        paddingVertical: 4
      }}
    >
      {Platform.OS !== 'web' && nativeSize > 0 && (
        <Text
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            ...style,
            fontSize: nativeSize,
            width: availableWidth,
            position: 'absolute',
            opacity: 0
          }}
          onTextLayout={event => {
            if (
              event.nativeEvent.lines.length > 2 ||
              event.nativeEvent.lines.some(line => line.width > availableWidth)
            )
              setNativeSize(nativeSize > MIN_SIZE ? nativeSize - 1 : 0)
          }}
        >
          {candidate}
        </Text>
      )}
      <Text
        testID={
          notice.text === 'Saving…' || notice.text.startsWith('Not saved:')
            ? 'scoringSaveStatus'
            : undefined
        }
        accessibilityLabel={notice.text}
        numberOfLines={2}
        adjustsFontSizeToFit={Platform.OS !== 'web'}
        minimumFontScale={MIN_SIZE / fontSize}
        style={{ ...style, fontSize, textAlign: 'center' }}
      >
        {content}
      </Text>
    </View>
  )
}

interface Display {
  notice: ScoringNotice
  compact?: string
}

export function ScoringNoticeBar({
  frame,
  reducedMotion,
  notice,
  compact,
  held,
  onSettled,
  onRuleDone
}: {
  frame: Pick<ScoringFrame, 'stripHeight' | 'stripTop' | 'fieldWidth'>
  reducedMotion: boolean
  notice: ScoringNotice | null
  compact?: string
  held?: HeldGameControl
  onSettled: (arrived: boolean) => void
  /** A rule notice's Done: the notice of that play is put away. */
  onRuleDone?: (id: string) => void
}): React.ReactElement | null {
  const theme = useTheme()
  const { stripHeight, stripTop, fieldWidth } = frame
  // Progress, rather than pixels, keeps an in-flight slide flush on rotation.
  // With Reduce Motion on the same progress fades the strip in place instead.
  const [progress] = useState(() => new Animated.Value(1))
  const [exiting, setExiting] = useState<Display>()
  const shown = notice != null
  const last = useRef<Display | undefined>(undefined)
  useLayoutEffect(() => {
    if (notice != null) last.current = { notice, compact }
  }, [notice, compact])
  useLayoutEffect(() => {
    if (!shown) setExiting(last.current)
    if (!shown && last.current == null) {
      progress.setValue(1)
      setExiting(undefined)
      return
    }
    const move = Animated.timing(progress, {
      toValue: shown ? 0 : 1,
      // A fade comes and goes as `presenceMotion`'s do.
      duration: !reducedMotion ? 200 : shown ? 160 : 120,
      useNativeDriver: Platform.OS !== 'web'
    })
    // It starts with the first frame drawn after the change, not at the
    // commit, so a page slow to paint that frame still shows all of it, and
    // what goes stays drawn until its move has ended.
    const frame = requestAnimationFrame(() => {
      move.start(({ finished }) => {
        if (finished && !shown) {
          last.current = undefined
          setExiting(undefined)
        }
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      move.stop()
    }
  }, [progress, reducedMotion, shown])
  const current = notice != null ? { notice, compact } : exiting
  if (current == null) return null
  // Going, it is drawn as it last was, its Done pill included, and takes no
  // touch.
  const ruleDone =
    current.notice.kind === 'rule' &&
    current.notice.id != null &&
    onRuleDone != null
  const heldButton = notice?.kind === 'held' && held != null
  const button = shown && (heldButton || ruleDone)
  // A rule notice's text stops short of its Done pill and the gap before it.
  const textWidth = ruleDone
    ? fieldWidth - DONE_WIDTH - RULE_DONE_GAP * 2
    : fieldWidth
  const label = (
    <NoticeText
      key={`${textWidth}:${current.compact ?? current.notice.text}`}
      {...current}
      width={textWidth}
    />
  )
  return (
    <Animated.View
      testID={notice?.kind === 'report' ? 'scoringNotice' : undefined}
      pointerEvents={button ? 'box-none' : 'none'}
      accessibilityLiveRegion={notice?.kind === 'report' ? 'polite' : undefined}
      aria-hidden={!shown}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={{
        position: 'absolute',
        left: 0,
        width: fieldWidth,
        top: stripTop,
        height: stripHeight,
        zIndex: 150,
        overflow: 'hidden',
        backgroundColor: theme.scoringNoticeFill,
        opacity: reducedMotion
          ? progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })
          : 1,
        transform: [
          {
            translateY: reducedMotion
              ? 0
              : progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, stripHeight]
                })
          }
        ]
      }}
    >
      {ruleDone ? (
        <View
          pointerEvents={shown ? 'box-none' : 'none'}
          // The text area only, as a notice's text: the strip's foot is the
          // safe-area inset, where Android's navigation buttons take a tap.
          style={{
            height: NOTICE_TEXT_AREA,
            flexDirection: 'row',
            alignItems: 'center',
            gap: RULE_DONE_GAP,
            paddingRight: RULE_DONE_GAP
          }}
        >
          <View testID="scoringRuleNoticeText" style={{ width: textWidth }}>
            {label}
          </View>
          <View style={{ width: DONE_WIDTH }}>
            <PillButton
              testID="scoring-rule-notice-done"
              fitLabel
              label={lstrings.common_done}
              onPress={() => {
                if (shown && current.notice.id != null)
                  onRuleDone?.(current.notice.id)
              }}
            />
          </View>
        </View>
      ) : heldButton ? (
        <HeldGameNotice
          fill
          held={held}
          onSettled={onSettled}
          testID="heldGameMessage"
        >
          {label}
        </HeldGameNotice>
      ) : (
        label
      )}
    </Animated.View>
  )
}
