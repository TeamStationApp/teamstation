import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { PillButton } from '../components/PillTabs'
import { EASE_OUT } from '../components/presenceMotion'
import { Swapped, useSwappedOut } from '../components/Swapped'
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

// The bar picks its motion from `reducedMotion`, so Reanimated must not skip
// it as well. It leaves quicker than it came, and fades quicker than it
// slides.
const timed = (
  duration: number
): {
  duration: number
  easing: typeof EASE_OUT
  reduceMotion: ReduceMotion
} => ({
  duration,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
})
const SLIDE_IN = timed(220)
const SLIDE_OUT = timed(160)
const FADE_IN = timed(160)
const FADE_OUT = timed(120)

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
  // Words that have given way to the next answer to no name.
  const swappedOut = useSwappedOut()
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
          !swappedOut &&
          (notice.text === 'Saving…' || notice.text.startsWith('Not saved:'))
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
  held?: HeldGameControl
}

/**
 * The scoring screen's notice, in the strip at the bottom of the window. It
 * slides up from the strip's bottom edge and back down, or, with Reduce
 * Motion on, fades in its place; new words cross-fade in a bar that stays.
 * On its way out it is drawn as it last was, and takes no taps. A held
 * game's notice stays while its sheet does, also past the end of the hold.
 */
export function ScoringNoticeBar({
  frame,
  reducedMotion,
  notice,
  compact,
  held,
  stands = false,
  onSettled,
  onRuleDone
}: {
  frame: Pick<ScoringFrame, 'stripHeight' | 'stripTop' | 'fieldWidth'>
  reducedMotion: boolean
  notice: ScoringNotice | null
  compact?: string
  held?: HeldGameControl
  /**
   * A notice there as the bar is first drawn stands in its place, coming
   * with the sheet the bar is in front of, rather than sliding in.
   */
  stands?: boolean
  onSettled: (arrived: boolean) => void
  /** A rule notice's Done: the notice of that play is put away. */
  onRuleDone?: (id: string) => void
}): React.ReactElement | null {
  const theme = useTheme()
  const { stripHeight, stripTop, fieldWidth } = frame
  const [sheetDrawn, setSheetDrawn] = useState(false)
  const last = useRef<Display | undefined>(undefined)
  const given: Display | undefined =
    notice == null
      ? undefined
      : { notice, compact, held: notice.kind === 'held' ? held : undefined }
  // Its sheet would go in one frame with the notice that opened it.
  const kept = sheetDrawn && given?.held == null && last.current?.held != null
  if (given != null && !kept) last.current = given
  const shown = given != null || kept
  const [drawn, setDrawn] = useState(shown)
  if (shown && !drawn) setDrawn(true)
  // A share of the strip's height, rather than points, keeps a slide under
  // way flush on rotation.
  const up = useSharedValue(stands && shown ? 1 : 0)
  const gone = useCallback(() => {
    setDrawn(false)
  }, [])
  useLayoutEffect(() => {
    if (shown) {
      up.value = withTiming(1, reducedMotion ? FADE_IN : SLIDE_IN)
      return
    }
    up.value = withTiming(0, reducedMotion ? FADE_OUT : SLIDE_OUT, done => {
      if (done === true) scheduleOnRN(gone)
    })
  }, [up, reducedMotion, shown, gone])
  const moved = useAnimatedStyle(() =>
    reducedMotion
      ? { opacity: up.value, transform: [{ translateY: 0 }] }
      : {
          opacity: 1,
          transform: [{ translateY: (1 - up.value) * stripHeight }]
        }
  )
  const current = last.current
  if (current == null || !(shown || drawn)) return null
  const report = shown && current.notice.kind === 'report'
  // Going, a rule notice is drawn as it last was, its Done pill included,
  // and takes no touch.
  const ruleId = current.notice.kind === 'rule' ? current.notice.id : undefined
  const ruleDone = ruleId != null && onRuleDone != null
  // A rule notice's text stops short of its Done pill and the gap before it.
  const textWidth = ruleDone
    ? fieldWidth - DONE_WIDTH - RULE_DONE_GAP * 2
    : fieldWidth
  const words = (
    <Swapped swapKey={current.compact ?? current.notice.text}>
      <NoticeText
        key={textWidth}
        notice={current.notice}
        compact={current.compact}
        width={textWidth}
      />
    </Swapped>
  )
  return (
    <Animated.View
      testID={report ? 'scoringNotice' : undefined}
      accessibilityLiveRegion={report ? 'polite' : undefined}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      aria-hidden={!shown}
      pointerEvents={
        shown && (current.held != null || ruleDone) ? 'box-none' : 'none'
      }
      style={[
        {
          position: 'absolute',
          left: 0,
          width: fieldWidth,
          top: stripTop,
          height: stripHeight,
          zIndex: 150,
          overflow: 'hidden',
          backgroundColor: theme.scoringNoticeFill
        },
        moved
      ]}
    >
      <Swapped
        swapKey={current.held != null ? 'held' : ruleDone ? 'rule' : 'words'}
        style={{ height: stripHeight }}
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
              {words}
            </View>
            <View style={{ width: DONE_WIDTH }}>
              <PillButton
                testID="scoring-rule-notice-done"
                fitLabel
                label={lstrings.common_done}
                onPress={() => {
                  if (shown && ruleId != null) onRuleDone?.(ruleId)
                }}
              />
            </View>
          </View>
        ) : current.held == null ? (
          words
        ) : (
          <HeldGameNotice
            fill
            held={current.held}
            onSettled={onSettled}
            onSheetChange={setSheetDrawn}
            testID="heldGameMessage"
          >
            {words}
          </HeldGameNotice>
        )}
      </Swapped>
    </Animated.View>
  )
}
