import React, { useEffect, useRef, useState } from 'react'
import {
  Platform,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Eased, { useAnimatedStyle } from 'react-native-reanimated'

import { dictationModelOf } from '../../common/api'
import { Checkbox } from '../components/Checkbox'
import { DialogCard } from '../components/DialogCard'
import { Expanding } from '../components/Expanding'
import { FadeLayers, useFade } from '../components/FadeLayers'
import { Modal } from '../components/Modal'
import { Swapped, useSwappedOut } from '../components/Swapped'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { whenBack } from '../sync/whenBack'
import { useTheme } from '../theme/ThemeContext'
import { dictationOn } from './dictationPlatform'
import type {
  Dictation,
  DictationControlsProps,
  TalkKeys
} from './dictationTypes'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import { PushToTalkButton, TAP_MS } from './PushToTalkButton'
import {
  CONTROL_HEIGHT,
  DICTATION_LOG_HEIGHT,
  DICTATION_LOG_LINE_HEIGHT,
  DICTATION_LOG_LINES
} from './scoringControlStyle'
import { DecisionOption, LeavingOptions } from './ScoringDecisionSheet'
import { ScoringButton } from './ScoringSheet'
import type { DictationQuestion } from './scoringTypes'
import { useSpaceToTalk } from './spaceToTalk'
import { useDictation } from './useDictation'
import { useHeldSheet } from './useHeldSheet'

export { TAP_MS }
/** The log shows at most this many lines; older ones scroll off the top. */
export const LOG_LINES = DICTATION_LOG_LINES
const LINE_HEIGHT = DICTATION_LOG_LINE_HEIGHT

interface LogEntry {
  key: number
  kind: 'said' | 'play' | 'message'
  text: string
}

export interface DictationControls {
  control: React.ReactElement | null
  log: React.ReactElement | null
  /** Whether dictation is on, and switching it, for a screen handing it over. */
  enabled: boolean
  setEnabled: (on: boolean) => void
  /** The hook itself, for a screen that shows the words and questions itself. */
  dictation: Dictation
}

/**
 * Dictation as two pieces for two places. On the scoring screen they are the
 * microphone pill that sits above Bunt and Swing and the log in the top-left
 * corner; on the roster screen, the round button in the bottom bar, whose
 * words and questions the screen's chat shows instead of a log. Tess's chat
 * takes the round button too, and her messages are its log. Both come from
 * the one hook that owns the socket.
 */
export function useDictationControls(
  props: DictationControlsProps
): DictationControls {
  const theme = useTheme()
  const [available, setAvailable] = useState(false)
  const [offered, setOffered] = useState<readonly string[]>([])
  const {
    shape = 'pill',
    size = CONTROL_HEIGHT,
    startEnabled = false,
    scope,
    target,
    contextOf,
    health,
    url,
    gameId,
    session,
    log: actions,
    problem,
    note,
    question,
    played,
    undone,
    refused,
    onAnswer,
    onDismissQuestion,
    spaceTalks = true,
    gestureHeld,
    spaceHoldMs,
    suspended,
    onActions,
    onTranscript,
    model,
    openSocket,
    openMicrophone,
    token,
    tapMs = TAP_MS,
    tailMs,
    lingerMs = LOG_LINGER_MS
  } = props
  const dictation = useDictation({
    url,
    gameId,
    scope,
    target,
    contextOf,
    session,
    log: actions,
    onActions,
    onTranscript,
    // The model settings show checked: the pick, or the default when there
    // is none, and one this server no longer offers falls back rather than
    // being refused on every sentence.
    model: dictationModelOf(model, offered),
    tailMs,
    token,
    openSocket,
    openMicrophone
  })
  useEffect(() => {
    let live = true
    let waiting: (() => void) | undefined
    // A failed check is asked again once the network or the app comes back.
    const ask = (): void => {
      health().then(
        reply => {
          if (!live) return
          setAvailable(reply.dictation)
          setOffered(reply.dictationModels)
        },
        () => {
          if (!live) return
          waiting = whenBack(ask)
        }
      )
    }
    ask()
    return () => {
      live = false
      waiting?.()
    }
  }, [health])
  const keys = useRef<TalkKeys>({ hold: () => false, release: () => {} })
  keys.current = {
    hold: since =>
      dictation.enabled &&
      dictation.connected &&
      !dictation.busy &&
      dictation.hold(since),
    release: dictation.release
  }
  useSpaceToTalk(
    available && dictation.enabled && suspended !== true,
    spaceTalks,
    keys,
    { holdMs: spaceHoldMs, held: gestureHeld }
  )
  const { setEnabled } = dictation
  useEffect(() => {
    if (suspended === true) setEnabled(false)
  }, [suspended, setEnabled])
  // Handed over switched on: on once the server is known to dictate, once.
  const started = useRef(false)
  useEffect(() => {
    if (started.current || !available || !startEnabled || suspended === true)
      return
    started.current = true
    setEnabled(true)
  }, [available, startEnabled, suspended, setEnabled])
  const entries = useLog(
    dictation,
    problem?.message,
    note,
    played,
    undone,
    refused
  )
  const linger = useLinger(
    entries,
    dictation.holding ||
      dictation.busy ||
      dictation.ask != null ||
      question != null,
    lingerMs
  )
  const handle = { enabled: dictation.enabled, setEnabled, dictation }
  if (!available || !dictationOn(Platform.OS))
    return { control: null, log: null, ...handle }

  const { enabled, connected, holding, busy, ask } = dictation
  const status = !enabled
    ? null
    : !connected
      ? lstrings.dictation_connecting
      : holding
        ? lstrings.dictation_listening
        : busy
          ? lstrings.dictation_working
          : lstrings.dictation_push
  const round = shape === 'round'
  const statusLine = <DictationStatus status={status} chip={round} />
  const button = (
    <PushToTalkButton
      dictation={dictation}
      shape={shape}
      size={size}
      tapMs={tapMs}
    />
  )
  // The round button's status sits over it, centred on one line, on a dark
  // chip so it reads over the list it may cover; its question is the
  // screen's to show.
  const control = round ? (
    <View pointerEvents="box-none">
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          bottom: '100%',
          left: -80,
          right: -80,
          paddingBottom: 2
        }}
      >
        {statusLine}
      </View>
      {button}
    </View>
  ) : (
    <View pointerEvents="box-none" style={{ gap: 6 }}>
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          bottom: '100%',
          // Wider than the column, so the words sit centred on one line even
          // where the column is narrower than they are.
          left: -60,
          right: -60,
          paddingBottom: 4
        }}
      >
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            bottom: '100%',
            right: 60,
            gap: 6,
            alignItems: 'flex-end',
            paddingBottom: 6
          }}
        >
          <AskPopover
            ask={ask}
            onChoose={index => {
              dictation.answer(index)
            }}
            onDismiss={() => {
              dictation.dismiss()
            }}
          />
        </View>
        <ScreenQuestion
          question={ask == null ? question : undefined}
          onAnswer={answer => onAnswer?.(answer)}
          onDismiss={() => onDismissQuestion?.()}
        />
        {statusLine}
      </View>
      {button}
    </View>
  )
  // Shown while dictation is on, and after it goes off with something to say
  // about why — a refused microphone; and, so it does not keep the scoreboard
  // under it hidden, only while something is said or asked and for a while
  // after its last new line.
  const showLog =
    !round &&
    entries.length > 0 &&
    (enabled || entries.at(-1)?.kind === 'message') &&
    linger
  const log = !showLog ? null : (
    <View
      accessibilityLiveRegion="polite"
      accessibilityLabel={lstrings.dictation_log}
      style={{
        borderRadius: theme.rem(theme.radiusRem),
        borderWidth: 2,
        borderColor: theme.scoringInstructionBorder,
        backgroundColor: theme.scoringInstructionBackground,
        paddingHorizontal: 8,
        paddingVertical: 4,
        height: DICTATION_LOG_HEIGHT,
        overflow: 'hidden',
        justifyContent: 'flex-end'
      }}
    >
      <LogLines entries={entries} />
    </View>
  )
  return { control, log, ...handle }
}

/**
 * The log's lines, each one that arrives growing in at the bottom, so those
 * above it slide up rather than jump. The ones the log opens with come in
 * with it.
 */
function LogLines({
  entries
}: {
  entries: readonly LogEntry[]
}): React.ReactElement {
  const theme = useTheme()
  const [first] = useState(() => new Set(entries.map(entry => entry.key)))
  return (
    <>
      {entries.map((entry, index) => {
        const latest = !entries
          .slice(index + 1)
          .some(later => later.kind === entry.kind)
        return (
          <Expanding
            key={entry.key}
            open
            appear={!first.has(entry.key)}
            resize
            wraps
          >
            <Text
              accessibilityLabel={
                !latest
                  ? undefined
                  : entry.kind === 'said'
                    ? lstrings.dictation_said
                    : entry.kind === 'play'
                      ? lstrings.dictation_play
                      : lstrings.dictation_message
              }
              // Two columns: what was said on the right, in white; what was
              // done on the left, in the log's yellow.
              style={{
                textAlign: entry.kind === 'said' ? 'right' : 'left',
                color:
                  entry.kind === 'said'
                    ? SAID_COLOR
                    : entry.kind === 'message'
                      ? MESSAGE_COLOR
                      : theme.scoringCountdownColor,
                fontFamily:
                  entry.kind === 'said'
                    ? theme.regularTextFont
                    : theme.semiBoldTextFont,
                fontStyle: entry.kind === 'said' ? 'italic' : 'normal',
                fontSize: 14,
                lineHeight: LINE_HEIGHT
              }}
            >
              {entry.text}
            </Text>
          </Expanding>
        )
      })}
    </>
  )
}

/** The status's one line, at the text size the viewer has not enlarged. */
const STATUS_HEIGHT = 18

/**
 * What the microphone is doing, over its button: each status fades out as the
 * next fades in, centred over the same place, and with none it is empty. A
 * larger text grows up from the button.
 */
function DictationStatus({
  status,
  chip
}: {
  status: string | null
  /** On a dark chip, to read over the list it may cover. */
  chip: boolean
}): React.ReactElement {
  const { fontScale } = useWindowDimensions()
  return (
    // The region outlives its words, so that each new status is read out.
    <View pointerEvents="none" accessibilityLiveRegion="polite">
      <FadeLayers
        layerKey={status}
        style={{ height: STATUS_HEIGHT * fontScale }}
      >
        <View
          style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end' }}
        >
          <StatusWords words={status ?? ''} chip={chip} />
        </View>
      </FadeLayers>
    </View>
  )
}

function StatusWords({
  words,
  chip
}: {
  words: string
  chip: boolean
}): React.ReactElement {
  const theme = useTheme()
  // Fading out, it is no longer the status.
  const out = useSwappedOut()
  return (
    <View
      style={
        chip && {
          borderRadius: 8,
          paddingHorizontal: 6,
          backgroundColor: 'rgba(0, 0, 0, 0.6)'
        }
      }
    >
      <Text
        accessibilityLabel={out ? undefined : lstrings.dictation_status}
        numberOfLines={1}
        style={{
          color: theme.scoringInstructionText,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 13,
          textShadowColor: '#000000',
          textShadowRadius: 3
        }}
      >
        {words}
      </Text>
    </View>
  )
}

/**
 * The log's entries: each hold's words as they are heard, then the plays the
 * sentence made, then any message. The panel shows four lines. Twelve entries
 * are kept, so a sentence and what it scored stay together, and the oldest
 * are dropped past that.
 */
function useLog(
  dictation: ReturnType<typeof useDictation>,
  problem: string | undefined,
  note: DictationControlsProps['note'],
  played: DictationControlsProps['played'],
  undone: DictationControlsProps['undone'],
  refused: DictationControlsProps['refused']
): LogEntry[] {
  const [entries, setEntries] = useState<LogEntry[]>([])
  const next = useRef(0)
  const said = useRef<number | null>(null)
  const add = (kind: LogEntry['kind'], text: string): number => {
    const key = next.current++
    setEntries(list => [...list, { key, kind, text }].slice(-LOG_LINES * 3))
    return key
  }
  // A hold begins a new line of words; what is heard fills it in.
  useEffect(() => {
    if (dictation.holding)
      said.current = add('said', lstrings.dictation_ellipsis)
  }, [dictation.holding])
  useEffect(() => {
    const key = said.current
    const text = dictation.text
    if (key == null || text == null || text === '') return
    setEntries(list =>
      list.map(entry => (entry.key === key ? { ...entry, text } : entry))
    )
  }, [dictation.text])
  useEffect(() => {
    if (dictation.message != null) add('message', dictation.message)
  }, [dictation.message])
  useEffect(() => {
    if (problem != null) add('message', problem)
  }, [problem])
  // An undo is logged ahead of the plays that replaced it, as it happened.
  const shownUndo = useRef<number | null>(null)
  useEffect(() => {
    if (undone == null || undone.id === shownUndo.current) return
    shownUndo.current = undone.id
    add('play', undone.line)
  }, [undone])
  const shownRefusal = useRef<number | null>(null)
  useEffect(() => {
    if (refused == null || refused.id === shownRefusal.current) return
    shownRefusal.current = refused.id
    add('message', refused.message)
  }, [refused])
  const shownPlay = useRef<number | null>(null)
  useEffect(() => {
    if (played == null || played.id === shownPlay.current) return
    shownPlay.current = played.id
    for (const line of played.lines) add('play', line)
  }, [played])
  // After the plays it qualifies: effects run in the order declared.
  const shownNote = useRef<number | null>(null)
  useEffect(() => {
    if (note == null || note.id === shownNote.current) return
    shownNote.current = note.id
    add('message', note.text)
  }, [note])
  useEffect(() => {
    if (!dictation.enabled) said.current = null
  }, [dictation.enabled])
  return entries
}

/** What the scorer said, in the log's right-hand column. */
export const SAID_COLOR = '#FFFFFF'
/** A message, told apart from the yellow plays; 5:1 on the log's brown. */
export const MESSAGE_COLOR = '#FFC9BD'

/** How long the log stays up after its last new line. */
export const LOG_LINGER_MS = 8000

/**
 * Whether the log is shown: while `active`, and for `lingerMs` after the
 * entries last changed. The screen fades it out (`FieldMotion`).
 */
function useLinger(
  entries: readonly LogEntry[],
  active: boolean,
  lingerMs: number
): boolean {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    setShown(true)
    if (active) return
    const gone = setTimeout(() => {
      setShown(false)
    }, lingerMs)
    return () => {
      clearTimeout(gone)
    }
  }, [entries, active, lingerMs])
  return shown
}

/** The LLM's question: one button per option, and a dismissal. */
export function AskCard(props: {
  question: string
  options: string[]
  onChoose: (index: number) => void
  onDismiss: () => void
}): React.ReactElement {
  const theme = useTheme()
  const { question, options, onChoose, onDismiss } = props
  return (
    <View
      accessibilityRole="alert"
      accessibilityLabel={lstrings.dictation_question}
      style={{
        borderRadius: theme.rem(theme.radiusRem),
        borderWidth: 2,
        borderColor: theme.scoringInstructionBorder,
        backgroundColor: theme.backgroundColor,
        padding: 10,
        gap: 6,
        minWidth: 220
      }}
    >
      <Text
        style={{
          color: theme.primaryTextColor,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 16
        }}
      >
        {question}
      </Text>
      {options.map((label, index) => (
        <ScoringButton
          key={`${index}:${label}`}
          label={label}
          onPress={() => {
            onChoose(index)
          }}
        />
      ))}
      <ScoringButton
        label={lstrings.dictation_dismiss_question}
        text={lstrings.dictation_neither}
        onPress={onDismiss}
      />
    </View>
  )
}

/** How small the question is as it starts to come, and once it has gone. */
const ASK_SMALL = 0.9

/**
 * The LLM's question over the microphone's button: it grows from the button's
 * corner as it fades in, and goes back the same way, drawn as it last was and
 * taking no taps. Another question's words and buttons are swapped in. With
 * Reduce Motion on it only fades.
 */
function AskPopover({
  ask,
  onChoose,
  onDismiss
}: {
  ask: Dictation['ask']
  onChoose: (index: number) => void
  onDismiss: () => void
}): React.ReactElement | null {
  const open = ask != null
  const { faded, away, come } = useFade(open)
  const reduced = useMotionPreference(true)
  const last = useRef(ask)
  if (open) last.current = ask
  const grown = useAnimatedStyle(() => ({
    transform: [
      { scale: reduced ? 1 : ASK_SMALL + (1 - ASK_SMALL) * come.value }
    ]
  }))
  const shown = last.current
  if (away || shown == null) return null
  return (
    <Eased.View
      testID="Dictation ask"
      aria-hidden={!open}
      style={[
        { transformOrigin: 'bottom right' },
        !open && { pointerEvents: 'none' },
        faded,
        grown
      ]}
    >
      <Swapped
        swapKey={[
          shown.question,
          ...shown.options.map(option => option.label)
        ].join('\n')}
      >
        <AskCard
          question={shown.question}
          options={shown.options.map(option => option.label)}
          onChoose={index => {
            if (open) onChoose(index)
          }}
          onDismiss={() => {
            if (open) onDismiss()
          }}
        />
      </Swapped>
    </Eased.View>
  )
}

/** The most of the window the question's card takes; past it, it scrolls. */
const QUESTION_SHARE = 0.8

interface Answer {
  option?: number
  picks?: number[]
}

/**
 * What the screen asks about a sentence it could not finish on its own: one
 * option per answer, or a toggle per runner and Record. It leaves as it came
 * once there is no question, and one question goes before the next comes.
 */
function ScreenQuestion(props: {
  question: DictationQuestion | undefined
  onAnswer: (answer: Answer) => void
  onDismiss: () => void
}): React.ReactElement | null {
  const theme = useTheme()
  const window = useWindowDimensions()
  const { question, onAnswer, onDismiss } = props
  const {
    content: asked,
    visible,
    onDismiss: onGone
  } = useHeldSheet(
    question == null
      ? null
      : { key: `${question.transcript}:${question.question}`, question },
    { apart: true }
  )
  if (asked == null) return null
  const dismiss = (): void => {
    if (visible) onDismiss()
  }
  // Modal: nothing else is scored until it is answered or dismissed, and a
  // stray tap beside it dismisses nothing.
  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      supportedOrientations={MODAL_ORIENTATIONS}
      onRequestClose={dismiss}
      onDismiss={onGone}
    >
      <View
        pointerEvents={visible ? 'auto' : 'none'}
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          backgroundColor: 'rgba(0, 0, 0, 0.5)'
        }}
      >
        <DialogCard
          visible={visible}
          style={{
            borderRadius: theme.rem(theme.radiusRem),
            borderWidth: 2,
            borderColor: theme.scoringInstructionBorder,
            backgroundColor: theme.backgroundColor,
            minWidth: 220,
            maxWidth: 420,
            maxHeight: window.height * QUESTION_SHARE,
            overflow: 'hidden'
          }}
        >
          <ScrollView
            accessibilityRole="alert"
            accessibilityLabel={lstrings.dictation_question}
            style={{ flexGrow: 0, flexShrink: 1 }}
            contentContainerStyle={{
              padding: theme.rem(1),
              gap: theme.rem(1)
            }}
          >
            <LeavingOptions leaving={!visible}>
              <QuestionChoices
                key={asked.key}
                question={asked.question}
                onAnswer={answer => {
                  if (visible) onAnswer(answer)
                }}
                onDismiss={dismiss}
              />
            </LeavingOptions>
          </ScrollView>
        </DialogCard>
      </View>
    </Modal>
  )
}

/** A question's words and its answers, with the runners picked so far. */
function QuestionChoices(props: {
  question: DictationQuestion
  onAnswer: (answer: Answer) => void
  onDismiss: () => void
}): React.ReactElement {
  const theme = useTheme()
  const { question, onAnswer, onDismiss } = props
  const [picks, setPicks] = useState<number[]>([])
  return (
    <>
      <Text
        style={{
          color: theme.primaryTextColor,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 16
        }}
      >
        {question.question}
      </Text>
      {question.options?.map((option, index) => (
        <DecisionOption
          key={`${index}:${option.label}`}
          label={option.label}
          onPress={() => {
            onAnswer({ option: index })
          }}
        />
      ))}
      {question.pick?.choices.map((choice, index) => {
        const on = picks.includes(index)
        return (
          <Checkbox
            key={`${index}:${choice.label}`}
            label={choice.label}
            checked={on}
            onPress={() => {
              setPicks(
                on ? picks.filter(pick => pick !== index) : [...picks, index]
              )
            }}
          />
        )
      })}
      {question.pick != null && (
        <ScoringButton
          shape="pill"
          stacked
          swapsText
          label={lstrings.dictation_record}
          text={
            picks.length === 0
              ? lstrings.dictation_record_nobody
              : lstrings.dictation_record
          }
          onPress={() => {
            onAnswer({ picks })
          }}
        />
      )}
      <DecisionOption
        label={lstrings.dictation_dismiss_question}
        text={lstrings.dictation_dismiss_score}
        onPress={onDismiss}
      />
    </>
  )
}
