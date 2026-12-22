import React, { useLayoutEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { FadeOnChange } from '../components/FadeOnChange'
import { FadeView } from '../components/FadeView'
import { PillButton } from '../components/PillTabs'
import { EASE_OUT } from '../components/presenceMotion'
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
 * The strip's slide up into place and back down, eased to a stop. Reduce
 * Motion is read by the bar itself, which fades instead (`FadeView`), so
 * Reanimated's own reading of it must not skip the slide as well.
 */
const SLIDE = {
  duration: 200,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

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
  // Progress, rather than pixels, keeps an in-flight slide flush on rotation:
  // a Reanimated shared value, moved by `withTiming` on the UI thread. With
  // Reduce Motion on the strip fades in place instead (`FadeView`).
  const progress = useSharedValue(1)
  const [exiting, setExiting] = useState<Display>()
  const shown = notice != null
  const last = useRef<Display | undefined>(undefined)
  useLayoutEffect(() => {
    if (notice != null) last.current = { notice, compact }
  }, [notice, compact])
  const gone = (): void => {
    last.current = undefined
    setExiting(undefined)
  }
  const goneNow = useRef(gone)
  goneNow.current = gone
  useLayoutEffect(() => {
    if (!shown) setExiting(last.current)
    if (!shown && last.current == null) {
      cancelAnimation(progress)
      progress.value = 1
      setExiting(undefined)
      return
    }
    // With Reduce Motion on it fades where it stands (`FadeView`), and lets
    // go of what went when that fade ends.
    if (reducedMotion) return
    // A second change turns the slide from where it stands; what goes stays
    // drawn until its slide has ended.
    const went = (): void => {
      goneNow.current()
    }
    progress.value = withTiming(shown ? 0 : 1, SLIDE, finished => {
      if (finished === true && !shown) scheduleOnRN(went)
    })
    return () => {
      cancelAnimation(progress)
    }
  }, [progress, reducedMotion, shown])
  const slide = useAnimatedStyle(
    () => ({ transform: [{ translateY: progress.value * stripHeight }] }),
    [stripHeight]
  )
  // As it goes, the notice it last drew, from the first drawing without it:
  // the same view goes on to fade.
  const current =
    notice != null ? { notice, compact } : (exiting ?? last.current)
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
  const words = current.compact ?? current.notice.text
  // A rule's notice cross-fades with the one before it; a report's words
  // change where they stand.
  const label = (
    <FadeOnChange value={current.notice.kind === 'rule' ? words : ''}>
      <NoticeText
        key={`${textWidth}:${words}`}
        {...current}
        width={textWidth}
      />
    </FadeOnChange>
  )
  const testID = notice?.kind === 'report' ? 'scoringNotice' : undefined
  const liveRegion = notice?.kind === 'report' ? 'polite' : undefined
  const place = {
    position: 'absolute',
    left: 0,
    width: fieldWidth,
    top: stripTop,
    height: stripHeight,
    zIndex: 150,
    overflow: 'hidden',
    backgroundColor: theme.scoringNoticeFill
  } as const
  const content = ruleDone ? (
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
  )
  return reducedMotion ? (
    <FadeView
      testID={testID}
      accessibilityLiveRegion={liveRegion}
      shown={shown}
      from={0}
      onHidden={gone}
      pointerEvents={button ? 'box-none' : 'none'}
      style={place}
    >
      {content}
    </FadeView>
  ) : (
    <Animated.View
      testID={testID}
      pointerEvents={button ? 'box-none' : 'none'}
      accessibilityLiveRegion={liveRegion}
      aria-hidden={!shown}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[place, slide]}
    >
      {content}
    </Animated.View>
  )
}
