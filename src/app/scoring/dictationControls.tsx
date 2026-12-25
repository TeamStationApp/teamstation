import React, { useEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'

import { dictationModelOf } from '../../common/api'
import { CancelAction } from '../components/CancelAction'
import { Checkbox } from '../components/Checkbox'
import { Expanding } from '../components/Expanding'
import { Modal } from '../components/Modal'
import { StateCrossFade } from '../components/StateCrossFade'
import { EXIT_MS, useHeld } from '../components/stateMotion'
import { lstrings } from '../locales/strings'
import { whenBack } from '../sync/whenBack'
import { useTheme } from '../theme/ThemeContext'
import { dictationOn } from './dictationPlatform'
import type {
  Dictation,
  DictationControlsProps,
  TalkKeys
} from './dictationTypes'
import { useDecisionEndGame } from './EndGameConfirmation'
import { FieldMotion, FROM_NOTHING } from './FieldMotion'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import { PushToTalkButton, TAP_MS } from './PushToTalkButton'
import {
  CONTROL_HEIGHT,
  DICTATION_LOG_HEIGHT,
  DICTATION_LOG_LINE_HEIGHT,
  DICTATION_LOG_LINES
} from './scoringControlStyle'
import { ScoringButton } from './ScoringSheet'
import type { DictationQuestion } from './scoringTypes'
import { useSpaceToTalk } from './spaceToTalk'
import { useDictation } from './useDictation'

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
  const statusText = status != null && (
    <Text
      accessibilityLabel={lstrings.dictation_status}
      accessibilityLiveRegion="polite"
      numberOfLines={1}
      style={{
        color: theme.scoringInstructionText,
        fontFamily: theme.semiBoldTextFont,
        fontSize: 13,
        textShadowColor: '#000000',
        textShadowRadius: 3
      }}
    >
      {status}
    </Text>
  )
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
          alignItems: 'center',
          paddingBottom: 2
        }}
      >
        {statusText !== false && (
          <View
            style={{
              borderRadius: 8,
              paddingHorizontal: 6,
              backgroundColor: 'rgba(0, 0, 0, 0.6)'
            }}
          >
            {statusText}
          </View>
        )}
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
          alignItems: 'center',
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
          {/* It grows out of the microphone's corner, and back into it. */}
          <FieldMotion
            open={ask != null}
            from={FROM_NOTHING}
            origin="100% 100%"
          >
            <Expanding open resize>
              <StateCrossFade id={askId(ask)}>
                {ask != null && (
                  <AskCard
                    question={ask.question}
                    options={ask.options.map(option => option.label)}
                    onChoose={index => {
                      dictation.answer(index)
                    }}
                    onDismiss={() => {
                      dictation.dismiss()
                    }}
                  />
                )}
              </StateCrossFade>
            </Expanding>
          </FieldMotion>
        </View>
        <ScreenQuestion
          question={ask == null ? question : undefined}
          onAnswer={answer => onAnswer?.(answer)}
          onDismiss={() => onDismissQuestion?.()}
        />
        {statusText}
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
          <Expanding key={entry.key} open appear={!first.has(entry.key)} resize>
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

/** One key per question of the model's, so that the next one cross-fades. */
export function askId(ask: Dictation['ask']): string {
  return ask == null
    ? ''
    : [ask.question, ...ask.options.map(option => option.label)].join('|')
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

/**
 * What the screen asks about a sentence it could not finish on its own: one
 * button per answer, or a toggle per runner and Record. It scales in and out
 * from its centre over a scrim that fades, as `PickerDialog` does; a question
 * that follows another, and End Game, cross-fade in the same dialog.
 */
function ScreenQuestion(props: {
  question: DictationQuestion | null | undefined
  onAnswer: (answer: { option?: number; picks?: number[] }) => void
  onDismiss: () => void
}): React.ReactElement | null {
  const theme = useTheme()
  const { onAnswer, onDismiss } = props
  const open = props.question != null
  const question = useHeld(props.question, EXIT_MS)
  const id =
    question == null ? '' : `${question.transcript}:${question.question}`
  const [picked, setPicked] = useState<{ id: string; picks: number[] }>()
  const picks = picked?.id === id ? picked.picks : []
  const end = useDecisionEndGame()
  const { handleCancel } = end
  // End Game was asked of a question that has gone.
  const cancelEnd = useRef(handleCancel)
  cancelEnd.current = handleCancel
  useEffect(() => {
    cancelEnd.current()
  }, [id])
  if (question == null) return null
  // Modal: nothing else is scored until it is answered or dismissed, and a
  // stray tap beside it dismisses nothing.
  return (
    <Modal
      transparent
      animationType="none"
      visible
      supportedOrientations={MODAL_ORIENTATIONS}
      onRequestClose={() => {
        if (!open) return
        if (end.confirmation == null) onDismiss()
        else handleCancel()
      }}
    >
      <FieldMotion
        open={open}
        pointerEvents="auto"
        style={{
          position: 'absolute',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.5)'
        }}
      />
      <View
        pointerEvents={open ? 'box-none' : 'none'}
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16
        }}
      >
        <FieldMotion
          open={open}
          from={FROM_NOTHING}
          pointerEvents="auto"
          accessibilityRole="alert"
          accessibilityLabel={lstrings.dictation_question}
          style={{
            borderRadius: theme.rem(theme.radiusRem),
            borderWidth: 2,
            borderColor: theme.scoringInstructionBorder,
            backgroundColor: theme.backgroundColor,
            padding: 10,
            minWidth: 220,
            maxWidth: 420
          }}
        >
          <Expanding open resize>
            <StateCrossFade id={end.confirmation != null ? 'endGame' : id}>
              {end.confirmation != null ? (
                <View style={{ gap: 6 }}>
                  {end.confirmation}
                  <CancelAction
                    accessibilityLabel="Cancel"
                    onPress={end.handleCancel}
                  />
                </View>
              ) : (
                <View style={{ gap: 6 }}>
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
                    <ScoringButton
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
                          setPicked({
                            id,
                            picks: on
                              ? picks.filter(pick => pick !== index)
                              : [...picks, index]
                          })
                        }}
                      />
                    )
                  })}
                  {question.pick != null && (
                    <ScoringButton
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
                  <ScoringButton
                    label={lstrings.dictation_dismiss_question}
                    text={lstrings.dictation_dismiss_score}
                    onPress={onDismiss}
                  />
                  {end.button}
                </View>
              )}
            </StateCrossFade>
          </Expanding>
        </FieldMotion>
      </View>
    </Modal>
  )
}
