import React, { useEffect, useMemo, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { LiveStream } from '../../common/api'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { Emblem } from '../components/Emblem'
import { GivesWay } from '../components/GivesWay'
import { PersonEmblem } from '../components/PersonEmblem'
import {
  EASE_OUT,
  MOVE_FADE,
  useMovedTransition
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  angleState,
  cameraSubtitle,
  type CameraTap,
  cameraTap,
  useCameraDuration
} from './cameraRowRules'

export interface CameraRowProps {
  stream: LiveStream
  mine: boolean
  /** This install's id, once it is known. */
  myId: string | undefined
  /**
   * A line under the subtitle: why the ingest refused the camera, or a
   * recording held on another phone. The row grows and shrinks around it as
   * it comes, goes or gives way to another.
   */
  note?: string
  onTap: (tap: CameraTap) => void
  /** End, on an own phone row on another device. */
  onEnd?: () => void
  /** Delete, on an own ended row. */
  onDelete?: () => void
  /** The "…", where there is anything to offer behind it. */
  onMore?: () => void
}

/** The gap between the lines of a row's words. */
const WORDS_GAP_REM = 0.125

/** The gap between a row's chevron, or End, and its duration. */
const TAIL_GAP_REM = 0.125

/** A note is told from the one it replaces by its words. */
const ownWords = (note: string): string => note

const STATE_WORDS = {
  live: 'stream_angle_live',
  ended: 'stream_angle_ended',
  idle: 'stream_angle_idle'
} as const

/** The chip turns red, or grey again, as fast as its words change. */
const TURN = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** What the camera is doing: its colour and its word each ease into the next. */
function StateChip({
  state,
  testID
}: {
  state: ReturnType<typeof angleState>
  testID: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const live = state === 'live'
  const red = useSharedValue(live ? 1 : 0)
  const drawn = useRef(live)
  useEffect(() => {
    if (drawn.current === live) return
    drawn.current = live
    red.value = withTiming(live ? 1 : 0, TURN)
  }, [live, red])
  const { inactiveBackgroundColor: grey, liveColor } = theme
  const colour = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(red.value, [0, 1], [grey, liveColor])
  }))
  return (
    <Animated.View style={[styles.chip, colour]} testID={testID}>
      <GivesWay id={state}>
        <Text style={[styles.chipText, live && styles.liveChipText]}>
          {lstrings[STATE_WORDS[state]]}
        </Text>
      </GivesWay>
    </Animated.View>
  )
}

/**
 * One camera on the Videos tab: who is filming it, its angle, what it is doing
 * and how long it has run. The row, its action and the "…" are separate
 * targets. The right column holds the chevron, or End where the row opens
 * nothing, with the duration beneath it.
 */
export function CameraRow(props: CameraRowProps): React.ReactElement {
  const { stream, mine, myId, note, onTap, onEnd, onDelete, onMore } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const duration = useCameraDuration(stream)
  // The note, and one it has just replaced until that has gone.
  const notes = useMemo(() => (note == null ? [] : [note]), [note])
  const lines = useLeaving(notes, ownWords)
  const tap = cameraTap(stream, mine, myId)
  const opens = tap !== 'none'
  const state = angleState(stream)
  const subtitle = cameraSubtitle(stream, mine)
  const press = (): void => {
    onTap(tap)
  }
  // With Reduce Motion on, a note takes its room at once, and what stands
  // beside it, in the middle of the row, moves.
  const beside = useMovedTransition(note ?? '', MOVE_FADE)
  // So does what is over the duration, as that comes or goes.
  const overDuration = useMovedTransition(String(duration != null), MOVE_FADE)
  const foot = (over: boolean): React.ReactElement => (
    <Reveal
      shown={duration != null}
      gapBefore={over ? theme.rem(TAIL_GAP_REM) : 0}
    >
      <Text style={styles.duration} testID={`angle-duration-${stream.id}`}>
        {duration}
      </Text>
    </Reveal>
  )
  return (
    <View style={styles.row}>
      <Pressable
        style={styles.body}
        disabled={!opens}
        accessibilityRole={opens ? 'button' : undefined}
        testID={`angle-row-${stream.id}`}
        onPress={press}
      >
        <Animated.View layout={beside}>
          {mine ? (
            <Emblem fallback="" icon="videocam" />
          ) : (
            <PersonEmblem
              userId={stream.userId}
              name={stream.ownerName}
              uri={stream.ownerPicture}
            />
          )}
        </Animated.View>
        <View style={styles.words}>
          <Text style={styles.name}>{stream.label}</Text>
          <View testID={`angle-subtitle-${stream.id}`}>
            <GivesWay id={subtitle}>
              <Text style={styles.detail}>{subtitle}</Text>
            </GivesWay>
          </View>
          {lines.entries.map(({ key, item, shown, fresh }) => (
            <Reveal
              key={key}
              shown={shown}
              appear={fresh}
              gapBefore={theme.rem(WORDS_GAP_REM)}
              testID={`angle-note-${stream.id}`}
              onGone={() => {
                lines.gone(key)
              }}
            >
              <Text style={styles.detail}>{item}</Text>
            </Reveal>
          ))}
        </View>
        <Animated.View layout={beside}>
          <StateChip state={state} testID={`angle-state-${stream.id}`} />
        </Animated.View>
      </Pressable>
      {onMore != null && (
        <Animated.View layout={beside}>
          <Pressable
            style={styles.more}
            accessibilityRole="button"
            accessibilityLabel={sprintf(
              lstrings.stream_angle_more,
              stream.label
            )}
            testID={`angle-more-${stream.id}`}
            onPress={onMore}
          >
            <ButtonIcon name="more">
              <Text style={styles.moreText}>…</Text>
            </ButtonIcon>
          </Pressable>
        </Animated.View>
      )}
      {onDelete != null && (
        <Animated.View layout={beside}>
          <Button
            kind="text"
            compact
            label={lstrings.stream_row_delete}
            accessibilityLabel={sprintf(
              lstrings.stream_row_delete_label,
              stream.label
            )}
            textColor={theme.dangerColor}
            testID={`angle-delete-${stream.id}`}
            onPress={onDelete}
          />
        </Animated.View>
      )}
      <Animated.View layout={beside}>
        {opens ? (
          // The row's own target carries the words; this only reaches further.
          <Pressable accessible={false} style={styles.tail} onPress={press}>
            <Animated.View layout={overDuration}>
              <ButtonIcon
                name="chevron_right"
                color={theme.secondaryTextColor}
              />
            </Animated.View>
            {foot(true)}
          </Pressable>
        ) : (
          <View style={styles.tail}>
            {onEnd != null && (
              <Animated.View layout={overDuration}>
                <Button
                  kind="text"
                  compact
                  label={lstrings.stream_row_end}
                  accessibilityLabel={sprintf(
                    lstrings.stream_row_end_label,
                    stream.label
                  )}
                  textColor={theme.dangerColor}
                  testID={`angle-end-${stream.id}`}
                  onPress={onEnd}
                />
              </Animated.View>
            )}
            {foot(onEnd != null)}
          </View>
        )}
      </Animated.View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem),
    minHeight: theme.rem(3)
  },
  body: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem),
    paddingVertical: theme.rem(theme.spaceXsRem)
  },
  words: {
    flex: 1,
    gap: theme.rem(WORDS_GAP_REM)
  },
  name: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  // As wide for Idle as for Live, so going live moves nothing beside it.
  chip: {
    minWidth: theme.rem(2.5),
    alignItems: 'center',
    paddingHorizontal: theme.rem(0.5),
    paddingVertical: theme.rem(0.125),
    borderRadius: theme.rem(0.75)
  },
  chipText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '600',
    color: theme.secondaryTextColor
  },
  liveChipText: {
    color: '#FFFFFF'
  },
  more: {
    minWidth: theme.rem(2.75),
    minHeight: theme.rem(2.75),
    alignItems: 'center',
    justifyContent: 'center'
  },
  moreText: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.25),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  // A column of its own, so every row's duration sits on one right edge.
  tail: {
    minWidth: theme.rem(2.75),
    minHeight: theme.rem(2.75),
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: theme.rem(TAIL_GAP_REM)
  },
  // Below the chevron and a little to its left.
  duration: {
    marginRight: theme.rem(0.25),
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    fontVariant: ['tabular-nums'],
    color: theme.secondaryTextColor
  }
}))
