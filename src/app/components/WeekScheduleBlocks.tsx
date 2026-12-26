import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Keyboard,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  TextInput,
  View
} from 'react-native'
import Animated, {
<<<<<<< origin/develop
  interpolateColor,
  useAnimatedReaction,
  useAnimatedStyle
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
=======
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
>>>>>>> paul/schedulingImprovements

import { clockLabel, compactClockLabel } from '../../common/clockText'
import type { WeekdayHours } from '../../common/weeklyHours'
import { pillPadding, pillShadow } from '../theme/pill'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardContent } from './Card'
import { CrossFade } from './CrossFade'
import { START_FRAMES } from './drawnStart'
import { revealAboveKeyboard, selectAllAfterFocus } from './GridNumberCell'
<<<<<<< origin/develop
import { FIELD_HEIGHT_REM } from './keyboardGap'
import { useEasedValue } from './presenceMotion'
import { Reveal } from './Reveal'
import {
  SharedMotionPreference,
  useMotionPreference
} from './useMotionPreference'
import { WeekDayDim } from './WeekDayDim'
=======
import { EASE_OUT } from './presenceMotion'
>>>>>>> paul/schedulingImprovements
import {
  WEEK_COLUMNS,
  type WeekColumnDay,
  type WeekColumnSize
} from './weekScheduleDays'
import {
  adjust,
  type DayTimes,
  dayTimes,
  draftOf,
  dragCancel,
  dragEnd,
  dragMove,
  dragStart,
  dropBurst,
  endBurst,
  type FieldKey,
  IDLE_MS,
  nextField,
  NOT_TIME_MESSAGE,
  ORDER_MESSAGE,
  toggleDay,
  typedTimes,
  typeTimes,
  type WeekDraft,
  withValue
} from './weekScheduleDraft'
import { WeekScheduleFrame } from './WeekScheduleFrame'
import {
  WeekScheduleTrack,
  type WeekScheduleTrackProps
} from './WeekScheduleTrack'
import { useWideTableHold, type WideTableSpan } from './WideTable'

type Input = React.ComponentRef<typeof TextInput>
type DayButton = React.ComponentRef<typeof View>

export interface WeekScheduleBlocksProps {
  /** One entry per day that is on; weekday 0 is Sunday. */
  value: WeekdayHours[]
  /** Called once per burst of edits, with the whole week. */
  onChange: (hours: WeekdayHours[]) => void
  /** Leads every accessible name: `<label>: Monday starts`. */
  label?: string
  /** Typed times round to this step: 5 minutes, or 30 on practice hours. */
  minuteStep?: 5 | 30
  /** Shows the times with no drag, toggle, edit or adjustment. */
  readOnly?: boolean
  /** The host's save of this week is unanswered: marks the week busy. */
  saving?: boolean
  /** The host holds the week in a card of its own, which pads nothing. */
  inCard?: boolean
  /** Scrolls the screen so a focused field sits `gap` above the keyboard. */
  scrollToKeyboard?: (input: Input, gap: number) => void
}

/** The field being typed in: its text, and the text it showed when focused. */
interface Editing extends FieldKey {
  before: string
  text: string
}

function fieldId({ weekday, role }: FieldKey): string {
  return `${weekday}:${role}`
}

/** The last day button, which Shift+Tab from the first field reaches. */
const LAST_DAY = WEEK_COLUMNS[WEEK_COLUMNS.length - 1].weekday

/** What a column's field, day button and track call: the week's latest steps. */
interface WeekActions {
  focus: (key: FieldKey) => void
  blur: (key: FieldKey) => void
  type: (key: FieldKey, text: string) => void
  webKey: (key: FieldKey, event: NativeSyntheticEvent<unknown>) => void
  moveOn: (key: FieldKey) => void
  toggle: (weekday: number) => void
  onTrack: (change: (draft: WeekDraft) => WeekDraft) => void
  /** A drag's first move, or a step, is about to move the day's block. */
  takeDay: (weekday: number) => void
  /** The drag or step is done: a field it set aside follows the block. */
  resumeEdit: () => void
}

type FieldHandlers = Pick<
  WeekTimeFieldProps,
  | 'inputRef'
  | 'onFocus'
  | 'onBlur'
  | 'onChangeText'
  | 'onKeyPress'
  | 'onSubmitEditing'
>
type DayHandlers = Pick<WeekDayButtonProps, 'buttonRef' | 'onToggle'>
type TrackHandlers = Pick<
  WeekScheduleTrackProps,
  'onDragStart' | 'onDragMove' | 'onDragEnd' | 'onDragCancel' | 'onAdjust'
>

/**
 * Every column's handlers, built once for the week's life: each calls the
 * week's latest step through `actions`, so a column whose times, text and
 * state are unchanged keeps all its props, and its memoized field, day
 * button and track draw nothing when another column changes.
 */
function weekHandlers(
  actions: React.RefObject<WeekActions>,
  inputs: Map<string, Input>,
  dayButtons: Map<number, DayButton>
): {
  fields: Map<string, FieldHandlers>
  days: Map<number, DayHandlers>
  tracks: Map<number, TrackHandlers>
} {
  const fields = new Map<string, FieldHandlers>()
  const days = new Map<number, DayHandlers>()
  const tracks = new Map<number, TrackHandlers>()
  for (const { weekday } of WEEK_COLUMNS) {
    for (const role of ['start', 'end'] as const) {
      const key = { weekday, role }
      const id = fieldId(key)
      fields.set(id, {
        inputRef: input => {
          if (input == null) inputs.delete(id)
          else inputs.set(id, input)
        },
        onFocus: () => {
          actions.current.focus(key)
        },
        onBlur: () => {
          actions.current.blur(key)
        },
        onChangeText: text => {
          actions.current.type(key, text)
        },
        onKeyPress: event => {
          actions.current.webKey(key, event)
        },
        onSubmitEditing: () => {
          if (Platform.OS !== 'web') actions.current.moveOn(key)
        }
      })
    }
    days.set(weekday, {
      buttonRef: button => {
        if (button == null) dayButtons.delete(weekday)
        else dayButtons.set(weekday, button)
      },
      onToggle: () => {
        actions.current.toggle(weekday)
      }
    })
    const at =
      (change: (draft: WeekDraft, times: DayTimes) => WeekDraft) =>
      (start: string, end: string): void => {
        actions.current.onTrack(draft => change(draft, { start, end }))
      }
    const moved = at((draft, times) => dragMove(draft, weekday, times))
    const dropped = at((draft, times) => dragEnd(draft, weekday, times))
    const stepped = at((draft, times) => adjust(draft, weekday, times))
    tracks.set(weekday, {
      onDragStart: () => {
        actions.current.onTrack(dragStart)
      },
      onDragMove: (start, end) => {
        actions.current.takeDay(weekday)
        moved(start, end)
      },
      onDragEnd: (start, end) => {
        dropped(start, end)
        actions.current.resumeEdit()
      },
      onDragCancel: () => {
        actions.current.onTrack(dragCancel)
        actions.current.resumeEdit()
      },
      onAdjust: (start, end) => {
        actions.current.takeDay(weekday)
        stepped(start, end)
        actions.current.resumeEdit()
      }
    })
  }
  return { fields, days, tracks }
}

/**
 * The week of schedule blocks: every time-per-weekday editor. Monday to
 * Sunday, each day a button that turns it on or off, its start and end
 * fields, and its track with the day's block between them. Typed times are
 * read as people type them (`4pm`, `1630`); the week keeps its edits as a
 * draft and calls `onChange` once per burst: when focus leaves the week, 1.5 s
 * after the last change made with no field focused, and on unmount.
 */
export const WeekScheduleBlocks = React.memo(function WeekScheduleBlocks({
  value,
  onChange,
  label = 'Hours',
  minuteStep = 5,
  readOnly = false,
  saving = false,
  inCard = false,
  scrollToKeyboard
}: WeekScheduleBlocksProps): React.ReactElement {
  const [draft, setDraft] = useState(() => draftOf(value))
  const current = useRef(draft)
  const update = (next: WeekDraft): void => {
    if (next === current.current) return
    current.current = next
    setDraft(next)
  }
  const [editing, setEditingState] = useState<Editing>()
  const held = useRef<Editing | undefined>(undefined)
  const setEditing = (next: Editing | undefined): void => {
    held.current = next
    setEditingState(next)
  }
  const [error, setError] = useState('')
  // The field whose edit a drag or step on its day set aside (`takeDay`).
  const aside = useRef<FieldKey | undefined>(undefined)
  const focused = useRef<string | undefined>(undefined)
  const [focusedId, setFocusedId] = useState<string>()
  // Built once: a Map in useRef's argument would be built on every render.
  const [inputs] = useState(() => new Map<string, Input>())
  const [dayButtons] = useState(() => new Map<number, DayButton>())
  const actions = useRef<WeekActions>(undefined as unknown as WeekActions)
  const [handlers] = useState(() => weekHandlers(actions, inputs, dayButtons))
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef({ onChange, readOnly, minuteStep, scrollToKeyboard })
  latest.current = { onChange, readOnly, minuteStep, scrollToKeyboard }

  const send = (unmounting = false): void => {
    const ended = endBurst(current.current, unmounting)
    if (unmounting) current.current = ended.draft
    else update(ended.draft)
    if (ended.send != null) latest.current.onChange(ended.send)
  }
  // The typed text, read as leaving the field reads it: a time joins the
  // draft; anything else stays in the field, and why is returned.
  const refusal = (quiet = false): 'notTime' | 'order' | undefined => {
    const edit = held.current
    if (edit == null) return undefined
    if (edit.text !== edit.before) {
      const times = typedTimes(
        current.current,
        edit.weekday,
        edit.role,
        edit.text,
        latest.current.minuteStep
      )
      if (typeof times === 'string') {
        if (!quiet)
          setError(times === 'notTime' ? NOT_TIME_MESSAGE : ORDER_MESSAGE)
        return times
      }
      current.current = typeTimes(current.current, edit.weekday, times)
    }
    if (quiet) return undefined
    setDraft(current.current)
    setEditing(undefined)
    setError('')
    return undefined
  }
  /**
   * True when the held edit is read and kept, or there is none. Tab, Enter
   * and the return key keep a field it refuses; a tap on another field
   * leaves one refused for its order (`focus`).
   */
  const parse = (quiet = false): boolean => refusal(quiet) == null

  // The effects below reach the latest steps through a ref.
  const steps = useRef({ send, parse })
  steps.current = { send, parse }
  useLayoutEffect(() => {
    update(withValue(current.current, value))
    // A held edit whose day the host's hours turn off goes, as a toggle
    // drops it: its field can no longer take the focus or a key.
    const edit = held.current
    if (edit != null && dayTimes(current.current, edit.weekday).off) {
      setEditing(undefined)
      setError('')
    }
  }, [value])
  useLayoutEffect(() => {
    if (!readOnly) return
    update(dropBurst(current.current))
    setEditing(undefined)
    setError('')
  }, [readOnly])
  useEffect(() => {
    if (draft.idle === 0) return
    const timer = setTimeout(() => {
      if (focused.current == null) steps.current.send()
    }, IDLE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [draft.idle])
  // Before the host's own cleanups: a burst pending as the screen goes is
  // saved, with a still-focused field's time.
  useLayoutEffect(
    () => () => {
      clearTimeout(leaving.current)
      if (latest.current.readOnly) return
      const edit = held.current
      if (edit != null && focused.current === fieldId(edit))
        steps.current.parse(true)
      steps.current.send(true)
    },
    []
  )
  // A phone's keyboard covers the bottom of the screen; a focused field there
  // scrolls up above it once the keyboard is up.
  useEffect(() => {
    if (focusedId == null || Platform.OS === 'web') return
    const reveal = (): void => {
      const scroll = latest.current.scrollToKeyboard
      if (scroll != null)
        revealAboveKeyboard(inputs.get(focusedId) ?? null, scroll)
    }
    const shown = Keyboard.addListener('keyboardDidShow', reveal)
    if (Keyboard.isVisible()) reveal()
    return () => {
      shown.remove()
    }
  }, [focusedId, inputs])

  const focusField = (key: FieldKey): void => {
    // Held as focused at once: on a phone the old field's blur can reach
    // the week before this one's focus, and the focus has not left the week.
    focused.current = fieldId(key)
    inputs.get(fieldId(key))?.focus()
  }
  const focus = (key: FieldKey): void => {
    const id = fieldId(key)
    // Another field of the week still holds an edit (its blur has not read
    // it, or read text it refused): it is read now. Text that is not a time
    // keeps the focus with its message, as Tab and the return key keep it; a
    // time refused for its order is not kept, its field goes back to its
    // last time, and its message stays as this field takes the focus.
    const other = held.current
    let message = false
    if (other != null && fieldId(other) !== id) {
      const refused = refusal()
      if (refused === 'notTime') {
        focusField(other)
        return
      }
      if (refused === 'order') {
        setEditing(undefined)
        message = true
      }
    }
    focused.current = id
    setFocusedId(id)
    clearTimeout(leaving.current)
    if (held.current == null || fieldId(held.current) !== id) {
      const text = clockLabel(dayTimes(current.current, key.weekday)[key.role])
      setEditing({ ...key, before: text, text })
      if (!message) setError('')
    }
    selectAllAfterFocus(inputs.get(id) ?? null, () => held.current?.text.length)
  }
  const blur = (key: FieldKey): void => {
    const id = fieldId(key)
    if (focused.current === id) {
      focused.current = undefined
      setFocusedId(undefined)
    }
    if (held.current != null && fieldId(held.current) === id) parse()
    clearTimeout(leaving.current)
    // Another field of the week may be taking the focus.
    leaving.current = setTimeout(() => {
      if (focused.current == null) send()
    }, 0)
  }
  const type = (key: FieldKey, text: string): void => {
    const edit = held.current
    if (edit == null || fieldId(edit) !== fieldId(key)) return
    setEditing({ ...edit, text })
    setError('')
  }
  /** The return key: keep the time and move on, in field order. */
  const moveOn = (key: FieldKey): void => {
    if (!parse()) return
    const to = nextField(current.current, key, 'next')
    if (to != null) focusField(to)
  }
  const restore = (key: FieldKey): void => {
    const edit = held.current
    if (edit == null) return
    setEditing({ ...edit, text: edit.before })
    setError('')
    selectAllAfterFocus(
      inputs.get(fieldId(key)) ?? null,
      () => held.current?.text.length
    )
  }
  const webKey = (
    key: FieldKey,
    event: NativeSyntheticEvent<unknown>
  ): void => {
    const pressed = event.nativeEvent as {
      key: string
      shiftKey?: boolean
      isComposing?: boolean
      keyCode?: number
    }
    if (pressed.isComposing === true || pressed.keyCode === 229) return
    if (pressed.key === 'Escape') {
      event.preventDefault()
      restore(key)
      return
    }
    if (pressed.key !== 'Enter' && pressed.key !== 'Tab') return
    const back = pressed.key === 'Tab' && pressed.shiftKey === true
    if (!parse()) {
      event.preventDefault()
      return
    }
    const to = nextField(current.current, key, back ? 'previous' : 'next')
    if (to != null) {
      event.preventDefault()
      focusField(to)
    } else if (pressed.key === 'Enter') {
      event.preventDefault()
      inputs.get(fieldId(key))?.blur()
    } else if (back) {
      event.preventDefault()
      dayButtons.get(LAST_DAY)?.focus()
    }
    // Tab past the last field: the browser takes the focus out of the week.
  }
  const toggle = (weekday: number): void => {
    if (latest.current.readOnly) return
    if (held.current?.weekday === weekday) {
      setEditing(undefined)
      setError('')
    }
    update(toggleDay(current.current, weekday))
  }
  const onTrack = (change: (draft: WeekDraft) => WeekDraft): void => {
    update(change(current.current))
  }
  // A drag that moves the block, or a step, on the day whose field holds an
  // edit sets the edit aside, as turning the day off drops it: the block
  // moves from the times it shows, and the field, focused or not, shows the
  // block's times as they move, so no typed time is put over the dragged
  // one when the field is left. Once the drag or step is done, a field
  // still focused holds an edit of the block's times, so typing goes on from
  // them. A press that lets go without moving leaves the typed time to be
  // read when the field is left.
  const takeDay = (weekday: number): void => {
    const edit = held.current
    if (edit?.weekday !== weekday) return
    aside.current = { weekday: edit.weekday, role: edit.role }
    setEditing(undefined)
    setError('')
  }
  const resumeEdit = (): void => {
    const key = aside.current
    aside.current = undefined
    if (key == null || held.current != null) return
    if (focused.current !== fieldId(key)) return
    const text = clockLabel(dayTimes(current.current, key.weekday)[key.role])
    setEditing({ ...key, before: text, text })
  }
  actions.current = {
    focus,
    blur,
    type,
    webKey,
    moveOn,
    toggle,
    onTrack,
    takeDay,
    resumeEdit
  }

  const field = (
    day: WeekColumnDay,
    role: FieldKey['role'],
    size: WeekColumnSize,
    span: WideTableSpan
  ): React.ReactNode => {
    const key = { weekday: day.weekday, role }
    const id = fieldId(key)
    const times = dayTimes(draft, day.weekday)
    const isFocused = focusedId === id
    const shown =
      editing != null && fieldId(editing) === id
        ? editing.text
        : size.compact && !isFocused
          ? compactClockLabel(times[role])
          : clockLabel(times[role])
    const last = nextField(draft, key, 'next') == null
    return (
      <WeekTimeField
        day={day}
        role={role}
        label={label}
        text={shown}
        focused={isFocused}
        off={times.off}
        readOnly={readOnly}
        last={last}
        columnX={span.x}
        columnWidth={span.width}
        {...handlers.fields.get(id)!}
      />
    )
  }

  // The seven tracks take it from the week, and set up no listener each.
  const reducedMotion = useMotionPreference(true)
  const busy = draft.burst || saving
  return (
    <View
      testID="week-schedule-blocks"
      aria-busy={busy}
      accessibilityState={{ busy }}
    >
      <SharedMotionPreference.Provider value={reducedMotion}>
        <WeekScheduleFrame
          inCard={inCard}
          renderDayButton={index => {
            const day = WEEK_COLUMNS[index]
            return (
              <WeekDayButton
                day={day}
                label={label}
                on={!dayTimes(draft, day.weekday).off}
                readOnly={readOnly}
                {...handlers.days.get(day.weekday)!}
              />
            )
          }}
          renderColumn={(index, size, span) => {
            const day = WEEK_COLUMNS[index]
            const times = dayTimes(draft, day.weekday)
            return {
              start: field(day, 'start', size, span),
              track: (
                <WeekScheduleTrack
                  day={day}
                  label={label}
                  start={times.start}
                  end={times.end}
                  off={times.off}
                  readOnly={readOnly}
                  minuteStep={minuteStep}
                  {...handlers.tracks.get(day.weekday)!}
                />
              ),
              end: field(day, 'end', size, span)
            }
          }}
        />
      </SharedMotionPreference.Provider>
      <WeekMessage error={error} inCard={inCard} />
    </View>
  )
})

interface WeekMessageProps {
  /** Why the last time typed was refused; empty for none. */
  error: string
  inCard: boolean
}

/** An opacity too low to see: the last of a fade eases on below it. */
const FAINT = 0.04

/**
 * Fades what it holds out where it stands, and back in if it stays after all.
 * It comes and goes with what it holds, so it is at full from the first:
 * coming, that has the fade of its `Reveal` alone. Going, it is read out no
 * more, and `onGone` hears as soon as it can be seen no more, so that what
 * follows starts with no pause.
 */
function GoingFade({
  going,
  onGone,
  children
}: {
  going: boolean
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  // Its end is told too: one turned back and off again below `FAINT` crosses
  // it no more.
  const shade = useEasedValue(going ? 0 : 1, startFrames(), reached => {
    if (reached === 0) onGone()
  })
  useAnimatedReaction(
    () => shade.value <= FAINT,
    (faint, was) => {
      if (faint && was === false) scheduleOnRN(onGone)
    }
  )
  const fade = useAnimatedStyle(() => ({ opacity: shade.value }))
  return (
    <Animated.View aria-hidden={going} style={fade}>
      {children}
    </Animated.View>
  )
}

/** The message under a refused time, which comes and goes on its own. */
const WeekMessage = React.memo(function WeekMessage({
  error,
  inCard
}: WeekMessageProps): React.ReactElement {
  const styles = getStyles(useTheme())
  // The message fades out where it stands, and only then gives up its space:
  // the space closing would cut it before it was seen to fade, and with Reduce
  // Motion a card cuts what is drawn past its own end.
  const [fading, setFading] = useState('')
  const message = error !== '' ? error : fading
  if (fading !== message) setFading(message)
  const faded = useCallback(() => {
    setFading('')
  }, [])
  const line = (
    <GoingFade going={error === ''} onGone={faded}>
      <CrossFade of={message}>
        <Text
          testID="week-error"
          accessibilityRole="alert"
          style={styles.error}
        >
          {message}
        </Text>
      </CrossFade>
    </GoingFade>
  )
  return (
    <Reveal shown={message !== ''} waits>
      {inCard ? <CardContent>{line}</CardContent> : line}
    </Reveal>
  )
})

/**
<<<<<<< origin/develop
 * A day's button: `Mon` … `Sun` in `Button`'s compact pill shell, a switch
 * that turns the day on or off, its colours easing with the day. On the web Space toggles it here, and Enter
=======
 * A day's button: `Mon` … `Sun` in `Button`'s compact pill shell, in the
 * blocks' blue, a switch that turns the day on or off. Off, the pill is
 * greyed as the day's column is. On the web Space toggles it here, and Enter
>>>>>>> paul/schedulingImprovements
 * through react-native-web's press responder.
 */
export interface WeekDayButtonProps {
  day: WeekColumnDay
  label: string
  on: boolean
  readOnly: boolean
  buttonRef?: React.Ref<DayButton>
  onToggle: () => void
}

export const WeekDayButton = React.memo(function WeekDayButton({
  day,
  label,
  on,
  readOnly,
  buttonRef,
  onToggle
}: WeekDayButtonProps): React.ReactElement {
<<<<<<< origin/develop
  const theme = useTheme()
  const styles = getStyles(theme)
  const lit = useEasedValue(on ? 1 : 0, startFrames())
  // `Button`'s `inert`, for a week turned read-only.
  const shade = useEasedValue(readOnly ? 0.5 : 1, startFrames())
  const dim = useAnimatedStyle(() => ({ opacity: shade.value }))
  // Android dims each view by itself, so an eased fill over the pill's own
  // would show both, as one less dim: there the view that dims is the pill,
  // with the one eased fill and the shadow cast from it.
  const flat = Platform.OS === 'android'
  const [down, setDown] = useState(false)
  const {
    inputBackgroundColor: onFill,
    tertiaryTextColor: offFill,
    scoreActionColor: onText,
    dayOffTextColor: offText
  } = theme
  const fill = useAnimatedStyle(
    () => ({
      backgroundColor: interpolateColor(lit.value, [0, 1], [offFill, onFill])
    }),
    [offFill, onFill]
  )
  const ink = useAnimatedStyle(
    () => ({ color: interpolateColor(lit.value, [0, 1], [offText, onText]) }),
    [offText, onText]
  )
  return (
    <Animated.View
      style={[
        flat && [styles.dayLift, down && !readOnly && styles.lowered, fill],
        dim
      ]}
    >
      <Pressable
        ref={buttonRef}
        testID={`week-day-${day.key}`}
        accessibilityRole="switch"
        accessibilityLabel={`${label}: ${day.name}`}
        accessibilityState={{ checked: on, disabled: readOnly }}
        // react-native-web does not render `aria-checked` from the state above.
        aria-checked={on}
        aria-disabled={readOnly}
        disabled={readOnly}
        hitSlop={DAY_HIT_SLOP}
        onPress={onToggle}
        {...(flat
          ? {
              onPressIn: () => {
                setDown(true)
              },
              onPressOut: () => {
                setDown(false)
              }
            }
          : {})}
        {...(Platform.OS === 'web'
          ? {
              onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
                const key = (event.nativeEvent as { key?: string }).key
                if (key !== ' ') return
                event.preventDefault()
                if (!readOnly) onToggle()
              }
            }
          : {})}
        style={({ pressed }) => [
          styles.day,
          !flat && [
            styles.dayLift,
            on ? styles.dayOn : styles.dayOff,
            pressed && !readOnly && styles.lowered
          ]
        ]}
      >
        {/* Over the pill's own fill, which its shadow is cast from. */}
        {flat ? null : <Animated.View style={[styles.dayFill, fill]} />}
        <Animated.Text
          numberOfLines={1}
          selectable={false}
          style={[styles.dayLabel, ink]}
        >
          {day.short}
        </Animated.Text>
      </Pressable>
    </Animated.View>
  )
})

/** Frames a change here waits before it eases: none on the web. */
const startFrames = (): number => (Platform.OS === 'web' ? 0 : START_FRAMES)
=======
  const styles = getStyles(useTheme())
  // Its first draw stands; a toggle fades the pill to the day's new state.
  const opacity = useSharedValue(on ? 1 : DAY_OFF_OPACITY)
  useEffect(() => {
    opacity.value = on
      ? withTiming(1, DAY_ON)
      : withTiming(DAY_OFF_OPACITY, DAY_OFF)
  }, [on, opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Pressable
      ref={buttonRef}
      testID={`week-day-${day.key}`}
      accessibilityRole="switch"
      accessibilityLabel={`${label}: ${day.name}`}
      accessibilityState={{ checked: on, disabled: readOnly }}
      // react-native-web does not render `aria-checked` from the state above.
      aria-checked={on}
      aria-disabled={readOnly}
      disabled={readOnly}
      hitSlop={DAY_HIT_SLOP}
      onPress={onToggle}
      {...(Platform.OS === 'web'
        ? {
            onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
              const key = (event.nativeEvent as { key?: string }).key
              if (key !== ' ') return
              event.preventDefault()
              if (!readOnly) onToggle()
            }
          }
        : {})}
      style={[styles.dayTarget, readOnly && styles.inert]}
    >
      {({ pressed }) => (
        <Animated.View
          testID={`week-pill-${day.key}`}
          style={[styles.day, pressed && !readOnly && styles.lowered, fade]}
        >
          <Text numberOfLines={1} selectable={false} style={styles.dayLabel}>
            {day.short}
          </Text>
        </Animated.View>
      )}
    </Pressable>
  )
})

/** An off day's pill, as greyed as its column. */
const DAY_OFF_OPACITY = 0.5
/** Opacity only, so Reduce Motion keeps it. */
const DAY_ON = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const DAY_OFF = { ...DAY_ON, duration: 120 }
>>>>>>> paul/schedulingImprovements

/** A 48-point target around the 36-point pill. */
const DAY_HIT_SLOP = { top: 6, bottom: 6 }

/**
 * A start or end field: `TextField`'s frame on a bare `TextInput`, narrow
 * enough for a 4.5 rem column. Locked as `TextField`'s `locked` when the week
 * is read-only, and greyed with its day when the day is off.
 */
export interface WeekTimeFieldProps {
  day: WeekColumnDay
  role: FieldKey['role']
  label: string
  text: string
  focused: boolean
  off: boolean
  readOnly: boolean
  /** The last field that is on: its return key reads Done and blurs it. */
  last: boolean
  /** The column's left edge along the sideways table, and its width. */
  columnX: number
  columnWidth: number
  inputRef: (input: Input | null) => void
  onFocus: () => void
  onBlur: () => void
  onChangeText: (text: string) => void
  onKeyPress: (event: NativeSyntheticEvent<unknown>) => void
  onSubmitEditing: () => void
}

export const WeekTimeField = React.memo(function WeekTimeField({
  day,
  role,
  label,
  text,
  focused,
  off,
  readOnly,
  last,
  columnX,
  columnWidth,
  inputRef,
  onFocus,
  onBlur,
  onChangeText,
  onKeyPress,
  onSubmitEditing
}: WeekTimeFieldProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const hold = useWideTableHold()
  const editable = !readOnly && !off
  return (
    // An off day greys the field's wrapper, so the input keeps its own look.
    <WeekDayDim off={off}>
      <TextInput
        ref={inputRef}
        testID={`week-${role}-${day.key}`}
        accessibilityLabel={`${label}: ${day.name} ${role === 'start' ? 'starts' : 'ends'}`}
        value={text}
        editable={editable}
        {...(editable ? {} : { tabIndex: -1 as const })}
        autoCorrect={false}
        autoCapitalize="none"
        selectTextOnFocus
        returnKeyType={last ? 'done' : 'next'}
        submitBehavior={last ? 'blurAndSubmit' : 'submit'}
        onFocus={() => {
          // On a phone the table scrolls just far enough to show the whole
          // column (a return key's Next can reach one scrolled out of view),
          // and holds there as Android's sideways scroll view can jump as a
          // field opens in it.
          hold?.keep({ x: columnX, width: columnWidth })
          onFocus()
        }}
        onBlur={onBlur}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmitEditing}
        {...(Platform.OS === 'web' ? { onKeyPress } : {})}
        style={[
          styles.field,
          focused && styles.fieldFocused,
          readOnly && styles.fieldLocked
        ]}
      />
    </WeekDayDim>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  /** The pill's own shape, which a browser's focus ring follows. */
  dayTarget: { borderRadius: 18 },
  day: {
    height: 36,
    minHeight: 36,
    borderRadius: 18,
    paddingHorizontal: pillPadding(36),
    alignItems: 'center' as const,
<<<<<<< origin/develop
    justifyContent: 'center' as const
  },
  dayLift: { borderRadius: 18, ...pillShadow(theme) },
  dayOn: { backgroundColor: theme.inputBackgroundColor },
  dayOff: { backgroundColor: theme.tertiaryTextColor },
  dayFill: {
    position: 'absolute' as const,
    pointerEvents: 'none' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 18
  },
=======
    justifyContent: 'center' as const,
    backgroundColor: theme.scoreActionColor,
    ...pillShadow(theme)
  },
>>>>>>> paul/schedulingImprovements
  /** Pressed, it settles, as `Button`'s `lowered`. */
  lowered: {
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1
  },
  dayLabel: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600' as const,
    color: theme.dayTextColor
  },
  field: {
    minHeight: theme.rem(FIELD_HEIGHT_REM),
    paddingHorizontal: theme.rem(theme.spaceXsRem),
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    backgroundColor: theme.inputBackgroundColor,
    color: theme.inputTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    textAlign: 'center' as const
  },
  /** One point, as `ScoringTextInput`'s, so the text does not shift. */
  fieldFocused: { borderColor: theme.inputFocusBorderColor },
  /** `TextField`'s `inputLocked`. */
  fieldLocked: {
    color: theme.secondaryTextColor,
    borderStyle: 'dashed' as const
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))
