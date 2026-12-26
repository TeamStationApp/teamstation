import React, {
  useCallback,
  useLayoutEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated, {
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { CrossFade } from '../components/CrossFade'
import { EASE_OUT } from '../components/presenceMotion'
import type { ScoringFrame } from '../field/scoringFrame'
import { type HeldGameControl, PARKED_GAME_MESSAGE } from '../sync/useOffline'
import { useTheme } from '../theme/ThemeContext'
import { HeldGameNotice } from './HeldGameNotice'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import type { ScoringNotice } from './scoringNotice'

const LINE_HEIGHT = 16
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
  if (notice.kind === 'held')
    return notice.text === PARKED_GAME_MESSAGE
      ? 'Game changed on the server. Your edits are held here.'
      : 'Edits not sent. Tap for details.'
  if (notice.kind === 'reread')
    return 'Tap to read the game again. Unsaved changes are dropped.'
  if (notice.text.startsWith('Not saved:'))
    return 'The server could not save these changes.'
  return 'A queued game update was reported.'
}

function NoticeText({
  notice,
  compact,
  width,
  top
}: {
  notice: ScoringNotice
  compact?: string
  width: number
  /** The bar's room over the words. */
  top: number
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
        marginTop: top,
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

// It slides up into its place and back down, a little faster; with Reduce
// Motion on it fades where it stands, in the same times. `reducedMotion`
// chose, so Reanimated's own reading of the setting must not skip it.
const ENTER = {
  duration: 200,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const EXIT = {
  duration: 150,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

type NoticeFrame = Pick<ScoringFrame, 'stripHeight' | 'stripTop' | 'fieldWidth'>

/** What the bar draws. */
interface Line {
  notice: ScoringNotice
  compact?: string
  /** What a press on a held game's line opens; no other line has it. */
  held?: HeldGameControl
  /** What a press on a `reread` line does; no other line has it. */
  onReread?: () => void
}

/**
 * A screen's one line of notice, drawn over what it shows: at the scoring
 * screen's foot, and over the team's name in Coach Game's header. It slides
 * in with its first notice and out with its last, drawn as it last was; from
 * one notice to the next it stands still, and the words cross-fade.
 */
export function ScoringNoticeBar({
  frame,
  reducedMotion,
  notice,
  compact,
  held,
  onSettled,
  onReread,
  centred = false
}: {
  frame: NoticeFrame
  reducedMotion: boolean
  notice: ScoringNotice | null
  compact?: string
  held?: HeldGameControl
  onSettled: (arrived: boolean) => void
  /** Reads the game again, for a `reread` notice. */
  onReread?: () => void
  /** Centres the words in the bar, rather than leaving its foot to an inset. */
  centred?: boolean
}): React.ReactElement | null {
  const live: Line | undefined =
    notice == null
      ? undefined
      : {
          notice,
          compact,
          held: notice.kind === 'held' ? held : undefined,
          onReread: notice.kind === 'reread' ? onReread : undefined
        }
  // The line last on show, which a leaving bar keeps until it has gone.
  const last = useRef<Line | undefined>(undefined)
  useLayoutEffect(() => {
    if (live != null) last.current = live
  })
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const gone = useCallback(() => {
    last.current = undefined
    redraw()
  }, [])
  const line = live ?? last.current
  if (line == null) return null
  return (
    <SlidingBar
      frame={frame}
      reducedMotion={reducedMotion}
      line={line}
      shown={live != null}
      centred={centred}
      onSettled={onSettled}
      onGone={gone}
    />
  )
}

/** The bar from when it slides in until it has slid out. */
function SlidingBar({
  frame,
  reducedMotion,
  line,
  shown,
  centred,
  onSettled,
  onGone
}: {
  frame: NoticeFrame
  reducedMotion: boolean
  line: Line
  shown: boolean
  centred: boolean
  onSettled: (arrived: boolean) => void
  /** Once it has slid out. Stable. */
  onGone: () => void
}): React.ReactElement {
  const theme = useTheme()
  const { stripHeight, stripTop, fieldWidth } = frame
  // How far out it is, as a part of its height rather than in pixels, so
  // that a slide stays flush on rotation.
  const out = useSharedValue(1)
  useLayoutEffect(() => {
    out.value = shown
      ? withTiming(0, ENTER)
      : withTiming(1, EXIT, done => {
          if (done === true) scheduleOnRN(onGone)
        })
  }, [shown, out, onGone])
  const motion = useAnimatedStyle(
    () => ({
      opacity: reducedMotion ? 1 - out.value : 1,
      transform: [{ translateY: reducedMotion ? 0 : out.value * stripHeight }]
    }),
    [reducedMotion, stripHeight]
  )
  const { notice, compact, held, onReread } = line
  const report = shown && notice.kind === 'report'
  const pressed = held != null || onReread != null
  const words = compact ?? notice.text
  const text = (
    <NoticeText
      key={fieldWidth}
      notice={notice}
      compact={compact}
      width={fieldWidth}
      top={centred ? (stripHeight - NOTICE_TEXT_AREA) / 2 : 0}
    />
  )
  return (
    // Taken away, by itself or with the sheet that holds it, it takes its
    // words with it: they do not stay behind to fade.
    <LayoutAnimationConfig skipExiting>
      <Animated.View
        testID={report ? 'scoringNotice' : undefined}
        pointerEvents={shown && pressed ? 'box-none' : 'none'}
        accessibilityLiveRegion={
          report || (shown && onReread != null) ? 'polite' : undefined
        }
        accessibilityElementsHidden={!shown}
        importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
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
          motion
        ]}
      >
        {/* A line's button stays, and a held game's open sheet, as its words change. */}
        <CrossFade
          of={pressed ? notice.kind : `report:${words}`}
          style={{ height: stripHeight }}
        >
          {pressed ? (
            // The words go with a button that goes, not by a fade of their own.
            <LayoutAnimationConfig skipExiting>
              <View collapsable={false} style={{ flex: 1 }}>
                {held != null ? (
                  <HeldGameNotice
                    fill
                    held={held}
                    onSettled={onSettled}
                    testID="heldGameMessage"
                  >
                    <CrossFade of={words}>{text}</CrossFade>
                  </HeldGameNotice>
                ) : (
                  <Pressable
                    testID="gameReplacedMessage"
                    style={{ flex: 1 }}
                    accessibilityRole="button"
                    accessibilityLabel="Read the game again"
                    accessibilityHint={notice.text}
                    onPress={onReread}
                  >
                    <CrossFade of={words}>{text}</CrossFade>
                  </Pressable>
                )}
              </View>
            </LayoutAnimationConfig>
          ) : (
            text
          )}
        </CrossFade>
      </Animated.View>
    </LayoutAnimationConfig>
  )
}
