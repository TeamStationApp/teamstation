import React, { type ReactNode, useLayoutEffect, useRef } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { ButtonIcon } from '../components/ButtonIcon'
import { useFade } from '../components/FadeLayers'
import { EASE_OUT } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { CrossFade, Swapped, useSwappedOut } from '../components/Swapped'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { MESSAGE_COLOR, SAID_COLOR } from './dictationControls'

/** One thing said on the roster screen, and what came of it. */
export interface ChatTurn {
  key: number
  /** The words, as they are heard and then as transcribed; absent for a note. */
  said?: string
  /** What was done, or why nothing was. */
  lines: Array<{ kind: 'done' | 'problem'; text: string }>
}

/** Three lines, so the tabs and the lists keep most of the screen. */
const CHAT_HEIGHT = 66

// Fades alone, which Reduce Motion keeps.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** A line that joined an open chat fades in; the ones it opened with stand. */
function ChatLine(props: {
  joins: boolean
  children: ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(props.joins ? 0 : 1)
  useLayoutEffect(() => {
    opacity.value = withTiming(1, COME)
  }, [opacity])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return <Animated.View style={faded}>{props.children}</Animated.View>
}

/** What was said, which the dots drawn while it is worked out give way to. */
function Said({ children }: { children: string }): React.ReactElement {
  const theme = useTheme()
  const swappedOut = useSwappedOut()
  return (
    <Text
      testID={swappedOut ? undefined : 'Roster chat said'}
      style={{
        textAlign: 'right',
        color: SAID_COLOR,
        fontFamily: theme.regularTextFont,
        fontStyle: 'italic',
        fontSize: 14,
        lineHeight: 18
      }}
    >
      {children}
    </Text>
  )
}

/**
 * The roster screen's dictation, as a conversation in the yellow outline of
 * the scoring log: each turn's words on the right in white, what they did on
 * the left in the log's yellow, and a refusal in the log's message colour.
 * Every turn stays while the screen is open, and the newest is scrolled to.
 * A question, the model's or the screen's own about which player was meant,
 * is drawn under the turns, below the one it is about, whatever their
 * scroll. Nothing is drawn before the first dictation.
 *
 * It floats over the screen, with a shadow. Its X, or a tap anywhere in it
 * but on the question's buttons, closes it; a drag scrolls its turns. The
 * tap surface is no accessibility element, so a screen reader reaches the
 * turns, the question's buttons and the X each on its own, and closes with
 * the X.
 *
 * It fades in over the screen with the first turn, and out with its last
 * ones once there are none, taking no taps; one there as the screen opens
 * stands at once. A line or a question that joins it, or goes, eases its
 * height.
 */
export function RosterChat({
  turns: given,
  ask: asked,
  askKey = 'ask',
  onClose
}: {
  turns: readonly ChatTurn[]
  ask?: ReactNode
  /** Names the question: another one's words and buttons are swapped in. */
  askKey?: string
  onClose?: () => void
}): React.ReactElement | null {
  const theme = useTheme()
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const reduced = useMotionPreference(true)
  const open = given.length > 0 || asked != null
  const { faded, away } = useFade(open)
  // On its way out it is drawn as it last was, and does nothing.
  const last = useRef({ turns: given, ask: asked, askKey })
  if (open) last.current = { turns: given, ask: asked, askKey }
  const { turns, ask, askKey: question } = last.current
  const lastAsk = useRef({ ask, key: question })
  if (ask != null) lastAsk.current = { ask, key: question }
  // The lines it opened with, whose first layout needs no motion.
  const opened = useRef(false)
  useLayoutEffect(() => {
    opened.current = !away
  }, [away])
  const joins = opened.current
  if (away) return null
  return (
    <Animated.View
      aria-hidden={!open}
      style={[
        { flexShrink: 1, minHeight: 0 },
        !open && { pointerEvents: 'none' },
        faded
      ]}
    >
      <Pressable
        testID="Roster chat"
        accessible={false}
        tabIndex={-1}
        accessibilityLabel={lstrings.dictation_chat}
        accessibilityLiveRegion="polite"
        onPress={onClose}
        style={{
          flexShrink: 1,
          minHeight: 0,
          borderRadius: theme.rem(theme.radiusRem),
          borderWidth: 2,
          borderColor: theme.scoringInstructionBorder,
          backgroundColor: theme.scoringInstructionBackground,
          overflow: 'hidden',
          shadowColor: '#000000',
          shadowOpacity: 0.5,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 4 },
          elevation: 6
        }}
      >
        {/* In a short window the turns give way, so the question's last button
          stays whole: what is cut is the oldest of what the turns show. */}
        <View
          testID="Roster chat turns"
          style={{
            flexShrink: 1,
            minHeight: 0,
            overflow: 'hidden',
            justifyContent: 'flex-end'
          }}
        >
          <Reveal resizes>
            <ScrollView
              ref={scroll}
              style={{ flexGrow: 0, maxHeight: CHAT_HEIGHT }}
              contentContainerStyle={{
                paddingHorizontal: 8,
                // Clear of the X.
                paddingRight: onClose == null ? 8 : 32,
                paddingVertical: 4,
                gap: 2
              }}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => {
                scroll.current?.scrollToEnd({
                  animated: opened.current && !reduced
                })
              }}
            >
              {turns.map(turn => (
                <View key={turn.key} style={{ gap: 2 }}>
                  {turn.said != null && (
                    <ChatLine joins={joins}>
                      <CrossFade
                        swapKey={
                          turn.said === lstrings.dictation_ellipsis
                            ? 'waiting'
                            : 'words'
                        }
                      >
                        <Said>{turn.said}</Said>
                      </CrossFade>
                    </ChatLine>
                  )}
                  {turn.lines.map((line, index) => (
                    <ChatLine key={index} joins={joins}>
                      <Text
                        testID={
                          line.kind === 'done'
                            ? 'Roster chat line'
                            : 'Roster chat problem'
                        }
                        style={{
                          textAlign: 'left',
                          color:
                            line.kind === 'done'
                              ? theme.scoringCountdownColor
                              : MESSAGE_COLOR,
                          fontFamily: theme.semiBoldTextFont,
                          fontSize: 14,
                          lineHeight: 18
                        }}
                      >
                        {line.text}
                      </Text>
                    </ChatLine>
                  ))}
                </View>
              ))}
            </ScrollView>
          </Reveal>
        </View>
        <Reveal shown={ask != null}>
          <Swapped
            swapKey={lastAsk.current.key}
            style={{ alignItems: 'flex-end', padding: 6 }}
          >
            {lastAsk.current.ask}
          </Swapped>
        </Reveal>
        {onClose != null && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={lstrings.dictation_chat_close}
            hitSlop={8}
            onPress={onClose}
            style={{
              position: 'absolute',
              top: 2,
              right: 4,
              width: 24,
              height: 24,
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <ButtonIcon name="close" size={1.125} color={SAID_COLOR} />
          </Pressable>
        )}
      </Pressable>
    </Animated.View>
  )
}
