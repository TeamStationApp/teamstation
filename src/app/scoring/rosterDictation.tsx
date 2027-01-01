import React, { type ReactNode, useEffect, useRef, useState } from 'react'

import type { DictationModel, Health, RosterEntry } from '../../common/api'
import { isSoftball } from '../../common/gameRules/types'
import { promptContext, type ScoringAction } from '../../common/scoring/actions'
import { rulesOf } from '../../common/scoring/gameRules'
import {
  applyRosterCommands,
  type ChosenRosterCommand,
  explicitPlaceholders,
  resolveRosterCommands,
  rosterPrompt,
  type RosterQuestion,
  rosterSituation,
  type StagedRoster,
  type StagedRunner
} from '../../common/scoring/rosterCommands'
import type { GameState } from '../../common/scoring/state'
import { lstrings, sprintf } from '../locales/strings'
import {
  createDictatedPlayers,
  type CreateRosterPlayer
} from './createDictatedPlayers'
import { AskCard, useDictationControls } from './DictationButton'
import { upcoming } from './dictationHook'
import type { DictationSocket, OpenMicrophone } from './dictationTypes'
import type { PlayerDraft } from './playerDraft'
import { type ChatTurn, RosterChat } from './RosterChat'
import type { Side } from './scoringTypes'

/** What the roster screen needs to dictate: the server, and the scorer's choices. */
export interface RosterDictationOptions {
  /** Whether this server takes dictation. The microphone shows only when it does. */
  health: () => Promise<Health>
  url: string
  gameId: string
  /** The game's actions so far, which retarget the recogniser as they change. */
  log: readonly ScoringAction[]
  model?: DictationModel
  token?: string
  /** On from the start, as the scoring screen's was when the sheet opened. */
  startEnabled?: boolean
  tapMs?: number
  tailMs?: number
  openSocket?: (url: string) => DictationSocket
  openMicrophone?: OpenMicrophone
}

/**
 * What the model is told with each sentence on the roster screen: the game
 * line once the game has begun — the inning, the side at bat, the batter due
 * and the runners — and the rosters of the draft, both sides for a
 * scorekeeper and his own for a coach.
 */
export function rosterDictationContext(
  game: GameState,
  draft: GameState,
  sides: readonly Side[]
): string {
  const line = rosterSituation(game).live
    ? promptContext(upcoming(game).state)
    : 'The game has not begun.'
  return `${line}\nROSTERS\n${rosterPrompt(draft, sides)}`
}

/**
 * The microphone of a screen handed to a sheet that has its own: while
 * `open`, the screen's dictation is suspended (switched off); the sheet's
 * starts on if the screen's was on as the sheet opened, which this returns;
 * and when the sheet closes, however it closes, the screen's is switched
 * back on, so the scorer need not tap it again.
 */
export function useDictationHandover(
  open: boolean,
  controls: { enabled: boolean; setEnabled: (on: boolean) => void }
): boolean {
  const handed = useRef(false)
  const wasOpen = useRef(false)
  // Read as the sheet opens, before the suspension switches it off.
  if (open && !wasOpen.current) handed.current = controls.enabled
  const { setEnabled } = controls
  useEffect(() => {
    wasOpen.current = open
    if (open || !handed.current) return
    handed.current = false
    setEnabled(true)
  }, [open, setEnabled])
  return handed.current
}

/**
 * What a sentence said in a practice game speaks about. The server holds no
 * such game, so one not played as Baseball says its rules.
 */
export const practiceTarget = (
  game: Parameters<typeof rulesOf>[0]
): Record<string, unknown> => {
  const rules = rulesOf(game)
  return { practice: true, ...(isSoftball(rules.rules) ? { rules } : {}) }
}

const NO_DICTATION = async (): Promise<Health> => ({
  status: 'ok',
  version: '',
  database: 'ok',
  migrations: 0,
  dictation: false,
  dictationModels: []
})

/** One key per question, by its words and its options, so the next cross-fades. */
function askKeyOf(
  asked:
    | { question: string; options: ReadonlyArray<{ label: string }> }
    | null
    | undefined
): string | undefined {
  return asked == null
    ? undefined
    : [asked.question, ...asked.options.map(option => option.label)].join('|')
}

/**
 * Dictation on the roster screen: the round microphone for the bottom bar
 * and the chat for the top. A sentence's players are found on the draft
 * (`resolveRosterCommands`), and when one said fits two or more, the chat
 * asks which; then its commands are staged on the draft in one go, through
 * `onStage`, or refused with nothing staged. A sentence that is a play is
 * refused, as plays are scored on the scoring screen. Without `options`
 * there is neither.
 */
export function useRosterDictation({
  options,
  game,
  draft,
  fixedSide,
  runners,
  nextBatter,
  size,
  chat,
  question: asked,
  pending,
  redraws = 0,
  practice = false,
  onCreatePlayer,
  onCreateGuest,
  onStage
}: {
  options?: RosterDictationOptions
  /** The game as saved, for its situation: begun, the side at bat, the runners. */
  game: GameState
  draft: GameState
  /** A coach's side, the only one he may change. */
  fixedSide?: Side
  runners: readonly StagedRunner[]
  nextBatter?: number
  size: number
  /** The turns the chat opens with: a substitution said on the scoring screen. */
  chat?: readonly ChatTurn[]
  /** What the chat opens asking, about the last of those turns. */
  question?: RosterQuestion
  pending?: readonly ChosenRosterCommand[]
  /**
   * Counts the screen's redraws in place: with a new one the chat, its
   * question and what is pending are taken from the props again, and what
   * was said before it stages and shows nothing.
   */
  redraws?: number
  /**
   * A practice game, which the server does not have: the sentence names the
   * practice target, and a player it creates belongs to this game alone.
   */
  practice?: boolean
  onCreatePlayer?: CreateRosterPlayer
  onCreateGuest?: (side: Side, player: PlayerDraft) => Promise<RosterEntry>
  onStage: (staged: StagedRoster) => void
}): {
  control: ReactNode
  chat: ReactNode
  /** Closes the chat: the draft it talked about is saved. */
  clear: () => void
  /**
   * The draft goes back with everything begun on it: a sentence being said,
   * worked out or asked about stages nothing any more, nor do players being
   * made for one. An open chat says `text`, also over the redraw this brings.
   */
  discard: (text: string) => void
  /** Players it named are being created: nothing else is taken meanwhile. */
  busy: boolean
  /** A sentence is being worked out, from its release to its last change. */
  working: boolean
} {
  const [busy, setBusy] = useState(false)
  const pendingWrite = useRef(false)
  const created = useRef({
    gameId: options?.gameId,
    players: new Map<string, RosterEntry>()
  })
  if (created.current.gameId !== options?.gameId)
    created.current = { gameId: options?.gameId, players: new Map() }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [turns, setTurns] = useState<ChatTurn[]>(() => [...(chat ?? [])])
  const next = useRef(chat?.length ?? 0)
  // An answer to the question it opens with goes under the turn it is about.
  const current = useRef<number | null>(
    asked == null ? null : (chat?.at(-1)?.key ?? null)
  )
  const addLines = (lines: ChatTurn['lines']): void => {
    const key = current.current
    setTurns(list =>
      key != null && list.some(turn => turn.key === key)
        ? list.map(turn =>
            turn.key === key
              ? { ...turn, lines: [...turn.lines, ...lines] }
              : turn
          )
        : [...list, { key: next.current++, lines }]
    )
  }
  // Which player the scorer meant, when one said fits two or more.
  const [question, setQuestion] = useState<RosterQuestion | undefined>(asked)
  const started = useRef(false)
  /** Counts the drafts gone by: each redraw, and each one discarded. */
  const drafts = useRef(0)
  /** The draft the sentence being said, or worked out, began on. */
  const saidOn = useRef(0)
  /** A sentence is being said or worked out. */
  const saying = useRef(false)
  /** The line that said the draft was discarded. */
  const discarded = useRef<number | undefined>(undefined)
  const [drawn, setDrawn] = useState(redraws)
  if (drawn !== redraws) {
    setDrawn(redraws)
    drafts.current++
    // What was discarded last is said of no draft: that chat stays.
    setTurns(list =>
      chat == null && list.length > 0 && list.at(-1)?.key === discarded.current
        ? list
        : [...(chat ?? [])]
    )
    setQuestion(asked)
    setBusy(false)
    // Keys go on counting, as the turns before it are drawn a moment longer.
    current.current = asked == null ? null : (chat?.at(-1)?.key ?? null)
    pendingWrite.current = false
    started.current = false
    // Players being created for what was said are no longer waited for.
    created.current = { gameId: options?.gameId, players: new Map() }
  }
  const stage = async (said: readonly ChosenRosterCommand[]): Promise<void> => {
    if (pendingWrite.current) return
    const situation = { ...rosterSituation(game), runners, nextBatter }
    const found = resolveRosterCommands(draft, said, {
      ...situation,
      fixedSide
    })
    if ('question' in found) {
      setQuestion(found.question)
      return
    }
    if ('problem' in found) {
      addLines([{ kind: 'problem', text: found.problem }])
      return
    }
    // A coach's players are his own side's, but a pinch hitter or runner
    // comes in for the side at bat, which may be the other team.
    if (
      fixedSide != null &&
      found.commands.some(
        command =>
          ('side' in command ? command.side : situation.battingSide) !==
          fixedSide
      )
    ) {
      addLines([
        {
          kind: 'problem',
          text: sprintf(
            lstrings.dictation_roster_other_team,
            draft.gameData.teams[fixedSide].name
          )
        }
      ])
      return
    }
    if (!found.commands.some(command => command.type === 'addPlayer')) {
      const staged = applyRosterCommands(draft, found.commands, situation)
      if ('problem' in staged)
        addLines([{ kind: 'problem', text: staged.problem }])
      else {
        onStage(staged)
        addLines(staged.lines.map(text => ({ kind: 'done' as const, text })))
      }
      return
    }
    pendingWrite.current = true
    setBusy(true)
    const under = drafts.current
    const completed = created.current.players
    const stillCurrent = (): boolean =>
      mounted.current && completed === created.current.players
    try {
      const staged = await createDictatedPlayers(
        draft,
        found.commands,
        situation,
        onCreatePlayer,
        stillCurrent,
        completed,
        onCreateGuest,
        { local: practice }
      )
      if (!stillCurrent()) return
      if ('problem' in staged)
        addLines([{ kind: 'problem', text: staged.problem }])
      else {
        onStage(staged)
        addLines(staged.lines.map(text => ({ kind: 'done' as const, text })))
      }
    } catch (error: unknown) {
      if (mounted.current && under === drafts.current)
        addLines([
          {
            kind: 'problem',
            text:
              error instanceof Error
                ? error.message
                : 'Unable to create the player. Please try again.'
          }
        ])
    } finally {
      // A redraw, or a Cancel, has ended the wait already, and another may
      // have begun.
      if (under === drafts.current) {
        pendingWrite.current = false
        if (mounted.current) setBusy(false)
      }
    }
  }
  const stagePending = useRef(stage)
  stagePending.current = stage
  useEffect(() => {
    if (started.current || pending == null) return
    started.current = true
    stagePending.current(pending).catch(() => undefined)
  }, [pending])
  const sides: Side[] = fixedSide == null ? ['away', 'home'] : [fixedSide]
  const controls = useDictationControls({
    shape: 'round',
    size,
    startEnabled: options?.startEnabled,
    suspended: options == null,
    health: options?.health ?? NO_DICTATION,
    url: options?.url ?? '',
    gameId: options?.gameId ?? '',
    token: options?.token,
    model: options?.model,
    tapMs: options?.tapMs,
    tailMs: options?.tailMs,
    openSocket: options?.openSocket,
    openMicrophone: options?.openMicrophone,
    scope: 'roster',
    target: {
      ...(practice ? practiceTarget(game) : { gameId: options?.gameId ?? '' }),
      ...(fixedSide == null ? {} : { side: fixedSide })
    },
    contextOf: () => rosterDictationContext(game, draft, sides),
    session: draft,
    log: options?.log ?? [],
    onActions: (transcript, actions, roster) => {
      // The draft it was said about has gone, and its turn with it.
      if (saidOn.current !== drafts.current) return
      const key = current.current
      setTurns(list =>
        list.map(turn =>
          turn.key === key ? { ...turn, said: transcript } : turn
        )
      )
      if (actions.length > 0)
        addLines([{ kind: 'problem', text: lstrings.dictation_roster_play }])
      else
        stage(explicitPlaceholders(roster, transcript)).catch(() => undefined)
    }
  })
  const { dictation } = controls
  // The model's own question about a draft that has gone, asked before it went
  // or since, is not drawn, and is dismissed.
  const stale = saidOn.current !== drafts.current
  const ask = stale ? null : dictation.ask
  useEffect(() => {
    if (stale && dictation.ask != null) dictation.dismiss()
  })
  // A hold begins a turn, and drops a question left unanswered; what is
  // heard fills in its words.
  useEffect(() => {
    if (!dictation.holding) return
    saidOn.current = drafts.current
    setQuestion(undefined)
    const key = next.current++
    current.current = key
    setTurns(list => [
      ...list,
      { key, said: lstrings.dictation_ellipsis, lines: [] }
    ])
  }, [dictation.holding])
  useEffect(() => {
    const key = current.current
    const text = dictation.text
    if (key == null || text == null || text === '') return
    setTurns(list =>
      list.map(turn => (turn.key === key ? { ...turn, said: text } : turn))
    )
  }, [dictation.text])
  // A message about a sentence whose draft has gone is not shown. Any other,
  // such as a microphone that cannot be opened, is.
  useEffect(() => {
    if (dictation.message == null) return
    if (saying.current && saidOn.current !== drafts.current) return
    addLines([{ kind: 'problem', text: dictation.message }])
  }, [dictation.message])
  const heard = dictation.holding || dictation.busy
  useEffect(() => {
    saying.current = heard
  }, [heard])
  return {
    busy,
    working: busy || dictation.busy,
    control: controls.control,
    chat: (
      <RosterChat
        turns={turns}
        askKey={askKeyOf(ask ?? question)}
        // Closing drops the turns, which leaves the staged changes, and the
        // question as its own dismiss does; the next turn opens it again.
        onClose={() => {
          current.current = null
          setTurns([])
          if (ask != null) dictation.dismiss()
          setQuestion(undefined)
        }}
        ask={
          ask != null ? (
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
          ) : question != null ? (
            <AskCard
              question={question.question}
              options={question.options.map(option => option.label)}
              onChoose={index => {
                setQuestion(undefined)
                stage(question.options[index].commands).catch(() => undefined)
              }}
              onDismiss={() => {
                setQuestion(undefined)
              }}
            />
          ) : undefined
        }
      />
    ),
    clear: () => {
      current.current = null
      setTurns([])
    },
    discard: text => {
      drafts.current++
      current.current = null
      setQuestion(undefined)
      if (pendingWrite.current) {
        pendingWrite.current = false
        setBusy(false)
        created.current = { gameId: options?.gameId, players: new Map() }
      }
      const key = next.current++
      discarded.current = key
      setTurns(list =>
        list.length === 0
          ? list
          : [
              // A sentence no word of which was heard goes.
              ...list.filter(
                turn =>
                  turn.lines.length > 0 ||
                  turn.said !== lstrings.dictation_ellipsis
              ),
              { key, lines: [{ kind: 'done', text }] }
            ]
      )
    }
  }
}
